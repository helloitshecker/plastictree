#pragma once

#include <QLocalSocket>
#include <QJsonObject>
#include <QTimer>

class Player;

class Discord : public QObject {
  public:
    explicit Discord(Player &player);
    void configure(QString applicationId);
    QString status() const { return message; }

  private:
    void connectNext();
    void read();
    void send(quint32 opcode, const QByteArray &payload);
    void publish();
    Player &player;
    QString clientId, message = "Off";
    QStringList endpoints;
    QByteArray input;
    QJsonObject previous;
    bool ready = false, showing = false;
    quint64 nonce = 0;
    QTimer retry, update, handshake;
    QLocalSocket socket;
};
