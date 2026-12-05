#!/bin/bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
case "${1:-install}" in
  uninstall) exec "$HERE/../scripts/services.sh" uninstall ;;
  *) exec "$HERE/../scripts/services.sh" install "$@" ;;
esac
