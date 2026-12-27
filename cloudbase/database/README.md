# CloudBase 数据库声明

> 当前口径：上线配置、15 个活动集合（含休眠的 `scenes`）与 17 个规则文件以 [`docs/phase1/04-上线与运维.md`](../../docs/phase1/04-上线与运维.md) 为准。下文保留各次切片的本地声明；其中旧提醒集合、旧索引和“默认规则即可”的表述已被 v2 取代。

本目录记录用户与资料功能需要人工在 CloudBase 控制台配置的数据库事实。仓库目前没有自动部署数据库规则的流水线。

## 账号集合

以下集合禁止小程序客户端直接读写；所有访问必须经云函数及管理权限完成：

| 集合 | 客户端规则文件 | 用途 |
|---|---|---|
| `users` | `rules/users.json` | 稳定 `uid` 与公开资料 |
| `user_identities` | `rules/user_identities.json` | 登录身份、手机号哈希/密文 |
| `auth_challenges` | `rules/auth_challenges.json` | 验证码与高风险操作 challenge |
| `account_deletion_requests` | `rules/account_deletion_requests.json` | 注销冷静期状态机 |

规则文件的 `read`、`write` 均为 `false`。部署切片 1 前先创建前两个集合并应用对应规则；后两个集合可在各切片开始前创建，但规则文件先固定下来，避免届时误开放客户端权限。

## 切片 1 索引

- `user_identities.uid`：普通升序索引，供后续按用户枚举登录身份。
- `user_identities._id`：主键，已由确定性身份哈希承担渠道唯一键。
- `users._id`：主键，即稳定 `uid`。

后续切片需要再配置：

- `user_identities.phone_hash`：在确认控制台支持唯一、稀疏索引后建立唯一约束；应用层事务校验仍保留。
- `account_deletion_requests(status, execute_after)`：供到期清理扫描。
- `auth_challenges(uid, purpose, expires_at)`：供高风险操作查询和清理。

## AI 成本保护集合（ai-cost-behavior）

以下集合仅允许云函数服务端访问，客户端规则统一为 `read: false / write: false`：

| 集合 | 客户端规则文件 | 用途 |
|---|---|---|
| `ai_usage_daily` | `rules/ai_usage_daily.json` | 按 UTC+8 日期保存用户与全站分钟/每日计数 |
| `ai_quota_whitelist` | `rules/ai_quota_whitelist.json` | 按 `uid` 配置的服务端白名单；后台控制台维护 |
| `ai_parse_cache` | `rules/ai_parse_cache.json` | 按用户隔离的 5 分钟解析结果缓存与短期并发锁 |

部署 `parseUserInput` 新版本前必须先在 CloudBase 创建三个集合并应用禁读写规则；否则新函数会 fail closed 返回 `AI_UNAVAILABLE`。`ai_parse_cache` 的过期文档不会命中；物理清理依赖部署环境的 TTL/运维策略，本期不新增定时清理函数。

## 反馈建议集合（settings-feedback-about）

| 集合 | 客户端规则文件 | 用途 |
|---|---|---|
| `user_feedback` | `rules/user_feedback.json` | 保存用户通过「设置 → 反馈建议」提交的 1–150 字反馈；仅云函数可写 |

文档字段：`_id`（`f` + 31 位哈希）、`uid`、`content`、`app_version`、`env_version`、`platform`、`status:'new'`、`created_at`、`updated_at`。客户端规则为 `read:false / write:false`，不提供客户端查询接口；部署新版 `userAccount` 前先创建集合并应用规则。

## 业务数据归属（business-uid-cutover）

- `tasks`、`behavior_logs`、`reminder_settings`、`reminder_logs` 的归属统一使用 `uid`。
- 当前无真实用户；现有开发/体验数据保留，并通过一次受控回填将 `_openid` 映射到 `uid`。
- 迁移后的旧 `_openid` 可暂时保留作回滚痕迹，但新业务代码不得用它查询/写入归属；最终清理另立后续切片。
- 不默认新增索引；如新查询需要索引，先停下确认。

### 当前环境执行记录（2026-12-16）

- 已在写入前备份 `tasks`、`behavior_logs`、`reminder_settings`、`reminder_logs`。
- 数据阶段：`tasks 66`、`behavior_logs 244`、`reminder_logs 55` 全部补齐 `uid`，冲突 0。
- 提醒阶段：创建 1 条 `_id=uid` 的 `reminder_settings`，并禁用 legacy openid 设置；当前总设置 2 条、仅 1 条 enabled。
- 再次 dry-run：`toUpdate=0`、`toCreate=0`、`toDisable=0`、`conflicts=0`。
- 真机任务/历史/统计/提醒验证待用户确认。

## 部署检查

1. 在控制台确认集合规则显示为“所有用户不可读写”。
2. 用普通小程序端数据库调用分别尝试读取和写入服务器集合，两项都必须被拒绝。
3. 用云函数侧调用 `ensureUser` 验证管理权限可正常读写，并核对只创建一条用户和一条身份。

## 当前环境执行记录

2026-12-15 已在授权环境完成：

- 确认 `users` 已存在，并创建 `user_identities`、`auth_challenges`、`account_deletion_requests`。
- `users`、`user_identities`、`auth_challenges`、`account_deletion_requests` 均为自定义规则 `read: false / write: false`，并已回读确认。
- 为 `user_identities.uid` 创建普通升序索引 `uid_1`。
- 未修改 `tasks`、`behavior_logs`、`reminder_settings`、`reminder_logs` 的既有数据。

第 2 项客户端拒绝读写与第 3 项真实会话下的 `ensureUser` 幂等，仍需按上节在微信开发者工具中完成运行态验收。

## 交互 v2 本地声明（2026-12-24）

`scenes`、`tasks`、`routines`、`daily_review_settings`、`daily_review_logs`、`interaction_operations` 的仓库规则均禁止客户端读写。2026-12-24 补齐 `behavior_logs.json` 后，13 个活动集合都有显式拒绝规则，并由 `scripts/check-database-rules.js` 检查；目标环境是否已应用仍须回读和实测。

查询索引见 [07 章](../../docs/phase1/features/07-交互v2数据契约.md#32-查询与索引)，目标环境是否已配置需要控制台回读。`daily_review_settings(reserved, sending_at, next_at, _id)` 同时服务到期扫描与两分钟未完成发送的回收。interaction_operations 主键隔离每位用户的 head 和 receipt，仅 receipt 顶层 expiresAt 适用 TTL，24 小时后逻辑拒绝重放。上线前核实 TTL、事务容量和账号清理时删除两类记录。幂等回执用普通 SHA-256 摘要判断请求内容是否一致，不再需要服务端密钥。

## 清单与手机日历本地声明（2026-12-27）

新增两个活动集合，均仅允许云函数管理权限访问，规则文件为 read:false / write:false：
- checklists：清单模板，uid、name、items[{itemId,content,order}]、activeRunId、source、created_at、updated_at。
- checklist_runs：活动核对与已完成只读记录，uid、checklistId、checklistName、items[{runItemId,templateItemId,content,checked}]、status、started_at、completed_at、updated_at。

check-database-rules.js 现检查 15 个活动集合，仓库共 17 个规则文件（另两个预留账号集合继续禁读写）。旧 scenes 集合休眠：不再被业务读取/写入/迁移，但规则保持禁读写，账号注销仍删除该 uid 的旧文档。手机日历不新增任何集合，本地标记只在客户端。

目标环境上线前须新建两集合、应用规则并核对查询索引：
- checklists(uid, created_at desc, _id)
- checklist_runs(uid, status, completed_at desc, _id desc)
- checklist_runs(uid, checklistId, status)

本次只修改本地源码与声明，未操作云环境。
