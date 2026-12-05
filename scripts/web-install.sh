#!/bin/bash
set -u
BASE="${THOTH_BUNDLE_BASE:-@BUNDLE_BASE@}"
SHARE="$HOME/.local/share/claude-panel"
PARTS="app node python tools Thoth.app bundle.json"
RC_MARK='# added by the Thoth installer: thoth, claude and their tools'
RC_LINE='export PATH="$HOME/.local/bin:$PATH"'
die() { printf '\nInstall stopped: %s\n' "$*"; exit 1; }

stop_own_brain() {
  local pid
  for pid in $(lsof -ti "tcp:${CC_BRAIN_PORT:-7879}" -sTCP:LISTEN 2>/dev/null; ss -ltnpH "sport = :${CC_BRAIN_PORT:-7879}" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2); do
    ps -p "$pid" -o command= 2>/dev/null | grep -q "$SHARE/app/brain/brain.py" && kill "$pid" 2>/dev/null
  done
}

own_listeners() {
  local port pid
  for port in "${CC_PANEL_PORT:-7878}" "${CC_BRAIN_PORT:-7879}"; do
    for pid in $(lsof -ti "tcp:$port" -sTCP:LISTEN 2>/dev/null; ss -ltnpH "sport = :$port" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2); do
      ps -p "$pid" -o command= 2>/dev/null | grep -qF "$SHARE/" && echo "$pid"
    done
  done | sort -u
}

ours() { [ -L "$1" ] && case "$(readlink "$1")" in "$SHARE"/*) true ;; *) false ;; esac; }

uninstall() {
  printf '== Removing Thoth\n'
  local svc="$SHARE/app/scripts/services.sh" old rc p kept=0 found=0
  leftovers() { for p in $PARTS new app.new app.thoth-old app.thoth-new app.thoth-lock; do [ -e "$SHARE/$p" ] || [ -e "$SHARE/$p.old" ] && return 0; done; return 1; }
  leftovers && found=1
  [ -x "$svc" ] && "$svc" uninstall </dev/null
  for old in "$SHARE/app/bin/thoth" "$SHARE/app/bin/cc-panel"; do
    [ -x "$old" ] && { "$old" stop </dev/null || true; break; }
  done
  stop_own_brain
  local pids
  pids="$(own_listeners)"
  if [ -n "$pids" ]; then
    found=1
    kill $pids 2>/dev/null
    for _ in $(seq 1 25); do [ -z "$(own_listeners)" ] && break; sleep 0.2; done
    if [ -n "$(own_listeners)" ]; then
      printf '\nUninstall stopped: the Thoth server or brain (pid %s) is still running. Stop it, then run this again.\n' "$(own_listeners | tr '\n' ' ')"
      return 1
    fi
  fi
  local app="$HOME/Applications/Thoth.app" id=""
  if [ "$(uname -s)" = Darwin ] && [ -f "$app/Contents/Info.plist" ]; then
    id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist" 2>/dev/null)"
    if [ "$id" = com.claudepanel.app ]; then
      found=1
      app_pids() { ps -axo pid=,command= | awk -v pre="$app/Contents/MacOS/" '{ pid = $1; sub(/^ *[0-9]+ /, ""); if (index($0, pre) == 1) print pid }'; }
      if [ -n "$(app_pids)" ]; then
        kill $(app_pids) 2>/dev/null
        for _ in $(seq 1 25); do [ -z "$(app_pids)" ] && break; sleep 0.2; done
        [ -n "$(app_pids)" ] && kill -9 $(app_pids) 2>/dev/null
      fi
      local e
      for e in "$app"/Contents/* "$app"/Contents/.[!.]* "$app"/* "$app"/.[!.]*; do
        [ -e "$e" ] || [ -L "$e" ] || continue
        case "$e" in "$app/Contents"|"$app/Contents/Info.plist") ;; *) rm -rf "$e" ;; esac
      done
      if [ -z "$(find "$app" -mindepth 1 ! -path "$app/Contents" ! -path "$app/Contents/Info.plist" 2>/dev/null | head -1)" ] \
        && rm -rf "$app" && [ ! -e "$app" ]; then printf 'Removed %s\n' "$app"
      else printf 'Could not remove %s.\n' "$app"; kept=1; fi
    fi
  fi
  for p in "$HOME/.local/bin/thoth" "$HOME/.local/bin/cc-panel" "$HOME/.local/bin/tmux" "$HOME/.local/bin/python3" "$HOME/.claude/commands/panel.md"; do
    if ours "$p"; then found=1; rm -f "$p"; [ -L "$p" ] && { printf 'Could not remove %s.\n' "$p"; kept=1; }; fi
  done
  for p in $PARTS new; do rm -rf "${SHARE:?}/$p" "$SHARE/$p.old"; done
  rm -rf "$SHARE/app.new" "$SHARE/app.thoth-old" "$SHARE/app.thoth-new" "$SHARE/app.thoth-lock"
  rmdir "$SHARE" 2>/dev/null
  leftovers && kept=1
  [ "$kept" = 0 ] && [ -e "$SHARE" ] && printf 'Kept %s: it holds files this installer did not put there.\n' "$SHARE"
  if { [ ! -e "$HOME/.local/bin" ] || { [ -d "$HOME/.local/bin" ] && [ -z "$(ls -A "$HOME/.local/bin")" ]; }; }; then
    for rc in "$HOME/.zshrc" "$HOME/.bashrc" "$HOME/.bash_profile" "$HOME/.profile"; do
      [ -f "$rc" ] && grep -qxF "$RC_MARK" "$rc" || continue
      awk -v mark="$RC_MARK" -v line="$RC_LINE" '
        { l[NR] = $0 }
        END {
          for (i = 1; i <= NR; i++) {
            if (l[i] == mark && l[i + 1] == line) { if (n > 0 && out[n] == "") n--; i++; continue }
            out[++n] = l[i]
          }
          for (i = 1; i <= n; i++) print out[i]
        }' "$rc" > "$rc.thoth-tmp" || { rm -f "$rc.thoth-tmp"; printf 'Could not remove the PATH lines of the Thoth installer from %s.\n' "$rc"; kept=1; continue; }
      if cmp -s "$rc" "$rc.thoth-tmp"; then rm -f "$rc.thoth-tmp"; continue; fi
      found=1
      if cat "$rc.thoth-tmp" > "$rc"; then printf 'Removed the PATH lines of the Thoth installer from %s\n' "$rc"
      else printf 'Could not remove the PATH lines of the Thoth installer from %s.\n' "$rc"; kept=1; fi
      rm -f "$rc.thoth-tmp"
    done
    [ "$kept" = 0 ] && [ "$found" = 1 ] && [ -d "$HOME/.local/bin" ] && rmdir "$HOME/.local/bin"
  fi
  if [ "$found" = 0 ]; then printf 'Thoth is not installed in %s.\n' "$SHARE"; return 0; fi
  if [ "$kept" = 1 ]; then
    printf '\nUninstall stopped: some files could not be removed (see above, and %s). Close what uses them, then run this again.\n' "$SHARE"
    return 1
  fi
  printf 'Thoth is removed. Your settings and sessions stay in %s/.config/cc-panel and the brain'"'"'s data in %s/.config/cc-brain; delete those folders to remove them too.\n' "$HOME" "$HOME"
  printf 'Claude Code stays installed. Sessions that still run keep running in tmux, without the brain tools and the prompt hook: end them, or start them again in Thoth after a new install.\n'
}

main() {
  local setup=() remove=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --uninstall) remove=1; shift ;;
      --join|--hub|--name)
        [ $# -ge 2 ] && [ -n "$2" ] && [ "${2#--}" = "$2" ] || die "$1 needs a value."
        setup+=("$1" "$2"); shift 2 ;;
      *) die "unknown option: $1 (use --join <code> --hub <brain address> [--name <name>], or --uninstall)" ;;
    esac
  done
  if [ "$remove" = 1 ]; then
    [ ${#setup[@]} -eq 0 ] || die "--uninstall cannot be used with --join, --hub or --name."
    uninstall; return $?
  fi
  case " ${setup[*]-} " in *" --hub "*) ;; *" --join "*|*" --name "*) die "--join and --name need --hub <brain address>." ;; esac
  case "$BASE" in
    @*@) die "this copy of the installer has no download address. Get install.sh from the project's Releases page, or set THOTH_BUNDLE_BASE to the address of the bundles." ;;
  esac
  BASE="${BASE%/}"
  local secure=(--proto '=https' --proto-redir '=https' --tlsv1.2)
  case "$BASE" in
    *@*) die "the download address must not hold a user name ($BASE)." ;;
    https://*) ;;
    file://*) secure=() ;;
    http://127.0.0.1|http://127.0.0.1/*|http://127.0.0.1:[0-9]*|http://localhost|http://localhost/*|http://localhost:[0-9]*) secure=() ;;
    *) die "the download address must start with https:// ($BASE)." ;;
  esac
  command -v curl >/dev/null 2>&1 || die "'curl' is missing. Install it, then run this again."
  command -v tar >/dev/null 2>&1 || die "'tar' is missing. Install it, then run this again."

  local plat
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) plat=darwin-arm64 ;;
    Darwin-x86_64) plat=darwin-x64 ;;
    Linux-x86_64) plat=linux-x64 ;;
    Linux-aarch64|Linux-arm64) plat=linux-arm64 ;;
    *) die "there is no Thoth bundle for $(uname -s) $(uname -m) (macOS and Linux on x86_64 or arm64; Windows: install.ps1)." ;;
  esac

  local want got file="thoth-$plat.tar.gz"
  tmp="$(mktemp -d)" || die "cannot make a temporary folder."
  trap 'rm -rf "$tmp"' EXIT
  printf '== Downloading Thoth for %s\n' "$plat"
  curl -fSL ${secure[@]+"${secure[@]}"} --connect-timeout 20 --speed-limit 1024 --speed-time 60 --progress-bar "$BASE/$file" -o "$tmp/$file" || die "the download failed: $BASE/$file
  Check the internet connection and try again."
  want="$(curl -fsSL ${secure[@]+"${secure[@]}"} --connect-timeout 20 --max-time 60 "$BASE/$file.sha256" 2>/dev/null | awk 'NR==1 {print $1}')"
  [ -n "$want" ] || die "the checksum file is missing: $BASE/$file.sha256"
  if command -v sha256sum >/dev/null 2>&1; then got="$(sha256sum "$tmp/$file" | awk '{print $1}')"
  else got="$(shasum -a 256 "$tmp/$file" | awk '{print $1}')"; fi
  [ "$got" = "$want" ] || die "the download does not match its checksum. Nothing was installed. Try again."

  mkdir -p "$SHARE" || die "cannot write to $SHARE"
  rm -rf "$SHARE/new" && mkdir "$SHARE/new" || die "cannot write to $SHARE"
  tar xzf "$tmp/$file" -C "$SHARE/new" --strip-components 1 || die "the bundle did not unpack."
  [ -f "$SHARE/new/app/scripts/install.sh" ] && [ -f "$SHARE/new/bundle.json" ] || die "the download is not a Thoth bundle."

  if [ -d "$SHARE/app" ]; then
    printf '== Updating the copy in %s\n' "$SHARE"
    for old in "$SHARE/app/bin/thoth" "$SHARE/app/bin/cc-panel"; do
      [ -x "$old" ] && { "$old" stop >/dev/null 2>&1 </dev/null || true; break; }
    done
    local svc="$SHARE/app/scripts/services.sh"
    if [ -x "$svc" ] && "$svc" installed >/dev/null 2>&1 </dev/null; then
      "$svc" ctl stop brain >/dev/null 2>&1 </dev/null || true
    else
      stop_own_brain
    fi
  fi
  local p
  for p in $PARTS; do
    rm -rf "$SHARE/$p.old"
    if [ -e "$SHARE/$p" ]; then mv "$SHARE/$p" "$SHARE/$p.old" || die "cannot replace $SHARE/$p"; fi
    if [ -e "$SHARE/new/$p" ]; then mv "$SHARE/new/$p" "$SHARE/$p" || die "cannot write $SHARE/$p"; fi
  done
  for p in $PARTS; do rm -rf "$SHARE/$p.old"; done
  rm -rf "$SHARE/new"

  if [ ${#setup[@]} -eq 0 ]; then bash "$SHARE/app/scripts/install.sh" </dev/null; return; fi
  CC_PANEL_NO_OPEN=1 bash "$SHARE/app/scripts/install.sh" </dev/null || exit $?
  printf '\n== Joining your cloud brain\n'
  "$SHARE/app/bin/thoth" setup "${setup[@]}" </dev/null
}
main "$@"
