#pragma once

#include <QCache>
#include <QJsonObject>
#include <QNetworkAccessManager>
#include <functional>

class Player;

class OnlineMedia {
  public:
    explicit OnlineMedia(const QString &dataDir) : portraits(dataDir + "/artist-portraits") {}
    using Reply = std::function<void(QJsonObject)>;
    using Bytes = std::function<void(QByteArray)>;
    void lookup(const Player &player, const QJsonObject &options, Reply reply);
    void video(const QString &id, const QString &key, Bytes reply);

  private:
    void get(QUrl url, Bytes reply, bool video = false);
    void portrait(const QString &name, Reply reply);
    void artist(const QString &name, Reply reply, bool portraitOnly = false);
    void wikipedia(const QString &name, QJsonObject result, Reply reply, bool portraitOnly, bool band = false);
    void artwork(const QString &id, const QJsonObject &data, Reply reply);
    QCache<QUrl, QByteArray> cache{32768}; // KiB
    QHash<QUrl, QList<Bytes>> pending;
    QString portraits;
    QString coverId, coverKey;
    QUrl coverUrl;
    QNetworkAccessManager network;
};
