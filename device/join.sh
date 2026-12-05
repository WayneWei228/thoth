#!/bin/sh
set -eu
HUB="__HUB__"
CODE=""; NAME=""
for a in "$@"; do
  if [ -z "$CODE" ] && printf '%s' "$a" | grep -Eq '^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}(-[A-Za-z0-9]{2})?$'; then CODE="$a"
  elif [ -z "$NAME" ]; then NAME="$a"; fi
done
case "$HUB" in http://*|https://*) ;; *) echo "The brain's address is missing. Copy the whole command from the setup page again."; exit 2 ;; esac
[ -n "$CODE" ] || { echo "Usage: sh join.sh <code> [name]   (the code is on the setup page)"; exit 2; }
PY=$(command -v python3) || { echo "python3 is missing. Install it (macOS: xcode-select --install; Ubuntu: sudo apt-get install -y python3) and run the command again."; exit 1; }
"$PY" -c 'import json, ssl, urllib.request' >/dev/null 2>&1 || { echo "python3 ($PY) is on this computer but does not run. Install it (macOS: xcode-select --install, wait until it is done; Ubuntu: sudo apt-get install -y python3) and run the command again."; exit 1; }
D="$HOME/.cc-brain"; mkdir -p "$D"
curl -fsSL "$HUB/device/collector.py" -o "$D/collector.py"
curl -fsSL "$HUB/device/device_agent.py" -o "$D/device_agent.py"
schedule() {
  if [ -z "${CC_DEVICE_NO_SCHEDULE:-}" ]; then
    if [ "$(uname -s)" = Darwin ]; then
      L="com.claudepanel.device-agent"; EV=""; IV=300
      if [ -n "${CC_DEVICE_TEST_LABEL:-}" ]; then
        L="$L.$CC_DEVICE_TEST_LABEL"; IV="${CC_DEVICE_TEST_INTERVAL:-300}"
        EV="<key>EnvironmentVariables</key><dict><key>HOME</key><string>$HOME</string>${SSL_CERT_FILE:+<key>SSL_CERT_FILE</key><string>$SSL_CERT_FILE</string>}</dict>"
      fi
      P="$HOME/Library/LaunchAgents/$L.plist"; mkdir -p "$(dirname "$P")"
      cat > "$P" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
    <key>Label</key><string>$L</string>
    <key>ProgramArguments</key><array><string>$PY</string><string>$D/device_agent.py</string><string>push</string></array>
    <key>StartInterval</key><integer>$IV</integer><key>RunAtLoad</key><true/>
    <key>StandardOutPath</key><string>$D/device-agent.log</string><key>StandardErrorPath</key><string>$D/device-agent.log</string>
    $EV
</dict></plist>
PL
      launchctl bootout "gui/$(id -u)/$L" 2>/dev/null || true
      ERR=$(launchctl bootstrap "gui/$(id -u)" "$P" 2>&1) || { echo "Could not start the schedule (launchctl: $ERR). Paired, but sessions are sent only when you run: $PY $D/device_agent.py push"; exit 1; }
    else
      command -v crontab >/dev/null || { echo "crontab is missing (Ubuntu: sudo apt-get install -y cron). Paired. Sessions are sent once now; after that only when you run: python3 $D/device_agent.py push"; return 1; }
      { crontab -l 2>/dev/null | grep -v 'device_agent.py push' || true; echo "*/5 * * * * $PY $D/device_agent.py push >> $D/device-agent.log 2>&1"; } | crontab -
      crontab -l 2>/dev/null | grep -q 'device_agent.py push' || { echo "Could not add the schedule to crontab. Paired, but sessions are sent only when you run: python3 $D/device_agent.py push"; exit 1; }
    fi
    echo "Sessions are sent every 5 minutes (log: $D/device-agent.log)."
  fi
}
RC=0
"$PY" "$D/device_agent.py" join "$HUB" ${CODE:+"$CODE"} ${NAME:+--name "$NAME"} --no-wait || RC=$?
SCHED=0
if [ "$RC" = 6 ]; then schedule || SCHED=1; "$PY" "$D/device_agent.py" wait
elif [ "$RC" != 0 ]; then exit "$RC"
else schedule || SCHED=1; fi
"$PY" "$D/device_agent.py" push
exit "$SCHED"
