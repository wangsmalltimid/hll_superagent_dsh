# HLL Superagent for DSH

HLL Superagent 的 DSH（DeepSeek Harness）部署仓库：包含两个外置插件、当前使用的 DSH 版本包、依赖锁定清单和一键安装脚本。

## 仓库内容

```
plugins/
  dsh-hll-superagent/            # HLL Superagent：GitLab / 飞书 / Lone / Monitor 来源 + 工单执行
  dsh-plugin-product-subagents/  # Product agents：Codex / Claude Code / ACP 子代理 + 状态面板
vendor/
  deepseek-ai-dsh-0.2.2-rc.5.tgz # 当前使用的 DSH 发行包（npm 原始 tarball）
deps/
  dsh-package.json               # DSH 的依赖声明快照
profile/
  cordis.patch.yml.example       # profile 机器配置示例（端口、模型等）
install.sh                       # 一键安装
ATTRIBUTION.md                   # 上游项目与 MIT 许可声明
```

两个插件目录都带有构建产物（`lib/`）和 `package-lock.json`，无需重新构建即可安装；需要跑测试或改代码时再安装开发依赖。

## 环境要求

- macOS 或 Linux
- Node.js `>= 22.19`（推荐 24）
- npm（安装 DSH 与插件依赖）
- 平台来源所需的 CLI（按需）：`glab`、`lark-cli`、`lone-cli`、`monitor-cli`

## 一键安装

```bash
git clone https://github.com/wangsmalltimid/hll_superagent_dsh.git
cd hll_superagent_dsh
./install.sh                 # 默认 profile：superagent
# 或指定：PROFILE=web ./install.sh
```

脚本会：

1. 若系统里没有 `dsh`，用仓库里的 tarball 全局安装 DSH 0.2.2-rc.5；
2. 把两个插件复制到 `~/.dsh/plugins/`，并将 HLL Superagent 的数据目录改成本机的 `~/.dsh/state/hll-superagent`；
3. 通过 `dsh plugin --profile <profile> add` 把两个插件挂载到 profile（插件自带的 bundle patch 会自动注册来源与预设）；
4. 提示启动命令：`dsh --profile superagent --no-open`，浏览器打开它输出的 `http://127.0.0.1:3082`。

需要自定义端口或模型时，先复制示例配置：

```bash
mkdir -p ~/.dsh/profiles/superagent
cp profile/cordis.patch.yml.example ~/.dsh/profiles/superagent/cordis.patch.yml
# 按需修改 webserver 端口与模型配置，再执行 install.sh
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

- DSH：仓库内 `vendor/deepseek-ai-dsh-0.2.2-rc.5.tgz` 与 `deps/dsh-package.json` 锁定版本；它的依赖由 npm 在安装时按该包的声明解析。
- 插件：两个插件目录内的 `package-lock.json` 锁定依赖版本；安装插件时由 pnpm 按该清单安装到 profile。
- 不含体积巨大的 `node_modules`（DSH 约 1.3GB），需要时由上面的锁定文件还原。

在插件目录内安装开发依赖后可运行测试：

```bash
cd plugins/dsh-hll-superagent && npm ci --ignore-scripts && npx vitest run
cd plugins/dsh-plugin-product-subagents && npm ci --ignore-scripts && npm test
```

## 说明

- 两个插件均为 MIT 许可。插件目录内不再附带独立的 README/LICENSE 等说明文件，上游来源与许可文本统一保留在根目录的 `ATTRIBUTION.md`。
- 插件目录里只保留安装和运行所需的内容（`lib/`、`prompts/`、`skills/`、`locale/`、`roles/`、`package.json`、`cordis.patch.yml`、依赖清单），开发文档与测试仍在各自目录中。
- HLL Superagent 的工单执行器在 `danger-full-access` 下工作，请按需隔离运行账号；Lone/Monitor 来源只读，不会修改平台数据。
