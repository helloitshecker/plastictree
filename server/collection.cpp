#include "player.h"
#include <QDateTime>
#include <QJsonDocument>
#include <QRandomGenerator>
#include <QSaveFile>
#include <QSet>
#include <cmath>
#include <QUuid>
#include <stdexcept>

namespace {
QJsonObject failure(QString reason) {
    return {{"type", "error"}, {"message", reason}};
}
} // namespace

void Player::loadCollection() {
    QFile file(config["dataDir"].toString() + "/collection.json");
    if (!file.exists()) return;
    if (!file.open(QFile::ReadOnly)) throw std::runtime_error("Cannot read collection.json");
    auto doc = QJsonDocument::fromJson(file.readAll());
    if (!doc.isObject()) throw std::runtime_error("Invalid collection.json; refusing to overwrite it");
    collection = doc.object();
}

bool Player::saveCollection() {
    if (!collectionDirty) return true;
    QSaveFile file(config["dataDir"].toString() + "/collection.json");
    auto bytes = QJsonDocument(collection).toJson(QJsonDocument::Compact);
    if (!file.open(QFile::WriteOnly) || file.write(bytes) != bytes.size() || !file.commit()) {
        qWarning() << "Cannot save collection:" << file.errorString();
        return false;
    }
    collectionDirty = false;
    return true;
}

QJsonObject Player::trackSettings(QString trackId) const {
    return collection["profiles"].toObject().value(trackId).toObject();
}

void Player::resetListening() {
    recordPlayback();
    emit listeningReset();
    listened = 0;
    counted = false;
    loopStart = loopEnd = -1;
    if (playing())
        listenClock.start();
    else
        listenClock.invalidate();
}

void Player::recordPlayback() {
    if (!listenClock.isValid() || index < 0) return;
    auto elapsed = qMin<qint64>(listenClock.restart(), 5000);
    if (elapsed <= 0) return;
    listened += elapsed;
    emit listenedFor(elapsed);
    auto profiles = collection.take("profiles").toObject();
    auto profile = profiles.value(id()).toObject();
    profile["listenedMs"] = profile["listenedMs"].toInteger() + elapsed;
    auto threshold = media->duration() > 0 ? qMin<qint64>(30000, media->duration() / 2) : 30000;
    bool count = !counted && listened >= threshold;
    if (count) {
        counted = true;
        auto now = QDateTime::currentMSecsSinceEpoch();
        profile["plays"] = profile["plays"].toInteger() + 1;
        profile["lastPlayed"] = now;
        auto recent = collection.take("history").toArray();
        recent.prepend(QJsonObject{{"id", id()}, {"at", now}});
        while (recent.size() > 1000) recent.removeLast();
        collection["history"] = recent;
    }
    profiles[id()] = profile;
    collection["profiles"] = profiles;
    collectionDirty = true;
    if (count) emit message({{"type", "collectionChanged"}, {"section", "history"}, {"id", id()}});
}

namespace {
// Weighted reservoir sampling lets the next pick use new song features later
// without changing the transport, saved queue or client protocol.
double recommendationWeight(int plays, bool familiar) {
    if (familiar) return double(plays) * plays;
    return 1.0 / std::sqrt(1.0 + plays);
}
} // namespace

void Player::fillAutoQueue() {
    if (!autoQueue || tracks.size() < 2) {
        suggestions = {};
        return;
    }
    QSet<QString> excluded{id()};
    for (const auto &item : queue) excluded.insert(item.toString());
    // Keep the preview stable across manual edits and avoid recent skips.
    const int recent = qMin(20, int(tracks.size() / 3));
    for (const auto &key : queueHistory.last(qMin(qsizetype(recent), queueHistory.size())))
        excluded.insert(key);
    for (int i = suggestions.size() - 1; i >= 0; --i) {
        const auto key = suggestions[i].toString();
        if (excluded.contains(key) || !indices.contains(key)) suggestions.removeAt(i);
        else excluded.insert(key);
    }

    auto *rng = QRandomGenerator::global();
    const auto profiles = collection["profiles"].toObject();
    while (suggestions.size() < 5 && excluded.size() < tracks.size()) {
        const bool familiar = mixSlot == 1;
        const auto previous = suggestions.isEmpty() ? (queue.isEmpty() ? id() : queue.last().toString())
                                                     : suggestions.last().toString();
        const auto artist = tracks.at(indices.value(previous)).tags["artists"].toArray().first().toString();
        QString pick;
        double total = 0;
        int candidates = 0;
        for (const auto &track : tracks) {
            if (excluded.contains(track.id)) continue;
            const int plays = profiles[track.id].toObject()["plays"].toInt();
            double weight = recommendationWeight(plays, familiar);
            if (!artist.isEmpty() && track.hasArtist(artist)) weight *= .15;
            total += weight;
            ++candidates;
            // A library with no listening history starts with uniform picks.
            if (total ? rng->generateDouble() * total < weight : rng->bounded(candidates) == 0)
                pick = track.id;
        }
        if (pick.isEmpty()) break;
        suggestions.append(pick);
        excluded.insert(pick);
        mixSlot = (mixSlot + 1) % 3;
    }
}

QJsonObject Player::editQueue(QString cmd, QJsonValue value) {
    auto valid = [this](int i) { return i >= 0 && i < queue.size(); };
    if (cmd == "clear") {
        queue = {};
        queueHistory.clear();
    } else if (cmd == "remove" || cmd == "jump") {
        int i = value.toInt(-1);
        if (!valid(i)) return failure("Invalid queue index");
        if (cmd == "remove")
            queue.removeAt(i);
        else {
            int target = indices.value(queue[i].toString());
            for (; i >= 0; --i) queue.removeFirst();
            select(target);
        }
    } else if (cmd == "queueMove") {
        int from = value.toObject()["from"].toInt(-1), to = value.toObject()["to"].toInt(-1);
        if (!valid(from) || !valid(to)) return failure("Invalid queue index");
        const auto expected = value.toObject()["expected"];
        if (expected.isArray() && expected.toArray() != queue) return failure("Queue changed. Try again.");
        auto item = queue.takeAt(from);
        queue.insert(to, item);
    } else if (cmd == "queueShuffle") {
        for (int n = queue.size(); n > 1; --n) {
            int i = QRandomGenerator::global()->bounded(n);
            auto item = queue.at(i);
            queue[i] = queue.at(n - 1);
            queue[n - 1] = item;
        }
    } else {
        auto ids = value.isArray() ? value.toArray() : QJsonArray{value};
        bool replace = cmd == "queueReplace" || cmd == "playList";
        if (ids.isEmpty() && cmd != "queueReplace") return failure("No tracks supplied");
        if (ids.size() + (replace ? 0 : queue.size()) > 2000) return failure("Queue full");
        for (auto item : ids)
            if (!indices.contains(item.toString())) return failure("Unknown track");
        if (replace) {
            queue = {};
            queueHistory.clear();
        }
        if (cmd == "playNext") {
            for (int i = ids.size() - 1; i >= 0; --i) queue.prepend(ids.at(i));
        } else {
            for (auto item : ids) queue.append(item);
        }
        if (cmd == "playList") {
            stopAfterQueue = !autoQueue;
            select(indices.value(queue.takeAt(0).toString()));
        }
    }
    if (autoQueue) fillAutoQueue();
    emit queueChanged();
    return {};
}

QJsonObject Player::collectionCommand(QString cmd, QJsonValue value) {
    auto args = value.toObject();
    auto key = value.isString() ? value.toString() : args["id"].toString();
    auto lists = collection.value("playlists").toObject();
    if (cmd == "playlists") {
        QJsonArray items;
        for (auto entry : lists) {
            auto list = entry.toObject();
            list["count"] = list.take("ids").toArray().size();
            items.append(list);
        }
        return {{"type", "playlists"}, {"items", items}};
    }
    if (cmd == "playlist" || cmd == "playPlaylist") {
        if (!lists.contains(key)) return failure("Unknown playlist");
        auto list = lists.value(key).toObject();
        QJsonArray available;
        if (list.contains("query")) {
            auto query = list["query"].toObject();
            if (!query.contains("limit")) query["limit"] = 2000;
            for (auto row : browse(query)["items"].toArray()) available.append(row.toObject()["id"]);
            list["ids"] = available;
        } else {
            for (auto item : list["ids"].toArray())
                if (indices.contains(item.toString())) available.append(item);
        }
        if (cmd == "playPlaylist") return editQueue("playList", available);
        list["type"] = "playlist";
        return list;
    }
    if (cmd == "history") return {{"type", "history"}, {"items", collection.value("history").toArray()}};
    if (cmd == "stats") {
        qint64 plays = 0, time = 0;
        int favorites = 0;
        for (auto item : collection.value("profiles").toObject()) {
            auto p = item.toObject();
            plays += p["plays"].toInteger();
            time += p["listenedMs"].toInteger();
            favorites += p["favorite"].toBool();
        }
        return {{"type", "stats"},           {"plays", plays},
                {"listenedMs", time},        {"favorites", favorites},
                {"playlists", lists.size()}, {"tracks", tracks.size()}};
    }
    auto before = collection;
    QString section = "playlists";
    QJsonObject result;
    if (cmd == "savePlaylist") {
        auto name = args["name"].toString().trimmed();
        if (name.isEmpty() || name.size() > 128) return failure("Invalid playlist name");
        if (!key.isEmpty() && !lists.contains(key)) return failure("Unknown playlist");
        if (key.isEmpty()) key = QUuid::createUuid().toString(QUuid::WithoutBraces);
        QJsonObject list{{"id", key}, {"name", name}};
        if (args["query"].isObject())
            list["query"] = args["query"];
        else {
            if (!args["ids"].isArray()) return failure("Expected ids or query");
            auto ids = args["ids"].toArray();
            if (ids.size() > 2000) return failure("Playlist too long");
            for (auto item : ids)
                if (!indices.contains(item.toString())) return failure("Unknown track");
            list["ids"] = ids;
        }
        lists[key] = list;
        collection["playlists"] = lists;
        result = {{"type", "playlistSaved"}, {"id", key}};
    } else if (cmd == "deletePlaylist") {
        if (!lists.contains(key)) return failure("Unknown playlist");
        lists.remove(key);
        collection["playlists"] = lists;
    } else if (cmd == "clearHistory") {
        section = "history";
        collection.remove("history");
    } else {
        section = "profile";
        if (key.isEmpty()) key = id();
        if (!indices.contains(key)) return failure("Unknown track");
        auto profile = trackSettings(key);
        if (cmd == "profile") {
            profile["type"] = "profile";
            profile["id"] = key;
            return profile;
        }
        auto setting = args.value("value");
        if (cmd == "bookmarks" && setting.isArray()) {
            auto points = setting.toArray();
            if (points.size() > 128) return failure("Too many bookmarks");
            for (auto point : points) {
                auto mark = point.toObject();
                if (mark["position"].toInteger(-1) < 0 || !mark["name"].isString() ||
                    mark["name"].toString().size() > 128)
                    return failure("Invalid bookmark");
            }
        } else if (!(cmd == "favorite" && setting.isBool()) &&
                   !(cmd == "rating" && setting.toInt(-1) >= 0 && setting.toInt() <= 5))
            return failure("Invalid profile value");
        profile[cmd] = setting;
        auto profiles = collection.value("profiles").toObject();
        profiles[key] = profile;
        collection["profiles"] = profiles;
    }
    collectionDirty = true;
    if (!saveCollection()) {
        collection = before;
        return failure("Could not save collection");
    }
    emit message({{"type", "collectionChanged"}, {"section", section}, {"id", key}});
    return result;
}
