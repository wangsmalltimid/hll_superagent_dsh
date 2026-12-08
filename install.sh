#!/usr/bin/env bash
# Install the HLL Superagent DSH deployment from this checkout.
# Installs the pinned DSH release when `dsh` is missing, mounts the two plugins into
# a profile, and points the HLL Superagent state directory at this machine.
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
PROFILE=${PROFILE:-superagent}
DSH_HOME=${DSH_HOME:-$HOME/.dsh}
PLUGIN_HOME=${PLUGIN_HOME:-$DSH_HOME/plugins}
STATE_DIR=${STATE_DIR:-$DSH_HOME/state/hll-superagent}
DSH_TARBALL="$HERE/vendor/deepseek-ai-dsh-0.2.2-rc.5.tgz"

info() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }

# 1. DSH itself: install the pinned release only when it is not already present.
if command -v dsh >/dev/null 2>&1; then
  info "dsh already installed: $(dsh --version 2>/dev/null || echo unknown)"
else
  info "installing DSH from $DSH_TARBALL"
  npm install -g "$DSH_TARBALL"
fi

# 2. Stage the plugins somewhere writable; a plugin installed by link must not be
#    edited in place, so the state directory is rewritten on this copy.
info "staging plugins in $PLUGIN_HOME"
mkdir -p "$PLUGIN_HOME" "$STATE_DIR"
for plugin in dsh-hll-superagent dsh-plugin-product-subagents; do
  rm -rf "${PLUGIN_HOME:?}/$plugin"
  cp -R "$HERE/plugins/$plugin" "$PLUGIN_HOME/$plugin"
done
sed -i.bak "s|^[[:space:]]*stateDir:.*|        stateDir: $STATE_DIR|" \
  "$PLUGIN_HOME/dsh-hll-superagent/cordis.patch.yml"
rm -f "$PLUGIN_HOME/dsh-hll-superagent/cordis.patch.yml.bak"

# 3. Mount both bundles into the profile; their bundle patches register the
#    Sources, agent presets and default enable/disable state automatically.
info "mounting plugins into profile '$PROFILE'"
dsh plugin --profile "$PROFILE" add "$PLUGIN_HOME/dsh-hll-superagent"
dsh plugin --profile "$PROFILE" add "$PLUGIN_HOME/dsh-plugin-product-subagents"

info "done"
cat <<EOF

Start the harness:

  dsh --profile $PROFILE --no-open

then open the URL it prints (default http://127.0.0.1:3082).
The sidebar shows "HLL Superagent" and "Product agents".

HLL Superagent state directory: $STATE_DIR
Configure Sources, Policy and Executor inside the HLL Superagent panel.
EOF
