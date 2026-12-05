#!/bin/bash
set -u
APP="${1:-$HOME/Applications/Thoth.app}"
ID="${2:-}"
[ -n "$ID" ] || [ ! -f "$APP/Contents/Info.plist" ] || ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Contents/Info.plist" 2>/dev/null)"
[ -n "$ID" ] || ID=com.claudepanel.app
case "$ID" in *[!A-Za-z0-9.-]*|'') echo "restart-app: bad bundle id" >&2; exit 2 ;; esac
TRIES="${THOTH_QUIT_TRIES:-25}"
case "$TRIES" in *[!0-9]*|'') TRIES=25 ;; esac
running_path() {
  lsappinfo info -only bundlepath "$ID" 2>/dev/null |
    sed -n -e 's/^[[:space:]]*"LSBundlePath"="\(.*\)"[[:space:]]*$/\1/p' -e 's/.*bundle path="\(.*\)".*/\1/p' | head -1
}
real() { (cd -P "$1" 2>/dev/null && pwd) || echo "$1"; }
now="$(running_path)"
[ -n "$now" ] || exit 0
if [ "$(real "$now")" != "$(real "$APP")" ]; then
  echo "Note: a Thoth app from $now is running. It is old code: quit it, then open $APP"
  exit 0
fi
osascript -e 'on run a' -e 'tell application id (item 1 of a) to quit' -e 'end run' "$ID" >/dev/null 2>&1
for _ in $(seq 1 "$TRIES"); do [ -n "$(running_path)" ] || break; sleep 0.2; done
if [ -n "$(running_path)" ]; then
  echo "Note: the Thoth app did not quit and still runs old code: quit it, then open $APP"
  exit 3
fi
if ! open "$APP"; then
  echo "Note: the Thoth app quit but did not open again: open $APP"
  exit 3
fi
echo "Restarted the Thoth app, so it runs the new build."
