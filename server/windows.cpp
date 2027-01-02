#include <windows.h>
#include <roapi.h>
#include <SystemMediaTransportControlsInterop.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Media.h>
#include <winrt/Windows.Storage.Streams.h>
#include "player.h"
#include <QUrl>
#include <mutex>

using namespace winrt::Windows::Media;
using namespace winrt::Windows::Foundation;
using winrt::Windows::Storage::Streams::RandomAccessStreamReference;

namespace {
winrt::hstring text(const QString &value) {
    return winrt::hstring(value.toStdWString());
}

// Member destruction runs in reverse order: revoke callbacks and release
// the controls before destroying the HWND and uninitializing this thread.
struct Apartment {
    HRESULT result = RoInitialize(RO_INIT_MULTITHREADED);
    Apartment() {
        if (result != RPC_E_CHANGED_MODE) winrt::check_hresult(result);
    }
    ~Apartment() {
        if (SUCCEEDED(result)) RoUninitialize();
    }
};

struct Window {
    HWND handle = CreateWindowExW(0, L"STATIC", L"Plastic Tree", WS_OVERLAPPED, 0, 0, 0, 0, nullptr, nullptr,
                                  GetModuleHandleW(nullptr), nullptr);
    Window() {
        if (!handle) winrt::throw_last_error();
    }
    ~Window() { DestroyWindow(handle); }
};

// WinRT callbacks may still be running on another thread after revocation.
// Serialize posting with shutdown and let Qt drop pending calls on destruction.
struct Dispatch {
    std::mutex mutex;
    QObject *receiver = nullptr;
};

struct Desktop : QObject {
    Player &player;
    Apartment apartment;
    Window window;
    std::shared_ptr<Dispatch> dispatch = std::make_shared<Dispatch>();
    SystemMediaTransportControls controls{nullptr};
    SystemMediaTransportControls::ButtonPressed_revoker buttons;
    SystemMediaTransportControls::PlaybackPositionChangeRequested_revoker position;
    SystemMediaTransportControls::PlaybackRateChangeRequested_revoker speed;
    SystemMediaTransportControls::ShuffleEnabledChangeRequested_revoker shuffle;
    SystemMediaTransportControls::AutoRepeatModeChangeRequested_revoker repeat;

    explicit Desktop(Player &p) : player(p) { dispatch->receiver = this; }
    ~Desktop() override {
        {
            std::lock_guard lock(dispatch->mutex);
            dispatch->receiver = nullptr;
        }
        if (controls) {
            try {
                controls.IsEnabled(false);
            } catch (winrt::hresult_error const &) {
                // The shell may already be shutting down.
            }
        }
    }

    void start() {
        auto factory = winrt::get_activation_factory<SystemMediaTransportControls,
                                                     ISystemMediaTransportControlsInterop>();
        winrt::check_hresult(factory->GetForWindow(window.handle, winrt::guid_of<SystemMediaTransportControls>(),
                                                   winrt::put_abi(controls)));
        controls.IsPlayEnabled(true);
        controls.IsPauseEnabled(true);
        controls.IsStopEnabled(true);
        controls.IsNextEnabled(true);
        controls.IsPreviousEnabled(true);
        auto send = [gate = dispatch, p = &player](QString cmd, QJsonValue value = {}) {
            std::lock_guard lock(gate->mutex);
            if (!gate->receiver) return;
            QMetaObject::invokeMethod(
                gate->receiver, [=] { p->command({{"cmd", cmd}, {"value", value}}); }, Qt::QueuedConnection);
        };
        buttons = controls.ButtonPressed(winrt::auto_revoke, [send](auto, auto args) {
            using Button = SystemMediaTransportControlsButton;
            switch (args.Button()) {
            case Button::Play:
                send("play");
                break;
            case Button::Pause:
                send("pause");
                break;
            case Button::Stop:
                send("stop");
                break;
            case Button::Next:
                send("next");
                break;
            case Button::Previous:
                send("previous");
                break;
            default:
                break;
            }
        });
        position = controls.PlaybackPositionChangeRequested(winrt::auto_revoke, [send](auto, auto args) {
            send("seek", double(args.RequestedPlaybackPosition().count() / 10000));
        });
        speed = controls.PlaybackRateChangeRequested(
            winrt::auto_revoke, [send](auto, auto args) { send("rate", args.RequestedPlaybackRate()); });
        shuffle = controls.ShuffleEnabledChangeRequested(
            winrt::auto_revoke, [send](auto, auto args) { send("shuffle", args.RequestedShuffleEnabled()); });
        repeat = controls.AutoRepeatModeChangeRequested(winrt::auto_revoke, [send](auto, auto args) {
            auto mode = args.RequestedAutoRepeatMode();
            send("repeat", mode == MediaPlaybackAutoRepeatMode::Track  ? "one"
                           : mode == MediaPlaybackAutoRepeatMode::List ? "all"
                                                                       : "off");
        });
        connect(&player, &Player::changed, this, [this] { update(false); });
        connect(&player, &Player::details, this, [this] { update(true); });
        update(true);
    }
    void update(bool metadata) try {
        const bool loaded = player.index >= 0;
        controls.IsEnabled(loaded);
        if (!loaded) return;
        controls.PlaybackStatus(player.playing() ? MediaPlaybackStatus::Playing
                                : player.media->playbackState() == QMediaPlayer::PausedState
                                    ? MediaPlaybackStatus::Paused
                                    : MediaPlaybackStatus::Stopped);
        controls.PlaybackRate(player.media->playbackRate());
        controls.ShuffleEnabled(player.shuffle);
        controls.AutoRepeatMode(player.repeat == "one"   ? MediaPlaybackAutoRepeatMode::Track
                                : player.repeat == "all" ? MediaPlaybackAutoRepeatMode::List
                                                         : MediaPlaybackAutoRepeatMode::None);
        SystemMediaTransportControlsTimelineProperties timeline;
        timeline.StartTime(TimeSpan{0});
        timeline.MinSeekTime(TimeSpan{0});
        // During a source change Qt may still report the previous position.
        const auto duration = qMax<qint64>(0, player.media->duration());
        const auto positionMs = qBound<qint64>(0, player.media->position(), duration);
        timeline.EndTime(TimeSpan{duration * 10000});
        timeline.MaxSeekTime(timeline.EndTime());
        timeline.Position(TimeSpan{positionMs * 10000});
        controls.UpdateTimelineProperties(timeline);
        if (metadata) {
            auto display = controls.DisplayUpdater();
            display.ClearAll();
            display.Type(MediaPlaybackType::Music);
            auto music = display.MusicProperties();
            music.Title(text(player.info["title"].toString()));
            music.Artist(text(player.info["artist"].toString()));
            music.AlbumTitle(text(player.info["album"].toString()));
            const auto url = player.artUrl();
            if (!url.isEmpty()) {
                try {
                    auto uri = Uri(text(QUrl(url).toString(QUrl::FullyEncoded)));
                    display.Thumbnail(RandomAccessStreamReference::CreateFromUri(uri));
                } catch (winrt::hresult_error const &e) {
                    qWarning() << "SMTC thumbnail:" << QString::fromWCharArray(e.message().c_str());
                }
            }
            display.Update();
        }
    } catch (winrt::hresult_error const &e) {
        qWarning() << "SMTC update:" << QString::fromWCharArray(e.message().c_str());
    }
};
} // namespace

std::unique_ptr<QObject> setupDesktop(Player &player) try {
    auto desktop = std::make_unique<Desktop>(player);
    desktop->start();
    return desktop;
} catch (winrt::hresult_error const &e) {
    qWarning() << "SMTC unavailable:" << QString::fromWCharArray(e.message().c_str());
    return {};
}
