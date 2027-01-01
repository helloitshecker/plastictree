#include "player.h"
#include <QAudioBuffer>
#include <QDateTime>
#include <QDir>
#include <QJsonDocument>
#include <QMetaMethod>
#include <QSaveFile>
#include <QtEndian>
#include <QRegularExpression>
#include <QtConcurrentRun>
#include <cmath>

namespace {
QJsonObject failure(QString reason) {
    return {{"type", "error"}, {"message", reason}};
}

QByteArray run(const QString &program, QStringList args, int limit = 8 * 1024 * 1024) {
    QProcess process;
    process.setStandardErrorFile(QProcess::nullDevice());
    process.start(program, args);
    QElapsedTimer clock;
    clock.start();
    while (process.state() != QProcess::NotRunning) {
        process.waitForFinished(100);
        if (process.bytesAvailable() > limit || clock.elapsed() > 30000) {
            process.kill();
            process.waitForFinished();
            return {};
        }
    }
    if (process.exitCode() || process.bytesAvailable() > limit) return {};
    return process.readAllStandardOutput();
}

QJsonObject lyrics(QString id, QString text) {
    static const QRegularExpression time(R"(\[(\d{1,4}):(\d\d)(?:[.:](\d{1,3}))?\])");
    static const QRegularExpression offset(R"(\[offset:([+-]?\d+)\])",
                                           QRegularExpression::CaseInsensitiveOption);
    auto delta = offset.match(text).captured(1).toInt();
    QList<QJsonObject> lines;
    for (const auto &line : text.split('\n')) {
        auto times = time.globalMatch(line);
        QString words = QString(line).remove(time).trimmed();
        while (times.hasNext() && lines.size() < 10000) {
            const auto match = times.next();
            auto ms = (match.captured(1).toInt() * 60 + match.captured(2).toInt()) * 1000LL +
                      match.captured(3).leftJustified(3, '0').toInt() - delta;
            lines.append({{"position", qMax<qint64>(0, ms)}, {"text", words}});
        }
    }
    std::stable_sort(lines.begin(), lines.end(), [](const auto &a, const auto &b) {
        return a["position"].toInteger() < b["position"].toInteger();
    });
    QJsonArray items;
    for (const auto &line : lines) items.append(line);
    return {{"type", "lyrics"}, {"id", id}, {"text", text}, {"lines", items}};
}

QJsonObject analyzeFile(const Track &track, QString cmd, QString ffmpeg, QString ffprobe, int size,
                        const QString &dataDir) {
    auto path = track.path;
    auto id = track.id;
    // Persist just the album grid and banner sizes. Track IDs are server-generated
    // path hashes, so replacing artwork overwrites the same cached rendition.
    QString cachedCover;
    if (cmd == "art" && (size == 448 || size == 1600) && !dataDir.isEmpty()) {
        const auto dir = dataDir + "/album-covers";
        cachedCover = dir + "/" + id + "-" + QString::number(size) + ".jpg";
        QFile cached(cachedCover);
        if (cached.open(QIODevice::ReadOnly)) {
            const auto saved = QFileInfo(cached).lastModified().toMSecsSinceEpoch();
            auto source = QFileInfo(path).dir();
            auto modified = qMax(track.modified, QFileInfo(source.path()).lastModified().toMSecsSinceEpoch());
            for (auto name : {"cover.jpg", "folder.jpg", "cover.png", "folder.png", "cover.jpeg"})
                modified = qMax(modified, QFileInfo(source.filePath(name)).lastModified().toMSecsSinceEpoch());
            if (saved >= modified && cached.size() > 0 && cached.size() <= 8 * 1024 * 1024)
                return {{"type", "art"}, {"id", id}, {"jpeg", QString::fromLatin1(cached.readAll().toBase64())}};
        }
    }
    if (cmd == "lyrics") {
        auto base = QFileInfo(path).absolutePath() + "/" + QFileInfo(path).completeBaseName();
        for (auto suffix : {".ttml", ".lrc", ".txt"}) {
            QFile file(base + suffix);
            QFileInfo info(file);
            if (info.isFile() && !info.isSymLink() && file.open(QFile::ReadOnly))
                return lyrics(id, QString::fromUtf8(file.read(262144)));
        }
    }
    auto raw = QJsonDocument::fromJson(run(ffprobe, {"-v", "error", "-show_format", "-show_streams",
                                                     "-show_chapters", "-of", "json", path}))
                   .object();
    if (raw.isEmpty()) return failure("FFprobe could not read this track");
    auto format = raw["format"].toObject();
    format.remove("filename");
    auto tags = format["tags"].toObject();
    int picture = -1;
    QJsonArray audio;
    for (auto item : raw["streams"].toArray()) {
        auto stream = item.toObject();
        if (stream["disposition"].toObject()["attached_pic"].toInt() && picture < 0)
            picture = stream["index"].toInt();
        if (stream["codec_type"] == "audio") {
            audio.append(stream);
            auto extra = stream["tags"].toObject();
            for (auto key : extra.keys())
                if (!tags.contains(key)) tags[key] = extra[key];
        }
    }
    if (cmd == "lyrics") {
        for (auto key : tags.keys())
            if (key.startsWith("lyrics", Qt::CaseInsensitive) ||
                key.compare("unsyncedlyrics", Qt::CaseInsensitive) == 0)
                return lyrics(id, tags[key].toString().left(262144));
        return lyrics(id, {});
    }
    if (cmd == "inspect")
        return {{"type", "inspect"},
                {"id", id},
                {"format", format},
                {"audio", audio},
                {"chapters", raw["chapters"].toArray()}};
    if (cmd == "waveform") {
        // Downmix and window the entire track, independent of playback and seeks.
        double duration = format["duration"].toString().toDouble();
        if (!(duration > 0 && duration <= 14400))
            return failure("Waveform requires a duration up to four hours");
        auto samples = run(ffmpeg,
                           {"-nostdin", "-v", "error", "-i", path, "-map", "0:a:0", "-ac", "1", "-ar", "2000",
                            "-f", "s16le", "pipe:1"},
                           64 * 1024 * 1024);
        if (samples.isEmpty()) return failure("Waveform decoding failed or timed out");
        QJsonArray peaks;
        auto count = samples.size() / 2;
        for (int i = 0; i < size; ++i) {
            int peak = 0;
            for (auto j = count * i / size; j < count * (i + 1) / size; ++j) {
                auto sample = qint16(quint8(samples[2 * j]) | (quint8(samples[2 * j + 1]) << 8));
                peak = qMax(peak, std::abs(int(sample)));
            }
            peaks.append(peak / 32768.);
        }
        return {{"type", "waveform"}, {"id", id}, {"peaks", peaks}};
    }
    if (picture < 0) {
        auto dir = QFileInfo(path).dir();
        auto files = dir.entryList({"cover.jpg", "folder.jpg", "cover.png", "folder.png", "cover.jpeg"},
                                   QDir::Files | QDir::NoSymLinks);
        if (files.isEmpty()) return {{"type", "art"}, {"id", id}, {"jpeg", ""}};
        path = dir.filePath(files.first());
        picture = 0;
    }
    auto bytes =
        run(ffmpeg, {"-nostdin", "-v", "error", "-i", path, "-map", QString("0:%1").arg(picture), "-frames:v",
                     "1", "-vf", QString("scale=%1:%1:force_original_aspect_ratio=decrease").arg(size), "-f",
                     "image2pipe", "-c:v", "mjpeg", "pipe:1"});
    if (bytes.isEmpty()) return failure("Artwork decoding failed");
    if (!cachedCover.isEmpty() && QDir().mkpath(QFileInfo(cachedCover).absolutePath())) {
        QSaveFile file(cachedCover);
        if (file.open(QIODevice::WriteOnly) && file.write(bytes) == bytes.size()) file.commit();
    }
    return {{"type", "art"}, {"id", id}, {"jpeg", QString::fromLatin1(bytes.toBase64())}};
}
} // namespace

void Player::analyze(QJsonObject request, std::function<void(QJsonObject)> reply) {
    auto cmd = request["cmd"].toString();
    auto value = request.value("value");
    auto args = value.toObject();
    auto key = value.isString() ? value.toString() : args["id"].toString(id());
    if (!indices.contains(key)) return reply(failure("Unknown track"));
    auto track = tracks[indices.value(key)];
    int size = cmd == "waveform" ? qBound(32, args["bins"].toInt(512), 4096)
                                 : qBound(64, args["size"].toInt(config["coverSize"].toInt(800)), 1600);
    auto cacheKey = cmd + key + ":" + QString::number(size) + ":" + QString::number(track.modified);
    if (auto result = results.object(cacheKey)) return reply(*result);
    if (jobs >= 8) return reply(failure("Analysis busy; try again later"));
    ++jobs;
    auto watcher = new QFutureWatcher<QJsonObject>(this);
    connect(watcher, &QFutureWatcherBase::finished, this, [this, watcher, reply, cacheKey, cmd] {
        auto result = watcher->result();
        --jobs;
        watcher->deleteLater();
        if (result["type"] != "error" && cmd != "lyrics")
            results.insert(cacheKey, new QJsonObject(result),
                           1 + QJsonDocument(result).toJson(QJsonDocument::Compact).size() / 1024);
        reply(result);
    });
    watcher->setFuture(QtConcurrent::run(analyzeFile, track, cmd, config["ffmpeg"].toString("ffmpeg"),
                                         config["ffprobe"].toString("ffprobe"), size, config["dataDir"].toString()));
}

void Player::readAhead(int stream, qint64 start, bool opus, std::function<void(QByteArray)> reply) {
    if (index < 0 || aheadJobs >= 2) return reply({});
    // Seek and decode independently of the real-time playback clock. Each request
    // is limited to ten seconds, even if the client disconnects during decoding.
    QStringList args{"-nostdin", "-v", "error", "-ss", QString::number(start / 1000., 'f', 3),
                     "-i", tracks[index].path, "-map", QString("0:a:%1").arg(stream),
                     "-t", "10", "-map_metadata", "-1", "-ac", "2", "-ar", "48000"};
    if (opus)
        args << "-c:a" << "libopus" << "-b:a" << "192k" << "-f" << "ogg";
    else
        args << "-f" << "s16le";
    args << "pipe:1";
    ++aheadJobs;
    auto watcher = new QFutureWatcher<QByteArray>(this);
    connect(watcher, &QFutureWatcherBase::finished, this, [this, watcher, reply] {
        --aheadJobs;
        watcher->deleteLater();
        reply(watcher->result());
    });
    watcher->setFuture(QtConcurrent::run(run, config["ffmpeg"].toString("ffmpeg"), args, 2 * 1024 * 1024));
}

void Player::setupMeters() {
    // Keep the tap on its original decoder for that decoder's entire lifetime.
    QAudioFormat stereo;
    stereo.setChannelCount(2);
    stereo.setSampleRate(48000);
    stereo.setSampleFormat(QAudioFormat::Int16);
    auto *tap = new QAudioBufferOutput(stereo, media.get());
    media->setAudioBufferOutput(tap);
    connect(tap, &QAudioBufferOutput::audioBufferReceived, this, [this,tap,lane=deck](const QAudioBuffer &buffer) {
        if (!buffer.isValid()) return;
        const bool active = tap == media->audioBufferOutput();
        if (!active && (!tail || tap != tail->audioBufferOutput())) return;
        auto format = buffer.format();
        if (receiver && !buffered && playing()) {
            // Both crossfade decks carry their own gain and timeline.
            QByteArray packet(8 + buffer.sampleCount() * 2, Qt::Uninitialized);
            auto *bytes = packet.data();
            bytes[0] = lane;
            bytes[1] = format.channelCount();
            qToLittleEndian<quint16>(qRound((active ? currentGain : tailGain) * 65535), bytes + 2);
            qToLittleEndian<quint32>(format.sampleRate(), bytes + 4);
            if (format.sampleFormat() == QAudioFormat::Int16) {
                qToLittleEndian<qint16>(buffer.constData<qint16>(), buffer.sampleCount(), bytes + 8);
            } else {
                for (int i = 0; i < buffer.sampleCount(); ++i) {
                    auto sample = format.normalizedSampleValue(buffer.constData<char>() + i * format.bytesPerSample());
                    qToLittleEndian<qint16>(qRound(qBound(-1.f, sample, 1.f) * 32767), bytes + 8 + i * 2);
                }
            }
            emit pcm(packet);
        }
        if (!active || !isSignalConnected(QMetaMethod::fromSignal(&Player::levels)) ||
            (meterClock.isValid() && meterClock.elapsed() < 50))
            return;
        meterClock.start();
        auto data = buffer.constData<char>();
        QJsonArray rms, peaks, scope;
        for (int channel = 0; channel < format.channelCount(); ++channel) {
            double squares = 0, peak = 0;
            for (int i = 0; i < buffer.frameCount(); ++i) {
                double v = format.normalizedSampleValue(data + i * format.bytesPerFrame() +
                                                        channel * format.bytesPerSample());
                squares += v * v;
                peak = qMax(peak, std::abs(v));
                if (!channel && i % qMax(1, buffer.frameCount() / 128) == 0 && scope.size() < 128)
                    scope.append(v);
            }
            peaks.append(peak);
            rms.append(std::sqrt(squares / qMax(1, buffer.frameCount())));
        }
        emit levels({{"type", "meters"}, {"peaks", peaks}, {"rms", rms}, {"samples", scope}});
    });
}
