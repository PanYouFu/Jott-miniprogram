# business-uid-cutover — 后端数据与信任设计（F2）

## 数据模型与归属

所有业务数据统一以 `uid` 作为 owner：

```text
tasks               { _id, uid, ...既有字段, _openid? 仅遗留 }
behavior_logs       { _id, uid, ...既有字段, _openid? 仅遗留 }
reminder_settings   { _id: uid, uid, enabled, times, timezone, prompted_at, created_at, updated_at }
reminder_logs       { _id, uid, ...既有字段, _openid? 仅遗留 }
```

- 新写入不依赖也不生成 `_openid` 归属字段。
- 迁移后旧 `_openid` 可保留用于回滚/审计，但不进入任何查询条件、判断逻辑或日志。
- 不新增集合、不新增字段名 `owner_uid`；沿用 PRD 的目标字段 `uid`。
- 不默认新增索引；先验证现有查询在新归属字段下可用，若 F4 实测出现索引问题再按流程停下确认。

## 鉴权与信任边界

- `taskCrud`、`remind` 各自同步 `shared/cloud-auth` 到 `cloudfunctions/<name>/vendor/cloud-auth/`；扩展 `scripts/sync-cloud-auth.js` 的目标列表。
- 两个云函数都创建自己的 `createAuthenticator({ db, logger })`，交互式入口调用一次 `withAuthenticatedUser`。
- 普通任务与提醒 action 的 `allowedStatuses` 为 `['active', 'pending_deletion']`；`disabled`、身份 inactive 和无可信上下文继续硬拒绝。
- handler 只消费鉴权返回的 `{ uid, user, identity }`；不读取 event 中任何 owner 字段。
- `resolveUid()` 在业务 action 内允许按既有规则惰性建用户，但正常情况下启动时 `ensureUser` 已创建。

## `taskCrud` 改造

- `main` 先完成统一鉴权，再把 `uid` 传给现有业务处理函数；action 名称和业务参数保持现状。
- 所有查询的 `_openid: openid` 改为 `uid`；所有 `tasks`、`behavior_logs` 新写入使用 `uid`。
- 对按 `_id` 操作的任务，更新/删除条件同时带 `uid`，防止仅靠 taskId 越权。
- `getHistory` 的返回裁剪继续不包含 owner；按 `uid` 的过滤放在查询层。
- `getProfileStats` 改为统计当前 `uid` 的任务，不再按 `_openid`。
- 日志错误只输出固定阶段和安全错误类别，不输出 task content、openid 或数据库原文。

## `remind` 改造

### 交互式入口

- `getSettings`、`saveSettings`、`sendTest` 通过统一鉴权得到 `{ uid, identity }`。
- 设置文档以 `uid` 为键：`reminder_settings.doc(uid)` / `where({ _id: uid })`。
- `saveSettings` 写入 `uid` 字段与现有设置字段，不写入 `_openid`。
- `sendTest` 查任务按 `uid`；订阅消息的 `touser` 使用本次鉴权得到的 `identity.subject`，无需额外查询。

### 定时入口 `remindTick`

- 系统入口不调用交互式 `withAuthenticatedUser`，避免伪造用户上下文。
- `loadEnabledUsers` 只加载 `enabled: true` 且具备合法 uid 的 `reminder_settings` 文档；没有 uid 的 legacy 文档跳过。
- 新增服务端辅助函数 `resolveWechatRecipient(db, uid)`：
  - 读取 `user_identities.where({ uid })`（已有 `uid_1` 索引）；
  - 筛选 `provider === 'wechat_mp' && status === 'active' && subject`；
  - 当前环境必须唯一命中；0 个或多个不同 subject 都不猜测，返回安全失败分类；
  - 不把 subject 写回设置、任务或日志 ID。
- `processUser` 使用 `uid` 查询 `tasks`、生成 `logId(date, slot, uid)`、记录 `reminder_logs.uid`。
- 订阅消息 `touser` 使用上一步解析出的 subject；发送失败只记录安全错误类别/错误码，不记录完整个人身份和任务正文。
- 现有 `MAX_TIMER_USERS=1000`、并发 10 与 AI 摘要回退逻辑保持不变；F7 提醒内容口径已另行落地（[F7 变更说明](../../../../f7-reminders/reminder-content-revision.md)），当前改为每次取全部未完成待办，并支持 `skipped/failed` 改时间重试。

## 数据迁移工具

### 形态

- 新增本地运维脚本 `scripts/migrate-business-uid.js` 与可测试纯函数模块；不新增常驻云函数、不增加应用运行依赖。
- 默认 dry-run；只有显式 `--apply` 才写入。执行前必须由用户授权；具体连接 CloudBase 的方式在 F3/F4 使用当前已登录的 CloudBase 管理能力确定，不引入新的基础设施。
- 连接/写入依赖可注入，便于用内存数据库测试全部迁移规则。

### 预检与 dry-run

读取：

1. `user_identities` 中 active 的 `wechat_mp` 身份，建立 `subject → uid` 内存映射（不打印）；
2. 四类业务数据按 owner 汇总；
3. 各文档已有 `uid` 与目标映射的冲突。

输出安全计数：

```js
{
  collection: 'tasks',
  scanned: 66,
  alreadyMapped: 0,
  toUpdate: 66,
  conflicts: 0
}
```

任何缺失 owner、无法映射、冲突或重复提醒配置使 dry-run 返回非零状态。

### 应用顺序

1. **备份**四类业务数据与身份映射摘要。
2. **回填普通业务集合** `tasks`、`behavior_logs`、`reminder_logs`：
   - `_openid` 映射到 `uid`，只新增 `uid`；
   - 已存在相同 `uid` 跳过；冲突中止；
   - 旧 `_openid` 和文档 `_id` 保留。
3. **部署新版 `taskCrud` 与 `remind`**：
   - 任务类数据此时已全部有 `uid`，新版可立即读取；
   - 旧 `reminder_settings` 尚无 `uid`，新版定时器安全跳过它们，出现短暂提醒暂停而非误发。
4. **迁移 `reminder_settings`**：
   - 对每个 legacy 文档 `_id=openid`：
     - 计算目标 uid；
     - 若 `_id=uid` 的新文档不存在，创建新文档 `{ _id: uid, uid, enabled, times, timezone, prompted_at, created_at, updated_at }`，不写入 `_openid`；
     - 若新文档已存在，不覆盖运行期值，只要求它有 `uid`；
     - 将 legacy 文档置为 `enabled: false` 并保留作回滚证据；重跑时已 disabled 则跳过。
   - 因为旧 `remind` 已被新版替换，legacy 文档不再被消费；新文档是唯一 enabled 的有效设置，不会双发。
5. **验证**：计数、uid 完整性、两身份隔离、提醒 recipient 解析和日志幂等。

### 回滚

- 迁移前的数据库备份是最终恢复依据。
- 普通任务/行为/提醒日志保留了 `_openid`，回退旧云函数仍可读取旧数据；新版本期间新建且只有 `uid` 的数据对旧代码不可见（当前无真实用户，接受该回滚边界）。
- 如需回退旧 `remind`：先停用/删除新 uid 设置文档，再把 legacy 设置文档恢复为原 `enabled` 状态并部署旧函数；两步必须按此顺序避免双发。

## 并发、幂等与失败恢复

- `taskCrud` 的单文档操作依赖数据库原子更新；条件中同时带 `_id` 与 `uid`，不会因伪造 ID 改他人数据。
- 定时提醒幂等键从 openid 改为 uid：同一天/档位/用户重复运行只成功 claim 一次。
- 迁移按文档读取后条件更新：已有相同 uid 跳过；不允许把不同 uid 强写覆盖。冲突立即停止，不制造部分可见错误归属。
- 迁移中途失败可重跑；已回填文档幂等跳过，提醒设置先创建 uid 文档后禁用 legacy，重跑能补齐最后一步。
- 若旧/新设置同时存在，迁移工具保证 legacy 最终 disabled；新定时器只处理带 uid 的 enabled 设置。

## 可观测性与隐私

- 不记录 openid、完整身份文档、任务内容、设置全文或迁移映射表。
- 迁移只输出集合名、计数和固定状态；错误只输出安全类别。
- `remind` 现有包含 openid 的错误日志必须移除/替换，timer 摘要只输出 `uid` 计数或脱敏索引；不得在日志中出现 `touser`。
- 迁移与部署验证记录只保留匿名计数与通过/失败状态。

## 外部依赖、权限与成本

- 不新增 npm 依赖；复用 `wx-server-sdk` 与现有 `shared/cloud-auth`。
- `taskCrud` 仍无 OpenAPI 权限；`remind` 仍只需既有 `subscribeMessage.send` 和 timer trigger，不修改权限/触发器。
- 不改变 DeepSeek 调用频率/额度；`parseUserInput` 不在本片。
- 当前免费环境容量足够本次 364 条业务文档迁移；不新增容量或付费能力。

## 威胁与失败模式

| 风险 | 控制 |
|---|---|
| 客户端伪造 uid/openid 改他人任务 | 只使用 `withAuthenticatedUser` 解析的 uid，所有条件带 uid |
| 未认证/停用账号调用业务接口 | 入口鉴权先于 handler；失败不执行业务 |
| 定时发送把 uid 当 openid | 明确从 `user_identities` 解析 active wechat_mp subject，缺失/不唯一则跳过 |
| 旧新提醒配置同时 enabled | 先部署新函数忽略旧格式，再迁移设置并禁用 legacy，顺序保证不双发 |
| 迁移漏数据或重复写入 | dry-run、映射完整性检查、幂等回填、冲突中止、前后计数核对 |
| 迁移日志泄漏身份/任务内容 | 只输出计数和固定错误类别 |
| 新写入缺少 `_openid` 导致旧代码回滚不可见 | 记录回滚边界；当前无真实用户；保留迁移前备份 |
| 新增索引/权限扩大范围 | 本片不新增，发现问题先停下确认 |

## 验证矩阵

### 纯逻辑与契约

- `sync-cloud-auth.js` 同步并校验 `userAccount`、`taskCrud`、`remind` 三个目标。
- 两套身份下 `taskCrud` 全部 action 的读写隔离、伪造 owner 无效、权限状态矩阵和单请求只解析一次。
- `remind` 设置按 uid 读写；`sendTest` 使用鉴权身份 subject；timer 唯一/缺失/多身份 recipient 分支。
- 提醒日志 uid 幂等 ID：重复触发不重复发送，旧 openid ID 历史记录保留。
- 迁移 dry-run/apply、幂等重跑、冲突中止、提醒设置迁移/防双发、备份/回滚逻辑。

### 真实环境（获取授权后）

- 实际备份与 dry-run 计数与只读基线一致。
- 迁移后 66/244/1/53 条记录全部具备正确 uid，原内容/状态/时间未变。
- 两真实测试身份（或无上下文/停用模拟）验证隔离与失败。
- 真机走查任务新增/完成/恢复/历史/统计、提醒设置保存和测试发送。
- 回读云函数远程版本/权限/触发器和日志，确认部署结果。
