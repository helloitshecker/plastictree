#pragma once

#include <QString>
#include <QTimer>

class LiveReload {
    QTimer timer;
    QByteArray previous;
    QByteArray revision;

  public:
    void start(const QString &root);
    QByteArray version() const { return revision; }
    QByteArray script() const;
};
