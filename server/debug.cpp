#include "debug.h"
#include <QCryptographicHash>
#include <QDateTime>
#include <QDirIterator>

void LiveReload::start(const QString &root) {
    // Watch the tree, including files created by atomic editor saves.
    auto update = [this, root] {
        QCryptographicHash hash(QCryptographicHash::Sha256);
        QDirIterator files(root, QDir::Files | QDir::NoSymLinks, QDirIterator::Subdirectories);
        while (files.hasNext()) {
            auto file = files.nextFileInfo();
            hash.addData(file.filePath().toUtf8());
            hash.addData(QByteArray::number(file.size()));
            hash.addData(QByteArray::number(file.lastModified().toMSecsSinceEpoch()));
        }
        auto fingerprint = hash.result().toHex();
        if (fingerprint == previous) revision = fingerprint;
        previous = fingerprint;
    };
    update();
    revision = previous;
    QObject::connect(&timer, &QTimer::timeout, update);
    timer.start(200);
}

QByteArray LiveReload::script() const {
    return "const revision = '" + revision + R"JS(';
setInterval(async () => {
  try {
    const res = await fetch('/__pt_revision', {cache:'no-store'});
    if (res.ok && await res.text() !== revision) location.reload();
  } catch {}
}, 500);
)JS";
}
