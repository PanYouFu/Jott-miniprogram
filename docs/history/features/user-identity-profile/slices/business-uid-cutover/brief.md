# business-uid-cutover — 业务数据归属切换到 uid 需求简报（F1）

> 日期：2026-12-15 | 所属 feature：`user-identity-profile` | 状态：F1 已确认（2026-12-15）

## Context check

- **Sources inspected**
  - `CLAUDE.md`、`.claude/workflow/manifest.json`、`.claude/workflow/user-identity-profile/state.json`
  - `docs/history/prd/Jott-user-identity-and-profile.md`、`docs/history/features/user-identity-profile/implementation-plan.md`、`implementation-plan` 的切片 4
  - `cloudfunctions/taskCrud/index.js`、`taskCrud/history.js`
  - `cloudfunctions/remind/index.js`、`remind/settings.js`、`remind/logic.js`
  - `cloudfunctions/parseUserInput/index.js`、`scripts/sync-cloud-auth.js`、`cloudbase/database/README.md`
  - 只读 CloudBase 文档数据库计数与匿名 owner 汇总（不输出 openid）
- **Reuse candidates**
  - `shared/cloud-auth` 的统一可信上下文、`resolveUid()`、`withAuthenticatedUser()`、失败响应和 `toPublicUser()`。
  - 现有 `scripts/sync-cloud-auth.js` 同步机制，扩展目标到本切片涉及的云函数。
  - `taskCrud` / `remind` 的现有 action 名称、数据形状、前端调用方式与测试模式。
  - `users` 的稳定 `uid` 与 `user_identities` 的微信身份映射；`user_identities.uid` 索引已存在。
- **Current hard constraints**
  - 当前没有真实用户数据，只有开发/体验数据；用户已确认保留并映射到 `uid`。
  - 当前只读统计：`tasks` 66 条、`behavior_logs` 244 条、`reminder_settings` 1 条、`reminder_logs` 53 条；四类记录均只有一个 owner，且全部能对应现有唯一微信身份，缺失 owner 和未映射记录均为 0。
  - 当前 `reminder_settings` 有 1 条 `enabled=true` 的记录，提醒定时器每 5 分钟运行一次；迁移期间不能让新旧配置同时处于 enabled 而造成重复发送。
  - `taskCrud` 的所有查询、更新、统计都使用 `_openid`；`remind` 的设置文档 `_id=openid`、日志 ID 含 openid，定时发送也需要 openid 作为订阅消息 `touser`。
  - `parseUserInput` 只做 AI 文本解析，不读写业务集合，也不拥有业务数据。
  - 当前工作树有未提交的 `profile-edit` 改动；进入实现前需要先处理基线，避免两个切片混在同一个 diff。
- **Conflicting or stale documents**
  - PRD 仍写着“不为当前开发/体验数据设计完整的 `_openid → uid` 历史迁移工具”；与用户当前确认的“保留并映射到 `uid`”冲突。本切片确认后同步修订 PRD。
  - 实施计划切片 4 的旧数据策略已同步为“保留并映射到 `uid`”，与用户确认一致。
- **Unresolved facts**
  - `reminder_settings` 从 `_id=openid` 改为按 `uid` 管理时，旧文档保留/停用/迁移的具体顺序与备份方式在 F2/F3 设计，不在 F1 直接实现。
  - 当前是否需要新增数据库索引，等 F2 根据真实查询模式和云数据库现状确认；不默认新增。

## 用户结果与完整流程

目标是不改变用户可见行为，把业务数据所有权从微信 `openid` 切换到稳定内部 `uid`：

```text
用户已自然进入小程序并获得稳定 uid
  → 任务、历史、统计、提醒设置和提醒日志都只认当前 uid
  → 云函数从可信微信上下文解析 uid，不使用客户端传入的所有者字段
  → 现有开发/体验数据映射到对应 uid 后保持数量、内容和状态不变
  → 提醒发送时再从 user_identities 获取当前 uid 的微信 openid
```

完成后，业务集合中的 `uid` 成为唯一归属依据；`_openid` 不再决定业务数据归属。

## 涉及的系统边界

### `taskCrud`

- 所有 action 在入口统一经过 `withAuthenticatedUser`，每个请求只解析一次 `uid`。
- `tasks` 与 `behavior_logs` 的查询、写入、删除、统计和关闭清单全部以 `uid` 为所有者。
- 返回给客户端的任务/历史/统计结构不新增内部身份字段；历史裁剪继续不返回 owner 信息。
- 客户端 action 名称和入参不变。

### `remind`

- `getSettings`、`saveSettings`、`sendTest` 经过统一鉴权并只使用当前 `uid`。
- `reminder_settings` 归属当前 `uid`；`reminder_logs` 记录 `uid`；任务查询按 `uid`。
- 订阅消息仍需要微信 `openid`：只由服务端从当前 `uid` 的 `user_identities` 读取 active 的 `wechat_mp` 身份，不信任客户端，也不恢复 `_openid` 作为业务所有者。
- 定时任务按启用的提醒设置遍历 `uid`，解析对应微信身份后发送；单个用户失败不阻断其他用户。
- `subscribeMessage.send` 权限和定时触发器保持现状，不新增权限。

### 数据迁移

- 对现有 `tasks`、`behavior_logs`、`reminder_settings`、`reminder_logs` 做一次受控映射：通过 `user_identities` 找到当前唯一微信身份对应的 `uid`。
- 数据必须保留：内容、状态、时间、统计、提醒时间等值不变，只改变归属字段/必要文档键。
- 迁移必须可预演、幂等、可计数验证；遇到缺失或冲突映射时中止，不能静默写坏或丢弃数据。
- 迁移前需备份；提醒配置迁移时必须防止旧/新配置同时启用导致重复发送。

### 不在本片

- 不接入手机号、账号合并、注销、APP 登录。
- 不改变任务/提醒/历史/统计的用户可见语义和页面设计。
- 不改 `parseUserInput` 的 AI 解析行为；它不拥有持久化业务数据，后续若做 AI 配额/用户级限流再单独切片。
- 不清理历史 `_openid` 字段；迁移后它们即使保留也仅作兼容/回滚数据，绝不能参与归属判断。最终清理另立后续清理项。
- 不新增业务集合、不新增 OpenAPI 权限、不切换付费套餐、不引入新依赖。

## 成功、失败与重试状态

### 正常流程

- `active` 用户可像以前一样新增、查询、编辑、完成、恢复、删除任务，查看历史与统计。
- `remind` 的设置读取/保存、测试发送和定时发送均正常工作。
- 现有开发/体验数据迁移后，当前测试身份看到的数量与内容与迁移前一致。

### 鉴权失败

- 没有可信微信上下文、身份 inactive、用户 `pending_deletion`、`disabled` 或数据不一致时，handler 不执行，返回统一失败结构。
- 客户端伪造的 `uid`、`openid`、owner 或状态字段不参与任何查询或写入。
- 鉴权失败不得让任务/提醒页面出现“成功但未保存”或静默串号。

### 迁移失败与重试

- 只读 dry-run 能列出每类记录的总数、已具备 `uid` 数、待迁移数、缺失/冲突映射数，不输出 openid 或用户内容。
- 迁移中断后可重跑；已正确映射的记录跳过，不重复创建或覆盖。
- 遇到未映射 owner、owner 冲突、同一数据出现不一致的 uid、提醒配置重复启用时中止并报告安全摘要。
- 迁移完成后核对四个集合记录数、归属完整性和关键字段；失败时可按备份回滚。

## 权限与数据归属

- 业务数据只归 `uid`；`openid` 只属于 `user_identities`（以及发送订阅消息时的服务端查询结果）。
- `withAuthenticatedUser` 是唯一交互式鉴权入口；handler 只消费可信 `{ uid, user, identity }`。
- `remindTick` 是系统定时入口，不伪造交互式上下文；它从启用的设置文档取得 `uid`，再从身份集合解析发送所需的 openid。
- 日志不得输出 openid、完整任务内容、凭证或底层数据库正文；迁移日志只输出计数和安全错误分类。

## 兼容与数据策略

- 用户已确认：**没有真实用户数据；保留现有开发/体验数据并映射到 `uid`**。
- 选择一次性受控回填，不采用长期双写或长期双读；具体部署和提醒防重顺序在 F2/F3 细化。
- 迁移后的旧文档可暂时保留 `_openid` 作为回滚/审计痕迹，但新业务代码不得读取它决定所有者；新写入不依赖 `_openid`。
- 当前没有需要兼容的真实线上客户端；仍需保证本地/体验客户端在云函数升级后所有现有 action 正常。

## 决策检查（Decision check）

### Confirmed / 已确认

- 当前没有真实用户数据。
- 保留现有开发/体验数据，并通过一次受控映射把归属切到 `uid`。
- 后续目标仍是统一 `uid`；手机号、合并、注销不在本片实现。

### Agent-decidable / AI 可决定

- 沿用现有 action 名称与成功响应结构，前端不新增页面或视觉修改。
- 复用 `shared/cloud-auth` 与同步脚本，扩展同步目标到本片涉及的云函数。
- 迁移后暂时保留旧 `_openid` 字段作为回滚痕迹，但业务查询/写入只认 `uid`；最终清理不在本片。
- 把 `parseUserInput` 排除在本片之外，因为它不读写业务数据；若后续需要用户级 AI 限流再单独处理。
- 迁移脚本默认 dry-run、幂等、异常中止、只输出安全计数。

### User decision required (blocking) / 待用户决定（阻塞）

- 无。

结论：无阻塞产品决策，无需 `brainstorming`；请用户确认本 F1 范围后进入 F2 契约与双域设计。
