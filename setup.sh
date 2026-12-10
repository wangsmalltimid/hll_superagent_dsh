#!/usr/bin/env bash
# 同事一键接入脚本：从零到 HLL Superagent + QBox 模型可用。
# 流程：环境检查 → 自动下载安装（Node / Quantum Box / 公司 CLI / DSH / 网关）
#       → 需要授权的地方自动弹窗（QBox 扫码登录、公司 SSO）→ 自动验证并打开页面。
# 可重复运行：已装好的步骤自动跳过。macOS only。
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
QBOX_API_HOME=${QBOX_API_HOME:-$HOME/.local/share/qbox-api}
QBOX_API_CONFIG_DIR=${QBOX_API_CONFIG_DIR:-$HOME/.config/qbox-api}
QBOX_GATEWAY_URL=${QBOX_GATEWAY_URL:-http://127.0.0.1:8317}
QBOX_SESSION_URL=${QBOX_SESSION_URL:-http://127.0.0.1:39217/v1/session}
DSH_HOME=${DSH_HOME:-$HOME/.dsh}
PROFILE=${PROFILE:-superagent}
NODE_MIN_MAJOR=24
NODE_MIN_MINOR=9
LOGIN_WAIT_SECONDS=300

DRY_RUN=0
for arg in "$@"; do
  [[ "$arg" == "--dry-run" ]] && DRY_RUN=1
done

info() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m  ok\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m  !!\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31mError:\033[0m %s\n' "$*" >&2; exit 1; }
run()  { if [[ "$DRY_RUN" == 1 ]]; then printf '  [dry-run] %s\n' "$*"; else "$@"; fi; }

# ---------------------------------------------------------------------------
# 1. 环境检查：macOS + Node.js
# ---------------------------------------------------------------------------
check_system() {
  [[ "$(uname -s)" == "Darwin" ]] || fail '本脚本只支持 macOS。'
  ok "macOS $(sw_vers -productVersion) / $(uname -m)"
}

node_usable() {
  command -v node >/dev/null 2>&1 || return 1
  node -e "const [M,m]=process.versions.node.split('.').map(Number); process.exit(M>$NODE_MIN_MAJOR||(M==$NODE_MIN_MAJOR&&m>=$NODE_MIN_MINOR)?0:1)" 2>/dev/null
}

ensure_node() {
  if node_usable; then
    ok "Node.js $(node --version)"
    return 0
  fi
  local have
  have=$(command -v node >/dev/null 2>&1 && node --version || echo '未安装')
  warn "Node.js 需要 >= v${NODE_MIN_MAJOR}.${NODE_MIN_MINOR}（当前：${have}）"
  if command -v brew >/dev/null 2>&1; then
    info '通过 Homebrew 安装 Node.js（可能需要几分钟）'
    run brew install node
  else
    warn '没有 Homebrew，打开 Node.js 官方下载页，请手动安装 LTS（v24 或更高）'
    run open 'https://nodejs.org/en/download/'
    if [[ "$DRY_RUN" == 1 ]]; then return 0; fi
    printf '  安装完成后按回车继续…'; read -r _
  fi
  node_usable || fail "Node.js 仍不可用（需要 >= v${NODE_MIN_MAJOR}.${NODE_MIN_MINOR}），请安装后重新运行本脚本。"
  ok "Node.js $(node --version)"
}

# ---------------------------------------------------------------------------
# 2. Quantum Box.app：缺失时自动下载安装；装好后打开窗口供扫码登录
# ---------------------------------------------------------------------------
qbox_app_path() {
  local candidate config="$QBOX_API_CONFIG_DIR/config.json"
  if [[ -f "$config" ]]; then
    candidate=$(node -e 'try{process.stdout.write(JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).appPath??"")}catch{}' "$config" 2>/dev/null || true)
    [[ -n "$candidate" && -d "$candidate" ]] && { printf '%s' "$candidate"; return 0; }
  fi
  for candidate in '/Applications/Quantum Box.app' "$HOME/Applications/Quantum Box.app"; do
    [[ -d "$candidate" ]] && { printf '%s' "$candidate"; return 0; }
  done
  return 1
}

qbox_dmg_url() {
  # 官方下载页是 SPA，安装包地址按发布清单拼接（与下载页前端一致）。
  local arch version url feed
  arch=$(uname -m); [[ "$arch" == 'arm64' ]] || arch='x64'
  feed="https://enjoy-v.huolala.work/quantum-box-updates/darwin/${arch}/RELEASES.json"
  version=$(curl -fsSL --connect-timeout 10 "$feed" 2>/dev/null \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).currentRelease||"")}catch{}})' 2>/dev/null || true)
  [[ -n "$version" ]] || { warn '获取最新版本失败，使用默认版本 1.0.0'; version='1.0.0'; }
  url="https://qbox.huolala.work/protected-tags/quantum-box/darwin/${arch}/${version}/quantumbox.dmg"
  printf '%s' "$url"
}

install_quantum_box() {
  local app
  if app=$(qbox_app_path); then
    ok "Quantum Box：$app"
    return 0
  fi
  info '未检测到 Quantum Box.app，开始自动下载安装'
  local url dmg mnt
  url=$(qbox_dmg_url)
  info "下载：$url"
  dmg=$(mktemp -t quantumbox.XXXXXX).dmg
  mnt=$(mktemp -d -t qboxmnt.XXXXXX)
  run curl -fL --connect-timeout 15 --retry 2 -o "$dmg" "$url" || fail 'Quantum Box 下载失败，请检查网络（公司内网/VPN）后重试。'
  if [[ "$DRY_RUN" == 1 ]]; then rm -f "$dmg"; rmdir "$mnt" 2>/dev/null || true; return 0; fi
  info '安装到 /Applications（可能需要管理员密码）'
  hdiutil attach -nobrowse -quiet -mountpoint "$mnt" "$dmg" || fail '安装包挂载失败。'
  local src
  src=$(find "$mnt" -maxdepth 3 -name 'Quantum Box.app' -print -quit)
  [[ -n "$src" ]] || { hdiutil detach "$mnt" -quiet; fail '安装包里没有找到 Quantum Box.app。'; }
  if [[ -w /Applications ]]; then
    cp -R "$src" /Applications/
  else
    sudo cp -R "$src" /Applications/
  fi
  hdiutil detach "$mnt" -quiet || true
  rm -f "$dmg"; rmdir "$mnt" 2>/dev/null || true
  xattr -dr com.apple.quarantine '/Applications/Quantum Box.app' 2>/dev/null || true
  ok 'Quantum Box.app 已安装到 /Applications'
}

open_qbox_for_login() {
  info '打开 Quantum Box，请在它的窗口里登录公司账号（首次可能需要扫码/系统授权）'
  run open -a 'Quantum Box'
}

wait_for_qbox_login() {
  [[ "$DRY_RUN" == 1 ]] && { printf '  [dry-run] 等待 QBox 登录态变为 active\n'; return 0; }
  local cli="$HOME/.local/bin/qbox-api" waited=0
  [[ -x "$cli" ]] || return 0   # 网关还没装好时跳过（后续步骤会再查）
  while (( waited < LOGIN_WAIT_SECONDS )); do
    if "$cli" login >/dev/null 2>&1; then
      if "$cli" status 2>/dev/null | grep -q '登录态：active'; then
        ok 'QBox 登录态：active'
        return 0
      fi
    fi
    if (( waited == 0 || waited % 60 == 0 )); then
      warn "等待 QBox 登录中…（在 Quantum Box 窗口完成登录即可，已等 ${waited}s）"
    fi
    sleep 5; waited=$((waited + 5))
  done
  fail "等待 QBox 登录超时（${LOGIN_WAIT_SECONDS}s）。请在 Quantum Box 完成登录后重新运行本脚本。"
}

# ---------------------------------------------------------------------------
# 3. 部署主体：公司 CLI / DSH / 两个插件 / QBox API 网关 / 启动（复用 deploy.sh）
# ---------------------------------------------------------------------------
run_deploy() {
  info '开始部署（公司 CLI、DSH、插件、QBox API 网关）'
  if [[ "$DRY_RUN" == 1 ]]; then
    "$HERE/deploy.sh" --dry-run "$@" || true
  else
    "$HERE/deploy.sh" "$@"
  fi
}

ensure_gateway_running() {
  [[ "$DRY_RUN" == 1 ]] && { printf '  [dry-run] 确认网关 %s 在线\n' "$QBOX_GATEWAY_URL"; return 0; }
  curl -sf -m 3 "$QBOX_GATEWAY_URL/health" >/dev/null 2>&1 && { ok 'QBox API 网关运行中'; return 0; }
  local cli="$HOME/.local/bin/qbox-api" log="$QBOX_API_HOME/logs/serve.log"
  [[ -x "$cli" ]] || fail "缺少 $cli，部署可能未完成。"
  # launchd 受限环境下 start 会失败，退化为后台进程运行网关。
  "$cli" start >/dev/null 2>&1 || true
  local i
  for i in $(seq 1 20); do
    curl -sf -m 2 "$QBOX_GATEWAY_URL/health" >/dev/null 2>&1 && { ok 'QBox API 网关运行中（launchd）'; return 0; }
    sleep 0.5
  done
  warn 'launchd 启动失败，改用后台进程运行网关'
  mkdir -p "$QBOX_API_HOME/logs"
  nohup "$cli" serve >>"$log" 2>&1 &
  for i in $(seq 1 20); do
    curl -sf -m 2 "$QBOX_GATEWAY_URL/health" >/dev/null 2>&1 && { ok "QBox API 网关运行中（后台进程，日志：$log）"; return 0; }
    sleep 0.5
  done
  fail "QBox API 网关启动失败，日志：$QBOX_API_HOME/logs/error.log"
}

# ---------------------------------------------------------------------------
# 4. 自动验证：登录态 / 模型列表 / 真实调用
# ---------------------------------------------------------------------------
verify_model_call() {
  [[ "$DRY_RUN" == 1 ]] && { printf '  [dry-run] 调用 gpt-6.1-sol 验证（预期回复 OK）\n'; return 0; }
  local key reply
  key=$(cat "$QBOX_API_CONFIG_DIR/api-key")
  reply=$(curl -sf -m 60 -H "Authorization: Bearer $key" -H 'Content-Type: application/json' \
    "$QBOX_GATEWAY_URL/v1/responses" \
    -d '{"model":"gpt-6.1-sol","input":"只回复 OK","stream":false}' \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const d=JSON.parse(s);const m=(d.output||[]).find(x=>x.type==="message");process.stdout.write(m.content[0].text.trim())}catch{}})' 2>/dev/null || true)
  if [[ "$reply" == 'OK' ]]; then
    ok '模型验证通过：gpt-6.1-sol 回复 OK'
  else
    fail "模型验证失败（返回：${reply:-空}）。请确认 Quantum Box 登录后重新运行本脚本。"
  fi
}

verify_models() {
  [[ "$DRY_RUN" == 1 ]] && { printf '  [dry-run] 校验 /v1/models 与 gpt-6.1-sol 真实调用\n'; return 0; }
  local key count
  key=$(cat "$QBOX_API_CONFIG_DIR/api-key")
  count=$(curl -sf -m 10 -H "Authorization: Bearer $key" "$QBOX_GATEWAY_URL/v1/models" \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).data.length))}catch{process.stdout.write("0")}})' 2>/dev/null || echo 0)
  [[ "$count" != '0' ]] || fail '模型列表为空，请检查 QBox 登录态。'
  ok "可用模型 ${count} 个（gpt-6.1-sol、qwen3.8-max、glm-5.2 等）"
  verify_model_call
}

# ---------------------------------------------------------------------------
# 5. 打开 DSH 页面 + 提示公司 SSO 授权
# ---------------------------------------------------------------------------
open_dsh() {
  local port patch="$DSH_HOME/profiles/$PROFILE/cordis.patch.yml"
  port=3082
  [[ -f "$patch" ]] && port=$(sed -n 's/^[[:space:]]*port:[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$patch" | head -1)
  port=${port:-3082}
  local url="http://127.0.0.1:${port}"
  info "打开 DSH Web：$url"
  run open "$url"
  printf '\n'
  printf '  \033[1m最后一步（公司授权）\033[0m：\n'
  printf '  页面左侧「公司服务」→「登录并刷新公司服务」，在弹出的公司窗口完成 SSO。\n\n'
}

# ---------------------------------------------------------------------------
summary() {
  printf '\n\033[1m接入结果\033[0m\n'
  printf '  Quantum Box : 已安装并登录\n'
  printf '  QBox 网关   : %s\n' "$QBOX_GATEWAY_URL"
  printf '  DSH profile : %s\n' "$PROFILE"
  printf '  默认模型    : gpt-6.1-sol（QBox 公司额度）\n'
  printf '  \033[1;32m全部完成\033[0m：新会话默认即用 QBox 模型，模型选择器可切换其余 6 个公司模型。\n\n'
}

main() {
  info "HLL Superagent 一键接入（macOS, profile: ${PROFILE}）"
  [[ "$DRY_RUN" == 1 ]] && warn 'dry-run：只打印动作，不修改机器'
  check_system
  ensure_node
  install_quantum_box
  open_qbox_for_login
  run_deploy "$@"
  ensure_gateway_running
  wait_for_qbox_login
  verify_models
  open_dsh
  summary
}

main "$@"
