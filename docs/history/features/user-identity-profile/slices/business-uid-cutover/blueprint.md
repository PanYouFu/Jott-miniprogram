# business-uid-cutover — 实施蓝图（F3）

> 状态：F3 已确认；F4 已实现，数据已迁移，`taskCrud`/`remind` 已部署；F5 与真机提醒复测通过，`verify=verified`
> 所属 feature：`user-identity-profile`

## Scope budget

### Allowed files/modules

本片只允许修改或新增以下路径：

- `scripts/sync-cloud-auth.js`
- `scripts/check-business-uid.js`（新增）
- `scripts/business-uid-migration.js`（新增，操作规划/执行核心）
- `scripts/migrate-business-uid.js`（新增，运维 CLI）
- `scripts/check-business-uid-migration.js`（新增）
- `scripts/check-f3.js`（仅当 `taskCrud` 入口拆分导致路径断言需要同步）
- `scripts/check-f7.js`（适配提醒设置按 uid）
- `cloudfunctions/taskCrud/index.js`、`cloudfunctions/taskCrud/runtime.js`（新增，若采用入口拆分）
- `cloudfunctions/taskCrud/vendor/cloud-auth/*`（由同步脚本生成）
- `cloudfunctions/remind/index.js`、`cloudfunctions/remind/runtime.js`（新增，若采用入口拆分）
- `cloudfunctions/remind/settings.js`、`cloudfunctions/remind/logic.js`
- `cloudfunctions/remind/vendor/cloud-auth/*`（由同步脚本生成）
- `.claude/workflow/manifest.json`
- `cloudbase/database/README.md`
- `docs/history/prd/Jott-user-identity-and-profile.md`
- `docs/history/features/user-identity-profile/implementation-plan.md`
- `docs/history/features/user-identity-profile/blueprint.md`
- `docs/history/features/user-identity-profile/slices/business-uid-cutover/*`

### Explicit non-goals

- 不改 `miniprogram/**` 页面、组件、样式或客户端 action；只有发现无法兼容的客户端错误处理阻塞时才停下确认。
- 不改 `cloudfunctions/parseUserInput/**`、`userAccount/**`、手机号、合并、注销。
- 不新增依赖、集合、字段体系、索引、OpenAPI 权限、套餐或定时触发器。
- 不做长期双写/双读兼容；不清理旧 `_openid` 字段。
- 不调整提醒频率、AI 摘要逻辑、排序/分页/统计口径或用户可见交互。

### Stop-and-ask triggers

出现以下任一情况必须停止并询问用户：

- 需要修改 `miniprogram/**` 或 `parseUserInput/**`；
- 需要新增索引、依赖、集合、权限、触发器或付费能力；
- 发现未映射/冲突数据，无法用现有唯一微信身份安全迁移；
- 需要删除旧文档/旧 `_openid`，或需要长期双写兼容；
- 实际 diff 超出本清单，或测试要求改变本片用户可见语义。

## 文件与职责

| 路径 | 动作 | 职责 |
|---|---|---|
| `shared/cloud-auth/*` | 保持 | 复用统一鉴权，不修改身份规则 |
| `scripts/sync-cloud-auth.js` | 修改 | 目标列表增加 `taskCrud`、`remind` |
| `cloudfunctions/taskCrud/index.js` | 修改 | 保持云函数入口，构造 runtime |
| `cloudfunctions/taskCrud/runtime.js` | 新增 | 从可信上下文解析 uid；所有任务/日志/统计按 uid |
| `cloudfunctions/taskCrud/vendor/cloud-auth/*` | 生成 | 云函数独立部署副本 |
| `cloudfunctions/remind/index.js` | 修改 | 保持入口，构造 runtime |
| `cloudfunctions/remind/runtime.js` | 新增 | 交互式 uid 鉴权、设置按 uid、timer recipient 解析 |
| `cloudfunctions/remind/settings.js` | 修改 | `loadSettings/saveSettings` 使用 uid 键 |
| `cloudfunctions/remind/logic.js` | 修改 | `logId(date, slot, uid)` |
| `cloudfunctions/remind/vendor/cloud-auth/*` | 生成 | 云函数独立部署副本 |
| `scripts/business-uid-migration.js` | 新增 | dry-run 计划、映射、幂等 apply/回滚辅助纯逻辑 |
| `scripts/migrate-business-uid.js` | 新增 | 本地运维入口，默认 dry-run，显式 apply |
| `scripts/check-business-uid.js` | 新增 | 任务/提醒鉴权、uid 隔离、recipient、timer 测试 |
| `scripts/check-business-uid-migration.js` | 新增 | 迁移 dry-run/apply/幂等/冲突/防双发测试 |
| `.claude/workflow/manifest.json` | 修改 | unit/contract 纳入新测试与同步检查 |

## 接口与运行时边界

### `taskCrud`

```js
createTaskCrud({ cloud, db, now, logger, random })
  .main(event) -> 现有响应形状
```

- `index.js` 只负责 `cloud.init`、`db = cloud.database()` 和调用 runtime。
- runtime 每次请求通过 `withAuthenticatedUser({ trustedContext: cloud.getWXContext(), allowedStatuses: ['active','pending_deletion'], handler })` 解析一次 `uid`。
- 原业务函数从 `(openid, db)` 改为从可信 `uid` 运行；查询、更新、删除、统计全部以 `uid` 为条件。
- `tasks`、`behavior_logs` 新写入带 `uid`，不再以 `_openid` 作为 owner。

### `remind`

```js
createReminder({ cloud, db, fetch, now, logger })
  .main(event) -> 交互式响应或 timer 摘要
```

- 交互式 action 通过统一鉴权得到 `{ uid, identity }`。
- `settings.js` 以 uid 读写 `reminder_settings`，响应 DTO 不包含 uid/openid。
- `sendTest` 使用 `identity.subject` 作为 `touser`。
- `remindTick` 从启用的 uid 设置遍历，`resolveWechatRecipient(db, uid)` 查询 active `wechat_mp` 身份；唯一命中才发送，否则安全跳过。
- timer 日志 ID 为 `date + slot + uid`；`reminder_logs` 写 `uid`。

### 迁移核心

```js
planMigration({ source, identities }) -> {
  ok, counts, conflicts, actions
}

applyMigration({ source, actions, write })
  -> { ok, applied, skipped, conflicts }
```

- source 是四类业务文档的只读读取结果；identities 是 active `wechat_mp` 映射。
- plan 阶段不写数据库；apply 只处理 plan 中允许的动作，并再次校验幂等/冲突。
- CLI 只打印安全计数，不打印 openid、任务内容、设置详情或完整文档。

## 实现顺序

### 阶段 A：契约与失败测试

1. 新增 `check-business-uid.js`，覆盖：
   - 两套可信身份下 `taskCrud` 全 action 隔离；
   - 伪造 `uid/openid/_openid` 无效；
   - `active/pending_deletion` 可用，`disabled/inactive/无上下文` 拒绝；
   - 单请求只解析一次身份；
   - 提醒设置按 uid；
   - `sendTest` 使用鉴权身份 openid；
   - timer 唯一/缺失/多身份 recipient 和 uid 幂等日志。
2. 新增 `check-business-uid-migration.js`，覆盖 dry-run、apply、幂等重跑、冲突中止、提醒设置迁移和防双发。
3. 先运行新测试，确认在旧实现上失败，再进入实现。

### 阶段 B：任务与提醒运行时

1. 扩展 `sync-cloud-auth.js` 目标并生成两个 vendor 副本。
2. 将 `taskCrud` 入口拆为薄入口 + runtime；把所有所有权条件切到 uid。
3. 将 `remind` 入口拆为薄入口 + runtime；设置/逻辑函数改 uid；新增 recipient 解析。
4. 更新 `check-f7.js` 与必要的 `check-f3.js` 断言。
5. 运行 `node scripts/check-business-uid.js` 与现有 unit。

### 阶段 C：迁移工具

1. 实现纯逻辑迁移模块与 CLI，默认 dry-run。
2. 在内存测试库中验证映射、幂等、备份摘要、提醒设置迁移及冲突。
3. 更新 `cloudbase/database/README.md` 与 PRD/实施计划文档。
4. 把新测试、同步检查加入 manifest 的 unit/contract。

### 阶段 D：门禁与审查

1. 运行 `gates.sh --phase f4` 并记录。
2. 运行 `gates.sh --phase f5 --tail 60`。
3. 独立审查重点：鉴权绕过、跨 uid 读写、提醒 recipient 误用、迁移冲突、日志 PII、回滚顺序。
4. 未获授权不执行任何远程迁移或部署；保持 release pending。

## 兼容矩阵与部署顺序

| 场景 | 结果 |
|---|---|
| 旧函数 + 已回填 uid 的任务/日志 | 旧函数仍按保留的 `_openid` 工作 |
| 新函数 + 已回填任务的集合 | 新函数按 uid 正常工作 |
| 新函数 + 尚未迁移的旧提醒设置 | 新 timer 忽略无 uid 文档，跳过发送，不误发 |
| 新函数 + 已迁移的 uid 提醒设置 | 正常发送，recipient 从身份集合解析 |
| 回退旧函数 | 旧任务可由备份/保留 `_openid` 读取；新期间新写数据对旧代码不可见 |

推荐发布顺序（执行前必须再次获得用户授权）：

```text
1. 备份四类业务数据；记录只读计数基线
2. 执行迁移 dry-run，核对计划与冲突
3. `--phase data --apply` 回填 tasks / behavior_logs / reminder_logs 的 uid
4. 部署新版 taskCrud、remind（保留现有权限/触发器）
5. `--phase settings --apply` 迁移 reminder_settings 到 _id=uid，并禁用 legacy 文档
6. 运行验证：数量、uid 完整性、隔离、历史统计、提醒发送
7. 旧 _openid 字段清理留待后续独立切片
```

## 验证与回滚

### 自动门禁

- `node scripts/sync-cloud-auth.js --check`
- `node scripts/check-business-uid.js`
- `node scripts/check-business-uid-migration.js`
- 现有 `check-f3.js`、`check-f7.js`、`check-f8.js`、`check-time.js`、`check-user-*.js`
- `gates.sh --phase f4`、`f5`

### 真实环境验证

- 备份成功且 dry-run 与当前只读基线一致。
- 迁移后 `tasks=66`、`behavior_logs=244`、`reminder_settings=1`、`reminder_logs=53`，uid 完整率 100%。
- 迁移后备忘、历史、统计与迁移前一致。
- 新提醒设置文档以 uid 为 `_id`；旧文档 disabled；定时器无重复发送。
- 回读 `taskCrud`、`remind` 远程修改时间、权限和触发日志；不凭部署命令成功代替验证。

### 回滚

- 以迁移前备份恢复为最终手段。
- 旧 `_openid`/旧提醒文档在本片保留，旧函数可重新读取历史数据。
- 旧 `remind` 回滚前必须先禁用新的 uid 设置文档、恢复 legacy 文档 enabled，再部署旧函数，避免双发。
- 回滚不删除业务数据；新期间新建数据对旧代码不可见，需要记录该边界。

## F3 审批清单

- 确认 `parseUserInput`、客户端 UI、旧字段清理不在本片。
- 确认不新增依赖、索引、权限、触发器或付费能力。
- 确认迁移/部署顺序和回滚边界。
- 确认 F4 实现前先把 `profile-edit` 收口并提交，保持两个切片不混在同一 diff。
