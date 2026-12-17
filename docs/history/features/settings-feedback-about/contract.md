# settings-feedback-about — 前后端契约

> 版本：v1 | 日期：2026-12-17 | 状态：F2 已确认

## `userAccount.submitFeedback`

### 请求

```js
{
  action: 'submitFeedback',
  feedbackId: string,   // 32 位小写十六进制，客户端生成
  content: string,      // 原始多行文本；服务端做规范化与 1–150 字符校验
  appVersion?: string,  // 可选，最多 32 位 [0-9A-Za-z._-]
  envVersion?: 'develop'|'trial'|'release'
}
```

- 客户端传入的 `uid`、`openid` 或其他身份字段全部忽略。
- 服务端通过 `cloud.getWXContext()` + `shared/cloud-auth` 解析 `uid`，允许 `active` / `pending_deletion`。

### 成功响应

```js
{ success: true }
```

### 失败响应

```js
{ success: false, code: string, error: string, retryable: boolean }
```

| code | 触发条件 | retryable | 用户提示 |
|---|---|---:|---|
| `FEEDBACK_EMPTY` | 规范化后为空或纯空白 | false | 请先填写反馈内容 |
| `FEEDBACK_TOO_LONG` | 超过 150 个 Unicode 字符 | false | 反馈内容不能超过 150 字 |
| `FEEDBACK_INVALID` | 非字符串或包含非法控制字符 | false | 反馈内容包含不支持的字符 |
| `FEEDBACK_INPUT_INVALID` | `feedbackId` 非 32 位十六进制 | false | 反馈参数无效，请重试 |
| `FEEDBACK_SUBMIT_FAILED` | 数据库暂不可用 | true | 反馈提交失败，请稍后重试 |

鉴权失败直接返回共享 `cloud-auth` 的 `AUTH_*` 结构，不进入反馈写入。

## 反馈内容规则

- 输入必须为字符串；`\r\n`/`\r` 统一为 `\n`；保留内部换行。
- 去首尾空白并做 NFC；允许 `\n`、`\t` 和普通文本，拒绝 NUL、退格、ESC 等控制字符。
- 长度按 Unicode 码点计算，1–150（`Array.from(text).length`）。
- 客户端限制输入到 150 个码点并计数；服务端重新校验，不信任客户端。

## 幂等与归属

- 服务端文档 ID：`f` + `SHA-256("jott:user_feedback:v1\\0" + uid + "\\0" + feedbackId).slice(0,31)`，总长 32。
- 相同 `uid + feedbackId` 再次提交直接返回成功，不覆盖第一次内容；不同 `uid` 使用相同 `feedbackId` 时 ID 不同、互不影响。
- 每次新建写入 `uid`、规范化 `content`、`app_version`、`env_version`、`platform:'wechat_mp'`、`status:'new'`、`created_at`、`updated_at`。
- 不把反馈正文写入服务端日志或客户端缓存。

## 关于页数据契约

- 版本解析纯函数输入 `wx.getAccountInfoSync` 结果（不可用时为空）：
  - `version` 合法时使用实际版本号；为空/非法时回退 `1.0.0`。
  - `envVersion` 仅作为反馈提交的元数据，不在关于页展示。
- 设置页右侧版本标签与关于页使用同一版本解析函数。

## 兼容与发布

- 新增 `submitFeedback` action 与两个页面均为 additive。
- 旧客户端不调用新 action，不影响现有 `ensureUser/updateProfile`。
- 部署顺序：创建 `user_feedback` 集合并应用禁读写规则 → 部署 `userAccount` → 发布客户端。
- 旧客户端遇到新 `userAccount` 无变化；新客户端遇到旧 `userAccount` 时提交返回未知 action，页面 toast 失败并保留草稿。

