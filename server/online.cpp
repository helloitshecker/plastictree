#include "online.h"
#include "player.h"
#include <QCryptographicHash>
#include <QDir>
#include <QSaveFile>
#include <QJsonDocument>
#include <QNetworkReply>
#include <QRegularExpression>
#include <QUrlQuery>
#include <QUuid>

namespace {
QString wikiPhoto(QUrl photo) {
    if (photo.scheme().isEmpty()) photo.setScheme("https");
    if (photo.scheme() != "https" || !photo.userInfo().isEmpty() || photo.port(443) != 443 ||
        (photo.host() != "upload.wikimedia.org" && photo.host() != "thumb.wikimedia.org")) return {};
    photo.setQuery(QString());
    return photo.toString();
}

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

// Cache the small list photo independently of the full artist page. Only
// server-resolved provider URLs reach get(), never a URL supplied by a peer.
void OnlineMedia::portrait(const QString &name, Reply reply) {
    const auto key = QCryptographicHash::hash(name.toUtf8(), QCryptographicHash::Sha256).toHex();
    const auto path = portraits + "/" + QString::fromLatin1(key);
    auto send = [reply](const QByteArray &bytes) {
        const auto mime = bytes.startsWith("RIFF") ? "webp" : bytes.startsWith("\x89PNG") ? "png" : "jpeg";
        const auto image = bytes.isEmpty() ? QString() :
            QStringLiteral("data:image/%1;base64,%2").arg(mime, QString::fromLatin1(bytes.toBase64()));
        reply({{"type", "online"}, {"image", image}});
    };
    QFile file(path);
    if (file.open(QIODevice::ReadOnly)) return send(file.read(1024 * 1024));
    artist(name, [this, path, send](QJsonObject info) {
        auto url = info["portrait"].toString();
        if (url.isEmpty()) url = info["photo"].toString();
        if (url.isEmpty()) return send({});
        get(QUrl(url), [this, path, send](QByteArray bytes) {
            if (!bytes.startsWith("\xff\xd8\xff") && !bytes.startsWith("\x89PNG\r\n\x1a\n") &&
                !(bytes.startsWith("RIFF") && bytes.mid(8, 4) == "WEBP")) return send({});
            if (QDir().mkpath(portraits)) {
                QSaveFile stored(path);
                if (stored.open(QIODevice::WriteOnly) && stored.write(bytes) == bytes.size()) stored.commit();
            }
            send(bytes);
        });
    }, true);
}

void OnlineMedia::artist(const QString &name, Reply reply, bool portraitOnly) {
    const auto encoded = QUrl::toPercentEncoding(name);
    const auto profile = "https://www.last.fm/music/" + QString::fromLatin1(encoded);
    get(QUrl(profile), [this, name, profile, reply, portraitOnly](QByteArray bytes) {
        QJsonObject result{{"type", "online"}, {"profile", profile}};
        const auto html = QString::fromUtf8(bytes);
        static const QRegularExpression image(R"(https://lastfm\.freetls\.fastly\.net/i/u/[^/"' ]+/([a-fA-F0-9]{32})\.(jpg|png|webp))");
        static const QRegularExpression portrait(R"(property=["']og:image["'][^>]*>)");
        static const QRegularExpression banner(R"(class=["'][^"']*header-new-background[^"']*["'][^>]*>)");
        auto photo = [&](const QRegularExpression &field) {
            const auto match = image.match(field.match(html).captured());
            if (!match.hasMatch() || match.captured(1) == "2a96cbd8b46e442fc41c2b86b821562f") return QString();
            return "https://lastfm.freetls.fastly.net/i/u/770x0/" + match.captured(1) + "." + match.captured(2);
        };
        result["portrait"] = photo(portrait);
        if (portraitOnly && !result["portrait"].toString().isEmpty()) return reply(result);
        const auto background = photo(banner);
        if (background != result["portrait"].toString()) result["banner"] = background;
        static const QRegularExpression wiki(R"(<div[^>]*class=["'][^"']*wiki-content[^"']*["'][^>]*>(.*?)</div>)",
                                             QRegularExpression::DotMatchesEverythingOption);
        static const QRegularExpression tags("<[^>]*>");
        auto bio = wiki.match(html).captured(1).remove(tags).simplified();
        if (bio.endsWith("Read more")) bio.chop(9);
        if (bio.size() > 40) result["bio"] = bio.left(6000);
        if (!result["bio"].toString().isEmpty() && !result["banner"].toString().isEmpty() &&
            !result["portrait"].toString().isEmpty())
            return reply(result);
        wikipedia(name, result, reply, portraitOnly);
    });
}

void OnlineMedia::wikipedia(const QString &name, QJsonObject result, Reply reply, bool portraitOnly, bool band) {
    const auto title = name + (band ? " (band)" : "");
    const auto path = QUrl::toPercentEncoding(QString(title).replace(' ', '_'));
    const auto url = QUrl::fromEncoded("https://en.wikipedia.org/api/rest_v1/page/summary/" + path);
    get(url, [this, name, result, reply, portraitOnly, band, path](QByteArray bytes) mutable {
        const auto data = QJsonDocument::fromJson(bytes).object();
        static const QRegularExpression music(
            R"(\b(band|musician|singer|songwriter|composer|rapper|vocalist|guitarist|pianist|DJ|duo|orchestra|music(al)? (group|artist|project|producer)|record producer|hip hop group)\b)",
            QRegularExpression::CaseInsensitiveOption);
        const auto text = data["extract"].toString();
        if (data["type"] != "standard" || !music.match(data["description"].toString() + " " + text.left(180)).hasMatch()) {
            if (!band && !bytes.isEmpty()) return wikipedia(name, result, reply, portraitOnly, true);
            return reply(result);
        }
        if (portraitOnly) {
            result["photo"] = wikiPhoto(QUrl(data["thumbnail"].toObject()["source"].toString()));
            return reply(result);
        }
        result["wiki"] = "https://en.wikipedia.org/wiki/" + QString::fromLatin1(path);
        result["summary"] = text.left(6000);
        const auto original = wikiPhoto(QUrl(data["originalimage"].toObject()["source"].toString()));
        result["photo"] = original;
        if (!result["banner"].toString().isEmpty())
            return reply(result);

        // Only use gallery photos whose captions identify the artist performing.
        // Articles often include unrelated venues, logos and album covers.
        const auto gallery = QUrl::fromEncoded("https://en.wikipedia.org/api/rest_v1/page/media-list/" + path);
        get(gallery, [result, reply, name, data](QByteArray bytes) mutable {
            const auto items = QJsonDocument::fromJson(bytes).object()["items"].toArray();
            const auto thumb = wikiPhoto(QUrl(data["thumbnail"].toObject()["source"].toString()));
            const auto surname = name.section(' ', -1);
            for (const auto &entry : items) {
                const auto item = entry.toObject();
                const auto caption = item["caption"].toObject()["text"].toString();
                if (item["type"] != "image" || item["leadImage"].toBool()) continue;
                const auto title = item["title"].toString().replace('_', ' ');
                // Captions often use just a surname. Require the full artist
                // name in the file title before accepting that shorter form.
                if (!caption.startsWith(name + " performing ", Qt::CaseInsensitive) &&
                    !(title.contains(name, Qt::CaseInsensitive) &&
                      caption.startsWith(surname + " performing ", Qt::CaseInsensitive))) continue;
                const auto sources = item["srcset"].toArray();
                if (sources.isEmpty()) continue;
                auto url = wikiPhoto(QUrl(sources.last().toObject()["src"].toString()));
                if (url.isEmpty()) continue;
                static const QRegularExpression width(R"(/\d+px-)");
                if (url.contains("/thumb/")) url.replace(width, "/1920px-");
                result["concert"] = url;
                if (!title.contains("cropped", Qt::CaseInsensitive)) break;
            }
            if (!thumb.isEmpty() && !result["concert"].toString().isEmpty() &&
                result["portrait"].toString().isEmpty()) result["photo"] = thumb;
            reply(result);
        });
    });
}

void OnlineMedia::lookup(const Player &player, const QJsonObject &options, Reply reply) {
    const auto id = player.id();
    const auto kind = options["kind"].toString();
    if (kind == "artist" || kind == "portrait") {
        const auto name = options["name"].toString();
        if (!name.trimmed().isEmpty() && name.size() <= 240 && name != "." && name != "..") {
            for (const auto &track : player.tracks)
                if (track.hasArtist(name))
                    return kind == "portrait" ? portrait(name, reply) : artist(name, reply);
        }
        return reply({{"type", "error"}, {"message", "Unknown artist"}});
    }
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
