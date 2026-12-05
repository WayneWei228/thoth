#!/bin/bash
set -euo pipefail
NAME="${THOTH_SIGN_IDENTITY:-Thoth Local Signing}"
KEYCHAIN="${THOTH_SIGN_KEYCHAIN:-$HOME/Library/Keychains/login.keychain-db}"

has_identity() { security find-identity -p codesigning "$KEYCHAIN" 2>/dev/null | grep -qF "\"$NAME\""; }

if [ "${1:-}" = "--check" ]; then has_identity; exit; fi
if has_identity; then echo "signing-identity: \"$NAME\" exists"; exit 0; fi

if [ -n "${THOTH_SIGN_TMP:-}" ]; then
  [ -d "$THOTH_SIGN_TMP" ] && [ -z "$(ls -A "$THOTH_SIGN_TMP")" ] || { echo "signing-identity: THOTH_SIGN_TMP is not an empty folder" >&2; exit 1; }
  TMP="$THOTH_SIGN_TMP"; chmod 700 "$TMP"
else TMP="$(mktemp -d)"; fi
trap 'rm -rf "$TMP"' EXIT
trap 'exit 1' TERM INT HUP ALRM
cat > "$TMP/cert.cnf" <<CNF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $NAME
[ext]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
subjectKeyIdentifier = hash
CNF
OPENSSL=/usr/bin/openssl
"$OPENSSL" req -x509 -newkey rsa:2048 -nodes -days 3650 -sha256 \
  -config "$TMP/cert.cnf" -keyout "$TMP/key.pem" -out "$TMP/cert.pem" 2>/dev/null
PASS="thoth-$$-$RANDOM"
"$OPENSSL" pkcs12 -export -inkey "$TMP/key.pem" -in "$TMP/cert.pem" -name "$NAME" \
  -out "$TMP/id.p12" -passout "pass:$PASS"
rm -f "$TMP/key.pem"
security import "$TMP/id.p12" -k "$KEYCHAIN" -P "$PASS" -T /usr/bin/codesign >/dev/null
if has_identity; then
  echo "signing-identity: created \"$NAME\" in $KEYCHAIN"
else
  echo "signing-identity: imported, but \"$NAME\" is not a code-signing identity" >&2; exit 1
fi
