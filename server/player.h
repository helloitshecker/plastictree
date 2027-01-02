#pragma once

#include <QAudioOutput>
#include <QAudioBufferOutput>
#include <QElapsedTimer>
#include <QCache>
#include <QFutureWatcher>
#include <QJsonObject>
#include <QJsonArray>
#include <QMediaPlayer>
#include <QMediaDevices>
#include <QProcess>
#include <QTimer>
#include <QTemporaryDir>
#include <memory>

struct Track {
    QString id, path, title;
    QJsonObject tags;
    qint64 modified = 0, size = 0;
    bool hasArtist(const QString &name) const;
    bool operator==(const Track &) const = default;
};

class Player : public QObject {
    Q_OBJECT
  public:
    explicit Player(QJsonObject settings);
    ~Player() override;
    QJsonObject command(const QJsonObject &request);
    void analyze(QJsonObject request, std::function<void(QJsonObject)> reply);
    void readAhead(int stream, qint64 start, bool opus, std::function<void(QByteArray)> reply);
    QJsonObject state() const;
    QJsonObject library() const;
    QJsonObject upcoming() const;
    QJsonObject metadata() const;
    void save();
    void select(int i, bool play = true, qint64 position = 0);
    void advance(int direction, bool automatic = false);
    void seek(qint64 ms);
    void stop();
    QObject *browser() const { return receiver; }
    void routeAudio(QObject *peer);
    QString downloadKey() const { return fileKey; }
    bool setBuffered(QObject *peer, const QJsonValue &track);
    bool playing() const { return media->isPlaying(); }
    QString id() const { return tracks.value(index).id; }
    QString artUrl() const;
    std::unique_ptr<QAudioOutput> output = std::make_unique<QAudioOutput>();
    std::unique_ptr<QMediaPlayer> media = std::make_unique<QMediaPlayer>();
    QList<Track> tracks;
    int index = -1;
    bool shuffle = false;
    QString repeat;
    QJsonObject info;
  signals:
    void changed();
    void details();
    void libraryChanged();
    void queueChanged();
    void seeked(qint64 ms);
    void listeningReset();
    void listenedFor(qint64 elapsed);
    void message(QJsonObject event);
    void levels(QJsonObject event);
    void routeChanged();
    void pcm(QByteArray packet);
    void flushAudio();

  private:
    void scan();
    QJsonObject describe(const Track &track) const;
    QJsonObject browse(const QJsonObject &options, bool group = false) const;
    QJsonObject collectionCommand(QString cmd, QJsonValue value);
    QJsonObject editQueue(QString cmd, QJsonValue value);
    QJsonObject trackSettings(QString trackId) const;
    void loadCollection();
    bool saveCollection();
    void fillAutoQueue();
    void recordPlayback();
    void resetListening();
    void updateGain();
    void bindMedia();
    void transition();
    void finishFade();
    std::unique_ptr<QAudioOutput> tailOutput;
    std::unique_ptr<QMediaPlayer> tail;
    QTimer fade;
    int crossfade = 0;
    double fadeLength = 0, tailLevel = 0, mix = 1;
    void setupMeters();
    QObject *receiver = nullptr;
    QString fileKey;
    bool buffered = false;
    quint8 deck = 0;
    double currentGain = 0, tailGain = 0;
    void updateSleep();
    void inspect();
    void extractArt(int stream);
    bool setDevice(QString name);
    QJsonObject config, session, collection;
    bool collectionDirty = false;
    qint64 listened = 0;
    bool counted = false;
    QElapsedTimer listenClock, meterClock;
    QMediaDevices devices;
    QTimer sleep;
    qint64 sleepDeadline = 0, loopStart = -1, loopEnd = -1;
    bool sleepAtEnd = false, stopAfterQueue = false;
    QString normalization;
    double volume = 0.7;
    int jobs = 0;
    int aheadJobs = 0;
    QCache<QString, QJsonObject> results{16384};
    QString statePath, coverPath;
    QTemporaryDir artwork;
    QByteArray cover;
    QFutureWatcher<QList<Track>> scanner;
    QProcess probe, image;
    QTimer tick, checkpoint, rescan;
    qint64 pending = -1;
    bool initialized = false;
    QList<QString> history;
    QList<QString> queueHistory;
    QList<QString> shuffleBag;
    QHash<QString, int> indices;
    QJsonArray queue, suggestions;
    bool autoQueue = false;
    int mixSlot = 0;
    QString deviceName;
};

#ifdef Q_OS_WIN
std::unique_ptr<QObject> setupDesktop(Player &player);
#else
void setupDesktop(Player &player);
#endif
void serve(Player &player, const QJsonObject &config);
