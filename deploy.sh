#!/usr/bin/env bash
# One-click macOS deployment: company CLIs, pinned DSH, both bundles, the QBox API
# gateway, then a health-checked launch. Re-running is safe: CLIs are only added when
# missing, bundles are staged as new immutable copies, and the profile is never reset.
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
PROFILE=${PROFILE:-superagent}
DSH_HOME=${DSH_HOME:-$HOME/.dsh}
PLUGIN_HOME=${PLUGIN_HOME:-$DSH_HOME/plugins}
STATE_DIR=${STATE_DIR:-$DSH_HOME/state/hll-superagent}
COMPANY_REGISTRY=${COMPANY_REGISTRY:-https://registry-npm-next.huolala.work}
PUBLIC_REGISTRY=${PUBLIC_REGISTRY:-https://registry.npmjs.org}
QBOX_API_HOME=${QBOX_API_HOME:-$HOME/.local/share/qbox-api}
QBOX_API_CONFIG_DIR=${QBOX_API_CONFIG_DIR:-$HOME/.config/qbox-api}
QBOX_SESSION_URL=${QBOX_SESSION_URL:-http://127.0.0.1:39217/v1/session}
QBOX_UPSTREAM_ORIGIN=${QBOX_UPSTREAM_ORIGIN:-https://gateway-office-public.huolala.work/model-gateway}
export DSH_HOME

SKIP_CLI=0
SKIP_DSH=0
NO_START=0
DRY_RUN=0
FORCE=0
FAILED=()

info() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
ok() { printf '\033[1;32m  ok\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m  !!\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31mError:\033[0m %s\n' "$*" >&2; exit 1; }
run() {
  if [[ "$DRY_RUN" == 1 ]]; then
    printf '  [dry-run] %s\n' "$*"
    return 0
  fi
  "$@"
}

usage() {
  cat <<'EOF'
Usage: ./deploy.sh [options]

Installs everything HLL Superagent needs on macOS: company CLIs, pinned DSH, both
bundles, the QBox API gateway, then starts DSH and checks the company services.

Options:
  --skip-cli        Do not install or update company CLIs
  --skip-dsh        Do not install DSH or the bundles
  --no-start        Do not start DSH
  --force           Reinstall CLIs even when the command already exists
  --dry-run         Print every action without changing the machine
  -h, --help        Show this help

Environment:
  PROFILE           DSH profile name              (default: superagent)
  DSH_HOME          DSH home                      (default: ~/.dsh)
  PLUGIN_HOME       Staged bundle parent          (default: $DSH_HOME/plugins)
  STATE_DIR         Superagent state directory    (default: $DSH_HOME/state/hll-superagent)
  COMPANY_REGISTRY  Company npm registry          (default: https://registry-npm-next.huolala.work)
  PUBLIC_REGISTRY   Public npm registry           (default: https://registry.npmjs.org)
  QBOX_API_HOME     QBox API gateway directory    (default: ~/.local/share/qbox-api)
EOF
}

for arg in "$@"; do
  case "$arg" in
    --skip-cli) SKIP_CLI=1 ;;
    --skip-dsh) SKIP_DSH=1 ;;
    --no-start) NO_START=1 ;;
    --force) FORCE=1 ;;
    --dry-run) DRY_RUN=1 ;;
    -h | --help) usage; exit 0 ;;
    *) fail "Unknown option: $arg (try --help)" ;;
  esac
done

[[ "$(uname -s)" == "Darwin" ]] || fail 'This deployment targets macOS only (Terminal login windows, launchd, and the QBox app).'
[[ "$PROFILE" =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]*$ ]] || fail 'PROFILE must be a simple profile name.'
[[ "$PROFILE" != desktop ]] || fail 'The desktop profile is managed by the Desktop application.'
command -v node >/dev/null 2>&1 || fail 'Node.js >=22.19 is required.'
NODE=$(command -v node)

# ---------------------------------------------------------------------------
# Company CLIs
# ---------------------------------------------------------------------------
ensure_npm_cli() {
  local bin=$1 package=$2 registry=$3
  if command -v "$bin" >/dev/null 2>&1 && [[ "$FORCE" != 1 ]]; then
    ok "$bin 已存在：$(command -v "$bin")"
    return 0
  fi
  info "安装 ${package}（${registry}）"
  if run npm install -g "$package@latest" --registry="$registry" --no-fund --no-audit --loglevel=error; then
    ok "$package"
  else
    warn "$package 安装失败"
    FAILED+=("$package")
  fi
}

install_clis() {
  info '安装公司 CLI'
  local entries=(
    'hll-sso|@hll/sso-cli'
    'lapi-cli|@hll/lapi-cli'
    'monitor-cli|@hll/monitor-cli'
    'lone-cli|@hll/lone-cli'
    'dms-cli|@hll/dms-cli'
    'qbox-cli|@hll/qbox-cli'
    'jaf-cli|@hll/jaf-cli'
  )
  local entry bin package
  for entry in "${entries[@]}"; do
    IFS='|' read -r bin package <<<"$entry"
    ensure_npm_cli "$bin" "$package" "$COMPANY_REGISTRY"
    # lapi-cli ships its own installer; fall back to it when the global route failed.
    if [[ "$bin" == lapi-cli ]] && ! command -v lapi-cli >/dev/null 2>&1 && [[ "$DRY_RUN" != 1 ]]; then
      info 'lapi-cli 改用官方 install 子命令'
      if run npx --yes --registry="$COMPANY_REGISTRY" @hll/lapi-cli@latest install; then
        ok 'lapi-cli（install 子命令）'
      else
        warn 'lapi-cli 仍不可用'
      fi
    fi
  done
  ensure_npm_cli lark-cli '@larksuite/cli' "$PUBLIC_REGISTRY"
  if command -v glab >/dev/null 2>&1; then
    ok "glab 已存在：$(command -v glab)"
  elif command -v brew >/dev/null 2>&1; then
    info '安装 glab（brew）'
    if run brew install glab; then ok glab; else warn 'glab 安装失败'; FAILED+=(glab); fi
  else
    warn '跳过 glab：没有 Homebrew，请从 https://gitlab.com/gitlab-org/cli 安装'
    FAILED+=(glab)
  fi
}

# ---------------------------------------------------------------------------
# DSH and the two bundles
# ---------------------------------------------------------------------------
install_dsh() {
  info '安装 DSH 与两个插件'
  if [[ "$DRY_RUN" == 1 ]]; then
    printf '  [dry-run] %s\n' "$HERE/install.sh"
    return 0
  fi
  "$HERE/install.sh"
  ok "DSH 与插件已就绪（profile: ${PROFILE}）"
}

# ---------------------------------------------------------------------------
# QBox API gateway (vendored under vendor/qbox-api)
# ---------------------------------------------------------------------------
qbox_app_path() {
  local config="$QBOX_API_CONFIG_DIR/config.json" candidate=''
  # A previous install records where the app lives; honor it before searching.
  if [[ -f "$config" ]]; then
    candidate=$("$NODE" -e 'try { process.stdout.write(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).appPath ?? "") } catch {}' "$config" 2>/dev/null || true)
    [[ -n "$candidate" && -d "$candidate" ]] && { printf '%s' "$candidate"; return 0; }
  fi
  for candidate in "/Applications/Quantum Box.app" "$HOME/Applications/Quantum Box.app"; do
    [[ -d "$candidate" ]] && { printf '%s' "$candidate"; return 0; }
  done
  # Spotlight finds the app wherever the person dragged it.
  if command -v mdfind >/dev/null 2>&1; then
    candidate=$(mdfind -name 'Quantum Box.app' 2>/dev/null | head -1 || true)
    [[ -n "$candidate" && -d "$candidate" ]] && { printf '%s' "$candidate"; return 0; }
  fi
  return 1
}

write_qbox_config() {
  local config=$1 app=$2
  QBOX_CONFIG="$config" \
    QBOX_KEY_FILE="$QBOX_API_CONFIG_DIR/api-key" \
    QBOX_SESSION_URL="$QBOX_SESSION_URL" \
    QBOX_UPSTREAM_ORIGIN="$QBOX_UPSTREAM_ORIGIN" \
    QBOX_APP_PATH="$app" \
    "$NODE" -e '
      const fs = require("node:fs")
      const config = {
        port: 8317,
        sessionUrl: process.env.QBOX_SESSION_URL,
        upstreamOrigin: process.env.QBOX_UPSTREAM_ORIGIN,
        appPath: process.env.QBOX_APP_PATH,
        cacheMs: 30000,
        refreshIntervalMs: 60000,
        sessionTimeoutMs: 10000,
        loginWaitMs: 15000,
        requestTimeoutMs: 600000,
        keyFile: process.env.QBOX_KEY_FILE,
      }
      fs.writeFileSync(process.env.QBOX_CONFIG, JSON.stringify(config, null, 2) + "\n")
      fs.chmodSync(process.env.QBOX_CONFIG, 0o600)
    '
}

write_launch_agent() {
  local plist=$1
  cat >"$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>local.qbox-api</string>
<key>ProgramArguments</key><array><string>$NODE</string><string>$QBOX_API_HOME/cli.mjs</string><string>serve</string></array>
<key>WorkingDirectory</key><string>$QBOX_API_HOME</string>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>10</integer>
<key>StandardOutPath</key><string>$QBOX_API_HOME/logs/service.log</string>
<key>StandardErrorPath</key><string>$QBOX_API_HOME/logs/error.log</string>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string><key>NODE_USE_ENV_PROXY</key><string>0</string></dict>
</dict></plist>
PLIST
}

install_qbox_api() {
  local source="$HERE/vendor/qbox-api"
  [[ -f "$source/cli.mjs" ]] || fail "缺少 $source/cli.mjs（请使用完整 release checkout）"
  info "安装 QBox API 网关到 $QBOX_API_HOME"
  run mkdir -p "$QBOX_API_HOME" "$QBOX_API_HOME/logs" "$QBOX_API_CONFIG_DIR" "$HOME/.local/bin" "$HOME/Library/LaunchAgents"
  run cp -R "$source/." "$QBOX_API_HOME/"
  ok '网关代码已就位'

  local launcher="$HOME/.local/bin/qbox-api"
  if [[ "$DRY_RUN" != 1 ]]; then
    printf '#!/bin/bash\nexec %q %q "$@"\n' "$NODE" "$QBOX_API_HOME/cli.mjs" >"$launcher"
    chmod 755 "$launcher"
  fi
  ok "启动器：$launcher"

  local config="$QBOX_API_CONFIG_DIR/config.json"
  if [[ -f "$config" ]]; then
    ok "保留已有配置：$config"
  else
    local app
    app=$(qbox_app_path || printf '%s' '/Applications/Quantum Box.app')
    run write_qbox_config "$config" "$app"
    ok "写入网关配置：$config"
  fi

  local plist="$HOME/Library/LaunchAgents/local.qbox-api.plist"
  run write_launch_agent "$plist"
  ok "LaunchAgent：$plist"
}

start_qbox_api() {
  local app cli="$HOME/.local/bin/qbox-api"
  if ! app=$(qbox_app_path); then
    warn '未找到 Quantum Box.app：公司模型网关需要它提供登录态'
    warn '  下载地址：https://qbox.huolala.work/ ，装好后重新运行本脚本'
    [[ "$DRY_RUN" == 1 ]] || FAILED+=('Quantum Box.app')
    return 0
  fi
  ok "Quantum Box：$app"
  if [[ "$DRY_RUN" == 1 ]]; then
    printf '  [dry-run] qbox-api start && qbox-api login\n'
    return 0
  fi
  if "$cli" start >/dev/null 2>&1; then
    ok 'QBox API 后台服务已启动'
  else
    warn "QBox API 启动失败，日志：$QBOX_API_HOME/logs/error.log"
    FAILED+=('qbox-api')
  fi
  if [[ -f "$QBOX_API_CONFIG_DIR/api-key" ]]; then
    if timeout 30 "$cli" login >/dev/null 2>&1; then ok 'QBox 登录态已刷新'; else warn 'QBox 登录态未刷新（在 QBox 窗口完成登录后执行 qbox-api login）'; fi
  else
    warn '尚未登录 QBox：打开 Quantum Box 完成登录后执行 qbox-api login'
  fi
}

# ---------------------------------------------------------------------------
# Start DSH and check the company surface
# ---------------------------------------------------------------------------
profile_port() {
  local patch="$DSH_HOME/profiles/$PROFILE/cordis.patch.yml" port=''
  [[ -f "$patch" ]] && port=$(sed -n 's/^[[:space:]]*port:[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$patch" | head -1)
  printf '%s' "${port:-3082}"
}

port_open() {
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}

start_dsh() {
  local port log
  port=$(profile_port)
  info "启动 DSH（profile: $PROFILE, port: ${port}）"
  if [[ "$DRY_RUN" == 1 ]]; then
    printf '  [dry-run] nohup dsh --profile %s --no-open >> %s/logs/deploy-<timestamp>.log\n' "$PROFILE" "$DSH_HOME"
    return 0
  fi
  if port_open "$port"; then
    ok "DSH 已在 127.0.0.1:${port} 运行"
    return 0
  fi
  run mkdir -p "$DSH_HOME/logs"
  log="$DSH_HOME/logs/deploy-$(date +%Y%m%d-%H%M%S).log"
  nohup dsh --profile "$PROFILE" --no-open >>"$log" 2>&1 &
  local waited=0
  until port_open "$port"; do
    waited=$((waited + 1))
    [[ "$waited" -ge 120 ]] && fail "DSH 在 120s 内没有监听 ${port}，日志：$log"
    sleep 1
  done
  ok "DSH 已监听 127.0.0.1:${port}（日志：${log}）"
}

check_company() {
  local port body
  port=$(profile_port)
  command -v curl >/dev/null 2>&1 || { warn '没有 curl，跳过公司服务检查'; return 0; }
  body=$(curl -s -m 10 -H "Origin: http://127.0.0.1:$port" -H 'x-hll-superagent-request: 1' \
    "http://127.0.0.1:$port/hll-superagent/company/status" 2>/dev/null || true)
  if [[ -z "$body" ]]; then
    warn "公司服务没有响应：http://127.0.0.1:$port/hll-superagent/company/status"
    FAILED+=('company-services')
    return 0
  fi
  if ! BODY="$body" "$NODE" -e '
    const status = JSON.parse(process.env.BODY)
    const ready = status.services.filter(service => service.state === "ready").length
    console.log(`  ok 公司服务 phase=${status.phase}，${ready}/${status.services.length} 项已就绪`)
    for (const service of status.services.filter(item => item.state !== "ready")) {
      console.log(`     - ${service.label}: ${service.state}`)
    }
  '; then
    warn '公司服务返回了无法解析的状态'
    FAILED+=('company-services')
  fi
}

summary() {
  local port
  port=$(profile_port)
  printf '\n\033[1m部署结果\033[0m\n'
  printf '  profile    : %s\n' "$PROFILE"
  printf '  DSH home   : %s\n' "$DSH_HOME"
  printf '  state      : %s\n' "$STATE_DIR"
  printf '  访问地址   : http://127.0.0.1:%s\n' "$port"
  if ((${#FAILED[@]})); then
    printf '  \033[1;33m未完成\033[0m   : %s\n' "${FAILED[*]}"
    printf '\n  按上面的提示补齐后重新运行 ./deploy.sh 即可（已完成的步骤会跳过）。\n'
  else
    printf '  \033[1;32m全部完成\033[0m\n'
  fi
  printf '\n下一步：打开上面的地址 → 左侧「公司服务」→「登录并刷新公司服务」完成公司 SSO。\n'
}

main() {
  info "HLL Superagent 一键部署（macOS, profile: ${PROFILE}）"
  [[ "$DRY_RUN" == 1 ]] && warn 'dry-run：只打印动作，不修改机器'
  [[ "$SKIP_CLI" == 1 ]] || install_clis
  [[ "$SKIP_DSH" == 1 ]] || install_dsh
  install_qbox_api
  [[ "$SKIP_DSH" == 1 ]] || start_qbox_api
  if [[ "$NO_START" == 1 ]]; then
    info '按 --no-start 跳过启动'
  else
    start_dsh
    [[ "$DRY_RUN" == 1 ]] || check_company
  fi
  summary
}

main
