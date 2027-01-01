#include "integrations.h"
#include "player.h"
#include <QCryptographicHash>
#include <QDateTime>
#include <QJsonDocument>
#include <QNetworkReply>
#include <QRegularExpression>
#include <QSaveFile>

namespace {
QJsonObject error(const QString &message) {
    return {{"type", "error"}, {"message", message}};
}

QString reason(int code) {
    switch (code) {
    case 4:
    case 14: return "Approve access on Last.fm first, then try again.";
    case 9: return "Last.fm session expired. Sign in again.";
    case 10:
    case 13:
    case 26: return "Last.fm rejected the server's application credentials.";
    case 15: return "Login expired. Start a new Last.fm sign-in.";
    case 29: return "Last.fm rate limit reached. Try again later.";
    default: return "Last.fm request failed. Try again later.";
    }
}
}

Integrations::Integrations(Player &p, const QString &dataDir)
    : player(p), discord(p), path(dataDir + "/integrations.json") {
    QFile file(path);
    if (file.open(QFile::ReadOnly)) settings = QJsonDocument::fromJson(file.readAll()).object();
    if (settings["discord"].toBool()) discord.configure(settings["appId"].toString());
    apiKey = settings["apiKey"].toString(qEnvironmentVariable("PLASTICTREE_LASTFM_KEY"));
    secret = settings["secret"].toString(qEnvironmentVariable("PLASTICTREE_LASTFM_SECRET"));
    if (apiKey.isEmpty() || secret.isEmpty()) {
#ifdef Q_OS_LINUX
        desktop = std::make_unique<DesktopScrobbler>(dataDir, p.property("mprisAvailable").toBool());
#endif
        return;
    }
    connect(&p, &Player::listeningReset, this, &Integrations::reset);
    connect(&p, &Player::listenedFor, this, &Integrations::listen);
    retry.setSingleShot(true);
    connect(&retry, &QTimer::timeout, this, &Integrations::submit);
}

bool Integrations::save(QJsonObject next) {
    QSaveFile file(path);
    const auto bytes = QJsonDocument(next).toJson();
    if (!file.open(QFile::WriteOnly) || !file.setPermissions(QFile::ReadOwner | QFile::WriteOwner) ||
        file.write(bytes) != bytes.size() || !file.commit()) return false;
    settings = next;
    return true;
}

QJsonObject Integrations::status() const {
    QJsonObject result{{"type", "integrations"}, {"discord", settings["discord"].toBool()},
            {"appId", settings["appId"].toString()}, {"discordStatus", discord.status()},
            {"configured", !apiKey.isEmpty() && !secret.isEmpty()}, {"authorizing", !token.isEmpty()},
            {"user", settings["user"].toString()},
            {"scrobbling", settings["scrobbling"].toBool()}, {"warning", warning},
            {"queued", pending.size()}};
#ifdef Q_OS_LINUX
    if (desktop) {
        const auto info = desktop->status();
        for (auto key : info.keys()) result[key] = info[key];
    }
#endif
    return result;
}

void Integrations::command(const QJsonObject &options, Reply reply) {
    const auto action = options["action"].toString();
    if (action.isEmpty()) return reply(status());
    auto next = settings;
    const auto failed = error("Could not save integration settings.");
    if (action == "discord") {
        auto id = options["appId"].toString(settings["appId"].toString()).trimmed();
        const bool enabled = options["enabled"].toBool();
        static const QRegularExpression valid("^[0-9]{17,20}$");
        if (enabled && !valid.match(id).hasMatch()) return reply(error("Enter a Discord application ID."));
        next["appId"] = enabled ? id : settings["appId"].toString();
        next["discord"] = enabled;
        if (!save(next)) return reply(failed);
        discord.configure(enabled ? id : QString());
        return reply(status());
    }
#ifdef Q_OS_LINUX
    if (desktop) {
        desktop->command(action, options["enabled"].toBool(), [this, reply](QJsonObject response) {
            if (response["type"] == "error") return reply(response);
            auto result = status();
            if (response.contains("url")) result["url"] = response["url"];
            if (response.contains("warning")) result["warning"] = response["warning"];
            reply(result);
        });
        return;
    }
#endif
    if (apiKey.isEmpty() || secret.isEmpty()) return reply(error("Last.fm is not configured on this server."));
    if (busy) return reply(error("A Last.fm sign-in request is in progress."));
    if (action == "cancel") {
        token.clear();
        return reply(status());
    }
    if (action == "disconnect" || action == "scrobbling") {
        if (action == "disconnect") {
            for (auto key : {"user", "session", "scrobbling"}) next.remove(key);
        } else {
            if (!settings.contains("session")) return reply(error("Sign in to Last.fm first."));
            next["scrobbling"] = options["enabled"].toBool();
        }
        if (!save(next)) return reply(failed);
        invalidate();
        return reply(status());
    }
    if (settings.contains("session")) return reply(error("Disconnect Last.fm before signing in again."));
    if (action == "login") {
        token.clear();
        busy = true;
        request("auth.getToken", {}, [this, reply](QJsonObject result) {
            busy = false;
            token = result["token"].toString();
            if (token.isEmpty()) return reply(error(reason(result["error"].toInt())));
            auto response = status();
            response["url"] = "https://www.last.fm/api/auth/?api_key=" + apiKey +
                              "&token=" + QString::fromLatin1(QUrl::toPercentEncoding(token));
            reply(response);
        });
        return;
    }
    if (action != "finish") return reply(error("Unknown integration action."));
    if (token.isEmpty()) return reply(error("Start Last.fm sign-in again."));
    busy = true;
    request("auth.getSession", {{"token", token}}, [this, reply, failed](QJsonObject result) {
        busy = false;
        const auto session = result["session"].toObject();
        if (session["key"].toString().isEmpty() || session["name"].toString().isEmpty())
            return reply(error(reason(result["error"].toInt())));
        auto next = settings;
        next["session"] = session["key"];
        next["user"] = session["name"];
        next["scrobbling"] = true;
        if (!save(next)) return reply(failed);
        invalidate();
        reply(status());
    });
}

void Integrations::request(QString method, Params fields, Reply done) {
    fields["method"] = method;
    fields["api_key"] = apiKey;
    if (method.startsWith("track.")) fields["sk"] = settings["session"].toString();
    // Last.fm signs the sorted, unescaped UTF-8 fields, excluding format.
    QByteArray signature, body;
    for (auto [name, value] : fields.asKeyValueRange()) {
        signature += name.toUtf8() + value.toUtf8();
        body += QUrl::toPercentEncoding(name) + '=' + QUrl::toPercentEncoding(value) + '&';
    }
    signature += secret.toUtf8();
    body += "format=json&api_sig=" + QCryptographicHash::hash(signature, QCryptographicHash::Md5).toHex();
    QNetworkRequest req(QUrl("https://ws.audioscrobbler.com/2.0/"));
    req.setHeader(QNetworkRequest::ContentTypeHeader, "application/x-www-form-urlencoded");
    req.setRawHeader("User-Agent", "PlasticTree/1.0");
    req.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
    req.setTransferTimeout(12000);
    auto job = network.post(req, body);
    connect(job, &QNetworkReply::finished, this, [this, job, done, version = generation] {
        job->deleteLater();
        if (version != generation) return;
        auto result = QJsonDocument::fromJson(job->readAll()).object();
        if (result.isEmpty()) result["error"] = 11;
        if (result["error"] == 9 && settings.contains("session")) {
            auto next = settings;
            for (auto key : {"session", "user", "scrobbling"}) next.remove(key);
            if (!save(next)) settings = next;
            invalidate();
            warning = reason(9);
            return;
        }
        done(result);
    });
}

void Integrations::reset() {
    played = started = 0;
    announced = counted = false;
}

void Integrations::invalidate() {
    ++generation;
    token.clear();
    warning.clear();
    pending.clear();
    retry.stop();
    submitting = busy = false;
    reset();
}

void Integrations::listen(qint64 elapsed) {
    if (!settings["scrobbling"].toBool() || counted || player.id().isEmpty()) return;
    if (!started) started = (QDateTime::currentMSecsSinceEpoch() - elapsed) / 1000;
    played += elapsed;
    const auto duration = player.media->duration();
    const bool eligible = duration > 30000 && played >= qMin<qint64>(duration / 2, 240000);
    if (announced && !eligible) return;
    const auto &track = player.tracks.at(player.index);
    auto tag = [&](QString name) { return track.tags[name].toString(player.info[name].toString()).trimmed(); };
    auto artist = tag("artist");
    if (artist.isEmpty()) artist = tag("albumartist");
    if (artist.isEmpty() || tag("title").isEmpty()) return;
    Params song{{"artist", artist}, {"track", tag("title")}};
    if (!tag("album").isEmpty()) song["album"] = tag("album");
    if (duration > 0) song["duration"] = QString::number(qRound64(duration / 1000.));
    if (!announced && player.playing()) {
        announced = true;
        request("track.updateNowPlaying", song, [this](QJsonObject result) {
            if (result.contains("error")) warning = reason(result["error"].toInt());
        });
    }
    if (!eligible) return;
    counted = true;
    song["timestamp"] = QString::number(started);
    if (pending.size() >= 500) return;
    pending.append(song);
    if (!retry.isActive()) submit();
}

void Integrations::submit() {
    if (submitting || pending.isEmpty()) return;
    submitting = true;
    request("track.scrobble", pending.first(), [this](QJsonObject result) {
        submitting = false;
        const int code = result["error"].toInt();
        warning = code ? reason(code) : QString();
        if (code == 11 || code == 16 || code == 29 || code == 8) return retry.start(60000);
        const auto attr = result["scrobbles"].toObject()["@attr"].toObject();
        if (!code && !attr["accepted"].toVariant().toInt()) warning = "Last.fm ignored a scrobble.";
        pending.removeFirst();
        if (!pending.isEmpty()) retry.start(1000);
    });
}
