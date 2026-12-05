#!/bin/bash
set -u
umask 077
ROOT="$1" BUNDLE="$2" STATUS="$3" ID="$4" COMMIT="$5" TIME="$6" LABEL="$7" NODE="$8" SPID="$9"
NEW="$ROOT.thoth-new"
OLD="$ROOT.thoth-old"
log() { printf '%s self-update %s: %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$ID" "$*"; }
status() {
  local e
  e=$(printf '%s' "${2:-}" | tr -d '"\\' | tr '\n\r\t' '   ' | cut -c1-300)
  printf '{"id":"%s","state":"%s","error":"%s","commit":"%s"}\n' "$ID" "$1" "$e" "$COMMIT" >"$STATUS.tmp" && mv "$STATUS.tmp" "$STATUS"
}
fail() { log "failed: $1"; status failed "$1"; rm -rf "$NEW"; rm -f "$BUNDLE"; exit 1; }

log "from $(cat "$ROOT/BUILD" 2>/dev/null | cut -c1-12) to ${COMMIT:0:12} in $ROOT (service: ${LABEL:-none})"
status installing
[ -e "$ROOT/.git" ] && fail "this copy is a git checkout"
LOCK="$ROOT.thoth-lock"
if ! mkdir "$LOCK" 2>/dev/null; then
  holder=$(cat "$LOCK/pid" 2>/dev/null)
  if [ -n "$holder" ] && kill -0 "$holder" 2>/dev/null; then
    log "another update runs (pid $holder)"; status failed "another update runs"; rm -f "$BUNDLE"; exit 1
  fi
  log "an old lock (pid ${holder:-none} is gone): taken over"
  rm -rf "$LOCK" && mkdir "$LOCK" || { status failed "cannot take the update lock"; rm -f "$BUNDLE"; exit 1; }
fi
echo $$ >"$LOCK/pid"
trap 'rm -rf "$LOCK"' EXIT
rm -rf "$NEW" "$OLD" && mkdir "$NEW" || fail "cannot write next to $ROOT"
/usr/bin/tar -xzf "$BUNDLE" -C "$NEW" --strip-components 1 --no-same-owner || fail "the bundle did not unpack"
rm -f "$BUNDLE"
[ -f "$NEW/server.ts" ] && [ -f "$NEW/scripts/self-update.sh" ] || fail "the bundle is not a Thoth copy"
printf '%s %s\n' "$COMMIT" "$TIME" >"$NEW/BUILD" || fail "cannot write BUILD"

if [ "$(uname -s)" = Darwin ]; then CLONE=(-Rc); else CLONE=(-R --reflink=auto); fi
copy() { cp "${CLONE[@]}" "$1" "$2" 2>/dev/null || { rm -rf "$2"; cp -R "$1" "$2"; }; }
[ -d "$ROOT/node_modules" ] && { copy "$ROOT/node_modules" "$NEW/node_modules" || fail "cannot copy node_modules"; }
[ -d "$ROOT/macos/.build" ] && mkdir -p "$NEW/macos" && copy "$ROOT/macos/.build" "$NEW/macos/.build"
back() {
  rm -rf "$ROOT" && mv "$OLD" "$ROOT"
}
mv "$ROOT" "$OLD" || fail "cannot move $ROOT"
mv "$NEW" "$ROOT" || { mv "$OLD" "$ROOT"; fail "cannot put the new copy in place"; }
NODE_DIR="$(dirname "$NODE")"
export PATH="$NODE_DIR:$PATH"
if [ -d "$ROOT/node_modules" ] && "$NODE" "$ROOT/scripts/prod-lock.ts" "$OLD/package-lock.json" "$ROOT/package-lock.json" </dev/null; then
  log "new copy in place; the production packages did not change: no npm install"
else
  log "new copy in place; npm install"
  NPM="$NODE_DIR/npm"
  [ -x "$NPM" ] || NPM="npm"
  if ! (cd "$ROOT" && "$NPM" install --omit=dev --no-audit --no-fund --loglevel=error </dev/null); then
    back
    fail "npm install failed: the old copy is back"
  fi
  "$NODE" "$ROOT/scripts/prune-modules.ts" "$ROOT" </dev/null || log "the other systems' node-pty files were not removed"
fi

status restarting
if [[ "$LABEL" == *.service ]]; then
  [ -z "${XDG_RUNTIME_DIR:-}" ] && [ -d "/run/user/$(id -u)" ] && export XDG_RUNTIME_DIR="/run/user/$(id -u)"
  [ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ] && [ -S "${XDG_RUNTIME_DIR:-/nonexistent}/bus" ] && export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
  BRAIN="${LABEL/claude-panel-server/claude-panel-brain}"
  if systemctl --user is-active --quiet "$BRAIN"; then
    log "restarting $BRAIN"
    systemctl --user restart "$BRAIN" || log "the brain unit did not restart"
  fi
  log "restarting $LABEL"
  systemctl --user restart "$LABEL" || fail "systemctl could not restart $LABEL: the new copy is installed and starts at the next restart of the unit"
elif [ -n "$LABEL" ]; then
  DOM="gui/$(id -u)"
  BRAIN="${LABEL/com.claudepanel.server/com.claudepanel.brain}"
  if launchctl print "$DOM/$BRAIN" >/dev/null 2>&1; then
    log "restarting $BRAIN"
    launchctl kickstart -k "$DOM/$BRAIN" || log "the brain job did not restart"
  fi
  log "restarting $LABEL"
  launchctl kickstart -k "$DOM/$LABEL" || fail "launchctl could not restart $LABEL"
else
  log "restarting the server (pid $SPID)"
  ps -p "$SPID" -o command= 2>/dev/null | grep -q 'server\.ts' || SPID=""
  [ -n "$SPID" ] && kill "$SPID" 2>/dev/null
  if [ -n "$SPID" ]; then
    for _ in $(seq 1 50); do kill -0 "$SPID" 2>/dev/null || break; sleep 0.1; done
    kill -0 "$SPID" 2>/dev/null && kill -9 "$SPID" 2>/dev/null
  fi
  (cd "$ROOT" && trap '' HUP && exec "$NODE" "$ROOT/server.ts" >>"$(dirname "$STATUS")/server.log" 2>&1 </dev/null &) >/dev/null 2>&1 </dev/null
fi
log "done; the new server confirms the commit"
