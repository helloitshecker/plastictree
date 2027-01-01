#include <windows.h>
#include <roapi.h>
#include <SystemMediaTransportControlsInterop.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Media.h>
#include <winrt/Windows.Storage.Streams.h>
#include "player.h"
#include <QCoreApplication>

using namespace winrt::Windows::Media;
using namespace winrt::Windows::Foundation;
using winrt::Windows::Storage::Streams::RandomAccessStreamReference;

namespace {
winrt::hstring text(const QString &value) {
    return winrt::hstring(value.toStdWString());
}

struct Desktop : QObject {
    Player &player;
    HWND window = CreateWindowExW(0, L"STATIC", L"Plastic Tree", WS_OVERLAPPED, 0, 0, 0, 0, nullptr, nullptr,
                                  GetModuleHandleW(nullptr), nullptr);
    SystemMediaTransportControls controls{nullptr};
    SystemMediaTransportControls::ButtonPressed_revoker buttons;
    SystemMediaTransportControls::PlaybackPositionChangeRequested_revoker position;
    SystemMediaTransportControls::PlaybackRateChangeRequested_revoker speed;
    SystemMediaTransportControls::ShuffleEnabledChangeRequested_revoker shuffle;
    SystemMediaTransportControls::AutoRepeatModeChangeRequested_revoker repeat;

    explicit Desktop(Player &p) : QObject(&p), player(p) {}
    ~Desktop() override {
        if (window) DestroyWindow(window);
    }

    void start() {
        auto factory = winrt::get_activation_factory<SystemMediaTransportControls,
                                                     ISystemMediaTransportControlsInterop>();
        winrt::check_hresult(factory->GetForWindow(window, winrt::guid_of<SystemMediaTransportControls>(),
                                                   winrt::put_abi(controls)));
        controls.IsEnabled(true);
        controls.IsPlayEnabled(true);
        controls.IsPauseEnabled(true);
        controls.IsStopEnabled(true);
        controls.IsNextEnabled(true);
        controls.IsPreviousEnabled(true);
        auto send = [p = &player](QString cmd, QJsonValue value = {}) {
            QMetaObject::invokeMethod(
                p, [=] { p->command({{"cmd", cmd}, {"value", value}}); }, Qt::QueuedConnection);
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
        timeline.EndTime(TimeSpan{player.media->duration() * 10000});
        timeline.MaxSeekTime(timeline.EndTime());
        timeline.Position(TimeSpan{player.media->position() * 10000});
        controls.UpdateTimelineProperties(timeline);
        if (metadata) {
            auto display = controls.DisplayUpdater();
            display.ClearAll();
            display.Type(MediaPlaybackType::Music);
            auto music = display.MusicProperties();
            music.Title(text(player.info["title"].toString()));
            music.Artist(text(player.info["artist"].toString()));
            music.AlbumTitle(text(player.info["album"].toString()));
            if (!player.artUrl().isEmpty())
                display.Thumbnail(RandomAccessStreamReference::CreateFromUri(Uri(text(player.artUrl()))));
            display.Update();
        }
    } catch (winrt::hresult_error const &e) {
        qWarning() << "SMTC update:" << QString::fromWCharArray(e.message().c_str());
    }
};
} // namespace

void setupDesktop(Player &player) try {
    auto hr = RoInitialize(RO_INIT_MULTITHREADED);
    if (hr != RPC_E_CHANGED_MODE) winrt::check_hresult(hr);
    (new Desktop(player))->start();
} catch (winrt::hresult_error const &e) {
    qWarning() << "SMTC unavailable:" << QString::fromWCharArray(e.message().c_str());
}
