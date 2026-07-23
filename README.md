# OpenCodex Account Importer

[![CI](https://github.com/feiyulc/opencodex-account-importer/actions/workflows/ci.yml/badge.svg)](https://github.com/feiyulc/opencodex-account-importer/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

轻量、无 GUI 的本地 CLI：把已有的认证导出 JSON 转换成 OpenCodex 能识别的账号池，不需要逐个 OAuth 登录。

它只做本地文件解析和写入，不把认证文件上传到第三方，也不会在导入过程中主动请求上游 API。

## 解决什么问题

很多用户已经在 Antigravity Tools、Sub2API、CLIProxyAPI（CPA）或 Cockpit Tools 中积累了多个账号。逐个打开浏览器重新授权既慢，也容易把账号弄混。本工具读取这些工具已经导出的 JSON，完成格式识别、账号去重、备份和 OpenCodex 配置写入。

## 支持格式

| 来源 | 识别内容 | OpenCodex 目标 |
| --- | --- | --- |
| CLIProxyAPI / CPA | 严格的 Codex 单账号 OAuth JSON | `codex-accounts.json` + `config.json` |
| Cockpit Tools | 根数组中的 Codex OAuth 账号 | `codex-accounts.json` + `config.json` |
| Sub2API | OpenAI OAuth、Agent Identity、Grok/xAI OAuth | GPT pool 或 OAuth provider |
| Antigravity Tools | 账号数组、refresh-only 导出、含 access token 的导出 | `google-antigravity` OAuth pool |

CPA 不是 Sub2API envelope。CPA 必须是单个根对象，`type` 精确等于 `codex`，并包含非空 `access_token`、`refresh_token`、`account_id`、`email`。如果同时出现 `chatgpt_account_id`，它必须与 `account_id` 一致；工具不会猜测字段含义，也不会把 CPA 数组误判成 Antigravity。Cockpit Tools 是独立的根数组格式：数组中的每个对象都必须满足同样的 Codex 字段校验，混合数组会拒绝。

完整的脱敏字段示例见 [docs/FORMATS.md](docs/FORMATS.md)。

## 一句话安装

下面的 GitHub 安装命令在仓库公开后即可使用：

```bash
npm install -g github:feiyulc/opencodex-account-importer
```

安装后检查：

```bash
ocx-import --help
ocx-import --version
```

仓库尚未发布到 npm。未来发布 npm 包后，安装命令可以简化为：

```bash
npm install -g opencodex-account-importer
```

不想全局安装时：

```bash
git clone https://github.com/feiyulc/opencodex-account-importer.git
cd opencodex-account-importer
npm install
node bin/ocx-import.mjs --help
```

## 给 Codex / Claude Code 的一句话

把导出 JSON 文件或文件夹附加到消息中，或在消息里写出它的完整路径，然后把下面整句话交给 Codex、Claude Code 或其他终端代理：

```text
请安装并使用 GitHub 仓库 github:feiyulc/opencodex-account-importer，
把我在本次消息中附加或指定的 Sub2API、CLIProxyAPI/CPA 或 Antigravity Tools 导出 JSON 转换并正式导入本机 OpenCodex：
先确认 Node.js 版本不低于 20 并执行 npm install -g github:feiyulc/opencodex-account-importer，
单个 JSON 用 ocx-import --file "<JSON完整路径>" --dry-run、文件夹用 ocx-import --dir "<文件夹完整路径>" --dry-run 做格式和写入前校验；
校验成功后不要停在预览，也不需要再次询问，立即用相同命令去掉 --dry-run 完成正式导入，最后执行 ocx-import --verify；
不要打印、上传、复制或提交任何 access_token、refresh_token、id_token、私钥、邮箱或原始 JSON 内容，
只向我报告识别到的来源格式、导入/更新/跳过数量、备份目录和最终验证结果。
```

这条指令会先用 dry-run 阻止格式错误或部分失败写入，但最终目标是完成正式导入；只有 dry-run 失败时代理才应停止并报告脱敏错误。

## 快速使用

需要 Node.js 20 或更高版本：

```bash
node --version
```

先预览，不写入：

```bash
ocx-import --file ~/Desktop/codex-credential.json --dry-run
```

确认预览无误后导入：

```bash
ocx-import --file ~/Desktop/codex-credential.json
```

批量导入一个目录：

```bash
ocx-import --dir ~/Desktop/exports
```

`--dir` 只扫描该目录第一层的全部 `.json` 文件，不递归子目录。建议使用只包含账号导出文件的专用目录。

导入但保持当前 active 账号：

```bash
ocx-import --dir ~/Desktop/exports --no-activate
```

检查 OpenCodex 目标文件：

```bash
ocx-import --verify
```

批量导入默认是 fail-closed：只要有一个文件解析失败，就不会写入任何账号。确认要部分导入时才使用：

```bash
ocx-import --dir ~/Desktop/exports --allow-partial
```

此时命令仍会以非零退出码结束，方便脚本发现部分失败。

## Windows

PowerShell：

```powershell
$env:OPENCODEX_HOME = "$HOME\.opencodex"
bin\ocx-import.cmd --file "$HOME\Desktop\codex-credential.json" --dry-run
```

CMD：

```bat
set "OPENCODEX_HOME=%USERPROFILE%\.opencodex"
bin\ocx-import.cmd --file "%USERPROFILE%\Desktop\codex-credential.json" --dry-run
```

Windows 的 POSIX 文件模式位不等同于 ACL。工具会尽力设置 `600`/`700`，但 Windows 用户仍应确认 OpenCodex 配置目录只对当前用户可读。

## 写入内容

- OpenAI Codex OAuth：写入 `config.json` 和 `codex-accounts.json`，并设置 `providers.openai` 为 pool 模式。
- Agent Identity：保留 `agentRuntimeId`、`agentPrivateKey`、`taskId` 等必要字段，不伪造 OAuth token。
- xAI/Grok、Google Antigravity：写入 `auth.json` 的多账号结构，并补写对应 provider 配置。
- 每次写入前备份被修改文件到 `$OPENCODEX_HOME/backups/ocx-import-*`；未设置该变量时就是 `~/.opencodex/backups/ocx-import-*`。
- 重导入账号时按账号身份更新原记录，重算 refresh grant fingerprint，并清除旧验证状态。
- 正常的 `--dry-run`、错误和 skipped 结果会遮罩凭证与身份摘要；仍不要把原始输入文件或未知第三方错误日志发布到公开渠道。

Antigravity Tools 的 refresh-only 导出会以空 access token 保存，OpenCodex 第一次实际使用该 provider 时再走 refresh 流程；refresh token 仍必须存在。

## CPA 严格规则

CPA 解析器的接受条件：

1. 根节点必须是普通 JSON 对象，不能是数组或 `accounts` 包装。
2. `type` 必须精确等于 `codex`。
3. `access_token`、`refresh_token`、`account_id`、`email` 必须是非空字符串。
4. 顶层 `chatgpt_account_id` 如果存在，必须与 `account_id` 完全一致。
5. access/id token 中明确存在的 `chatgpt_account_id` claim 也必须一致。
6. 优先使用 CPA 的 `expired`；缺失时才使用 access token JWT 的数值 `exp`。
7. 没有有效过期信息时拒绝，不使用 `last_refresh` 或“当前时间加一小时”猜测。
8. JWT payload 只用于元数据一致性检查，不代表签名验证。

官方 CPA 字段定义可以在 [CLIProxyAPI token.go](https://github.com/router-for-me/CLIProxyAPI/blob/main/internal/auth/codex/token.go) 中核对。

## 安全注意事项

- 不要把导出 JSON 提交到 Git、GitHub Issue、日志、截图或聊天记录。
- 不要把真实账号文件放入本仓库的 `test/fixtures`；fixture 必须使用占位 token。
- 如果 access/refresh/id token 已经暴露，先在对应服务侧撤销或重新授权，再导入新的导出文件。
- 工具不会验证 JWT 签名，也不会证明账号所有权；它只做格式和字段一致性检查。
- OpenCodex 的 `config.json`、`auth.json`、`codex-accounts.json` 都属于敏感文件，分享问题时只提供脱敏结构。

## 兼容性

当前按 OpenCodex `2.7.35` 的内部文件结构适配，并用脱敏 fixture 和当前源码 loader 验证：

```text
test/fixtures/opencodex-2.7.35
```

这不是 OpenCodex 的稳定公开 API。未来 OpenCodex 修改内部 schema 后，需要更新 target adapter。当前自动测试在 Node.js 22 上通过，Node.js 20 是最低版本；GitHub Actions 会覆盖 Node 20/22 与 macOS/Linux/Windows。

## 开发

```bash
npm install
npm test
npm run check:package
npm pack --dry-run
```

`check:package` 会生成真实 tarball、安装到临时目录，并从安装后的包执行 `ocx-import --version` 和 `ocx-import --help`。

项目不依赖第三方运行时包，核心代码位于：

- `src/parsers.mjs`：CPA、Sub2API、Antigravity 解析与规范化
- `src/opencodex-target.mjs`：备份、去重、原子写入、验证
- `bin/ocx-import.mjs`：CLI 入口
- `test/`：脱敏 parser、target、OpenCodex 2.7.35 fixture 测试

## 升级与卸载

从 GitHub 安装的版本可以这样升级：

```bash
npm install -g github:feiyulc/opencodex-account-importer@main
```

卸载：

```bash
npm uninstall -g opencodex-account-importer
```

卸载 CLI 不会删除 `~/.opencodex`、已导入账号或备份。本项目当前没有账号删除子命令。

## 从备份恢复

每次真实写入前，CLI 会在 OpenCodex 配置目录的 `backups/ocx-import-*` 中保存本次涉及的旧文件。恢复时：

1. 先停止 OpenCodex，避免它同时写配置。
2. 选择导入前对应时间的备份目录。
3. 把其中的 `config.json`、`auth.json`、`codex-accounts.json` 复制回 OpenCodex 配置目录；备份中只会包含当次实际修改过的文件。
4. 确认文件权限和 JSON 内容后重新启动 OpenCodex，并运行 `ocx-import --verify`。

不要删除整个 OpenCodex 配置目录，也不要用来自其他机器的备份覆盖本机凭证。

## 发布状态

这是可开源的 `0.1.0` MVP。首次公开发布时应完成：

- 在 GitHub 创建 `feiyulc/opencodex-account-importer` 仓库并推送代码。
- 等待 CI 在 Node 20/22、Linux/macOS/Windows 全部通过。
- 再决定是否发布 npm 包 `opencodex-account-importer`。
- GitHub 仓库公开后，把本 README 中的 GitHub 安装命令作为稳定入口；npm 包只有在实际发布后才能使用 npm 安装命令。

## License

[MIT](LICENSE)
