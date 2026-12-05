#!/bin/bash
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BUNDLE="$(cd "$ROOT/.." && pwd)"
OS="$(uname -s)"
DEV=0
ORIG_PATH="$PATH"
say() { printf '%s\n' "$*"; }
step() { printf '\n== %s\n' "$*"; }
die() { printf '\nInstall stopped: %s\n' "$*"; exit 1; }
for a in "$@"; do
  case "$a" in --dev) DEV=1 ;; *) die "unknown option: $a (the only option is --dev)" ;; esac
done
[ -e "$ROOT/.git" ] && DEV=1
if [ "$DEV" = 0 ] && [ ! -f "$BUNDLE/bundle.json" ]; then
  die "this copy is neither a Thoth bundle nor a git checkout. Install Thoth with the one-line command from the project's Releases page (curl -fsSL <address>/install.sh | bash), or run this with --dev for a development install."
fi
mkdir -p "$HOME/.local/bin"
python_ok() {
  local p; p="$(command -v python3 2>/dev/null)" || return 1
  if [ "$OS" = Darwin ] && [ "$p" -ef /usr/bin/python3 ] && ! xcode-select -p >/dev/null 2>&1; then return 1; fi
  "$p" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' >/dev/null 2>&1
}
node_ok() { "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=18)?0:1)' 2>/dev/null; }

step "1/5 The programs Thoth runs"
if [ "$DEV" = 1 ]; then
  NODE="$(command -v node 2>/dev/null || true)"
  [ -n "$NODE" ] && node_ok "$NODE" || die "a development install needs Node.js 22.18 or newer on the PATH (https://nodejs.org)."
  command -v tmux >/dev/null 2>&1 || die "a development install needs tmux (macOS: brew install tmux; Linux: your package manager)."
  python_ok || die "a development install needs python3 3.9 or newer."
  say "Node.js $("$NODE" --version), $(tmux -V), $(python3 -V)"
else
  NODE="$BUNDLE/node/bin/node"
  [ -x "$NODE" ] && node_ok "$NODE" || die "the bundle's Node.js does not run ($NODE). Run the one-line install again."
  link_tool() {
    local own="$HOME/.local/bin/$1"
    if [ -L "$own" ] && [ "$(readlink "$own")" = "$2" ]; then say "$1: the bundle's ($2)"; return 0; fi
    case "$1" in python3) python_ok && { say "python3: $(command -v python3)"; return 0; } ;; *) command -v "$1" >/dev/null 2>&1 && { say "$1: $(command -v "$1")"; return 0; } ;; esac
    [ -x "$2" ] || die "the bundle has no $1 ($2). Run the one-line install again."
    ln -sf "$2" "$own" && say "$1: the bundle's ($own)"
  }
  [ "$OS" = Darwin ] || [ "$OS" = Linux ] || die "this bundle is for macOS or Linux."
  link_tool tmux "$BUNDLE/tools/bin/tmux"
  link_tool python3 "$BUNDLE/python/bin/python3"
  say "Node.js $("$NODE" --version) (the bundle's)"
fi
export PATH="$(dirname "$NODE"):$HOME/.local/bin:$PATH"

step "2/5 Thoth's files"
cd "$ROOT" || die "cannot open $ROOT"
if [ "$DEV" = 1 ]; then
  verb=ci; [ -d node_modules ] && verb=install
  say "A development copy: every package, the tools of the development too (npm $verb)."
  npm "$verb" --no-audit --no-fund --loglevel=error || die "npm $verb failed (see the lines above)."
  if [ -e "$ROOT/.git" ] && [ -d "$ROOT/scripts/hooks" ]; then git -C "$ROOT" config core.hooksPath scripts/hooks; fi
else
  [ -d "$ROOT/node_modules/node-pty" ] || die "the bundle has no packages. Run the one-line install again."
  say "Thoth $(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$BUNDLE/bundle.json" | head -1) for $(sed -n 's/.*"platform": *"\([^"]*\)".*/\1/p' "$BUNDLE/bundle.json" | head -1), with its packages."
fi
ln -sf "$ROOT/bin/thoth" "$HOME/.local/bin/thoth"
OLD_CMD="$HOME/.local/bin/cc-panel"
if [ -L "$OLD_CMD" ]; then
  case "$(readlink "$OLD_CMD")" in */bin/cc-panel|*/bin/thoth) rm -f "$OLD_CMD" && say "The command is now 'thoth'. Removed the old link ~/.local/bin/cc-panel." ;; esac
fi
mkdir -p "$HOME/.claude/commands"
ln -sf "$ROOT/claude-commands/panel.md" "$HOME/.claude/commands/panel.md"
case ":$ORIG_PATH:" in *":$HOME/.local/bin:"*) ;; *)
  case "$(basename "${SHELL:-}")" in
    zsh) rc="$HOME/.zshrc" ;;
    bash) rc="$HOME/.bashrc"; [ "$OS" = Darwin ] && rc="$HOME/.bash_profile" ;;
    *) rc="$HOME/.profile" ;;
  esac
  if ! grep -qs '\.local/bin' "$rc"; then
    printf '\n# added by the Thoth installer: thoth, claude and their tools\nexport PATH="$HOME/.local/bin:$PATH"\n' >> "$rc" \
      && say "Added ~/.local/bin to your PATH in $rc (new terminals have the command 'thoth')."
  fi ;;
esac

step "3/5 Desktop app"
APP="$HOME/Applications/Thoth.app"
if [ "$OS" != Darwin ]; then
  say "No desktop app on $OS: the panel runs as a web page (on this machine or from your laptop)."
elif [ "$DEV" = 1 ]; then
  if xcode-select -p >/dev/null 2>&1 && command -v swift >/dev/null; then
    if "$ROOT/macos/build-app.sh"; then "$ROOT/scripts/restart-app.sh"
    else say "The Mac app did not build; the web panel still works ('thoth web')."; fi
  else say "The Mac app is built from source in a development copy: install the Command Line Tools (xcode-select --install), then run this again. The web panel works without it: 'thoth web'."; fi
elif [ -d "$BUNDLE/Thoth.app" ]; then
  if "$ROOT/macos/sign-app.sh" "$BUNDLE/Thoth.app" "$APP"; then
    mkdir -p "$HOME/Applications" && rm -rf "$APP" "$HOME/Applications/Claude Panel.app" \
      && cp -R "$BUNDLE/Thoth.app" "$APP" && rm -rf "$BUNDLE/Thoth.app" && say "Installed $APP" \
      || die "cannot write $APP"
    "$ROOT/scripts/restart-app.sh" >/dev/null 2>&1 || true
  else
    say "The Mac app was not replaced: the installed one keeps its signature and permissions (see the lines above)."
  fi
else
  say "This bundle has no Mac app; the web panel works: 'thoth web'."
fi

step "4/5 Claude Code"
claude_bin() { command -v claude 2>/dev/null || { [ -x "$HOME/.local/bin/claude" ] && echo "$HOME/.local/bin/claude"; }; }
if c="$(claude_bin)"; then
  say "Claude Code found: $c"
else
  say "Claude Code is not installed. Installing it with its official installer (claude.ai/install.sh)..."
  if curl -fsSL --proto '=https' --tlsv1.2 --connect-timeout 20 --max-time 120 https://claude.ai/install.sh | bash && claude_bin >/dev/null; then
    say "Claude Code installed: $(claude_bin)"
  else
    say "Claude Code did not install (see the lines above). Thoth's setup page shows how to install it."
  fi
fi

step "5/5 Starting Thoth"
brain_up() { curl -sf --max-time 2 "http://127.0.0.1:${CC_BRAIN_PORT:-7879}/api/health" 2>/dev/null | grep -q '"ok"'; }
if [ "$DEV" = 0 ] && "$ROOT/bin/thoth" services install; then
  say "The server and the brain run as services (thoth services status)."
else
  CC_PANEL_NO_OPEN=1 "$ROOT/bin/thoth" web >/dev/null
  brain_up || "$ROOT/scripts/services.sh" doctor --fix >/dev/null 2>&1 || true
  if brain_up; then say "The server and the brain are running. To keep them running after a reboot: thoth services install"
  else say "The server is running; the brain did not start. Run: thoth doctor"; fi
fi
if [ "$OS" = Darwin ] && [ -d "$APP" ] && [ -z "${SSH_CONNECTION:-}" ] && [ -z "${CC_PANEL_NO_OPEN:-}" ]; then
  open "$APP" 2>/dev/null || "$ROOT/bin/thoth" web
else
  "$ROOT/bin/thoth" web
fi
say "Installed. The setup page connects your devices and the brain."
