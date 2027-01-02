#include "player.h"
#include <QCoreApplication>
#include <QDir>
#include <QFileInfo>
#include <QJsonDocument>
#include <QLockFile>
#include <QStandardPaths>
#include <QTextStream>
#include <csignal>
#ifdef Q_OS_WIN
#include <windows.h>
#endif

static volatile std::sig_atomic_t exiting = 0;

int main(int argc, char **argv) {
    qputenv("QT_MEDIA_BACKEND", "ffmpeg");
    QCoreApplication app(argc, argv);
    app.setApplicationName("plastictree");
    auto args = app.arguments();
#ifdef Q_OS_WIN
    if (args.removeOne("--background")) FreeConsole();
#endif
    QString usage = "Usage: plastictreed";
#ifdef PT_DEBUG
    bool debug = args.removeOne("--debug");
    usage += " [--debug]";
#endif
    auto dir = QStandardPaths::writableLocation(QStandardPaths::AppConfigLocation);
    QFile file(args.value(1, dir + "/config.json"));
    if (args.size() > 2 || args.value(1).startsWith('-')) {
        QTextStream(stdout) << usage << " [config.json]\nDefault: " << dir << "/config.json\n";
        return args.value(1) == "--help" ? 0 : 2;
    }
    QJsonObject config;
    if (args.size() > 1 || file.exists()) {
        if (!file.open(QFile::ReadOnly)) {
            qCritical() << file.fileName() << file.errorString();
            return 1;
        }
        QJsonParseError error;
        auto doc = QJsonDocument::fromJson(file.readAll(), &error);
        if (!doc.isObject()) {
            qCritical() << "Expected JSON object:" << error.errorString() << error.offset;
            return 1;
        }
        config = doc.object();
    }
#ifdef Q_OS_WIN
    // Use the bundled tools even when launched from another working directory.
    for (const auto &tool : {QStringLiteral("ffmpeg"), QStringLiteral("ffprobe")}) {
        const auto exe = QCoreApplication::applicationDirPath() + "/" + tool + ".exe";
        if (config.value(tool).toString(tool) == tool && QFileInfo(exe).isFile()) config[tool] = exe;
    }
#endif
    auto data =
        config["dataDir"].toString(QStandardPaths::writableLocation(QStandardPaths::AppLocalDataLocation));
    if (data.isEmpty() || !QDir().mkpath(data)) {
        qCritical() << "Cannot create data directory" << data;
        return 1;
    }
    config["dataDir"] = QDir(data).absolutePath();
#ifdef PT_DEBUG
    config["_debug"] = debug;
    if (debug && !config.contains("clientDir")) config["clientDir"] = PT_CLIENT_SOURCE;
#endif
    QLockFile lock(data + "/server.lock");
    if (!lock.tryLock()) {
        qCritical() << "Cannot lock" << data << "Is plastictree already running?";
        return 1;
    }
    std::signal(SIGINT, [](int) { exiting = 1; });
    std::signal(SIGTERM, [](int) { exiting = 1; });
    QTimer shutdown;
    QObject::connect(&shutdown, &QTimer::timeout, [] {
        if (exiting) QCoreApplication::quit();
    });
    shutdown.start(200);
    try {
        Player player(config);
#ifdef Q_OS_WIN
        std::unique_ptr<QObject> desktop;
        if (config["desktop"].toBool(true)) desktop = setupDesktop(player);
#elif defined(Q_OS_LINUX)
        if (config["desktop"].toBool(true)) setupDesktop(player);
#endif
        serve(player, config);
        player.save();
    } catch (const std::exception &error) {
        qCritical() << error.what();
        return 1;
    }
}
