#!/usr/bin/env bash
# Construit dist/Parade Temps.app (universel arm64 + x86_64) et le signe.
#
# Signature : avec le certificat de signature de code « Parade Temps » du
# trousseau s'il existe (cf. scripts/create-signing-cert.sh). Son identité
# stable fait que macOS garde les permissions Accessibilité et
# Automatisation d'une version à l'autre. Sans lui, signature ad hoc : ça
# marche, mais il faut réautoriser l'app à chaque build.
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION="$(cat VERSION)"
BUILD="$(git rev-list --count HEAD 2>/dev/null || echo 1)"
IDENTITY="${PARADE_SIGN_IDENTITY:-Parade Temps}"
APP="dist/Parade Temps.app"

swift build -c release --arch arm64 --arch x86_64
BIN="$(swift build -c release --arch arm64 --arch x86_64 --show-bin-path)/ParadeTemps"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/ParadeTemps"
sed -e "s/__VERSION__/$VERSION/" -e "s/__BUILD__/$BUILD/" Resources/Info.plist > "$APP/Contents/Info.plist"
[ -f Resources/AppIcon.icns ] && cp Resources/AppIcon.icns "$APP/Contents/Resources/" || true

if security find-identity -v -p codesigning | grep -q "\"$IDENTITY\""; then
  codesign --force --deep --options runtime --entitlements Resources/ParadeTemps.entitlements --sign "$IDENTITY" "$APP"
  echo "Signé avec « $IDENTITY »."
else
  codesign --force --deep --entitlements Resources/ParadeTemps.entitlements --sign - "$APP"
  echo "Certificat « $IDENTITY » absent : signature ad hoc (permissions à réaccorder à chaque build)."
fi
codesign --verify --verbose=1 "$APP"
echo "$APP ($VERSION, build $BUILD)"
