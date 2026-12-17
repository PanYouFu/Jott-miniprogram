# user-identity-profile — 全栈实现蓝图（F3）

> 状态：F3 已确认；`identity-auth-foundation`、`profile-edit`、`business-uid-cutover` 已实现并验证；`phone-binding`、`account-merge`、`account-deletion` 按用户 2026-12-17 决定暂停
> 输入：[brief.md](brief.md)、[contract.md](contract.md)、[backend-design.md](backend-design.md)、[frontend-design.md](frontend-design.md)、[实施计划](implementation-plan.md)

## 文件、模块与责任人

### 当前切片文件

| 路径 | 责任 | F4 动作 |
|---|---|---|
| `shared/cloud-auth/identity.js` | 可信上下文规范化、确定性 identity ID | 保持；已有测试覆盖 |
| `shared/cloud-auth/auth.js` | `resolveUid`、状态检查、`withAuthenticatedUser` | 修正 disabled/未知状态硬拒绝，安全收紧 `allowedStatuses` |
| `shared/cloud-auth/errors.js` | 稳定错误码、统一失败 DTO | 保持 |
| `shared/cloud-auth/profile.js` | 公开 user DTO 白名单 | 保持 |
| `shared/cloud-auth/index.js` | 共享包导出 | 保持 |
| `cloudfunctions/userAccount/runtime.js` | `ensureUser` action 与 handler | `INVALID_ACTION` 补齐 `retryable:false` |
| `cloudfunctions/userAccount/index.js` | 云函数入口与 SDK 初始化 | 保持；本地加载/语法验证 |
| `cloudfunctions/userAccount/vendor/cloud-auth/*` | 可随云函数独立部署的同步副本 | 通过 `scripts/sync-cloud-auth.js` 从共享源码重新生成 |
| `cloudfunctions/userAccount/package.json` | 固定 `wx-server-sdk@4.0.2` | 保持；F4 验证可加载 |
| `cloudfunctions/userAccount/config.json` | 8 秒超时、无 OpenAPI 权限 | 保持 |
| `miniprogram/utils/user-account.js` | 启动预取、单飞、失败收敛 | 保持；F4 补契约断言测试 |
| `miniprogram/app.js` | `onLaunch` 非阻塞预取 | 保持；F4/F5 回归验证 |
| `scripts/check-user-auth.js` | 纯函数、事务并发、状态策略、客户端契约测试 | 先更新失败预期，再验证修正 |
| `scripts/sync-cloud-auth.js` | 鉴权源码同步和 `--check` | 保持；作为 unit gate |
| `cloudbase/database/rules/*.json` | 四个账号集合客户端禁读写声明 | 保持；真实规则生效需 F6 部署后验证 |
| `cloudbase/database/README.md` | 集合、索引、规则与部署检查说明 | 保持并与实际部署记录同步 |
| `.claude/workflow/manifest.json` | 真实门禁命令 | F4 增加 fullstack `f4/f5`，保留旧 `p4/p5` |

### 当前切片不改

- `cloudfunctions/taskCrud/*`、`remind/*`、`parseUserInput/*`
- 现有页面、组件、样式与 WXML
- 现有业务集合中的 `_openid` 数据
- `project.private.config.json`：用户本地配置，不属于本次功能

### 后续切片文件责任

- `profile-edit`：已完成最小直传实现；扩展 `userAccount` 资料 action、本人 `PRIVATE` 头像目录、“我的”资料卡，详见切片文档。
- `phone-binding`：扩展 `userAccount` 手机号 action、密钥配置、冲突态和隐私说明。
- `business-uid-cutover`：把 `shared/cloud-auth` 同步到 `taskCrud`、`remind`，业务集合改按 `uid`；`parseUserInput` 不持有业务数据，不纳入本片。
- `account-merge`：手机号冲突验证、合并状态机、多集合迁移与审计。
- `account-deletion`：申请/撤销、7 天冷静期、到期清理任务与去标识化。

每个后续切片都重新走完整的 F1/F2/F3 增量确认，不因已登记 slice 就自动获准实现。

## 契约测试与共享 Fixture

### 当前契约测试

`scripts/check-user-auth.js` 是当前切片的契约/领域测试，覆盖：

- 可信上下文与确定性 identity ID；
- 首次建用户默认字段；
- 24 路并发首次建用户只产生一个 `uid`；
- 不同 AppID/openid 隔离；
- 账号状态策略与失败 handler 不执行；
- 伪造 event 身份字段无效；
- 数据库异常和身份-用户不一致返回通用错误且不泄漏；
- 客户端单飞、请求 shape 只含 action、失败收敛和结束后重试；
- 四个账号集合规则均为客户端禁读写。

### F4 先写/调整的失败测试

按契约优先，先调整测试，使它们在当前实现上失败，再进行代码修正：

1. `allowedStatuses: ['active', 'pending_deletion', 'disabled']` 时，`disabled` 用户仍返回 `AUTH_ACCOUNT_DISABLED`，handler 调用次数为 0。
2. 非 `active` 的 identity 返回 `AUTH_IDENTITY_INACTIVE`，不执行 handler。
3. `allowedStatuses` 只允许在安全状态集合中收紧；未知值不能放宽访问。
4. `userAccount.main({ action: 'unknown' })` 与缺少 action 均返回 `retryable:false`。
5. 客户端 `invalidResponse` 保留服务端 `retryable:false`；异常/传输失败仍映射为 `AUTH_UNAVAILABLE` 且 `retryable:true`。

### Fixture 边界

- `FakeDb` 模拟事务快照、写入冲突与重试，用于确定性并发测试。
- Mock 不是真实 CloudBase 证据；不能证明真实数据库事务、安全规则或云函数平台上下文。
- 真实集合/规则/函数调用需要部署授权，单独列入 F5 环境限制或 F6 发布验证。

## 垂直切片与依赖

```text
identity-auth-foundation
  ├── profile-edit ──▶ phone-binding ──┐
  │                                    ├──▶ account-merge
  └── business-uid-cutover ────────────┤
                         └─────────────┴──▶ account-deletion
```

| Slice | 依赖 | 当前状态 | 交付边界 |
|---|---|---|---|
| `identity-auth-foundation` | 无 | contract/backend/frontend/verify=verified；release=pending | 本切片：共享鉴权、`ensureUser`、启动预取、规则声明与门禁 |
| `profile-edit` | identity | contract/backend/frontend/verify verified；release pending | 最小昵称/头像 API、`PRIVATE` 本人目录、资料 UI；无新增 OpenAPI 权限 |
| `phone-binding` | identity、profile-edit | 暂停，未启动 | 微信手机号换取、加密/哈希、唯一性、冲突入口；待有跨设备/APP 需求后重新确认 |
| `business-uid-cutover` | identity | contract/backend/frontend/verify=verified；release=pending | 保留开发/体验数据并回填 uid、taskCrud/remind 统一鉴权、提醒 recipient 解析 |
| `account-merge` | phone-binding、business-uid-cutover | 暂停，未启动 | 原账号验证、合并状态机、任务去重与回滚 |
| `account-deletion` | business-uid-cutover、phone-binding | 暂停，未启动 | 注销申请/撤销、7 天清理、去标识化 |

APP 登录另行立项，不在当前六片中实现。

> 2026-12-17：用户选择回到主功能，暂停上述三个未启动切片。当前不启动 `phone-binding`，也不继续手机号费用/资格核实；恢复前需重新确认真实需求和成本。

## 前后端并行与集成顺序

### 当前切片 F4 顺序

1. **契约测试先行**：修改 `scripts/check-user-auth.js`，加入 F2 指出的失败断言并确认旧实现会失败。
2. **服务端状态策略**：修正 `shared/cloud-auth/auth.js`，保证 `disabled`/未知状态硬拒绝，并只允许 caller 在安全状态中收紧。
3. **云函数响应**：修正 `cloudfunctions/userAccount/runtime.js` 的两个 `INVALID_ACTION` 分支。
4. **部署副本同步**：运行 `node scripts/sync-cloud-auth.js`，更新 `vendor/cloud-auth`，随后 `--check`。
5. **前端契约测试**：补 `currentUser` 成功写入/失败保留与 `retryable` 传播断言；除测试外不因本轮修正改变客户端行为。
6. **门禁配置**：更新 `.claude/workflow/manifest.json` 为 schema 2，增加 `f4/f5`，保留 `p4/p5`。
7. **实现门禁**：运行 `gates.sh --phase f4`，全部通过后才推进 F4。
8. **验证与独立审查**：进入 F5，运行综合门禁、核对改动，完成高风险独立审查；没有部署授权则只记录本地 `verified`。

当前实现已经存在，因此步骤 1 仍必须先证明测试能捕获偏差；不能只改测试去迎合现有错误行为。

### 后续切片顺序

1. `profile-edit` 与 `business-uid-cutover` 可在 identity 基础稳定后独立推进。
2. `phone-binding` 在资料 edit 后推进，但可与业务数据切换并行。
3. `account-merge` 必须等 phone 与 uid cutover 都完成。
4. `account-deletion` 必须等 uid cutover 和 phone 身份策略完成。
5. 每个切片独立走 F4/F5；只有用户明确授权部署时才进入 F6。

## 兼容矩阵与发布顺序

### 发布顺序

```text
1. CloudBase 创建 users / user_identities 集合
2. 应用 users / user_identities 的客户端禁读写规则
3. 建 user_identities.uid 普通索引
4. 部署 userAccount 云函数
5. 用真实云环境验证首次创建、重复调用、无上下文拒绝、规则拒绝客户端直读
6. 再发布带 app.onLaunch 预取的小程序
7. 观察账号函数错误率；业务数据仍按 _openid，无隐式迁移
```

### 兼容矩阵

| 服务端 | 客户端 | 结果 |
|---|---|---|
| 旧无 `userAccount` | 旧客户端 | 现有功能不变 |
| 旧无 `userAccount` | 新客户端 | 启动预取静默失败；现有功能不变 |
| 新 `userAccount` | 旧客户端 | 函数不被调用；现有功能不变 |
| 新 `userAccount` | 新客户端 | 异步创建/读取同一 uid；现有功能不变 |
| 用户/身份已创建 | 回退到旧客户端 | 用户记录保留，不被读取；无业务影响 |

### 功能开关

- 本切片无需远程 flag；客户端预取可通过回退客户端关闭。
- 云函数 additive，不影响旧 action。
- 后续电话/合并/注销必须分别设计发布顺序与开关，不复用本切片的默认授权。

## 门禁配置

F4 将 `.claude/workflow/manifest.json` 更新为兼容 schema 2：

```json
{
  "schema": 2,
  "commands": {
    "typecheck": "find miniprogram cloudfunctions -name '*.js' -not -path '*/node_modules/*' -print0 | xargs -0 -n1 node --check",
    "unit": "当前现有 unit 链（包含 check-user-auth、sync-cloud-auth --check 与 F3-F8/time）",
    "contract": "node scripts/check-user-auth.js && node scripts/sync-cloud-auth.js --check"
  },
  "gates": {
    "p4": ["typecheck"],
    "p5": ["typecheck", "unit"],
    "f4": ["typecheck", "unit"],
    "f5": ["typecheck", "unit", "contract"]
  }
}
```

说明：

- 保留旧 `p4/p5` 以兼容现有 frontend features。
- Fullstack gate 是严格的；`f4/f5` 中不能引用空命令。
- `f6` 暂不伪造配置；真正获得 CloudBase 部署授权前，必须先把真实 smoke/deploy 检查写成可运行命令，再补 `f6`。
- `gates.sh --phase f6` 在未配置时会非零失败，不能误报为已发布。

## 验证证据与回滚

### F4 证据

- `gates.sh --phase f4`：全量语法检查 + 现有 unit（含新增失败用例已转绿、vendor 同步一致）。
- 本地确认 `userAccount` 可由 `wx-server-sdk 4.0.2` 加载。
- 更新 `identity-auth-foundation` slice 的 backend/frontend 状态为 verified 或按实际结果保留 blocked。

### F5 证据

- `gates.sh --phase f5`：typecheck + unit + contract。
- 检查 diff 只包含当前切片、workflow 文档和用户先前身份基础；不触碰现有业务功能，也不纳入 `project.private.config.json`。
- 高风险 auth 变更执行独立代码审查，覆盖：状态硬拒绝、可信上下文、并发、错误泄漏、客户端失败降级、部署副本一致性。
- 在微信开发者工具或可用的隔离环境检查启动无阻断、无未处理拒绝；如果当前环境无法完成，明确记录为未验证，不以单测冒充。
- 真实 CloudBase 集合/安全规则/函数与真实并发只有在获得部署授权后验证。未部署时 `done` 状态只能是 `verified`，不能写 `released`。

### 回滚

- 发布客户端前：回滚云函数代码即可；本切片无业务集合改动。
- 发布客户端后但未获新授权前：回退小程序版本可关闭自动预取。
- 已创建的 `users/user_identities` 不会随代码自动回滚；不得用未授权批量删除“清理”。保留数据，等待明确处置。
- 后续任何数据迁移/注销清理必须使用各自切片的状态机、备份和授权，不在本片实现。

## F3 审批清单

> 以下为 F3 审批时的历史记录，审批已完成；当前进度以上方切片表与 workflow state 为准。

请重点确认：

1. 当前只实现 `identity-auth-foundation`，其他五个 slices 仅登记为后续规划。
2. F4 只做 F2 已确认的两项偏差修正、对应测试与 manifest `f4/f5` 配置，不顺手扩展功能。
3. 未部署环境时 F5 最多记录 `verified`；不创建远程资源、不部署、不发布。
4. 后续 `business-uid-cutover` 仍以用户确认旧体验数据策略为前置阻塞。
