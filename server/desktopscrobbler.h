#pragma once

#include <QJsonObject>
#include <QProcess>
#include <QTemporaryDir>
#include <QTimer>
#include <functional>

// A private mpris-scrobbler profile, independent of any desktop-wide service.
class DesktopScrobbler : public QObject {
  public:
    using Reply = std::function<void(QJsonObject)>;
    DesktopScrobbler(QString dataDir, bool mpris);
    ~DesktopScrobbler() override;
    QJsonObject status() const;
    void command(QString action, bool enabled, Reply reply);

  private:
    QProcessEnvironment environment() const;
    void start();
    void stop();
    void authorized(int code);
    QString root, credentials, daemon, signon, proxy, problem, url, submissionWarning, nowPlayingWarning;
    bool running = false, finishing = false;
    Reply pending;
    QTemporaryDir runtime;
    QTimer timeout;
    QProcess bus, worker, login;
};
