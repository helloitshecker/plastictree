#include "online.h"
#include "player.h"
#include <QJsonDocument>
#include <QNetworkReply>
#include <QRegularExpression>
#include <QUrlQuery>
#include <QUuid>

namespace {
QUrl appleUrl(const QUrl &url, const QString &suffix) {
    if (url.scheme() == "https" && url.host() == "mvod.itunes.apple.com" && url.port(443) == 443 &&
        url.userInfo().isEmpty() && url.path().startsWith("/itunes-assets/") && url.path().endsWith(suffix))
        return url;
    return {};
}

// Prefer a phone-sized AVC stream instead of the frequently HEVC-only 4K download.
QUrl rendition(const QUrl &master, const QByteArray &manifest) {
    static const QRegularExpression resolution("RESOLUTION=(\\d+)x(\\d+)");
    const auto lines = manifest.split('\n');
    QUrl best;
    int distance = 768;
    for (int i = 0; i + 1 < lines.size(); ++i) {
        if (!lines[i].startsWith("#EXT-X-STREAM-INF:") || !lines[i].contains("avc1.")) continue;
        const auto match = resolution.match(QString::fromUtf8(lines[i]));
        int width = match.captured(1).toInt();
        if (width != match.captured(2).toInt() || qAbs(width - 768) >= distance) continue;
        auto url = appleUrl(master.resolved(QUrl::fromEncoded(lines[i + 1].trimmed())), ".m3u8");
        if (url.isEmpty()) continue;
        best = url;
        distance = qAbs(width - 768);
    }
    return best;
}
} // namespace

void OnlineMedia::get(QUrl url, Bytes reply, bool video) {
    if (url.isEmpty()) return reply({});
    if (auto hit = cache.object(url)) return reply(*hit);
    if (pending.contains(url)) {
        if (pending[url].size() >= 64) return reply({});
        pending[url].append(std::move(reply));
        return;
    }
    if (pending.size() >= 6) return reply({});
    pending[url].append(std::move(reply));
    QNetworkRequest request(url);
    request.setRawHeader("User-Agent", "PlasticTree/1.0");
    request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
    request.setAttribute(QNetworkRequest::CookieLoadControlAttribute, QNetworkRequest::Manual);
    const int limit = video ? 16 * 1024 * 1024 : 1024 * 1024;
    auto job = network.get(request);
    job->setReadBufferSize(limit + 1);
    QTimer::singleShot(video ? 20000 : 6500, job, &QNetworkReply::abort);
    QObject::connect(job, &QNetworkReply::readyRead, job, [job, limit] {
        if (job->bytesAvailable() > limit) job->abort();
    });
    QObject::connect(job, &QNetworkReply::finished, &network, [this, job, url, limit] {
        job->deleteLater();
        QByteArray data;
        if (!job->error() && job->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt() == 200 &&
            job->bytesAvailable() <= limit) {
            data = job->readAll();
            if (!data.isEmpty()) cache.insert(url, new QByteArray(data), 1 + data.size() / 1024);
        }
        const auto callbacks = pending.take(url);
        for (const auto &callback : callbacks) callback(data);
    });
}

void OnlineMedia::lookup(const Player &player, const QJsonObject &options, Reply reply) {
    const auto id = player.id();
    const auto kind = options["kind"].toString();
    if (id.isEmpty() || id != options["id"].toString())
        return reply({{"type", "error"}, {"message", "Track changed"}});
    QUrl url;
    if (kind == "lyrics") url = QUrl("https://api.betterlyrics.org/getLyrics");
    else if (kind == "qq") url = QUrl("https://api.betterlyrics.org/qq/getLyrics");
    else if (kind == "unison") url = QUrl("https://unison.betterlyrics.org/lyrics/search");
    else if (kind == "artwork") url = QUrl("https://artwork.boidu.dev/");
    else return reply({{"type", "error"}, {"message", "Unknown lookup"}});

    const auto &track = player.tracks.at(player.index);
    const auto &info = player.info;
    auto artist = info["artist"].toString(track.tags["artist"].toString());
    if (artist.isEmpty()) artist = info["album_artist"].toString(track.tags["albumartist"].toString());
    const auto album = info["album"].toString(track.tags["album"].toString());
    auto duration = player.media->duration();
    if (duration <= 0) duration = track.tags["duration"].toInteger();
    QUrlQuery query;
    // Encode literal '+' as well as delimiters: providers parse form queries.
    auto add = [&](QString key, QString value) {
        if (!value.isEmpty()) query.addQueryItem(key, QString::fromLatin1(QUrl::toPercentEncoding(value)));
    };
    const bool unison = kind == "unison";
    if (unison && artist.isEmpty()) return reply({{"type", "online"}, {"data", QJsonArray{}}});
    add(unison ? "song" : "s", track.tags["title"].toString(info["title"].toString(track.title)));
    add(unison ? "artist" : "a", artist);
    add(unison ? "album" : "al", album);
    if (duration > 0) add(unison ? "duration" : "d", QString::number(qRound64(duration / 1000.)));
    url.setQuery(query);
    get(url, [this, id, kind, reply](QByteArray bytes) {
        const auto json = QJsonDocument::fromJson(bytes).object();
        if (json.isEmpty()) return reply({{"type", "error"}, {"message", "Provider unavailable"}});
        if (kind == "artwork") return artwork(id, json, reply);
        if (kind == "unison") {
            QJsonArray matches;
            if (json["success"].toBool()) {
                for (const auto &entry : json["data"].toArray()) {
                    const auto item = entry.toObject();
                    if (item["hidden"].toBool() || item["format"] == "plain") continue;
                    matches.append(QJsonObject{{"format", item["format"]}, {"lyrics", item["lyrics"]}});
                }
            }
            return reply({{"type", "online"}, {"id", id}, {"data", matches}});
        }
        const QString key = kind == "qq" ? "lyrics" : "ttml";
        reply({{"type", "online"}, {"id", id}, {key, json[key].toString()}});
    });
}

void OnlineMedia::artwork(const QString &id, const QJsonObject &data, Reply reply) {
    const auto master = appleUrl(QUrl(data["animated"].toString()), ".m3u8");
    const auto fallback = appleUrl(QUrl(data["videoUrl"].toString()), ".mp4");
    get(master, [this, id, master, fallback, reply](QByteArray manifest) {
        const auto variant = rendition(master, manifest);
        get(variant, [this, id, variant, fallback, reply](QByteArray playlist) {
            QUrl mp4;
            for (auto line : playlist.split('\n')) {
                line = line.trimmed();
                if (line.isEmpty() || line.startsWith('#')) continue;
                const auto part = appleUrl(variant.resolved(QUrl::fromEncoded(line)), ".mp4");
                if (part.isEmpty() || (!mp4.isEmpty() && part != mp4)) {
                    mp4.clear();
                    break;
                }
                mp4 = part;
            }
            if (mp4.isEmpty()) mp4 = fallback;
            if (mp4.isEmpty()) return reply({{"type", "online"}, {"id", id}});
            if (coverId != id || coverUrl != mp4) {
                coverId = id;
                coverUrl = mp4;
                coverKey = QUuid::createUuid().toString(QUuid::WithoutBraces);
            }
            reply({{"type", "online"}, {"id", id}, {"videoUrl", mp4.toString()}, {"key", coverKey}});
        });
    });
}

void OnlineMedia::video(const QString &id, const QString &key, Bytes reply) {
    if (key.isEmpty() || key != coverKey || id != coverId) return reply({});
    get(coverUrl, std::move(reply), true);
}
