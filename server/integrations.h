#pragma once

#include "discord.h"
#ifdef Q_OS_LINUX
#include "desktopscrobbler.h"
#include <memory>
#endif
#include <QNetworkAccessManager>
#include <functional>

class Integrations : public QObject {
  public:
    using Reply = std::function<void(QJsonObject)>;
    Integrations(Player &player, const QString &dataDir);
    void command(const QJsonObject &options, Reply reply);

  private:
    using Params = QMap<QString, QString>;
    QJsonObject status() const;
    bool save(QJsonObject next);
    void request(QString method, Params fields, Reply done);
    void listen(qint64 elapsed);
    void submit();
    void reset();
    void invalidate();
    Player &player;
    Discord discord;
#ifdef Q_OS_LINUX
    std::unique_ptr<DesktopScrobbler> desktop;
#endif
    QString apiKey, secret;
    QString path, token, warning;
    QJsonObject settings;
    qint64 started = 0, played = 0;
    bool announced = false, counted = false, busy = false, submitting = false;
    int generation = 0;
    QList<Params> pending;
    QTimer retry;
    QNetworkAccessManager network;
};
