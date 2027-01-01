#include "discord.h"
#include "player.h"
#include <QCoreApplication>
#include <QDateTime>
#include <QDir>
#include <QJsonDocument>
#include <QtEndian>
#ifdef Q_OS_UNIX
#include <unistd.h>
#endif

Discord::Discord(Player &p) : player(p) {
    for (auto timer : {&retry, &update, &handshake}) timer->setSingleShot(true);
    connect(&retry, &QTimer::timeout, this, &Discord::connectNext);
    connect(&update, &QTimer::timeout, this, &Discord::publish);
    connect(&handshake, &QTimer::timeout, this, [this] { socket.abort(); });
    connect(&socket, &QLocalSocket::connected, this, [this] {
        input.clear();
        handshake.start(5000);
        send(0, QJsonDocument(QJsonObject{{"v", 1}, {"client_id", clientId}}).toJson(QJsonDocument::Compact));
    });
    connect(&socket, &QLocalSocket::readyRead, this, &Discord::read);
    connect(&socket, &QLocalSocket::errorOccurred, this, [this] {
        if (!clientId.isEmpty()) retry.start(endpoints.isEmpty() ? 10000 : 20);
    });
    connect(&socket, &QLocalSocket::disconnected, this, [this] {
        handshake.stop();
        ready = showing = false;
        previous = {};
        if (clientId.isEmpty()) return;
        if (message == "Connected") message = "Waiting for Discord";
        retry.start(5000);
    });
    auto schedule = [this] {
        if (ready && !update.isActive()) update.start(350);
    };
    connect(&p, &Player::changed, this, schedule);
    connect(&p, &Player::details, this, schedule);
}

void Discord::configure(QString applicationId) {
    clientId.clear();
    retry.stop();
    handshake.stop();
    update.stop();
    socket.abort();
    endpoints.clear();
    ready = showing = false;
    clientId = applicationId;
    message = clientId.isEmpty() ? "Off" : "Waiting for Discord";
    if (!clientId.isEmpty()) connectNext();
}

void Discord::connectNext() {
    if (clientId.isEmpty() || socket.state() != QLocalSocket::UnconnectedState) return;
    if (endpoints.isEmpty()) {
#ifdef Q_OS_WIN
        for (int i = 0; i < 10; ++i) endpoints << QString("discord-ipc-%1").arg(i);
#else
        const auto runtime = qEnvironmentVariable("XDG_RUNTIME_DIR");
        QStringList roots;
        if (!runtime.isEmpty())
            roots << runtime << runtime + "/app/com.discordapp.Discord" << runtime + "/snap.discord";
        roots << QDir::tempPath();
        roots.removeDuplicates();
        for (const auto &root : roots)
            for (int i = 0; i < 10; ++i) {
                auto name = root + "/discord-ipc-" + QString::number(i);
                const QFileInfo endpoint(name);
                if (endpoint.exists() && endpoint.ownerId() == geteuid()) endpoints << name;
            }
#endif
    }
    if (endpoints.isEmpty()) return retry.start(10000);
    socket.connectToServer(endpoints.takeFirst());
}

void Discord::send(quint32 opcode, const QByteArray &payload) {
    QByteArray frame(8, Qt::Uninitialized);
    qToLittleEndian(opcode, frame.data());
    qToLittleEndian<quint32>(payload.size(), frame.data() + 4);
    socket.write(frame + payload);
}

void Discord::read() {
    input += socket.readAll();
    while (input.size() >= 8) {
        const auto opcode = qFromLittleEndian<quint32>(input.constData());
        const auto size = qFromLittleEndian<quint32>(input.constData() + 4);
        if (size > 1024 * 1024) return socket.abort();
        if (input.size() < size + 8) return;
        const auto payload = input.mid(8, size);
        input.remove(0, size + 8);
        if (opcode == 3) {
            send(4, payload);
            continue;
        }
        if (opcode == 2) {
            message = "Discord closed the connection. Check the application ID.";
            return socket.abort();
        }
        const auto event = QJsonDocument::fromJson(payload).object();
        if (event["evt"] == "READY") {
            handshake.stop();
            ready = true;
            message = "Connected";
            publish();
        } else if (event["evt"] == "ERROR") {
            message = "Discord rejected the activity. Check the application ID.";
        } else if (event["cmd"] == "SET_ACTIVITY") {
            message = "Connected";
        }
    }
}

void Discord::publish() {
    if (!ready) return;
    QJsonValue activity(QJsonValue::Null);
    if (player.playing() && !player.id().isEmpty()) {
        const auto &track = player.tracks.at(player.index);
        auto label = [&](QString key, QString fallback = {}) {
            auto value = track.tags[key].toString(player.info[key].toString(fallback)).simplified();
            value.truncate(128);
            while (value.toUtf8().size() > 128) value.chop(1);
            if (!value.isEmpty() && value.back().isHighSurrogate()) value.chop(1);
            return value;
        };
        QJsonObject data{{"type", 2}, {"details", label("title", track.title)}};
        const auto artist = label("artist", label("albumartist"));
        if (!artist.isEmpty()) data["state"] = artist;
        const auto rate = player.media->playbackRate();
        const auto start = QDateTime::currentMSecsSinceEpoch() - qRound64(player.media->position() / rate);
        QJsonObject times{{"start", start / 1000}};
        if (player.media->duration() > 0)
            times["end"] = (start + qRound64(player.media->duration() / rate)) / 1000;
        data["timestamps"] = times;
        if (showing && previous == data) return;
        previous = data;
        activity = data;
    } else if (!showing) return;
    showing = !activity.isNull();
    QJsonObject args{{"pid", QCoreApplication::applicationPid()}, {"activity", activity}};
    QJsonObject request{{"cmd", "SET_ACTIVITY"}, {"args", args}, {"nonce", QString::number(++nonce)}};
    send(1, QJsonDocument(request).toJson(QJsonDocument::Compact));
}
