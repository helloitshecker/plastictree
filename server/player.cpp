#include "player.h"
#include <QAudioDevice>
#include <QDateTime>
#include <QJsonArray>
#include <QJsonDocument>
#include <QMediaDevices>
#include <QMediaMetaData>
#include <QMediaTimeRange>
#include <QRandomGenerator>
#include <QSaveFile>
#include <QUuid>
#include <cmath>

static QJsonObject error(QString text) {
    return {{"type", "error"}, {"message", text}};
}

Player::Player(QJsonObject settings) : config(settings) {
    statePath = config["dataDir"].toString() + "/session.json";
    loadCollection();
    QFile file(statePath);
    if (config["remember"].toBool(true) && file.open(QFile::ReadOnly))
        session = QJsonDocument::fromJson(file.readAll()).object();
    repeat = session["repeat"].toString(config["repeat"].toString("off"));
    shuffle = session["shuffle"].toBool(config["shuffle"].toBool());
    queue = session["queue"].toArray();
    autoQueue = session["autoQueue"].toBool();
    stopAfterQueue = session["stopAfterQueue"].toBool();
    crossfade = qBound(0, session["crossfade"].toInt(config["crossfade"].toInt()), 12000);
    media->setAudioOutput(output.get());
    volume = qBound(0., session["volume"].toDouble(config["volume"].toDouble(0.7)), 1.);
    normalization = session["normalization"].toString(config["normalization"].toString("off"));
    updateGain();
    output->setMuted(session["muted"].toBool());
    media->setPlaybackRate(qBound(0.5, session["rate"].toDouble(config["rate"].toDouble(1)), 2.0));
#if QT_VERSION >= QT_VERSION_CHECK(6, 10, 0)
    if (session.contains("pitchCompensation"))
        media->setPitchCompensation(session["pitchCompensation"].toBool());
#endif
    if (!setDevice(session["device"].toString(config["device"].toString())))
        qWarning() << "Configured audio output unavailable; using default";
    connect(&devices, &QMediaDevices::audioOutputsChanged, this, [this] {
        // An empty name follows the OS default, which can change even when
        // the list of available outputs stays the same.
        if (!receiver && !setDevice(deviceName)) setDevice({});
        emit message(command({{"cmd", "devices"}}));
        emit changed();
    });
    bindMedia();
    connect(&fade, &QTimer::timeout, this, &Player::transition);
    if (crossfade) fade.start(30);
    sleep.setSingleShot(true);
    connect(&sleep, &QTimer::timeout, this, &Player::updateSleep);
    connect(&tick, &QTimer::timeout, this, [this] {
        if (playing()) {
            recordPlayback();
            emit message(state());
        }
    });
    tick.start(qBound(100, config["progressMs"].toInt(400), 5000));
    connect(&checkpoint, &QTimer::timeout, this, &Player::save);
    checkpoint.start(15000);
    connect(&rescan, &QTimer::timeout, this, &Player::scan);
    int seconds = config["rescanSeconds"].toInt(300);
    if (seconds > 0) rescan.start(qBound(10, seconds, 86400) * 1000);
    connect(&scanner, &QFutureWatcherBase::finished, this, [this] {
        auto previous = initialized ? id() : session["id"].toString();
        auto path = tracks.value(index).path;
        auto updated = scanner.result();
        if (initialized && updated == tracks) {
            emit message({{"type", "scan"}, {"count", tracks.size()}, {"running", false}});
            return;
        }
        auto prior = tracks.value(index);
        tracks = std::move(updated);
        shuffleBag.clear();
        indices.clear();
        for (int i = 0; i < tracks.size(); ++i) indices.insert(tracks[i].id, i);
        queueHistory.removeIf([this](const QString &key) { return !indices.contains(key); });
        history.removeIf([this](const QString &key) { return !indices.contains(key); });
        int next = indices.value(previous, 0);
        for (int i = queue.size() - 1; i >= 0; --i)
            if (!indices.contains(queue[i].toString())) queue.removeAt(i);
        if (tracks.isEmpty()) {
            buffered = false;
            index = -1;
            resetListening();
            finishFade();
            media->setSource({});
            inspect();
        } else if (tracks[next].path == path) {
            index = next;
            if (tracks[next] != prior) {
                updateGain();
                inspect();
            }
        } else {
            index = -1;
            select(next, !initialized && config["autoplay"].toBool(),
                   !initialized && previous == tracks[next].id ? session["position"].toInteger() : 0);
        }
        fillAutoQueue();
        emit queueChanged();
        initialized = true;
        emit libraryChanged();
        emit message({{"type", "scan"}, {"count", tracks.size()}, {"running", false}});
        emit changed();
    });
    scan();
}

Player::~Player() {
    media->disconnect(this);
    output->disconnect(this);
    if (auto *tap = media->audioBufferOutput()) tap->disconnect(this);
    for (auto process : {&probe, &image}) {
        process->disconnect(this);
        if (process->state() != QProcess::NotRunning) {
            process->kill();
            process->waitForFinished(1000);
        }
    }
}

void Player::bindMedia() {
    setupMeters();
    auto player = media.get();
    connect(player, &QMediaPlayer::playbackStateChanged, this, [this] {
        recordPlayback();
        if (playing())
            listenClock.start();
        else {
            listenClock.invalidate();
            finishFade();
        }
        emit changed();
    });
    connect(player, &QMediaPlayer::activeTracksChanged, this, [this] {
        if (media->activeAudioTrack() > 0) buffered = false;
        emit changed();
    });
    connect(player, &QMediaPlayer::tracksChanged, this, &Player::changed);
    connect(player, &QMediaPlayer::positionChanged, this, [this](qint64 position) {
        if (playing() && loopStart >= 0 && position >= loopEnd) seek(loopStart);
    });
    connect(player, &QMediaPlayer::durationChanged, this, &Player::changed);
    connect(player, &QMediaPlayer::seekableChanged, this, &Player::changed);
    connect(player, &QMediaPlayer::playbackRateChanged, this, &Player::changed);
    connect(output.get(), &QAudioOutput::mutedChanged, this, [this] {
        if (tailOutput) tailOutput->setMuted(output->isMuted());
        emit changed();
    });
    connect(player, &QMediaPlayer::errorOccurred, this, [this](auto, QString text) {
        finishFade();
        qWarning() << text;
        emit message(error(text));
    });
    connect(player, &QMediaPlayer::mediaStatusChanged, this, [this](auto status) {
        if (status == QMediaPlayer::LoadedMedia && pending >= 0) {
            auto pos = std::exchange(pending, -1);
            if (pos > 0 && pos < media->duration()) seek(pos);
        }
        if (status == QMediaPlayer::EndOfMedia)
            QTimer::singleShot(0, this, [this] {
                if (media->mediaStatus() == QMediaPlayer::EndOfMedia) advance(1, true);
            });
    });
}

void Player::finishFade() {
    if (!tail) return;
    tail.reset();
    tailOutput.reset();
    mix = 1;
    updateGain();
    emit changed();
}

void Player::transition() {
    if (tail) {
        if (!tail->isPlaying()) return finishFade();
        mix = qBound(0., 1. - (tail->duration() - tail->position()) / fadeLength, 1.);
        updateGain();
        return;
    }
    if (!playing() || sleepAtEnd || loopStart >= 0 || repeat == "one" || media->duration() <= 2 * crossfade)
        return;
    auto remaining = media->duration() - media->position();
    if (remaining < 100 || remaining > crossfade) return;
    if (queue.isEmpty() && suggestions.isEmpty() &&
        (stopAfterQueue || tracks.size() < 2 || (index + 1 == tracks.size() && !shuffle && repeat != "all")))
        return;
    if (!queue.isEmpty() && queue.first().toString() == id()) return;
    // Keep the outgoing decoder running. Only the new deck drives state and controls.
    recordPlayback();
    media->disconnect(this);
    output->disconnect(this);
    tail = std::move(media);
    tailOutput = std::move(output);
    fadeLength = remaining;
    tailLevel = volume > 0 ? currentGain / volume : 1;
    deck ^= 1;
    mix = 0;
    output = std::make_unique<QAudioOutput>();
    output->setDevice(tailOutput->device());
    output->setMuted(tailOutput->isMuted());
    output->setVolume(0);
    media = std::make_unique<QMediaPlayer>();
    media->setAudioOutput(output.get());
    media->setPlaybackRate(tail->playbackRate());
#if QT_VERSION >= QT_VERSION_CHECK(6, 10, 0)
    media->setPitchCompensation(tail->pitchCompensation());
#endif
    bindMedia();
    advance(1, true);
}

void Player::save() {
    recordPlayback();
    saveCollection();
    if (index < 0 || !config["remember"].toBool(true)) return;
    auto snapshot = state();
    snapshot["queue"] = queue;
    if (snapshot == session) return;
    QSaveFile file(statePath);
    if (file.open(QFile::WriteOnly) && file.write(QJsonDocument(snapshot).toJson()) >= 0 && file.commit())
        session = snapshot;
}

QJsonObject Player::state() const {
    const auto track = tracks.value(index);
    const auto position = media->position();
    qint64 bufferedUntil = 0;
    if (!receiver) {
        const auto ranges = media->bufferedTimeRange();
        // Qt's FFmpeg backend can omit ranges for seekable local files.
        // Like a downloaded browser blob, the whole file is available.
        if (ranges.isEmpty() && media->source().isLocalFile() && media->isSeekable())
            bufferedUntil = media->duration();
        for (const auto &range : ranges.intervals()) {
            if (range.contains(position)) bufferedUntil = range.end();
        }
    }
    return {{"type", "state"},
            {"id", track.id},
            {"fileVersion", QString::number(track.modified) + ":" + QString::number(track.size)},
            {"index", index},
            {"playing", playing()},
            {"status", playing()                                             ? "Playing"
                       : media->playbackState() == QMediaPlayer::PausedState ? "Paused"
                                                                             : "Stopped"},
            {"position", position},
            {"bufferedUntil", bufferedUntil},
            {"duration", media->duration()},
            {"seekable", media->isSeekable()},
            {"volume", volume},
            {"effectiveVolume", currentGain},
            {"output", receiver ? "browser" : "server"},
            {"normalization", normalization},
            {"muted", output->isMuted()},
            {"rate", media->playbackRate()},
            {"crossfade", crossfade},
            {"fading", bool(tail)},
            {"audioTrack", media->activeAudioTrack()},
            {"audioTracks", media->audioTracks().size()},
            {"sleepDeadline", sleepDeadline},
            {"sleepAtEnd", sleepAtEnd},
            {"stopAfterQueue", stopAfterQueue},
            {"autoQueue", autoQueue},
            {"loopStart", loopStart},
            {"loopEnd", loopEnd},
#if QT_VERSION >= QT_VERSION_CHECK(6, 10, 0)
            {"pitchCompensation", media->pitchCompensation()},
#endif
            {"shuffle", shuffle},
            {"repeat", repeat},
            {"device", deviceName}};
}

bool Player::setDevice(QString name) {
    QAudioDevice target;
    if (name.isEmpty()) {
        target = QMediaDevices::defaultAudioOutput();
    } else {
        for (auto device : QMediaDevices::audioOutputs())
            if (device.description() == name) {
                target = device;
                break;
            }
        if (target.isNull()) return false;
    }
    deviceName = name;
    if (output->device().id() != target.id()) output->setDevice(target);
    if (tailOutput && tailOutput->device().id() != target.id()) tailOutput->setDevice(target);
    return true;
}

QJsonObject Player::upcoming() const {
    return {{"type", "queue"}, {"ids", queue}, {"autoQueue", autoQueue}, {"autoIds", suggestions}};
}

QJsonObject Player::library() const {
    QJsonArray list;
    for (const auto &t : tracks) list.append(QJsonObject{{"id", t.id}, {"title", t.title}});
    return {{"type", "library"}, {"tracks", list}};
}

QJsonObject Player::metadata() const {
    auto result = info;
    result["type"] = "track";
    if (index >= 0) {
        const auto tags = tracks.value(index).tags;
        result["artists"] = tags["artists"];
        if (tags.contains("artist")) result["artist"] = tags["artist"];
    }
    result["id"] = id();
    result["art"] = !cover.isEmpty();
    return result;
}

QString Player::artUrl() const {
    return cover.isEmpty() ? QString() : QUrl::fromLocalFile(coverPath).toString();
}

void Player::select(int i, bool play, qint64 position) {
    if (i < 0 || i >= tracks.size()) return;
    if (tail && !media->source().isEmpty()) finishFade();
    if (!tail && receiver && playing()) emit flushAudio();
    resetListening();
    if (i != index || media->source().isEmpty()) {
        buffered = false;
        index = i;
        updateGain();
        pending = position;
        media->setSource(QUrl::fromLocalFile(tracks[i].path));
        inspect();
    } else
        seek(position);
    if (autoQueue) {
        const auto before = suggestions;
        fillAutoQueue();
        if (before != suggestions) emit queueChanged();
    }
    if (play) media->play();
    emit changed();
}

void Player::stop() {
    finishFade();
    resetListening();
    pending = -1;
    media->stop();
    seek(0);
}

void Player::seek(qint64 ms) {
    if (!media->isSeekable()) return;
    finishFade();
    ms = qBound<qint64>(0, ms, media->duration());
    media->setPosition(ms);
    if (receiver) emit flushAudio();
    emit seeked(ms);
    emit changed();
}

void Player::advance(int direction, bool automatic) {
    if (index < 0) return;
    if (automatic && sleepAtEnd) {
        sleepAtEnd = false;
        stop();
        return;
    }
    if (automatic && loopStart >= 0) {
        seek(loopStart);
        media->play();
        return;
    }
    int n = tracks.size();
    int next = index + direction;
    if (automatic && repeat == "one")
        next = index;
    else if (direction < 0 && !queueHistory.isEmpty() && queue.size() < 2000) {
        queue.prepend(id());
        next = indices.value(queueHistory.takeLast());
        emit queueChanged();
    } else if (direction > 0 && (!queue.isEmpty() || !suggestions.isEmpty())) {
        if (queueHistory.size() >= 2000) queueHistory.removeFirst();
        queueHistory.append(id());
        if (queue.isEmpty()) {
            // select() removes the new current track and tops up the mix.
            next = indices.value(suggestions.first().toString());
        } else {
            next = indices.value(queue.takeAt(0).toString());
            emit queueChanged();
        }
    } else if (automatic && stopAfterQueue) {
        stop();
        return;
    } else if (shuffle && n > 1) {
        queueHistory.clear();
        if (direction < 0 && !history.isEmpty()) {
            auto last = history.takeLast();
            next = indices.value(last);
        } else {
            if (history.size() >= 100) history.removeFirst();
            history.append(id());
            if (shuffleBag.isEmpty()) {
                for (const auto &t : tracks)
                    if (t.id != id()) shuffleBag.append(t.id);
                std::shuffle(shuffleBag.begin(), shuffleBag.end(), *QRandomGenerator::global());
            }
            next = indices.value(shuffleBag.takeLast());
        }
    } else if (automatic && next == n && repeat != "all") {
        stop();
        return;
    } else
        queueHistory.clear();
    select((next + n) % n);
}

QJsonObject Player::command(const QJsonObject &r) {
    auto cmd = r["cmd"].toString();
    auto value = r["value"];
    if (cmd == "state") return state();
    if (cmd == "library") return library();
    if (cmd == "search" || cmd == "groups") return browse(value.toObject(), cmd == "groups");
    if (cmd == "scan") return {{"type", "scan"}, {"count", tracks.size()}, {"running", scanner.isRunning()}};
    if (cmd == "capabilities")
        return {{"type", "capabilities"},
                {"version", 2},
                {"maxQueue", 2000},
                {"maxMessage", 262144},
                {"pitchCompensation", state().contains("pitchCompensation")},
                {"meters", true},
                {"browserAudio", true},
                {"wholeTrack", true},
                {"readAhead", true},
                {"remember", config["remember"].toBool(true)}};
    if (cmd == "queue") return upcoming();
    if (cmd == "devices") {
        QJsonArray names;
        for (auto device : QMediaDevices::audioOutputs()) names.append(device.description());
        return {{"type", "devices"}, {"names", names}};
    }
    if (cmd == "track") return metadata();
    if (cmd == "art") return {{"type", "art"}, {"id", id()}, {"jpeg", QString::fromLatin1(cover.toBase64())}};
    if (QStringList{"enqueue", "playNext", "remove", "clear", "queueMove", "queueShuffle", "queueReplace",
                    "jump", "playList"}
            .contains(cmd))
        return editQueue(cmd, value);
    if (QStringList{"profile", "favorite", "rating", "bookmarks", "history", "clearHistory", "stats",
                    "playlists", "savePlaylist", "deletePlaylist", "playlist", "playPlaylist"}
            .contains(cmd))
        return collectionCommand(cmd, value);
    if (cmd == "rescan")
        scan();
    else if (cmd == "device" && value.isString()) {
        if (!setDevice(value.toString())) return error("Audio output unavailable");
    } else if (cmd == "volume" && value.isDouble()) {
        volume = qBound(0., value.toDouble(), 1.);
        updateGain();
    } else if (cmd == "normalization" && QJsonArray{"off", "track", "album"}.contains(value)) {
        normalization = value.toString();
        updateGain();
    } else if (cmd == "autoQueue" && value.isBool()) {
        autoQueue = value.toBool();
        if (autoQueue) stopAfterQueue = false;
        mixSlot = 0;
        fillAutoQueue();
        emit queueChanged();
    } else if (cmd == "stopAfterQueue" && value.isBool()) {
        stopAfterQueue = value.toBool();
        if (stopAfterQueue && autoQueue) {
            autoQueue = false;
            fillAutoQueue();
            emit queueChanged();
        }
    } else if (cmd == "sleep" && (value == "end" || (value.toInt(-1) >= 0 && value.toInt() <= 86400))) {
        sleep.stop();
        sleepAtEnd = value == "end";
        int ms = value.toInt() * 1000;
        sleepDeadline = ms ? QDateTime::currentMSecsSinceEpoch() + ms : 0;
        if (ms) sleep.start(ms);
    } else if (cmd == "crossfade" && value.toInt(-1) >= 0 && value.toInt() <= 12000) {
        crossfade = value.toInt();
        if (crossfade)
            fade.start(30);
        else {
            fade.stop();
            finishFade();
        }
    } else if (cmd == "mute" && value.isBool())
        output->setMuted(value.toBool());
    else if (cmd == "rate" && value.isDouble())
        media->setPlaybackRate(qBound(0.5, value.toDouble(), 2.));
    else if (cmd == "shuffle" && value.isBool()) {
        shuffle = value.toBool();
        history.clear();
        shuffleBag.clear();
    } else if (cmd == "repeat" && QJsonArray{"one", "off", "all"}.contains(value))
        repeat = value.toString();
    else if (index < 0)
        return error("No music found. Check your music folders and rescan.");
    else if (cmd == "select") {
        if (!indices.contains(value.toString())) return error("Unknown track");
        queueHistory.clear();
        shuffleBag.clear();
        select(indices.value(value.toString()));
        return {};
    } else if (cmd == "play" || (cmd == "toggle" && !playing()))
        media->play();
    else if (cmd == "pause" || cmd == "toggle")
        media->pause();
    else if (cmd == "stop")
        stop();
    else if (cmd == "next")
        advance(1);
    else if (cmd == "previous")
        advance(-1);
    else if (cmd == "seek" && value.isDouble() && media->isSeekable())
        seek(value.toInteger());
    else if (cmd == "seekBy" && value.isDouble() && media->isSeekable())
        seek(media->position() + qBound<qint64>(-media->duration(), value.toInteger(), media->duration()));
    else if (cmd == "audioTrack" && value.toInt(-1) >= 0 && value.toInt() < media->audioTracks().size())
        media->setActiveAudioTrack(value.toInt());
#if QT_VERSION >= QT_VERSION_CHECK(6, 10, 0)
    else if (cmd == "pitchCompensation" && value.isBool())
        media->setPitchCompensation(value.toBool());
#endif
    else if (cmd == "loop" && value.isNull())
        loopStart = loopEnd = -1;
    else if (cmd == "loop" && media->isSeekable()) {
        auto range = value.toObject();
        auto start = range["start"].toInteger(-1), end = range["end"].toInteger(-1);
        if (start < 0 || end > media->duration() || end - start < 250) return error("Invalid A-B range");
        loopStart = start;
        loopEnd = end;
        seek(start);
    } else if (cmd == "chapter" && media->isSeekable()) {
        auto chapters = info["chapters"].toArray();
        int i = value.toInt(-1);
        if (i < 0 || i >= chapters.size()) return error("Invalid chapter");
        seek(qRound64(chapters[i].toObject()["start_time"].toString().toDouble() * 1000));
    } else
        return error("Invalid command, value or playback state");
    emit changed();
    return {};
}

void Player::updateSleep() {
    sleepDeadline = 0;
    media->pause();
    emit changed();
}

void Player::routeAudio(QObject *peer) {
    if (peer != receiver) {
        buffered = false;
        fileKey = peer ? QUuid::createUuid().toString(QUuid::WithoutBraces) : QString();
    }
    // Resolve the current default before restoring speaker volume.
    if (!peer && receiver) setDevice({});
    receiver = peer;
    updateGain();
    emit routeChanged();
    emit changed();
}

bool Player::setBuffered(QObject *peer, const QJsonValue &track) {
    if (receiver != peer) return false;
    if (!track.isNull() && (index < 0 || track.toString() != id() || tail))
        return false;
    buffered = !track.isNull();
    return true;
}

void Player::updateGain() {
    const auto tags = tracks.value(index).tags;
    double gain = 0;
    if (normalization != "off") {
        auto field = normalization == "album" && tags.contains("replaygain_album_gain")
                         ? "replaygain_album_gain"
                         : "replaygain_track_gain";
        gain = tags[field].toString().section(' ', 0, 0).toDouble();
    }
    currentGain = mix * qBound(0., volume * std::pow(10., gain / 20.), 1.);
    tailGain = (1 - mix) * qBound(0., tailLevel * volume, 1.);
    output->setVolume(receiver ? 0 : currentGain);
    if (tailOutput) tailOutput->setVolume(receiver ? 0 : tailGain);
}

void Player::inspect() {
    for (auto p : {&probe, &image}) {
        p->disconnect(this);
        if (p->state() != QProcess::NotRunning) {
            p->kill();
            p->waitForFinished(1000);
        }
    }
    info = {{"title", tracks.value(index).title}};
    cover.clear();
    emit details();
    if (index < 0) return;
    connect(&probe, &QProcess::finished, this, [this] {
        auto raw = QJsonDocument::fromJson(probe.readAllStandardOutput()).object();
        auto format = raw["format"].toObject();
        format.remove("filename");
        info["format"] = format;
        QJsonArray audio;
        auto tags = format["tags"].toObject();
        int art = -1;
        for (auto item : raw["streams"].toArray()) {
            auto stream = item.toObject();
            if (stream["codec_type"] == "audio") {
                if (audio.isEmpty()) {
                    auto extra = stream["tags"].toObject();
                    for (auto key : extra.keys())
                        if (!tags.contains(key)) tags[key] = extra[key];
                }
                audio.append(stream);
            }
            if (art < 0 && stream["disposition"].toObject()["attached_pic"].toInt())
                art = stream["index"].toInt();
        }
        info["audio"] = audio;
        info["chapters"] = raw["chapters"];
        for (auto key : tags.keys())
            if (QStringList{"title", "artist", "album", "album_artist", "genre", "date", "track"}.contains(
                    key.toLower()))
                info[key.toLower()] = tags[key];
        emit details();
        extractArt(art);
    });
    connect(&probe, &QProcess::errorOccurred, this, [this] { qWarning() << probe.errorString(); });
    probe.start(config["ffprobe"].toString("ffprobe"), {"-v", "error", "-show_format", "-show_streams",
                                                        "-show_chapters", "-of", "json", tracks[index].path});
}

void Player::extractArt(int stream) {
    QString source = tracks[index].path;
    if (stream < 0) {
        auto dir = QFileInfo(source).dir();
        auto files = dir.entryList({"cover.jpg", "folder.jpg", "cover.png", "folder.png", "cover.jpeg"},
                                   QDir::Files | QDir::NoSymLinks);
        if (files.isEmpty()) return;
        source = dir.filePath(files.first());
        stream = 0;
    }
    connect(&image, &QProcess::finished, this, [this](int code) {
        if (code) return;
        auto bytes = image.readAllStandardOutput();
        if (!artwork.isValid()) return;
        auto nextPath = artwork.filePath(id() + ".jpg");
        QSaveFile file(nextPath);
        if (bytes.isEmpty() || !file.open(QFile::WriteOnly) || file.write(bytes) != bytes.size() ||
            !file.commit())
            return;
        if (!coverPath.isEmpty() && coverPath != nextPath) QFile::remove(coverPath);
        coverPath = nextPath;
        cover = bytes;
        emit details();
    });
    int size = qBound(128, config["coverSize"].toInt(800), 1600);
    image.start(config["ffmpeg"].toString("ffmpeg"),
                {"-nostdin", "-v", "error", "-i", source, "-map", QString("0:%1").arg(stream), "-frames:v",
                 "1", "-vf", QString("scale=%1:%1:force_original_aspect_ratio=decrease").arg(size), "-f",
                 "image2pipe", "-c:v", "mjpeg", "pipe:1"});
}
