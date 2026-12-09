#!/bin/sh
# Builds "Timon Computer Use.app" with swiftc: no Xcode project, no package manifest.
#
#   ./build.sh                       # the host architecture, into ./build
#   OUT_DIR=/tmp/x ./build.sh        # elsewhere
#   ARCHS="arm64 x86_64" ./build.sh  # a universal binary
#   VERSION=1.2.3 ./build.sh         # the version in Info.plist (default: desktop/package.json)
#   SIGN_IDENTITY="Developer ID Application: …" ./build.sh   # default: ad hoc ("-")
#
# The identity is SIGN_IDENTITY, else TIMON_MAC_HELPER_SIGN_IDENTITY (the variable the release and
# `npm run prepare:mac-helper` read), else ad hoc. A real identity signs with the hardened runtime; a
# "Developer ID" one also with a secure timestamp. `desktop/scripts/mac-local-signing-identity.sh` makes a
# stable self-signed identity for a development Mac.
#
# Prints the path of the bundle on its last line.
set -eu

HERE="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="${OUT_DIR:-$HERE/build}"
APP="$OUT_DIR/Timon Computer Use.app"
NAME="timon-computer-use"
ARCHS="${ARCHS:-$(uname -m)}"
SIGN_IDENTITY="${SIGN_IDENTITY:-${TIMON_MAC_HELPER_SIGN_IDENTITY:--}}"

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
if [ "$SIGN_IDENTITY" = "-" ]; then
  # Ad hoc: no hardened runtime, and the grants follow the code hash (they are asked again when it changes).
  CODESIGN_OPTIONS=""
else
  # The hardened runtime for any real identity (notarization needs it); a secure timestamp only for a
  # Developer ID one, since a self-signed identity has no timestamp authority behind it.
  case "$SIGN_IDENTITY" in
    "Developer ID"*) CODESIGN_OPTIONS="--options runtime --timestamp" ;;
    *) CODESIGN_OPTIONS="--options runtime --timestamp=none" ;;
  esac
fi
# shellcheck disable=SC2086
codesign --force $CODESIGN_OPTIONS --sign "$SIGN_IDENTITY" "$APP" >/dev/null || {
  echo "build.sh: codesign failed with identity \"$SIGN_IDENTITY\"." >&2
  exit 1
}

echo "$APP"
