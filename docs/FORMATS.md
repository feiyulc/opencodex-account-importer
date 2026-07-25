# Supported Export Formats

本文档只展示字段结构。所有值都是占位符，不能直接作为可用凭证。

## CLIProxyAPI / CPA Codex

CPA 必须是单个根对象：

```json
{
  "type": "codex",
  "account_id": "account-placeholder",
  "chatgpt_account_id": "account-placeholder",
  "chatgpt_user_id": "user-placeholder",
  "email": "user@example.com",
  "plan_type": "free",
  "id_token": "id-token-placeholder",
  "access_token": "access-token-with-exp-placeholder",
  "refresh_token": "refresh-token-placeholder",
  "last_refresh": "2026-01-01T00:00:00.000Z",
  "expired": "2026-01-01T01:00:00.000Z"
}
```

`expired` 缺失时，工具要求 access token JWT 内存在数值型 `exp`。`last_refresh` 不是过期时间。

`chatgpt_account_id` 是 workspace ID；`chatgpt_user_id` 是 workspace 内的用户 ID。Team/K12 多个用户可以共享前者，工具会优先用两者组合识别用户。缺少 user ID 时才使用规范化邮箱作为兼容回退。

部分新版 CPA/Cockpit 导出省略顶层 `account_id`。两种格式都可使用 access/id token 中一致的 `chatgpt_account_id` 作为可验证替代。只有 CPA 还允许 access token namespaced `poid` 与 id token 中唯一一个带有效 ID、且明确标记 `is_default: true` 的 organization 完全一致时派生账号 ID；这条兼容规则不会扩散到 Cockpit 或 Sub2API。只有单边证据、没有默认标记、默认项缺少 ID、存在多个默认项或令牌冲突时都会拒绝导入。新版 namespaced `user_id` 会作为用户身份读取。

OpenAI OAuth 的显式 workspace ID 必须与 access/id token 中受支持的 workspace claim 一致；不一致时整条记录拒绝导入。邮箱回退身份升级到 user ID 后，工具会在 OpenCodex 目录中维护仅含哈希键的 `ocx-import-identities.json` 别名文件，以便邮箱变化仍更新同一记录。

## Cockpit Tools Codex

Cockpit Tools 使用只包含 Codex 对象的根数组。它不是 CPA 单对象，也不是 Sub2API `accounts` envelope：

```json
[
  {
    "type": "codex",
    "account_id": "account-placeholder",
    "chatgpt_user_id": "user-placeholder",
    "email": "user@example.com",
    "id_token": "id-token-placeholder",
    "access_token": "access-token-with-exp-placeholder",
    "refresh_token": "refresh-token-placeholder",
    "last_refresh": "2026-01-01T00:00:00.000Z",
    "expired": "2026-01-01T01:00:00.000Z"
  }
]
```

每个元素都必须是对象，且 `type` 必须精确等于 `codex`；数组混入其他来源或放进 `accounts` 包装时会拒绝。`expired` 缺失时，同样要求 access token JWT 内存在数值型 `exp`。

Cockpit 元素省略顶层 `account_id` 时，必须由 access/id token 中一致的 `chatgpt_account_id` 证明身份；不会使用 CPA 专属的 `poid`/default organization 兼容规则。

## Sub2API Envelope

Sub2API 使用 `accounts[].credentials`。OpenAI OAuth 示例：

```json
{
  "accounts": [
    {
      "name": "OpenAI account",
      "platform": "openai",
      "credentials": {
        "access_token": "access-token-placeholder",
        "refresh_token": "refresh-token-placeholder",
        "chatgpt_account_id": "account-placeholder",
        "chatgpt_user_id": "user-placeholder",
        "email": "user@example.com",
        "plan_type": "plus"
      }
    }
  ]
}
```

同一个 Team/K12 workspace 中的不同 `chatgpt_user_id` 会分别写入 OpenCodex 账号池。显式字段与 access/id token 中受支持的 `chatgpt_user_id` claim 不一致时，整条记录会 fail closed；工具不会使用 `sub` 猜测 OpenAI 用户 ID。

OpenAI OAuth 记录必须包含非空的 `credentials.access_token`。存在 `credentials.refresh_token` 时，OpenCodex 可在 access token 到期后自动刷新；缺少 refresh token 时，工具只接受带有可验证且仍有效 JWT `exp` 的 access token，并把新账号标记为“短期账号”。短期账号可以立即使用，但到期后必须重新导入新的凭据。无法确认到期时间、已过期或即将过期的 access-only 记录会被拒绝。若同一规范账号在 OpenCodex 中已经保存了非空 refresh token，后续 access-only 导入只更新 access token，不会清空原有刷新凭据或把长期账号降级。

Agent Identity 示例：

```json
{
  "accounts": [
    {
      "name": "Agent Identity account",
      "platform": "openai",
      "credentials": {
        "auth_mode": "agentIdentity",
        "chatgpt_account_id": "account-placeholder",
        "email": "user@example.com",
        "agent_runtime_id": "runtime-placeholder",
        "agent_private_key": "private-key-placeholder",
        "task_id": "task-placeholder"
      }
    }
  ]
}
```

xAI/Grok 示例：

```json
{
  "accounts": [
    {
      "name": "Grok account",
      "platform": "grok",
      "credentials": {
        "access_token": "access-token-placeholder",
        "refresh_token": "refresh-token-placeholder",
        "sub": "account-placeholder",
        "email": "user@example.com",
        "expires_at": "2026-01-01T01:00:00.000Z"
      }
    }
  ]
}
```

## Antigravity Tools

常见导出是 refresh-only 数组：

```json
[
  {
    "email": "user@example.com",
    "refresh_token": "refresh-token-placeholder"
  }
]
```

工具也接受单对象以及包含可选 `access_token`、`expires_at`、`project_id` 的账号对象。

## Adding a Format Variant

如果上游工具更改字段：

1. 提供官方源码、schema 或完全脱敏的字段结构。
2. 不要把格式变化塞进其他 parser 的模糊 fallback。
3. 添加独立识别条件和 fail-closed 测试。
4. 验证 dry-run 和错误输出不包含凭证。
