# QBox API gateway (vendored)

本机网关源码，随部署仓库分发，由 `deploy.sh` 安装到 `~/.local/share/qbox-api/`。

- `cli.mjs`：命令行入口，子命令 `serve` / `start` / `stop` / `status` / `login` / `key` / `config` / `models`
- `server.mjs`：`127.0.0.1:8317` 的 OpenAI / Anthropic / Gemini 兼容网关，把请求转到公司 QBox 会话
- `clients.mjs`：为 codex / pi / dsh 写客户端配置
- `proto/`：协议转换（请求、上游、读取、输出、排队）

运行期文件不在这里：配置 `~/.config/qbox-api/config.json`、API Key `~/.config/qbox-api/api-key`、日志 `~/.local/share/qbox-api/logs/`。
`deploy.sh` 只安装代码和默认配置，不覆盖已有的 `config.json`；登录仍由本人在 QBox 窗口完成。
