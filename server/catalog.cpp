#include "player.h"
#include <QCryptographicHash>
#include <QDateTime>
#include <QDirIterator>
#include <QJsonDocument>
#include <QSaveFile>
#include <QStandardPaths>
#include <QtConcurrentRun>
#include <taglib/fileref.h>
#include <taglib/tpropertymap.h>

namespace {
QJsonObject readTags(const QString &path) {
#ifdef Q_OS_WIN
    TagLib::FileRef file(path.toStdWString().c_str());
#else
    TagLib::FileRef file(QFile::encodeName(path).constData());
#endif
    if (file.isNull()) return {};
    const auto props = file.properties();
    QJsonObject tags;
    for (auto key : {"TITLE", "ARTIST", "ALBUM", "ALBUMARTIST", "GENRE", "DATE", "DISCNUMBER", "TRACKNUMBER",
                     "COMPOSER", "BPM", "REPLAYGAIN_TRACK_GAIN", "REPLAYGAIN_ALBUM_GAIN"}) {
        const auto values = props.value(key);
        if (!values.isEmpty())
            tags[QString(key).toLower()] = QString::fromStdString(values.front().to8Bit(true)).left(512);
    }
    if (auto audio = file.audioProperties()) {
        tags["duration"] = audio->lengthInMilliseconds();
        tags["bitrate"] = audio->bitrate();
        tags["sampleRate"] = audio->sampleRate();
        tags["channels"] = audio->channels();
    }
    return tags;
}
} // namespace

void Player::scan() {
    if (scanner.isRunning()) return;
    emit message({{"type", "scan"}, {"count", tracks.size()}, {"running", true}});
    const auto roots =
        config.value("music").toArray({QStandardPaths::writableLocation(QStandardPaths::MusicLocation)});
    const auto extensions = config.value("extensions")
                                .toArray({"mp3", "flac", "wav", "ogg", "opus", "m4a", "aac", "wma", "aiff",
                                          "alac", "ape", "wv", "mka", "webm", "m4b"});
    const auto cachePath = config["dataDir"].toString() + "/catalog.json";
    scanner.setFuture(QtConcurrent::run([roots, extensions, cachePath] {
        QFile file(cachePath);
        QJsonObject cache, updated;
        if (file.open(QFile::ReadOnly)) {
            cache = QJsonDocument::fromJson(file.readAll()).object();
            file.close();
        }
        QList<Track> list;
        for (auto root : roots) {
            if (root.toString().isEmpty()) continue;
            QDirIterator it(root.toString(), QDir::Files | QDir::Readable | QDir::NoSymLinks,
                            QDirIterator::Subdirectories);
            while (it.hasNext()) {
                auto entry = it.nextFileInfo();
                if (!extensions.contains(entry.suffix().toLower())) continue;
                auto path = entry.absoluteFilePath();
                auto id = QString::fromLatin1(
                    QCryptographicHash::hash(path.toUtf8(), QCryptographicHash::Sha256).toHex());
                if (updated.contains(id)) continue;
                const auto modified = entry.lastModified().toMSecsSinceEpoch();
                auto cached = cache.value(id).toObject();
                if (cached["modified"].toInteger() != modified || cached["size"].toInteger() != entry.size())
                    cached = {{"modified", modified}, {"size", entry.size()}, {"tags", readTags(path)}};
                updated[id] = cached;
                list.append(
                    {id, path, entry.completeBaseName(), cached["tags"].toObject(), modified, entry.size()});
            }
        }
        if (updated != cache) {
            QSaveFile output(cachePath);
            if (output.open(QFile::WriteOnly)) {
                output.write(QJsonDocument(updated).toJson(QJsonDocument::Compact));
                output.commit();
            }
        }
        std::sort(list.begin(), list.end(), [](const auto &a, const auto &b) { return a.path < b.path; });
        return list;
    }));
}

QJsonObject Player::describe(const Track &track) const {
    auto row = track.tags;
    QFileInfo file(track.path);
    row["id"] = track.id;
    if (!row.contains("title")) row["title"] = track.title;
    row["folder"] = file.dir().dirName();
    row["filename"] = file.fileName();
    row["extension"] = file.suffix().toLower();
    row["modified"] = track.modified;
    row["size"] = track.size;
    const auto preferences = trackSettings(track.id);
    for (auto key : {"favorite", "rating", "plays", "lastPlayed", "listenedMs"}) row[key] = preferences[key];
    return row;
}

QJsonObject Player::browse(const QJsonObject &options, bool group) const {
    const auto query = options["text"].toString().simplified().split(' ', Qt::SkipEmptyParts);
    const QStringList keys{"artist", "album",  "genre",     "albumartist",
                           "date",   "folder", "extension", "composer"};
    auto sort = options["sort"].toString();
    bool descending = options["desc"].toBool();
    QList<QJsonObject> rows;
    QMap<QString, QJsonObject> groups;
    auto field = options["by"].toString("artist");
    if (group && !keys.contains(field)) return {{"type", "error"}, {"message", "Invalid group field"}};
    qint64 duration = 0;
    for (const auto &track : tracks) {
        const auto row = describe(track);
        bool match = true;
        for (const auto &key : keys)
            if (options.contains(key) &&
                row[key].toString().compare(options[key].toString(), Qt::CaseInsensitive))
                match = false;
        if (!match ||
            (options.contains("favorite") && options["favorite"].toBool() != row["favorite"].toBool()) ||
            row["rating"].toInt() < options["minRating"].toInt() ||
            (options["unplayed"].toBool() && row["plays"].toInt() > 0) ||
            row["duration"].toInteger() < options["minDuration"].toInteger() ||
            row["duration"].toInteger() > options["maxDuration"].toInteger(LLONG_MAX))
            continue;
        if (!query.isEmpty()) {
            QString haystack = row["title"].toString() + " " + row["filename"].toString();
            for (const auto &key : keys) haystack += " " + row[key].toString();
            for (const auto &term : query)
                if (!haystack.contains(term, Qt::CaseInsensitive)) match = false;
            if (!match) continue;
        }
        duration += row["duration"].toInteger();
        if (group) {
            auto name = row[field].toString();
            auto &item = groups[name];
            item["name"] = name;
            if (!item.contains("id")) item["id"] = track.id;
            item["count"] = item["count"].toInt() + 1;
            item["duration"] = item["duration"].toInteger() + row["duration"].toInteger();
        } else
            rows.append(row);
    }
    if (group) rows = groups.values();
    if (!sort.isEmpty()) {
        std::stable_sort(rows.begin(), rows.end(), [&](const QJsonObject &a, const QJsonObject &b) {
            const auto x = a[sort], y = b[sort];
            if (x.isDouble() || y.isDouble()) {
                // Keep missing numeric fields equivalent to zero.
                return descending ? x.toDouble() > y.toDouble() : x.toDouble() < y.toDouble();
            }
            if (sort == "tracknumber" || sort == "discnumber") {
                int l = x.toString().section('/', 0, 0).toInt(), r = y.toString().section('/', 0, 0).toInt();
                return descending ? l > r : l < r;
            }
            int cmp = x.toString().compare(y.toString(), Qt::CaseInsensitive);
            return descending ? cmp > 0 : cmp < 0;
        });
    } else if (descending)
        std::reverse(rows.begin(), rows.end());
    const int start = qBound(0, options["offset"].toInt(), int(rows.size()));
    const int limit = qBound(1, options["limit"].toInt(100), 2000);
    QJsonArray items;
    for (int i = start; i < rows.size() && i < start + limit; ++i) items.append(rows[i]);
    return {{"type", group ? "groups" : "search"},
            {"items", items},
            {"total", rows.size()},
            {"offset", start},
            {"duration", duration}};
}
