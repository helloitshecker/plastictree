#include "player.h"
#include <QtDBus>

static constexpr auto path = "/org/mpris/MediaPlayer2";
static constexpr auto iface = "org.mpris.MediaPlayer2.Player";

class Root : public QDBusAbstractAdaptor {
    Q_OBJECT
    Q_CLASSINFO("D-Bus Interface", "org.mpris.MediaPlayer2")
    Q_PROPERTY(bool CanQuit READ no CONSTANT)
    Q_PROPERTY(bool CanRaise READ no CONSTANT)
    Q_PROPERTY(bool HasTrackList READ no CONSTANT)
    Q_PROPERTY(QString Identity READ identity CONSTANT)
    Q_PROPERTY(QStringList SupportedUriSchemes READ empty CONSTANT)
    Q_PROPERTY(QStringList SupportedMimeTypes READ empty CONSTANT)
  public:
    explicit Root(QObject *p) : QDBusAbstractAdaptor(p) {}
    bool no() const { return false; }
    QString identity() const { return "Plastic Tree"; }
    QStringList empty() const { return {}; }
  public slots:
    void Raise() {}
    void Quit() {}
};

class Controls : public QDBusAbstractAdaptor {
    Q_OBJECT
    Q_CLASSINFO("D-Bus Interface", "org.mpris.MediaPlayer2.Player")
    Q_PROPERTY(QString PlaybackStatus READ status)
    Q_PROPERTY(QString LoopStatus READ loop WRITE setLoop)
    Q_PROPERTY(bool Shuffle READ shuffle WRITE setShuffle)
    Q_PROPERTY(double Rate READ rate WRITE setRate)
    Q_PROPERTY(double MinimumRate READ minimum CONSTANT)
    Q_PROPERTY(double MaximumRate READ maximum CONSTANT)
    Q_PROPERTY(double Volume READ volume WRITE setVolume)
    Q_PROPERTY(qlonglong Position READ position)
    Q_PROPERTY(QVariantMap Metadata READ metadata)
    Q_PROPERTY(bool CanGoNext READ available)
    Q_PROPERTY(bool CanGoPrevious READ available)
    Q_PROPERTY(bool CanPlay READ available)
    Q_PROPERTY(bool CanPause READ available)
    Q_PROPERTY(bool CanSeek READ seekable)
    Q_PROPERTY(bool CanControl READ yes CONSTANT)
    Player &p;
    QVariantMap last;

  public:
    explicit Controls(Player &player) : QDBusAbstractAdaptor(&player), p(player) {
        connect(&p, &Player::changed, this, &Controls::update);
        connect(&p, &Player::details, this, &Controls::update);
        connect(&p, &Player::seeked, this, [this](qint64 ms) { emit Seeked(ms * 1000); });
    }
    bool yes() const { return true; }
    bool available() const { return p.index >= 0; }
    bool seekable() const { return p.media->isSeekable(); }
    QString status() const { return p.state()["status"].toString(); }
    QString loop() const { return p.repeat == "all" ? "Playlist" : p.repeat == "one" ? "Track" : "None"; }
    void setLoop(QString s) {
        p.command({{"cmd", "repeat"}, {"value", s == "Track" ? "one" : s == "Playlist" ? "all" : "off"}});
    }
    bool shuffle() const { return p.shuffle; }
    void setShuffle(bool v) { p.command({{"cmd", "shuffle"}, {"value", v}}); }
    double rate() const { return p.media->playbackRate(); }
    double minimum() const { return 0.5; }
    double maximum() const { return 2; }
    void setRate(double v) {
        if (v == 0)
            Pause();
        else
            p.command({{"cmd", "rate"}, {"value", v}});
    }
    double volume() const { return p.output->isMuted() ? 0 : p.state()["volume"].toDouble(); }
    void setVolume(double v) {
        p.output->setMuted(false);
        p.command({{"cmd", "volume"}, {"value", v}});
    }
    qlonglong position() const { return p.media->position() * 1000; }
    QDBusObjectPath track() const { return QDBusObjectPath("/org/mpris/MediaPlayer2/track/t" + p.id()); }
    QVariantMap metadata() const {
        if (!available()) return {};
        QVariantMap result{{"mpris:trackid", QVariant::fromValue(track())},
                           {"mpris:length", p.media->duration() * 1000},
                           {"xesam:title", p.info["title"].toString()},
                           {"xesam:artist", QStringList{p.info["artist"].toString()}},
                           {"xesam:album", p.info["album"].toString()},
                           {"xesam:url", p.media->source().toString()}};
        if (!p.artUrl().isEmpty()) result["mpris:artUrl"] = p.artUrl();
        return result;
    }
    void update() {
        QVariantMap changes;
        for (int i = staticMetaObject.propertyOffset(); i < staticMetaObject.propertyCount(); ++i) {
            auto prop = staticMetaObject.property(i);
            QString name = prop.name();
            if (name == "Position" || prop.isConstant()) continue;
            auto value = prop.read(this);
            if (last.value(name) != value) changes[name] = last[name] = value;
        }
        if (changes.isEmpty()) return;
        auto signal =
            QDBusMessage::createSignal(path, "org.freedesktop.DBus.Properties", "PropertiesChanged");
        signal << QString(iface) << changes << QStringList{};
        QDBusConnection::sessionBus().send(signal);
    }
  signals:
    void Seeked(qlonglong position);
  public slots:
    void Play() { p.command({{"cmd", "play"}}); }
    void Pause() { p.media->pause(); }
    void PlayPause() { p.command({{"cmd", "toggle"}}); }
    void Stop() { p.stop(); }
    void Next() { p.advance(1); }
    void Previous() { p.advance(-1); }
    void Seek(qlonglong offset) {
        auto ms = p.media->position() + offset / 1000;
        if (ms > p.media->duration())
            Next();
        else
            p.seek(ms);
    }
    void SetPosition(QDBusObjectPath id, qlonglong pos) {
        if (id == track()) p.seek(pos / 1000);
    }
    void OpenUri(QString uri) {
        auto file = QUrl(uri).toLocalFile();
        for (int i = 0; i < p.tracks.size(); ++i)
            if (file == p.tracks[i].path) p.select(i);
    }
};

void setupDesktop(Player &player) {
    new Root(&player);
    new Controls(player);
    auto bus = QDBusConnection::sessionBus();
    if (!bus.registerObject(path, &player, QDBusConnection::ExportAdaptors) ||
        !bus.registerService("org.mpris.MediaPlayer2.plastictree"))
        qWarning() << "MPRIS unavailable:" << bus.lastError();
    else
        player.setProperty("mprisAvailable", true);
}

#include "mpris.moc"
