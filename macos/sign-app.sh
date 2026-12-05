#!/bin/bash
set -u
APP="${1:?usage: sign-app.sh <built app> [<installed app>]}"
INSTALLED="${2:-}"
HERE="$(cd "$(dirname "$0")" && pwd)"
SIGN_NAME="${THOTH_SIGN_IDENTITY:-Thoth Local Signing}"
identity() { security find-identity -p codesigning 2>/dev/null | grep -F "\"$SIGN_NAME\"" | awk 'NR==1{print $2}'; }

SIGN_HASH="$(identity)"
if [ -z "$SIGN_HASH" ] && [ -n "$INSTALLED" ] && [ "${THOTH_SIGN_CREATE:-1}" != 0 ]; then
  echo "sign-app: no \"$SIGN_NAME\" identity yet: making it once (scripts/signing-identity.sh)"
  KEYTMP="$(mktemp -d)"
  trap 'rm -rf "$KEYTMP"' EXIT
  trap 'exit 1' INT TERM HUP
  THOTH_SIGN_TMP="$KEYTMP" perl -MTime::HiRes=alarm,sleep -e '
    my $t = shift; $t = 60 unless $t > 0;
    my $p; my $stop = sub {
      exit 1 unless $p;
      kill "CONT", -$p; kill "TERM", -$p;
      for (1 .. 30) { last if waitpid($p, 1) == $p; sleep 0.1 }
      kill "KILL", -$p; waitpid($p, 0); exit 124;
    };
    $SIG{ALRM} = $SIG{INT} = $SIG{TERM} = $SIG{HUP} = $stop;
    $p = fork; die "fork: $!\n" unless defined $p;
    if ($p == 0) { setpgrp(0, 0); exec @ARGV; exit 127 }
    setpgrp($p, $p);
    alarm $t; waitpid($p, 0); exit(($? & 127) ? 1 : $? >> 8)' \
    "${THOTH_SIGN_CREATE_SECONDS:-60}" "$HERE/../scripts/signing-identity.sh" </dev/null \
    || echo "sign-app: the identity could not be made"
  rm -rf "$KEYTMP"
  SIGN_HASH="$(identity)"
fi
if [ -n "$SIGN_HASH" ] && perl -e 'alarm 30; exec @ARGV' codesign --force --deep --sign "$SIGN_HASH" "$APP" >/dev/null 2>&1; then
  echo "Signed with \"$SIGN_NAME\""
  exit 0
fi
codesign --force --sign - "$APP" >/dev/null 2>&1 || true
if [ -n "$INSTALLED" ] && [ -d "$INSTALLED" ] && codesign -d -r- "$INSTALLED" 2>&1 | grep -q 'certificate leaf' \
  && [ "${THOTH_SIGN_ADHOC_OK:-}" != 1 ]; then
  echo "sign-app: this build could not be signed with \"$SIGN_NAME\" (a locked keychain?), and $INSTALLED is signed with a certificate."
  echo "  Not installed: an ad-hoc build in its place would lose the app's permissions (Accessibility, Screen Recording)."
  echo "  Unlock the keychain (log in at this Mac) and build again, or set THOTH_SIGN_ADHOC_OK=1 to install it anyway."
  exit 4
fi
echo "build-app: warning: signed ad-hoc (no \"$SIGN_NAME\" identity; run scripts/signing-identity.sh); macOS drops the app's permissions after each rebuild"
exit 0
