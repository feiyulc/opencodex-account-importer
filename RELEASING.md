# Release Checklist

## GitHub Release

1. 确认 `README.md` 中的 owner/repository URL 正确。
2. 运行 `npm run check`。
3. 运行 `npm run check:package`，确认真实 tarball 可以安装并启动 CLI。
4. 运行 `npm run check:macos-app`，确认占位账号端到端导入通过。
5. 运行 `npm pack --dry-run`，确认包内没有测试凭证或本地文件。
6. 在 macOS 隔离目录编译 Finder droplet，并验证双击与拖放 handler。
7. 在真实本机运行 `ocx-import route verify --require-families gpt,grok,gemini`，再重启 Codex 与 OpenCodex 后复验。
8. 确认 GitHub Actions 在 Node 20/22、Linux/macOS/Windows 全部通过。
9. 检查变更中没有真实 token：`npm run check:secrets`。
10. 在 GitHub 仓库设置中启用 Secret scanning、Push protection 和 Private vulnerability reporting。
11. 确认 CodeQL workflow 通过。
12. 更新 `CHANGELOG.md` 和 `package.json` 版本。
13. 创建带注释 tag，例如 `v0.3.0`。
14. 从 tag 创建 GitHub Release，附上兼容的 OpenCodex/Codex 版本与已知限制。

## npm Release（可选）

1. 先确认包名 `opencodex-account-importer` 可用且 npm 账号启用 2FA。
2. 运行 `npm pack` 并检查 tarball。
3. 运行 `npm publish --access public`。
4. 在干净临时目录验证 `npm install -g opencodex-account-importer`。
5. README 只有在发布验证成功后才能把 npm 命令标成默认安装方式。

## Rollback

- GitHub Release 有问题时，先标记为 pre-release 或撤下附件，并发布修正版；不要移动已公开 tag 指向。
- npm 版本原则上不覆盖；发布新的 patch 版本。必要时按 npm 规则 deprecate 有问题的版本。
- 导入造成用户配置问题时，优先使用 `~/.opencodex/backups/ocx-import-*` 恢复，不要删除整个配置目录。
- 本地路由有问题时先运行 `ocx-import route disable`；它会移除工具管理的 provider/LaunchAgent，并恢复启用前的默认 provider。
