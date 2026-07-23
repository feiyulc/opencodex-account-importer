# OpenCodex Account Importer

[![CI](https://github.com/feiyulc/opencodex-account-importer/actions/workflows/ci.yml/badge.svg)](https://github.com/feiyulc/opencodex-account-importer/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

把 Antigravity Tools、Sub2API、CLIProxyAPI（CPA）和 Cockpit Tools 导出的账号 JSON 直接导入 OpenCodex，无需逐个重新进行 OAuth 登录。

工具只在本机读取和写入文件，不上传认证数据，也不会在导入时请求上游 API。写入前会自动备份 OpenCodex 配置。

## 支持来源

| 来源 | 支持内容 |
| --- | --- |
| CLIProxyAPI / CPA | Codex OAuth 单账号 JSON |
| Cockpit Tools | Codex OAuth 账号数组 |
| Sub2API | OpenAI OAuth、Agent Identity、Grok/xAI OAuth |
| Antigravity Tools | 账号数组、refresh-only 及含 access token 的导出 |

各来源使用独立的严格识别规则，不会根据相似字段猜测格式。完整字段说明见 [支持格式](docs/FORMATS.md)。

## 安装

需要 Node.js 20 或更高版本：

```bash
node --version
npm install -g github:feiyulc/opencodex-account-importer
ocx-import --version
```

支持 macOS、Windows 和 Linux。

## 交给 Codex / Claude Code

把导出 JSON 文件或文件夹附加到消息中，或者写出它的完整路径，然后将下面整段指令交给 Codex、Claude Code 或其他终端代理：

```text
请安装并使用 github:feiyulc/opencodex-account-importer，
将我在本次消息中附加或指定的 Antigravity Tools、Sub2API、CLIProxyAPI/CPA 或 Cockpit Tools 导出 JSON 正式导入本机 OpenCodex：
先确认 Node.js 不低于 20，并执行 npm install -g github:feiyulc/opencodex-account-importer；
单个文件使用 ocx-import --file "<JSON完整路径>" --dry-run，文件夹使用 ocx-import --dir "<文件夹完整路径>" --dry-run；
校验成功后不要停在预览，也不需要再次询问，立即用相同命令去掉 --dry-run 完成正式导入，最后执行 ocx-import --verify；
不要打印、上传、复制或提交 token、私钥、邮箱或原始 JSON 内容，只报告识别来源、导入/更新/跳过数量、备份目录和验证结果；
如果 dry-run 失败，停止写入并只报告脱敏错误。
```

## 直接使用

单个文件先校验，再正式导入：

```bash
ocx-import --file ~/Desktop/account-export.json --dry-run
ocx-import --file ~/Desktop/account-export.json
```

批量导入一个文件夹：

```bash
ocx-import --dir ~/Desktop/account-exports --dry-run
ocx-import --dir ~/Desktop/account-exports
```

`--dir` 只读取文件夹第一层的 `.json` 文件。批量导入默认采用 fail-closed：任一文件解析失败，整批都不会写入。

常用选项：

| 选项 | 作用 |
| --- | --- |
| `--dry-run` | 校验和显示脱敏结果，不写入文件 |
| `--no-activate` | 导入后保留当前 active 账号 |
| `--allow-partial` | 目录导入时允许写入解析成功的文件；命令仍返回非零状态 |
| `--verify` | 检查 OpenCodex 目标配置是否可读取 |
| `--version` | 显示当前版本 |

自定义 OpenCodex 配置目录：

```bash
OPENCODEX_HOME=/path/to/.opencodex ocx-import --file /path/to/export.json
```

Windows PowerShell：

```powershell
$env:OPENCODEX_HOME = "$HOME\.opencodex"
ocx-import --file "$HOME\Desktop\account-export.json"
```

## 安全与备份

- 输入 JSON、`config.json`、`auth.json` 和 `codex-accounts.json` 都包含敏感认证信息，不要上传到 Issue、日志、截图或聊天。
- 正常输出会遮罩凭证和账号身份，但原始导出文件仍需妥善保管。
- 每次正式写入前，旧配置会备份到 `$OPENCODEX_HOME/backups/ocx-import-*`；未设置变量时位于 `~/.opencodex/backups/ocx-import-*`。
- 如果 token 曾经公开暴露，应先在对应服务撤销或重新授权，再导入新凭证。
- 工具校验字段结构和账号一致性，但不验证 JWT 签名或账号所有权。

恢复备份时，先停止 OpenCodex，把目标备份目录中的配置文件复制回 OpenCodex 配置目录，然后重新启动并运行：

```bash
ocx-import --verify
```

## 兼容性

- Node.js 20 或更高版本。
- 当前适配基准为 OpenCodex `2.7.35`。
- OpenCodex 的账号文件结构不是稳定公开 API；升级 OpenCodex 后建议先使用 `--dry-run` 和 `--verify`。

## 升级与卸载

升级到 GitHub `main` 最新版本：

```bash
npm install -g github:feiyulc/opencodex-account-importer@main
```

卸载工具：

```bash
npm uninstall -g opencodex-account-importer
```

卸载不会删除 OpenCodex 配置、已导入账号或备份。

## 项目文档

- [支持格式](docs/FORMATS.md)
- [贡献指南](CONTRIBUTING.md)
- [安全策略](SECURITY.md)
- [更新记录](CHANGELOG.md)

## License

[MIT](LICENSE)
