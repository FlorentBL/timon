#!/bin/sh
# Builds "Timon Computer Use.app" with swiftc: no Xcode project, no package manifest.
#
#   ./build.sh                       # the host architecture, into ./build
#   OUT_DIR=/tmp/x ./build.sh        # elsewhere
#   ARCHS="arm64 x86_64" ./build.sh  # a universal binary
#   VERSION=1.2.3 ./build.sh         # the version in Info.plist (default: desktop/package.json)
#   SIGN_IDENTITY="Developer ID Application: …" ./build.sh   # default: ad hoc ("-")
#
# Prints the path of the bundle on its last line. Signing for distribution belongs to the packaging step.
set -eu

HERE="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="${OUT_DIR:-$HERE/build}"
APP="$OUT_DIR/Timon Computer Use.app"
NAME="timon-computer-use"
ARCHS="${ARCHS:-$(uname -m)}"
SIGN_IDENTITY="${SIGN_IDENTITY:--}"

if [ "$(uname -s)" != "Darwin" ]; then echo "build.sh: macOS only." >&2; exit 1; fi
command -v swiftc >/dev/null 2>&1 || { echo "build.sh: swiftc not found (install the Xcode command line tools)." >&2; exit 1; }

VERSION="${VERSION:-$(sed -n 's/^  "version": "\([^"]*\)".*/\1/p' "$HERE/../../package.json" | head -n 1)}"
VERSION="${VERSION:-0.0.0}"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

SLICES=""
for ARCH in $ARCHS; do
  SLICE="$OUT_DIR/$NAME-$ARCH"
  # Swift 5 language mode: the helper is plain threads and C APIs, which strict concurrency would only fight.
  swiftc -O -swift-version 5 -target "$ARCH-apple-macosx13.0" -o "$SLICE" "$HERE"/Sources/*.swift
  SLICES="$SLICES $SLICE"
done
# shellcheck disable=SC2086
if [ "$(echo $SLICES | wc -w)" -eq 1 ]; then mv $SLICES "$APP/Contents/MacOS/$NAME"; else lipo -create $SLICES -output "$APP/Contents/MacOS/$NAME"; rm -f $SLICES; fi

sed "s/@VERSION@/$VERSION/g" "$HERE/Info.plist" > "$APP/Contents/Info.plist"
plutil -lint "$APP/Contents/Info.plist" >/dev/null
codesign --force --sign "$SIGN_IDENTITY" "$APP" >/dev/null 2>&1

echo "$APP"
