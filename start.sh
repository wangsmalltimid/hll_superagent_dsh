#!/usr/bin/env bash
# Launch the same company-enabled profile as install.sh, opening its Web UI.
set -euo pipefail
PROFILE=${PROFILE:-superagent}
DSH_HOME=${DSH_HOME:-$HOME/.dsh}
export DSH_HOME
if ! command -v dsh >/dev/null 2>&1; then
  printf 'DSH is not installed. Run ./install.sh first.\n' >&2
  exit 1
fi
if [[ ! "$PROFILE" =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]*$ || "$PROFILE" == desktop ]]; then
  printf 'Select a non-Desktop profile with a simple name.\n' >&2
  exit 1
fi
if [[ ! -f "$DSH_HOME/profiles/$PROFILE/package.json" ]]; then
  printf 'Profile %s is not installed. Run PROFILE=%q ./install.sh first.\n' "$PROFILE" "$PROFILE" >&2
  exit 1
fi
# No --no-open: the Web app opens the browser and prints the actual URL.
# Pass --no-open explicitly for unattended environments; custom flags are preserved.
exec dsh --profile "$PROFILE" "$@"
