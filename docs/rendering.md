# Now Playing rendering

The player passes artwork and swipe samples to the renderer. No renderer callback
controls playback. The existing worker and disk cache produce the 128px background.
The fragment shader blends two decoded images with the existing CSS timing curve.
The cover shader translates, clips and fades one image over a cached shadow mask.
Each surface uses a single triangle, with no vertex buffer or per-frame texture uploads.
DOM images remain visible at rest. Motion video, text, controls, lyrics, the footer
and whole-dialog movement retain the existing browser rendering path.

The two WebGL2 contexts live for the player lifetime. Each retains at most three
image textures, plus one geometry-dependent shadow texture for the cover.
A 2-megapixel cap limits the cover drawing buffer to about 8 MB per RGBA copy.
Three square 800px covers require about 7.7 MB. These estimates exclude driver
buffers, decoded images and compositor copies.

## Measuring swipes

Serve the repository locally with `python3 -m http.server 8080 --bind 127.0.0.1`.
Open `http://localhost:8080/tests/renderer.html?dom` and then
`http://localhost:8080/tests/renderer.html`. For Android with USB debugging,
`adb reverse tcp:8080 tcp:8080` exposes the same address on the phone.
Record the Swipe interval in Chrome DevTools Performance. Compare the main
thread, frame track, JS heap and style/layout events. Repeat with the same
refresh rate, thermal conditions and power settings. Use the device frame
timeline to check presentation deadlines. A long rAF interval is only a proxy
for a missed frame.

### Development measurements

One synthetic 240-interval horizontal drag per version, in headless Brave on
Intel Iris Xe at 60 Hz, 360 × 800 CSS pixels and DPR 3. The baseline used
the original client. CDP Performance metrics bracketed the drag. Main-thread
utilisation is the change in TaskDuration divided by elapsed time.

| Metric | Original | WebGL2 |
| --- | ---: | ---: |
| Median rAF interval | 16.7 ms | 16.7 ms |
| p95 interval | 16.7 ms | 16.8 ms |
| Intervals over 1.5× median | 0 | 0 |
| Main-thread utilisation | 9.8% | 5.7% |
| Style recalculations | 239 | 2 |
| Layouts | 1 | 2 |
| JS heap after drag | 1,559,072 B | 1,625,380 B |

The fixture excludes audio and controller traffic. These figures do not measure
total process memory, GPU time, power, touch-to-photon latency or 120 Hz performance.
Screenshot comparisons had normalized RGB RMSE of approximately 0.00038 at rest
and 0.00148 during a drag. Shader edge sampling and shadow rasterization can
differ from browser compositing.

## Measuring real touch gestures

Open the player with `?frames=1` appended to the root URL. Drag continuously
for one second, then release. The optional toast reports the mean rate of
touch-driven animation callbacks and the 95th percentile interval for up to
512 recent samples. Pausing your finger lowers the average. This measures
input updates, not frames physically presented or compositor-only settling.
A steady 120 updates/s corresponds to 8.33 ms between callbacks.

Use `/tests/renderer.html?vertical` for synthetic vertical dragging. In the same
desktop setup, moving the dimmer outside the dialog and scrubbing paused
animations reduced main-thread utilisation from 14.6% to 8.2%. Both runs
recorded one long interval and 239 style updates over 240 intervals. Layouts
increased from zero to one. Median frame intervals were 16.7 ms in both.
Release uses compositor animation with sampled spring keyframes. A second
touch can interrupt the spring and pick up its current position.
