#include <utility>
#include <boost/asio.hpp>
#include <boost/beast.hpp>
#include "player.h"
#include "online.h"
#include "integrations.h"
#include <QCoreApplication>
#include <QDateTime>
#include <QDir>
#include <QJsonDocument>
#include <QMimeDatabase>
#include <QUrl>
#ifdef PT_DEBUG
#include "debug.h"
#endif
#include <deque>

namespace net = boost::asio;
namespace beast = boost::beast;
namespace http = beast::http;
namespace ws = beast::websocket;
using tcp = net::ip::tcp;
using namespace std::chrono_literals;

namespace {
struct Hub {
    Player &player;
    QString token;
    QString root;
    int count = 0;
    int limit;
    std::string proxyHost;
    Integrations &integrations;
    OnlineMedia online;
#ifdef PT_DEBUG
    LiveReload reload;
#endif
};

class Peer : public QObject, public std::enable_shared_from_this<Peer> {
    Hub &hub;
    ws::stream<beast::tcp_stream> socket;
    beast::flat_buffer buffer;
    http::request_parser<http::empty_body> request;
    http::response<http::string_body> response;
    QFile audioFile;
    QByteArray block;
    QString downloadId, downloadKey;
    qint64 remaining = 0;
    struct Frame {
        QByteArray data;
        bool binary;
    };
    std::deque<Frame> outgoing;
    qsizetype queued = 0;
    bool ready = false;
    QMetaObject::Connection meters;
    QTimer login;

  public:
    Peer(Hub &hub, tcp::socket stream) : hub(hub), socket(std::move(stream)) { ++hub.count; }
    ~Peer() {
        hub.player.disconnect(this);
        if (hub.player.browser() == this) {
            // A lost connection must never start playing on unattended speakers.
            if (hub.player.playing()) hub.player.media->pause();
            hub.player.routeAudio(nullptr);
        }
        --hub.count;
    }
    void start() {
        request.body_limit(0);
        socket.next_layer().expires_after(10s);
        http::async_read(socket.next_layer(), buffer, request, [self = shared_from_this()](auto ec, auto) {
            if (!ec) self->route();
        });
    }

  private:
    void route() {
        auto &req = request.get();
        if (req.method() != http::verb::get) return respond(405);
        if (req.target() == "/ws" && ws::is_upgrade(req)) {
            auto host = std::string(req[http::field::host]);
            auto origin = std::string(req[http::field::origin]);
            const auto name = host == "[::1]" ? host : host.substr(0, host.rfind(':'));
            const bool local = name == "localhost" || name == "127.0.0.1" || name == "[::1]";
            // A loopback HTTPS proxy may preserve Host or rewrite it to the upstream.
            // Never infer the trusted origin from client-supplied forwarding headers.
            const bool proxied = !hub.proxyHost.empty() && origin == "https://" + hub.proxyHost &&
                                 (host == hub.proxyHost || host == hub.proxyHost + ":443" || local);
            if (!proxied) {
                if (!origin.empty() && origin != "http://" + host && origin != "https://" + host)
                    return respond(403);
                if (hub.token.isEmpty() && !local) return respond(403);
            }
            socket.next_layer().expires_never();
            socket.set_option(ws::stream_base::timeout{10s, 60s, true});
            socket.read_message_max(256 * 1024);
            socket.async_accept(req, [self = shared_from_this()](auto ec) {
                if (ec) return;
                if (self->hub.token.isEmpty())
                    self->welcome();
                else {
                    self->send({{"type", "auth"}});
                    connect(&self->login, &QTimer::timeout, self.get(), &Peer::drop);
                    self->login.start(30000);
                }
                self->read();
            });
            return;
        }
        auto path = QUrl::fromPercentEncoding(
            QByteArray::fromStdString(std::string(req.target())).split('?').first());
        if (path.startsWith("/audio/")) return download(path.mid(7).split('/'));
        if (path.startsWith("/motion/")) {
            const auto id = path.mid(8);
            const auto auth = req[http::field::authorization];
            if (!auth.starts_with("Bearer ") || id != hub.player.id()) return respond(403);
            auto key = QString::fromLatin1(auth.data() + 7, auth.size() - 7);
            socket.next_layer().socket().async_wait(tcp::socket::wait_read,
                [self = shared_from_this()](auto) { self->drop(); });
            hub.online.video(id, key, [weak = weak_from_this(), id](QByteArray bytes) {
                auto self = weak.lock();
                if (!self || !self->socket.next_layer().socket().is_open()) return;
                if (bytes.isEmpty() || self->hub.player.id() != id) return self->respond(404);
                self->response.set(http::field::content_type, "video/mp4");
                self->response.set(http::field::cache_control, "private, no-store");
                self->response.set("X-Content-Type-Options", "nosniff");
                self->response.body() = bytes.toStdString();
                self->socket.next_layer().expires_after(20s);
                self->respond(200);
            });
            return;
        }
        if (path == "/") path = "/index.html";
        response.set("X-Content-Type-Options", "nosniff");
        response.set(http::field::cache_control, "no-cache");
#ifdef PT_DEBUG
        if (!hub.reload.version().isEmpty()) {
            response.set(http::field::cache_control, "no-store");
            if (path == "/__pt_revision" || path == "/__pt_reload.js") {
                bool js = path.endsWith(".js");
                response.set(http::field::content_type, js ? "text/javascript" : "text/plain");
                response.body() = (js ? hub.reload.script() : hub.reload.version()).toStdString();
                return respond(200);
            }
        }
#endif
        if (!path.startsWith('/') || path.contains("/.") || path.contains('\\') || path.contains(':') ||
            path.contains(QChar::Null))
            return respond(404);
        auto file = QFileInfo(hub.root + path);
        static const QSet<QString> types{"html",  "js",   "mjs", "css",         "json", "svg", "png",
                                         "ico",   "webp", "jpg", "jpeg",        "avif", "gif", "woff",
                                         "woff2", "ttf",  "otf", "webmanifest", "wasm"};
        auto ext = file.suffix().toLower();
        if (hub.root.isEmpty() || !types.contains(ext) || !file.isFile() ||
            !file.canonicalFilePath().startsWith(hub.root + "/") || file.size() > 32 * 1024 * 1024)
            return respond(404);
        QFile asset(file.filePath());
        if (!asset.open(QFile::ReadOnly)) return respond(404);
        auto mime = QMimeDatabase().mimeTypeForFile(file, QMimeDatabase::MatchExtension).name();
        if (ext == "js" || ext == "mjs") mime = "text/javascript";
        if (ext == "webmanifest") mime = "application/manifest+json";
        response.set(http::field::content_type, mime.toStdString());
        std::string policy = "default-src 'self'; img-src 'self' data: blob:; frame-ancestors 'none'; "
                             "media-src 'self' blob: https://mvod.itunes.apple.com; "
                             "connect-src 'self' https://api.betterlyrics.org https://artwork.boidu.dev "
                             "https://unison.betterlyrics.org https://mvod.itunes.apple.com";
        if (!hub.proxyHost.empty()) policy += " wss://" + hub.proxyHost;
        response.set("Content-Security-Policy", policy);
        response.body() = asset.readAll().toStdString();
#ifdef PT_DEBUG
        if (ext == "html" && !hub.reload.version().isEmpty())
            response.body() += R"(<script type="module" src="/__pt_reload.js"></script>)";
#endif
        respond(200);
    }
    void download(const QStringList &parts) {
        auto &player = hub.player;
        const auto &id = parts.first();
        downloadKey = player.downloadKey();
        if (downloadKey.isEmpty() ||
            request.get()[http::field::authorization] != "Bearer " + downloadKey.toStdString())
            return respond(403);
        if (id.isEmpty() || id != player.id()) return respond(404);
        const auto &track = player.tracks.at(player.index);
        QFileInfo file(track.path);
        if (!file.isFile() || file.isSymLink() || file.size() != track.size ||
            file.lastModified().toMSecsSinceEpoch() != track.modified)
            return respond(404);
        response.set(http::field::cache_control, "private, no-store");
        response.set("X-Content-Type-Options", "nosniff");
        response.set("Cross-Origin-Resource-Policy", "same-origin");
        downloadId = id;
        if (parts.size() != 1) return segment(parts);
        audioFile.setFileName(track.path);
        if (!audioFile.open(QFile::ReadOnly)) return respond(404);
        remaining = audioFile.size();
        auto mime = QMimeDatabase().mimeTypeForFile(file, QMimeDatabase::MatchExtension).name();
        const auto ext = file.suffix().toLower();
        if (ext == "m4a" || ext == "m4b") mime = "audio/mp4";
        if (ext == "flac") mime = "audio/flac";
        if (ext == "wav") mime = "audio/wav";
        if (ext == "opus") mime = "audio/ogg";
        // Serve data only as a download, never as active content on this origin.
        if (!mime.startsWith("audio/")) mime = "application/octet-stream";
        response.result(200);
        response.keep_alive(false);
        response.set(http::field::content_type, mime.toStdString());
        response.content_length(remaining);
        auto header = std::make_shared<http::response_serializer<http::string_body>>(response);
        http::async_write_header(socket.next_layer(), *header,
            [self = shared_from_this(), header](auto ec, auto) {
                if (!ec) self->writeAudio();
            });
    }
    void segment(const QStringList &parts) {
        // /audio/<current ID>/<audio stream>/<start ms>/<opus|pcm>
        if (parts.size() != 4 || (parts[3] != "opus" && parts[3] != "pcm")) return respond(400);
        bool validStream, validStart;
        const int stream = parts[1].toInt(&validStream);
        const auto start = parts[2].toLongLong(&validStart);
        auto &player = hub.player;
        if (!validStream || stream < 0 || stream != player.media->activeAudioTrack() ||
            !validStart || start < 0 || start >= player.media->duration() ||
            start > player.media->position() + 70000)
            return respond(416);
        const bool opus = parts[3] == "opus";
        // Keep the HTTP connection alive while the worker runs, without holding
        // a socket in the worker or keeping a cancelled request alive.
        socket.next_layer().socket().async_wait(tcp::socket::wait_read,
            [self = shared_from_this()](auto) { self->drop(); });
        player.readAhead(stream, start, opus, [weak = weak_from_this(), stream, opus](QByteArray bytes) {
            auto peer = weak.lock();
            if (!peer || !peer->socket.next_layer().socket().is_open()) return;
            auto &p = peer->hub.player;
            if (p.downloadKey() != peer->downloadKey || p.id() != peer->downloadId ||
                stream != p.media->activeAudioTrack())
                return peer->respond(409);
            if (bytes.isEmpty()) return peer->respond(503);
            peer->response.set(http::field::content_type, opus ? "audio/ogg" : "application/octet-stream");
            peer->response.body() = bytes.toStdString();
            peer->socket.next_layer().expires_after(20s);
            peer->respond(200);
        });
    }
    void writeAudio() {
        // Respect socket backpressure and stop as soon as playback moves elsewhere.
        if (!remaining || downloadKey != hub.player.downloadKey() || downloadId != hub.player.id())
            return drop();
        block = audioFile.read(qMin<qint64>(remaining, 128 * 1024));
        if (block.isEmpty()) return drop();
        socket.next_layer().expires_after(20s);
        net::async_write(socket.next_layer(), net::buffer(block.constData(), block.size()),
            [self = shared_from_this()](auto ec, auto size) {
                if (ec) return self->drop();
                self->remaining -= size;
                self->writeAudio();
            });
    }
    void respond(unsigned status) {
        response.result(status);
        response.keep_alive(false);
        response.prepare_payload();
        http::async_write(socket.next_layer(), response,
                          [self = shared_from_this()](auto, auto) { self->drop(); });
    }
    void drop() {
        beast::error_code ignored;
        socket.next_layer().socket().close(ignored);
    }
    QJsonObject routing() const {
        auto *owner = hub.player.browser();
        QJsonObject route{{"type","output"},{"target",owner ? "browser" : "server"},{"here",owner == this}};
        if (owner == this) route["fileKey"] = hub.player.downloadKey();
        return route;
    }
    void welcome() {
        login.stop();
        ready = true;
        auto &p = hub.player;
        connect(&p, &Player::message, this, &Peer::send);
        connect(&p, &Player::changed, this, [this] { send(hub.player.state()); });
        connect(&p, &Player::libraryChanged, this, [this] { send(hub.player.library()); });
        connect(&p, &Player::queueChanged, this, [this] { send(hub.player.upcoming()); });
        connect(&p, &Player::details, this, [this] { send(hub.player.metadata()); });
        connect(&p, &Player::routeChanged, this, [this] { send(routing()); });
        connect(&p, &Player::flushAudio, this, [this] {
            if (hub.player.browser() == this) send({{"type","flush"}});
        });
        connect(&p, &Player::pcm, this, [this](const QByteArray &bytes) {
            if (hub.player.browser() == this && queued < 256 * 1024) enqueue(bytes, true);
        });
        send(p.library());
        send(p.upcoming());
        send(p.metadata());
        send(p.state());
        send(routing());
    }
    void read() {
        socket.async_read(buffer, [self = shared_from_this()](auto ec, auto) {
            if (ec || !self->socket.got_text()) return self->drop();
            auto data = beast::buffers_to_string(self->buffer.data());
            self->buffer.consume(self->buffer.size());
            auto r = QJsonDocument::fromJson(QByteArray::fromStdString(data)).object();
            if (self->ready)
                self->handle(r);
            else if (r["cmd"] == "auth" && r["value"].toString() == self->hub.token)
                self->welcome();
            else
                return self->drop();
            self->read();
        });
    }
    void handle(const QJsonObject &r) {
        auto key = r["requestId"];
        auto reply = [weak = weak_from_this(), key](QJsonObject result) {
            if (key.isString() || key.isDouble()) {
                if (result.isEmpty()) result["type"] = "ok";
                result["requestId"] = key;
            }
            if (auto peer = weak.lock()) peer->send(result);
        };
        auto cmd = r["cmd"].toString();
        if (cmd == "output") {
            if (r["value"] == "browser") hub.player.routeAudio(this);
            else if (r["value"] == "server") hub.player.routeAudio(nullptr);
            else if (r.contains("value") && !r["value"].isNull())
                return reply({{"type","error"},{"message","Invalid output"}});
            reply(routing());
        } else if (cmd == "buffered") {
            if (!hub.player.setBuffered(this, r["value"])) {
                reply({{"type","error"},{"message","Output or track changed"}});
            } else reply({});
        } else if (cmd == "meters" && r["value"].isBool()) {
            disconnect(meters);
            if (r["value"].toBool()) meters = connect(&hub.player, &Player::levels, this, &Peer::send);
            reply({});
        } else if (cmd == "integrations") {
            hub.integrations.command(r["value"].toObject(), reply);
        } else if (cmd == "online") {
            hub.online.lookup(hub.player, r["value"].toObject(), reply);
        } else if (cmd == "waveform" || cmd == "inspect" || cmd == "lyrics" ||
                   (cmd == "art" && r.contains("value"))) {
            hub.player.analyze(r, reply);
        } else
            reply(hub.player.command(r));
    }
    void send(QJsonObject object) {
        if (object.isEmpty() || !socket.is_open()) return;
        enqueue(QJsonDocument(object).toJson(QJsonDocument::Compact), false);
    }
    void enqueue(QByteArray bytes, bool binary) {
        queued += bytes.size();
        if (queued > 32 * 1024 * 1024 || outgoing.size() >= 128) return drop();
        outgoing.push_back({std::move(bytes), binary});
        if (outgoing.size() == 1) write();
    }
    void write() {
        auto &front = outgoing.front();
        socket.binary(front.binary);
        socket.async_write(net::buffer(front.data.constData(), front.data.size()),
                           [self = shared_from_this()](auto ec, auto) {
                               if (ec) return self->drop();
                               self->queued -= self->outgoing.front().data.size();
                               self->outgoing.pop_front();
                               if (!self->outgoing.empty()) self->write();
                           });
    }
};
} // namespace

void serve(Player &player, const QJsonObject &config) {
    auto address = net::ip::make_address(config["bind"].toString("127.0.0.1").toStdString());
    int port = config["port"].toInt(6967);
    if (port < 1 || port > 65535) throw std::runtime_error("Invalid port");
    auto root = QCoreApplication::applicationDirPath() + "/client";
    if (!QDir(root).exists()) root = QCoreApplication::applicationDirPath() + "/../share/plastictree/client";
    if (!config["clientDir"].toString().isEmpty()) root = config["clientDir"].toString();
    Integrations integrations(player, config["dataDir"].toString());
    Hub hub{player, qEnvironmentVariable("PLASTICTREE_TOKEN", config["token"].toString()),
            QDir(root).canonicalPath(), 0, qBound(1, config["maxClients"].toInt(64), 1024), {}, integrations};
    auto proxy = config["trustedProxyHost"].toString().trimmed().toLower();
    if (!proxy.isEmpty()) {
        QUrl url("https://" + proxy, QUrl::StrictMode);
        if (!address.is_loopback() || !url.isValid() || url.host() != proxy || proxy.contains('*'))
            throw std::runtime_error("trustedProxyHost requires a loopback bind and a bare HTTPS hostname");
        hub.proxyHost = url.host(QUrl::EncodeUnicode).toStdString();
    }
#ifdef PT_DEBUG
    if (config["_debug"].toBool() && !hub.root.isEmpty()) hub.reload.start(hub.root);
#endif
    if (!address.is_loopback() && hub.token.size() < 16)
        throw std::runtime_error("Remote access requires a token of at least 16 characters");
    net::io_context io;
    tcp::acceptor listener(io, {address, static_cast<unsigned short>(port)});
    std::function<void()> accept = [&] {
        listener.async_accept([&](auto ec, tcp::socket stream) {
            if (!ec && hub.count < hub.limit) std::make_shared<Peer>(hub, std::move(stream))->start();
            accept();
        });
    };
    accept();
    qInfo().noquote() << "Listening on" << QString::fromStdString(address.to_string()) << "port" << port;
    // Keep socket callbacks and player commands serialized on the Qt event loop.
    QTimer pump;
    QObject::connect(&pump, &QTimer::timeout, [&] {
        for (int i = 0; i < 256 && io.poll_one(); ++i) {
        }
    });
    pump.start(15);
    QCoreApplication::exec();
    if (player.browser()) {
        if (player.playing()) player.media->pause();
        player.routeAudio(nullptr);
    }
}
