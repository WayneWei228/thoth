#!/bin/bash
set -u
BUNDLE_URL="${CC_PANEL_BUNDLE_URL:-@BUNDLE_URL@}"
die() { printf '\nInstall stopped: %s\n' "$*"; exit 1; }

main() {
  case "$BUNDLE_URL" in
    @*@) die "this copy of the installer has no download address. Get brain-install.sh from the project's Releases page, or set CC_PANEL_BUNDLE_URL to the address of claude-panel.tgz." ;;
  esac
  [ "$(id -u)" = 0 ] || die "run it as root: curl -fsSL <address>/brain-install.sh | sudo bash -s -- <options>"
  command -v curl >/dev/null 2>&1 || die "'curl' is missing. Install it (sudo apt-get install -y curl), then run this again."
  command -v tar >/dev/null 2>&1 || die "'tar' is missing. Install it, then run this again."

  local want got
  tmp="$(mktemp -d)" || die "cannot make a temporary folder."
  trap 'rm -rf "$tmp"' EXIT

  printf '== Downloading the Thoth brain\n'
  curl -fsSL "$BUNDLE_URL" -o "$tmp/bundle.tgz" || die "the download failed: $BUNDLE_URL"
  want="$(curl -fsSL "$BUNDLE_URL.sha256" 2>/dev/null | awk 'NR==1 {print $1}')"
  [ -n "$want" ] || die "the checksum file is missing: $BUNDLE_URL.sha256"
  got="$(sha256sum "$tmp/bundle.tgz" | awk '{print $1}')"
  [ "$got" = "$want" ] || die "the download does not match its checksum. Nothing was installed. Try again."
  mkdir "$tmp/src" && tar xzf "$tmp/bundle.tgz" -C "$tmp/src" --strip-components 1 || die "the bundle did not unpack."
  [ -f "$tmp/src/brain/deploy/install-server.sh" ] || die "the download is not a Thoth bundle."

  bash "$tmp/src/brain/deploy/install-server.sh" "$@"
}

main "$@"
