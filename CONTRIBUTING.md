# Contributing

感谢参与 OpenCodex Account Importer。

## 开始

```bash
git clone https://github.com/feiyulc/opencodex-account-importer.git
cd opencodex-account-importer
npm install
npm run check
```

需要 Node.js 20 或更高版本。

## 安全边界

- 不要提交真实 access token、refresh token、id token、Agent Identity 私钥或账号导出 JSON。
- 新格式 fixture 必须使用明显的占位值，例如 `access-placeholder`。
- 不要让 parser 根据相似字段“猜测”来源格式；格式识别必须有明确判定条件。
- 错误、dry-run、skipped 和测试快照不得包含完整凭证。
- 修改目标文件写入逻辑时，必须覆盖备份、失败回滚、去重和 active 账号行为。

## Pull Request

一个 PR 应保持单一目标，并包含：

1. 问题或格式来源说明。
2. 脱敏输入结构或官方源码依据。
3. 对应 parser/target 测试。
4. `npm run check` 的通过结果。
5. 涉及 OpenCodex 内部 schema 时，注明验证过的 OpenCodex 版本。

不要在 Issue 或 PR 中粘贴真实凭证。需要说明格式时，只保留字段名并把值替换为占位符。
