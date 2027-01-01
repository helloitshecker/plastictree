#include "desktopscrobbler.h"
#include <QCoreApplication>
#include <QDir>
#include <QSettings>
#include <QStandardPaths>
#include <QUrlQuery>
#include <utility>

namespace {
QString executable(QString name) {
    const auto local = QCoreApplication::applicationDirPath() + "/../lib/plastictree/" + name;
    return QFileInfo(local).isExecutable() ? local : QStandardPaths::findExecutable(name);
}

QJsonObject failure(QString message) {
    return {{"type", "error"}, {"message", message}};
}
}

DesktopScrobbler::DesktopScrobbler(QString dataDir, bool mpris)
    : root(dataDir + "/lastfm"), credentials(root + "/mpris-scrobbler/credentials"),
      daemon(executable("mpris-scrobbler")), signon(executable("mpris-scrobbler-signon")),
      proxy(QStandardPaths::findExecutable("xdg-dbus-proxy")) {
    if (!mpris || qEnvironmentVariableIsEmpty("DBUS_SESSION_BUS_ADDRESS"))
        problem = "Last.fm needs desktop media controls and a running D-Bus session.";
    else if (daemon.isEmpty() || signon.isEmpty() || proxy.isEmpty() || !QFileInfo::exists("/usr/bin/xdg-open"))
        problem = "Install mpris-scrobbler, xdg-utils and xdg-dbus-proxy on the server, then restart Plastic Tree.";
    else if (!runtime.isValid())
        problem = "Could not create a private Last.fm runtime directory.";
    timeout.setSingleShot(true);
    connect(&timeout, &QTimer::timeout, &login, &QProcess::kill);
    connect(&login, &QProcess::finished, this, [this](int code, auto) { authorized(code); });
    connect(&login, &QProcess::errorOccurred, this, [this](auto error) {
        if (error == QProcess::FailedToStart) authorized(-1);
    });
    // --fd signals readiness and ties the proxy's lifetime to our pipe.
    connect(&bus, &QProcess::readyReadStandardOutput, this, [this] {
        if (!bus.readAllStandardOutput().contains('x') || !running) return;
        auto env = environment();
        env.insert("DBUS_SESSION_BUS_ADDRESS", "unix:path=" + runtime.filePath("bus"));
        worker.setProcessEnvironment(env);
        worker.setStandardErrorFile(QProcess::nullDevice());
        worker.start(daemon, {"-v"});
    });
    // Consume only the helper's result markers. Its other output can contain
    // private listening data, so never forward raw lines to the UI or journal.
    connect(&worker, &QProcess::readyReadStandardOutput, this, [this] {
        while (worker.canReadLine()) {
            const auto line = worker.readLine().simplified();
            if (line == "INFO scrobble::last.fm: nok")
                submissionWarning = "Last.fm scrobble failed. Check connectivity and reconnect Last.fm if failures continue.";
            else if (line == "INFO scrobble::last.fm: ok")
                submissionWarning.clear();
            else if (line == "INFO now_playing::last.fm: nok")
                nowPlayingWarning = "Could not update Now Playing on Last.fm.";
            else if (line == "INFO now_playing::last.fm: ok")
                nowPlayingWarning.clear();
        }
    });
    auto failed = [this] {
        if (!running) return;
        problem = "Last.fm scrobbler stopped. Check the desktop session and restart Plastic Tree.";
        stop();
    };
    for (auto process : {&bus, &worker}) {
        connect(process, &QProcess::finished, this, failed);
        connect(process, &QProcess::errorOccurred, this, failed);
    }
    if (!QFileInfo::exists(root + "/paused") && problem.isEmpty() && !status()["user"].toString().isEmpty())
        start();
}

DesktopScrobbler::~DesktopScrobbler() {
    login.disconnect(this);
    login.kill();
    stop();
}

QProcessEnvironment DesktopScrobbler::environment() const {
    QProcessEnvironment env;
    for (auto name : {"PATH", "USER", "HOME", "LANG", "https_proxy", "HTTPS_PROXY", "NO_PROXY"})
        if (qEnvironmentVariableIsSet(name)) env.insert(name, qEnvironmentVariable(name));
    for (auto name : {"XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_CONFIG_HOME"}) env.insert(name, root);
    env.insert("XDG_RUNTIME_DIR", runtime.path());
    return env;
}

void DesktopScrobbler::start() {
    if (running || !problem.isEmpty()) return;
    running = true;
    // Do not expose other players (including the listening browser) to the helper.
    bus.start(proxy, {"--fd=1", qEnvironmentVariable("DBUS_SESSION_BUS_ADDRESS"), runtime.filePath("bus"),
                      "--filter", "--talk=org.mpris.MediaPlayer2.plastictree"});
}

void DesktopScrobbler::stop() {
    running = false;
    for (auto process : {&worker, &bus}) {
        if (process->state() == QProcess::NotRunning) continue;
        process->terminate();
        if (!process->waitForFinished(300)) {
            process->kill();
            process->waitForFinished(300);
        }
    }
    submissionWarning.clear();
    nowPlayingWarning.clear();
    if (runtime.isValid()) QFile::remove(runtime.filePath("bus"));
}

QJsonObject DesktopScrobbler::status() const {
    QSettings file(credentials, QSettings::IniFormat);
    const bool linked = !file.value("lastfm/session").toString().isEmpty();
    const auto warning = !problem.isEmpty() ? problem :
                         !submissionWarning.isEmpty() ? submissionWarning : nowPlayingWarning;
    return {{"configured", problem.isEmpty()}, {"warning", warning}, {"provider", "mpris-scrobbler"},
            {"user", linked ? file.value("lastfm/username").toString() : QString()},
            {"scrobbling", running && linked}, {"authorizing", !url.isEmpty()}};
}

void DesktopScrobbler::command(QString action, bool enabled, Reply reply) {
    if (pending) return reply(failure("Last.fm sign-in is in progress."));
    const bool linked = !status()["user"].toString().isEmpty();
    if (action == "disconnect" || (action == "cancel" && !linked)) {
        stop();
        url.clear();
        if (QFileInfo::exists(credentials) && !QFile::remove(credentials))
            return reply(failure("Could not remove Last.fm credentials."));
        QFile::remove(root + "/paused");
        return reply({});
    }
    if (!problem.isEmpty()) return reply(failure(problem));
    if (action == "scrobbling" && linked) {
        QFile marker(root + "/paused");
        if (enabled ? marker.exists() && !marker.remove() : !marker.open(QFile::WriteOnly))
            return reply(failure("Could not save Last.fm settings."));
        if (enabled) start();
        else stop();
        return reply({});
    }
    if (linked || (action != "login" && action != "finish") || (action == "finish" && url.isEmpty()))
        return reply(failure("Refresh Last.fm settings and try again."));
    if (!QDir().mkpath(root) || !QFile::setPermissions(root, QFile::ReadOwner | QFile::WriteOwner | QFile::ExeOwner))
        return reply(failure("Cannot create private Last.fm storage."));
    finishing = action == "finish";
    pending = std::move(reply);
    auto env = environment();
    // Let xdg-open return the approval link to the requesting browser, even on a headless server.
    env.insert("BROWSER", "/usr/bin/echo");
    login.setProcessEnvironment(env);
    timeout.start(20000);
    login.start(signon, {finishing ? "session" : "token", "lastfm"});
}

void DesktopScrobbler::authorized(int code) {
    timeout.stop();
    auto reply = std::exchange(pending, {});
    if (!reply) return;
    const auto output = login.readAllStandardOutput();
    login.readAllStandardError();
    if (finishing) {
        url.clear();
        if (code || status()["user"].toString().isEmpty())
            return reply({{"warning", "Last.fm did not approve sign-in. Start again and approve access first."}});
        QFile::remove(root + "/paused");
        start();
        return reply({});
    }
    for (const auto &line : output.split('\n')) {
        const auto link = QUrl::fromEncoded(line.trimmed(), QUrl::StrictMode);
        if (!code && link.scheme() == "https" && link.host() == "www.last.fm" &&
            link.path() == "/api/auth/" && QUrlQuery(link).hasQueryItem("token")) {
            url = link.toString();
            return reply({{"url", url}});
        }
    }
    reply(failure("Could not start Last.fm sign-in. Try again later."));
}
