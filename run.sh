#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")"
config="${1:-config.json}"
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --parallel
npm --prefix frontend ci
npm --prefix frontend run build
exec ./build/fh6 "$config"
