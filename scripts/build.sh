#!/usr/bin/env bash
# Builds standalone apps for every platform into dist/, ready to attach to a GitHub Release.
# Needs Bun (https://bun.sh). Cross-compiles: one machine builds all targets.
#
#   scripts/build.sh            all platforms
#   scripts/build.sh windows    one platform (windows | macos | linux)
set -euo pipefail

cd "$(dirname "$0")/.."
BUN="${BUN:-bun}"
VERSION="$(sed -n "s/^export const VERSION = '\(.*\)';/\1/p" src/main.js)"
ONLY="${1:-all}"
STAGE="dist/stage"

"$BUN" test
rm -rf dist && mkdir -p "$STAGE"

compile() { # target, output file
  "$BUN" build --compile --minify --target="$1" src/main.js --outfile "$2"
}

if [[ "$ONLY" == all || "$ONLY" == windows ]]; then
  dir="$STAGE/windows"
  mkdir -p "$dir"
  compile bun-windows-x64 "$dir/MACD Monitor.exe"
  cp docs/windows-quickstart.txt "$dir/How to use - MACD Monitor.txt"
  (cd "$dir" && zip -q -9 "../../MACD-Monitor-$VERSION-windows-x64.zip" ./*)
fi

if [[ "$ONLY" == all || "$ONLY" == macos ]]; then
  for arch in arm64 x64; do
    dir="$STAGE/macos-$arch"
    mkdir -p "$dir"
    compile "bun-darwin-$arch" "$dir/macd-monitor"
    cp scripts/install-macos.sh scripts/uninstall-macos.sh "$dir/"
    (cd "$dir" && zip -q -9 "../../MACD-Monitor-$VERSION-macos-$arch.zip" ./*)
  done
fi

if [[ "$ONLY" == all || "$ONLY" == linux ]]; then
  dir="$STAGE/linux-x64"
  mkdir -p "$dir"
  compile bun-linux-x64 "$dir/macd-monitor"
  tar -czf "dist/MACD-Monitor-$VERSION-linux-x64.tar.gz" -C "$dir" .
fi

rm -rf "$STAGE"
echo "Built version $VERSION:"
ls -lh dist
