# Changelog

本项目基于 [deepseek-ai/dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype) 的首个公开版本（0.1.0）。

## 未发布

- 显示名称改为 **HLL Superagent**（侧栏入口、面板标题、插件详情）。

### 变更

- **移除钉钉 Source**：内置的 `dingtalk-bot`、钉钉来源插件、面板中的钉钉设置与账号、提示词技能、环境变量、测试和文档一并删除。GitHub、GitLab、飞书三个 Source 不受影响。
- 默认配置改为以**自托管 GitLab + 飞书**为主：`github-watch` 默认关闭，`gitlab-watch` 与 `feishu-watch` 默认开启；仍可在配置里换回 GitHub。

## 0.2.0 — 2026-11-03

hll-superagent 的首个版本。

### 新增

- **自建 GitLab Source**：读取智能体账号的 Todo（读完 Thread 后自动标记完成）、订阅的 Issue 和 MR；可选接收项目内所有新 Issue、MR、评论和默认分支流水线；用评论回复；MR 绑定到工单，合并后工单结束；支持部署在相对路径下的 GitLab。
- **只接聊天 Source 也能运行**：不配置代码平台，用于排查、调研这类不需要 PR 的工作。
- **代码平台接口**：PR/MR 相关能力统一抽象，GitHub 和 GitLab 各自实现。

### 修复

- 按对话语言回复，中文对话里回中文。
- 改写更多 SSH 地址形式，worker 不会用到运维人员自己的密钥。
- GitLab：被删除的 Issue/MR 不再重复回复；评论按内容去重；存量屏蔽列表可正常加载。
- 读取含非 UTF-8 字节的进程列表；清空 GitHub Source 时保留保存校验。

### 工程

- CI：Node 22 / 24 上运行 `pnpm check`。
- `upstream-sync` 工作流：每天检查上游，有更新就自动开合并 PR，冲突时开 Issue。
