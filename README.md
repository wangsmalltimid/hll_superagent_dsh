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

### HLL Superagent（`dsh-hll-superagent`）

左侧栏「HLL Superagent」入口，把外部信号变成工单并在独立 Session 中执行：

| 来源 | 内容 |
| --- | --- |
| GitLab | 账号 Todo、订阅的 Issue/MR 讨论、可选的全局 Issue/MR/评论/流水线 |
| 飞书 | 群聊 @、私聊、话题回复（需要 `lark-cli` 机器人配置） |
| Lone | 发布成功/失败（含泳道）、Apollo 配置变更、构建产物（`lone-cli`，只读） |
| Monitor | 告警触发与恢复（`monitor-cli`，只读） |

来源、策略白名单、接收表、执行器和提示词都在面板里配置。默认 `github-watch` 关闭，GitLab / 飞书 / Lone / Monitor 开启。

### Product agents（`dsh-plugin-product-subagents`）

把 Codex、Claude Code 和任意 ACP Agent 变成基于角色的、可续聊的子代理；左侧栏「Agent 状态」面板展示每个 Agent 的可用性、登录检查、运行中/异常状态与最近运行记录。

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
