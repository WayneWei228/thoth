#!/bin/bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"
PORT=7878; CONFIG=release; INSTALL=1; BUNDLE=""; ARCH=""
while [ $# -gt 0 ]; do
  case "$1" in
    --no-install) INSTALL=0 ;;
    --bundle) BUNDLE="${2:?--bundle needs a folder}"; INSTALL=0; shift ;;
    --arch) ARCH="${2:?--arch needs arm64 or x86_64}"; shift ;;
    *) CONFIG="$1" ;;
  esac
  shift
done
LEGACY_BUNDLE_ID="${THOTH_LEGACY_BUNDLE_ID:-}"
NAME="Thoth"; BUNDLE_ID="com.claudepanel.app"; EXE="ClaudePanel"; SCHEME="claudepanel"

cd "$HERE"
BUILD=(swift build -c "$CONFIG")
[ -n "$ARCH" ] && BUILD+=(--arch "$ARCH" -Xswiftc -runtime-compatibility-version -Xswiftc none)
if ! xcrun -f metal >/dev/null 2>&1 && swift build --help 2>/dev/null | grep -q -E '^ +native '; then
  BUILD+=(--build-system native)
fi
"${BUILD[@]}"
BIN="$("${BUILD[@]}" --show-bin-path)/ClaudePanel"

APP="$HERE/build/$NAME.app"
[ -n "$BUNDLE" ] && APP="$BUNDLE/$NAME.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/$EXE"
[ -f "$HERE/Resources/AppIcon.icns" ] && cp "$HERE/Resources/AppIcon.icns" "$APP/Contents/Resources/"
mkdir -p "$APP/Contents/Resources/fonts" && cp "$REPO/public/fonts/instrument-serif-latin-400-normal.woff2" "$APP/Contents/Resources/fonts/"
VERSION="$(node -p "require('$REPO/package.json').version" 2>/dev/null || echo 0.0.0)"
read -r SOURCE COMMIT < <(node "$REPO/scripts/app-source.ts" "$REPO" 2>/dev/null || echo "- -")
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>$NAME</string>
  <key>CFBundleDisplayName</key><string>$NAME</string>
  <key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
  <key>CFBundleExecutable</key><string>$EXE</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$(date +%Y%m%d%H%M)</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>NSDesktopFolderUsageDescription</key><string>Your Claude sessions in Thoth work in the folders you choose. Allow this so sessions in your Desktop folder can read and change their files.</string>
  <key>NSDocumentsFolderUsageDescription</key><string>Your Claude sessions in Thoth work in the folders you choose. Allow this so sessions in your Documents folder can read and change their files.</string>
  <key>NSDownloadsFolderUsageDescription</key><string>Your Claude sessions in Thoth work in the folders you choose. Allow this so sessions in your Downloads folder can read and change their files.</string>
  <key>NSMicrophoneUsageDescription</key><string>Thoth uses the microphone so you can dictate a message. The recording is sent to the speech server you set in Settings.</string>
  <key>NSLocalNetworkUsageDescription</key><string>Thoth lets your other devices reach this Mac on the same Wi-Fi (only when you turn on remote access).</string>
  <key>CCPanelRepo</key><string>$( [ -z "$BUNDLE" ] && printf '%s' "$REPO" )</string>
  <key>CCPanelSource</key><string>${SOURCE#-}</string>
  <key>CCPanelCommit</key><string>${COMMIT#-}</string>
  <key>CCPanelPort</key><string>$PORT</string>
  <key>CCPanelURLScheme</key><string>$SCHEME</string>
$( [ -n "$LEGACY_BUNDLE_ID" ] && printf '  <key>CCPanelLegacyDefaults</key><string>%s</string>' "$LEGACY_BUNDLE_ID" )
  <key>CFBundleURLTypes</key><array><dict>
    <key>CFBundleURLName</key><string>$BUNDLE_ID</string>
    <key>CFBundleURLSchemes</key><array><string>$SCHEME</string></array>
  </dict></array>
</dict></plist>
PLIST
if [ -n "$BUNDLE" ]; then
  codesign --force --sign - "$APP"
  echo "Built $APP ($("${BUILD[@]}" --show-bin-path | grep -o '[a-z0-9_]*-apple-macosx' || echo native), for a bundle)"
  exit 0
fi
if [ "$INSTALL" = 0 ]; then
  "$HERE/sign-app.sh" "$APP"
else
  "$HERE/sign-app.sh" "$APP" "$HOME/Applications/$NAME.app"
fi
if [ "$INSTALL" = 0 ]; then
  echo "Built $APP (port $PORT, not installed)"
  exit 0
fi
mkdir -p "$HOME/Applications"
rm -rf "$HOME/Applications/$NAME.app"
rm -rf "$HOME/Applications/Claude Panel.app"
cp -R "$APP" "$HOME/Applications/"
echo "Installed $HOME/Applications/$NAME.app"
