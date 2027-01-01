#!/bin/sh
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
build=${BUILD_DIR:-"$root/build/release"}
prefix="$HOME/.local"
cmake -S "$root" -B "$build" -DCMAKE_BUILD_TYPE=Release
cmake --build "$build" --config Release --parallel "${JOBS:-2}"
cmake --install "$build" --config Release --prefix "$prefix"
systemctl --user daemon-reload
systemctl --user enable plastictreed.service
systemctl --user restart plastictreed.service
systemctl --user --no-pager status plastictreed.service
