# HLL Superagent for DSH

HLL Superagent 的 DSH（DeepSeek Harness）部署仓库：两个外置 bundle 默认提供三个侧栏入口——**HLL Superagent、Product agents（Agent 状态）、公司服务**。公司服务及全局登录提示属于 Superagent bundle，不需要安装第三个外置包。仓库包含固定 DSH 版本、一键安装和启动脚本。

## 仓库内容

```
plugins/
  dsh-hll-superagent/            # HLL Superagent：GitLab / 飞书 / Lone / Monitor 来源 + 工单执行
  dsh-plugin-product-subagents/  # Product agents：Codex / Claude Code / ACP 子代理 + 状态面板
vendor/
  deepseek-ai-dsh-0.2.2-rc.5.tgz # 当前使用的 DSH 发行包（npm 原始 tarball）
  qbox-api/                      # 本机 QBox API 网关（~92KB node 源码，随仓库分发）
deps/
  dsh-package.json               # DSH 的依赖声明快照
profile/
  cordis.patch.yml.example       # profile 机器配置示例（端口、模型等）
deploy.sh                        # 一键部署：CLI + DSH + 插件 + 网关 + 启动 + 体检（macOS）
install.sh                       # 只装 DSH 与插件（不重置已有 profile）
start.sh                         # 默认启动同一公司 profile 并打开浏览器
tests/test_deployment.py         # 临时目录与模拟 CLI 的部署测试
ATTRIBUTION.md                   # 上游项目与 MIT 许可声明
```

两个插件目录都带有构建产物（`lib/`）和 `package-lock.json`，无需重新构建即可安装；需要跑测试或改代码时再安装开发依赖。

## 环境要求

- macOS 或 Linux（`deploy.sh` 只支持 macOS；`install.sh` / `start.sh` 仍可在 Linux 上用）
- Node.js `>= 24.9.0`（DSH 0.2.2-rc.5 的要求）
- npm（首次安装 DSH）与 pnpm（`dsh plugin add` 使用的包管理器）
- 公司模型：官方 QBox 客户端（[qbox.huolala.work](https://qbox.huolala.work/) 下载）与本机 QBox API 网关；`deploy.sh` 会从 `vendor/qbox-api/` 安装并注册这个网关，装好后还需要在 QBox 窗口完成一次登录
- 公司 npm registry 可达（装 CLI 用）：`https://registry-npm-next.huolala.work`
- 平台来源所需的 CLI（按需）：`glab`、`lark-cli`、`lone-cli`、`monitor-cli`；`deploy.sh` 会一次装齐

## 同事快速接入（一条命令，推荐）

```bash
git clone https://github.com/wangsmalltimid/hll_superagent_dsh.git
cd hll_superagent_dsh
./setup.sh
```

面向零配置的新同学，在 `deploy.sh` 之上补齐从零到可用的全部环节：

1. **自动下载安装**：Node.js（缺失或过旧时自动装/引导装）、Quantum Box.app（自动拉取最新安装包装进 /Applications，解除隔离属性），以及 `deploy.sh` 的全部内容（公司 CLI / DSH / 插件 / QBox API 网关）。
2. **授权处自动弹窗**：自动打开 Quantum Box 窗口完成公司账号登录（脚本轮询等待登录态 active，最长 5 分钟）；部署完成后自动打开 DSH 页面，指引完成公司 SSO 授权。
3. **自动验证**：网关在线 → 登录态 active → 模型列表（7 个公司模型）→ 真实调用 `gpt-6.1-sol` 验证（预期回复 OK），全部通过才输出接入完成。

可重复运行（已装步骤自动跳过）；`./setup.sh --dry-run` 只打印动作不改机器，其余开关透传给 `deploy.sh`。

## 一键部署（推荐，macOS）

```bash
git clone https://github.com/wangsmalltimid/hll_superagent_dsh.git
cd hll_superagent_dsh
./deploy.sh
```

一条命令依次完成：

1. **公司 CLI**：`hll-sso`、`lapi-cli`、`monitor-cli`、`lone-cli`、`dms-cli`、`qbox-cli`、`jaf-cli`（公司 registry）+ `lark-cli`（公网 npm）+ `glab`（brew）。已存在的命令默认跳过，`--force` 强制重装；单个失败只记录，不中断后续步骤。
2. **DSH 与插件**：调用 `install.sh`，用仓库 tarball 装 DSH 0.2.2-rc.5、先挂载 Web bundle、再把两个插件复制成新的独立目录挂到 `superagent` profile（不重建 profile、不覆盖已有配置）。
3. **QBox API 网关**：把 `vendor/qbox-api/` 装到 `~/.local/share/qbox-api`，生成 `~/.local/bin/qbox-api` 启动器、`~/.config/qbox-api/config.json`（已存在则保留）和 LaunchAgent `local.qbox-api`，然后启动并尝试刷新登录态。缺 `Quantum Box.app` 时给出下载地址。
4. **启动与体检**：后台启动 `dsh --profile superagent --no-open`，等端口就绪，再请求 `/hll-superagent/company/status` 打印 `phase` 和“几项已就绪”，最后汇总未完成项。

常用开关：

```bash
./deploy.sh --dry-run        # 只打印每一步，不改机器
./deploy.sh --skip-cli       # 不碰公司 CLI
./deploy.sh --skip-dsh       # 只装网关
./deploy.sh --no-start       # 装完不启动
./deploy.sh --force          # 重装已存在的 CLI
```

脚本可重复执行：已存在的命令跳过、已有 `config.json` 保留、每次安装生成新的插件副本，端口已监听时直接复用。

## 最小安装（只要 DSH 与插件）

```bash
git clone https://github.com/wangsmalltimid/hll_superagent_dsh.git
cd hll_superagent_dsh
./install.sh                 # 默认公司 profile：superagent
./start.sh                   # 同一 profile，默认自动打开浏览器
# 或指定（安装和启动须使用同一 PROFILE / DSH_HOME）：
# PROFILE=web ./install.sh
# PROFILE=web ./start.sh
# 无桌面环境：./start.sh --no-open
```

`install.sh` 会：

1. 校验 Node 与发布产物。若没有 `dsh`，用仓库 tarball 全局安装 DSH 0.2.2-rc.5；已有其他版本则明确报错，不擅自替换全局安装。
2. **先挂载官方 Web bundle**，让新的自定义 profile 同时具备 base 和 Web/UI/模型设置服务；只添加外置插件的新 profile 默认只有 base，不足以运行此界面。
3. 把两个插件复制到 `~/.dsh/plugins/` 下新的独立目录，挂载到同一个 profile，并在副本中设置本机状态目录。不删除旧插件目录，不重建 profile，不覆盖已有机器设置。
4. 执行 `./start.sh` 打开浏览器。以启动器输出的实际 URL 为准；默认端口为 3082。

### 公司服务与自动模型接入

浏览器全局公司服务组件读取状态后，会自动通过 DSH 的设置与凭据服务接入七个公司模型；首次成功接入为新会话选择 `hll-qbox / gpt-6.1-sol`，已有会话和之后修改的默认模型保留。**不需要手动在 DSH「模型设置」填写提供方或 API Key。**

这不等于干净机器无需 QBox 准备：官方 QBox 客户端仍需自行安装（[qbox.huolala.work](https://qbox.huolala.work/)）并完成一次登录。本机 QBox API 网关由 `deploy.sh` 从 `vendor/qbox-api/` 安装、生成配置并注册 LaunchAgent；`install.sh` 不做这一步，只用它时仍须自备一个可达的 `~/.config/qbox-api/config.json`。未安装、服务不可达或登录失效会在「公司服务」显示；公司登录由本人在官方窗口完成。飞书 OAuth 与 GitLab PAT 仍是独立授权，不能由公司 SSO 替代。

自定义端口时可参考 `profile/cordis.patch.yml.example`，只把需要的行合并到 `~/.dsh/profiles/<profile>/cordis.patch.yml`，不要覆盖已有文件。公司认证管理要求 `webserver.host: 127.0.0.1`。安装与启动均支持 `PROFILE`、`DSH_HOME`；安装另支持 `PLUGIN_HOME`、`STATE_DIR`。重复安装保留旧副本以便恢复，可能增加磁盘占用。发布产物缺失时安装立即失败，不安装开发依赖或临时构建。

部署脚本的无副作用测试（使用临时目录和模拟 CLI）：

```bash
python3 -m unittest discover -s tests -p 'test_deployment.py' -v
```

## 两个插件

这两个插件彼此独立，可以只用其中一个；它们共享同一个 DSH profile 与模型配置。

### HLL Superagent（`dsh-hll-superagent`）

**定位**：一个主动式编程智能体。它不等你开对话，而是监听代码平台和聊天工具里的需求，按团队策略判断是否接单，每个请求开一张工单，在独立 Session 和目录里干活，最后把结果回到原对话。

**能接的信号**

| 来源 | 收到什么 | 需要的 CLI |
| --- | --- | --- |
| GitLab | 机器人账号的 Todo（被 @ 或指派）、订阅的 Issue/MR 讨论；可打开全局新 Issue、新 MR、评论、默认分支流水线 | `glab` |
| 飞书 | 群聊里 @ 机器人、私聊、话题回复 | `lark-cli`（机器人身份） |
| Lone | 发布成功/失败（含多泳道）、Apollo 配置变更、新的构建产物（只读） | `lone-cli` |
| Monitor | 告警触发、告警恢复，可按服务和 P0/P1/P2 级别过滤（只读） | `monitor-cli` |

**关键机制**

- **策略先行**：谁能派活、哪些事件能自动成为候选、是否需要人工确认，都写在「策略」里；默认不接任何主动工作。
- **工单隔离**：每个工单有自己的会话、工作目录和分支，互不干扰；失败、阻塞、等待确认都会保留上下文，可继续追问。
- **结果回写**：GitLab 用评论/MR 回复，飞书用话题回复；Lone/Monitor 这类没有回复通道的事件，结论写进工单报告。
- **提示词可改**：主 Session 和执行器 Session 的角色说明、团队约定、各来源技能都能在面板里编辑并留版本。
- **只读边界**：Lone 和 Monitor 来源只查询平台，不会改发布、配置或告警。

**首次使用**：启动后进「来源」配置账号（GitLab 项目 + `glab` 包装脚本、飞书 `lark-cli`、Lone/Monitor 的 CLI 与环境）→ 在「策略」里填白名单与接收表 → 在「执行」里设置工单目录和 prepare 命令 → 发一条消息验证工单流转。

### Product agents（`dsh-plugin-product-subagents`）

**定位**：把本机已有的 Codex、Claude Code 以及任意 ACP Agent（Cursor、Gemini、opencode 等）变成 DSH 里可委派的子代理，让主对话把任务派给它们执行。

**主要能力**

- **角色库**：内置 `general`、`code-review`、`explore`、`debug` 等角色，可按角色限制产品权限和是否允许继续向下委派。
- **可续聊**：子代理的远程会话持久记录，进程重启或空闲回收后仍能接着原会话继续，而不是从零开始。
- **权限天花板**：子代理不能派生出权限比自己更高的后代；中继模型始终只是只读传话筒。
- **三种形态**：同步一次性调用、异步持续委派、以及随时 attach 等待结果。
- **状态面板**：左侧栏「Agent 状态」列出每个 Agent 的启动命令、是否已注册、登录检查、正在运行的任务数、异常状态、子代理会话和最近运行记录，支持搜索与按状态筛选。

**默认支持**：`claude-code`（`claude`）、`codex`、`acp`（默认 `opencode`，可在配置里加 Cursor、Gemini、CodeBuddy 等）。只有 CLI 检测通过的产品才会被注册，未安装的会在面板里标为「未安装」。


## 依赖与可复现性

- DSH：仓库内 `vendor/deepseek-ai-dsh-0.2.2-rc.5.tgz` 固定 CLI 包本体版本，`deps/dsh-package.json` 是其声明快照；tarball 包含 CLI 的 `src/`、`lib/`、文档，但不包含完整 `node_modules` 或 DSH monorepo。npm 仍会解析声明中的依赖范围，因此这不是完整离线依赖锁定。
- 插件：目录内的 `package-lock.json` 用于 `npm ci` 开发验证；部署通过 `dsh plugin add` 使用 pnpm 在 profile 中解析运行依赖，不能声称 pnpm 自动使用 npm lockfile 实现逐字节复现。
- 不提交体积巨大的 `node_modules`（当前 DSH 安装约 1.3GB）；运行依赖由 npm/pnpm 按包声明在安装时解析，并非完整离线镜像或完整依赖锁定。

在插件目录内安装开发依赖后可运行测试：

```bash
cd plugins/dsh-hll-superagent && npm ci --ignore-scripts && npx vitest run
cd plugins/dsh-plugin-product-subagents && npm ci --ignore-scripts && npm test
```

## 说明

- 两个插件均为 MIT 许可。插件目录内不再附带独立的 README/LICENSE 等说明文件，上游来源与许可文本统一保留在根目录的 `ATTRIBUTION.md`。
- 插件目录里只保留安装和运行所需的内容（`lib/`、`prompts/`、`skills/`、`locale/`、`roles/`、`package.json`、`cordis.patch.yml`、依赖清单），开发文档与测试仍在各自目录中。
- HLL Superagent 的工单执行器在 `danger-full-access` 下工作，请按需隔离运行账号；Lone/Monitor 来源只读，不会修改平台数据。
