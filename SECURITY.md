# Security Policy

## Supported Version

当前安全修复面向最新的 `0.3.x` 版本。

## Reporting

请优先使用 GitHub Private Vulnerability Reporting：

`https://github.com/feiyulc/opencodex-account-importer/security/advisories/new`

不要在公开 Issue、PR、聊天或日志中提交真实 token、私钥、邮箱账号导出或 OpenCodex 凭证文件。

报告中请提供：

- 受影响版本和操作系统。
- 最小复现步骤。
- 完全脱敏的 JSON 结构。
- 可能泄露或破坏的字段类型，不要提供字段真实值。

如果凭证已经暴露，请先撤销或重新授权；删除消息或关闭 Issue 不能使 refresh token 失效。

## Threat Model

本工具假设运行它的本地用户有权读取输入 JSON 和写入自己的 OpenCodex 配置目录。它不验证账号所有权、不验证 JWT 签名，也不保护已被恶意软件控制的主机。安全目标是：不主动上传凭证、不在正常输出中泄露凭证、写前备份、失败回滚，并尽可能限制目标文件权限。

Codex 免登录路由只允许连接本机回环地址。工具拒绝为绑定到局域网或公网接口的 OpenCodex 启用无 OpenAI 认证模式。
