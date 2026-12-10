#!/usr/bin/env bash
# Install the two bundles; their UI exposes Superagent, Product agents and Company services.
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
PROFILE=${PROFILE:-superagent}
DSH_HOME=${DSH_HOME:-$HOME/.dsh}
PLUGIN_HOME=${PLUGIN_HOME:-$DSH_HOME/plugins}
STATE_DIR=${STATE_DIR:-$DSH_HOME/state/hll-superagent}
DSH_VERSION=0.2.2-rc.5
DSH_TARBALL="$HERE/vendor/deepseek-ai-dsh-$DSH_VERSION.tgz"
export DSH_HOME

info() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
fail() { printf 'Installation failed: %s\n' "$*" >&2; exit 1; }

# Fail before installing or staging anything when the release is incomplete.
command -v node >/dev/null 2>&1 || fail 'Node.js >=24.9.0 is required.'
node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 24 || (major === 24 && minor >= 9) ? 0 : 1)' \
  || fail 'Node.js >=24.9.0 is required.'
[[ "$PROFILE" =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]*$ ]] || fail 'PROFILE must be a simple profile name.'
[[ "$PROFILE" != desktop ]] || fail 'The desktop profile is managed by the Desktop application.'
[[ -f "$DSH_TARBALL" ]] || fail "Missing pinned DSH archive: $DSH_TARBALL"
for artifact in \
  dsh-hll-superagent/lib/index.js \
  dsh-hll-superagent/lib/client.js \
  dsh-hll-superagent/lib/company-runner.js \
  dsh-plugin-product-subagents/lib/index.js \
  dsh-plugin-product-subagents/client.js; do
  [[ -f "$HERE/plugins/$artifact" ]] || fail "Missing release artifact: plugins/$artifact (use a complete release checkout)."
done

# Do not silently replace an existing global installation.
if command -v dsh >/dev/null 2>&1; then
  installed=$(dsh --version) || fail 'Could not determine the installed DSH version.'
  [[ "$installed" == "$DSH_VERSION" || "$installed" == "dsh $DSH_VERSION" ]] \
    || fail "Expected DSH $DSH_VERSION; found $installed. Select the matching installation explicitly."
  info "using DSH $DSH_VERSION"
else
  command -v npm >/dev/null 2>&1 || fail 'npm is required to install DSH.'
  info "installing DSH $DSH_VERSION"
  npm install -g "$DSH_TARBALL"
fi

# Unknown profiles start with base only. Add the Web bundle first so the profile
# supplies its host/UI/model services before either external bundle is mounted.
# Package management merges the bundle list; never recreate an existing profile.
info "ensuring Web services in profile '$PROFILE'"
dsh plugin --profile "$PROFILE" add "@deepseek-ai/dsh-web-app@$DSH_VERSION"

# Use new immutable copies rather than deleting an existing plugin directory.
# This avoids computed rm targets and keeps older installations recoverable.
mkdir -p "$PLUGIN_HOME" "$STATE_DIR"
PLUGIN_HOME=$(cd "$PLUGIN_HOME" && pwd -P)
STATE_DIR=$(cd "$STATE_DIR" && pwd -P)
for plugin in dsh-hll-superagent dsh-plugin-product-subagents; do
  staged=$(mktemp -d "$PLUGIN_HOME/$plugin.XXXXXXXX")
  info "staging $plugin in $staged"
  cp -R "$HERE/plugins/$plugin/." "$staged/"
  if [[ "$plugin" == dsh-hll-superagent ]]; then
    # JSON strings are valid YAML scalars, including paths with spaces/quotes.
    node - "$staged/cordis.patch.yml" "$STATE_DIR" <<'NODE'
const fs = require('node:fs');
const [file, state] = process.argv.slice(2);
const source = fs.readFileSync(file, 'utf8');
const matches = source.match(/^\s*stateDir:.*$/gm) || [];
if (matches.length !== 1) throw new Error('Expected exactly one stateDir in the release bundle');
fs.writeFileSync(file, source.replace(/^(\s*)stateDir:.*$/m, (_, indent) => `${indent}stateDir: ${JSON.stringify(state)}`));
NODE
  fi
  dsh plugin --profile "$PROFILE" add "$staged"
done

info "installed: HLL Superagent, Product agents, 公司服务 (two bundles)"
printf '\nStart the harness and open its browser UI:\n\n  PROFILE=%q DSH_HOME=%q %q\n\n' "$PROFILE" "$DSH_HOME" "$HERE/start.sh"
printf 'Company models are configured automatically when QBox API is available.\n'
printf 'Complete company login in the official QBox window when prompted.\n'
printf 'Superagent state: %s\n' "$STATE_DIR"
printf 'Previous staged plugin copies are retained; no existing profile or settings were reset.\n'

# The launcher prints its actual URL; no fixed port is promised here.
