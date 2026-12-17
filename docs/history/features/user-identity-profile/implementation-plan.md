# 用户与资料 — 实施计划

> 日期：2026-12-17 | 基线：`9dedafb` | 状态：切片 1、切片 2、切片 4 已实现并验证；切片 3、5、6 按用户决定暂停
> 产品口径：`docs/history/prd/Jott-user-identity-and-profile.md`（已确认）

## 1. 目标与不变量

本计划把已确认的产品设计拆成可独立交付、可回退的垂直切片。所有切片遵守以下不变量：

- `uid` 是唯一业务主键；`openid`、手机号、Apple `sub` 只属于登录身份。
- 业务云函数只信任服务端平台上下文，不信任客户端传入的 `uid`、`openid` 或手机号。
- 小程序首登自动建用户，默认昵称为“Jott 用户”、头像为空，不出现登录页或资料必填。
- 客户端 `ensureUser` 只负责预取；它的失败不阻塞记录，也不能替代业务云函数鉴权。
- 身份解析、账号状态判断只在统一鉴权边界实现一次；业务 handler 只消费返回的可信上下文。
- 用户集合与身份集合禁止客户端直接读写；写入均由云函数完成。
- 建用户、绑定、合并、注销均必须幂等；手机号与验证码不得进入普通日志。

## 2. 交付顺序

```text
切片 1  身份与鉴权基础
   │
   ├──▶ 切片 2  昵称、头像与“我的”资料卡
   │       │
   │       └──▶ 切片 3  微信手机号绑定
   │
   └──▶ 切片 4  业务数据归属从 openid 切到 uid
               │
               ├──▶ 切片 5  账号冲突与合并状态机
               │
               └──▶ 切片 6  注销冷静期与到期清理

切片 7  APP 登录适配（另行立项；复用切片 1 的鉴权边界）
```

**2026-12-17 用户决定：暂停切片 3（微信手机号绑定）、切片 5（账号冲突与合并）和切片 6（注销冷静期与清理）。** 当前没有真实用户和 APP，这些能力暂时不能提升主流程体验；不要自动启动 `phone-binding`，也不继续做费用/资格核实。未来真正需要跨设备或推进 APP 时，先重新确认需求与微信手机号能力成本，再由用户明确恢复。

产品 PRD 原先把“业务数据切到 `uid`”列在合并、注销之后。实施时将其提前到切片 4：合并需要按来源 `uid` 枚举并迁移任务、提醒和行为日志，注销也要按 `uid` 完整删除；没有原生 `uid` 归属就无法实现可重试、可审计的合并与清理。

## 3. 切片 1｜身份与鉴权基础（本次实施）

### 3.1 范围

- 新建 `users`、`user_identities` 的运行时模型；同步准备 `auth_challenges`、`account_deletion_requests` 的“客户端完全不可读写”规则。
- `wechat_mp` 身份由云函数从 `getWXContext()` 的 `APPID + OPENID` 生成；身份文档 `_id` 对该组合做域分离哈希。
- 首次请求在一个事务里同时创建默认 `users` 与 `user_identities`；重复和并发请求只得到一个 `uid`。
- 提供统一 `resolveUid()` 与 `withAuthenticatedUser()`：一次请求解析一次，校验身份和账号状态，只向 handler 传可信上下文。
- 新增 `userAccount` 云函数的 `ensureUser` action，只返回可公开的资料字段。
- 小程序启动时异步预取 `ensureUser`，不等待、不阻塞；失败只保留默认展示。
- 增加纯逻辑与事务并发单测，并纳入仓库 unit 门禁。

### 3.2 不在本片

- 不修改现有 `taskCrud`、`remind`、`parseUserInput` 的 `_openid` 查询。
- 不编辑昵称头像，不接入微信手机号、验证码、合并或注销。
- 不新增页面、不改变现有“我的”页视觉。
- 不设计开发/体验数据的完整历史迁移程序；该兼容决策属于切片 4 的启动条件。

### 3.3 文件与职责

| 路径 | 职责 |
|---|---|
| `shared/cloud-auth/` | 无第三方依赖的鉴权源码：身份规范化、`resolveUid`、状态检查、公开资料裁剪 |
| `cloudfunctions/userAccount/` | 用户账号云函数；本片只开放 `ensureUser`，后续资料与账号 action 继续放这里 |
| `cloudfunctions/userAccount/vendor/cloud-auth/` | 同步自 `shared/cloud-auth/` 的部署副本；云函数目录之外不会随函数上传 |
| `miniprogram/utils/user-account.js` | 启动预取封装：单飞、统一失败结果、不发送身份字段 |
| `cloudbase/database/rules/*.json` | 四个账号集合的客户端禁读写规则源文件 |
| `scripts/sync-cloud-auth.js` | 把鉴权源码同步到云函数目录，支持 `--check` 校验部署副本 |
| `scripts/check-user-auth.js` | 身份、建用户幂等、状态策略、伪造参数、公开字段和客户端预取测试 |

云函数独立打包，不能在上传后引用父目录源码。因此以后要让 `taskCrud`、`remind`、`parseUserInput` 使用同一鉴权实现时，只把它们加入同步目标，不在各函数手写第二套身份逻辑。

### 3.4 数据与一致性

`users`：

```js
{
  _id: 'u...',                       // 31 位随机十六进制 + 前缀，业务永久主键
  nickname: 'Jott 用户',
  avatar_cloud_path: null,
  status: 'active',                 // active | pending_deletion | disabled
  profile_completed_at: null,
  created_at: Date,
  updated_at: Date
}
```

`user_identities`：

```js
{
  _id: 'i...',                       // hash(provider + app_id + subject)
  uid: 'u...',
  provider: 'wechat_mp',
  subject: openid,
  app_id: appId,
  union_id: unionId || null,
  phone_hash: null,
  phone_ciphertext: null,
  phone_masked: null,
  verified_at: null,
  status: 'active',
  created_at: Date
}
```

身份与用户在同一数据库事务中创建。身份 `_id` 是确定性唯一键：并发请求即使都认为身份不存在，也只有一个事务能提交；冲突请求重试后会读到同一个 `uid`。已有身份找不到用户视为数据不一致，不静默补一个新用户。

### 3.5 鉴权契约

```js
withAuthenticatedUser({ trustedContext, allowedStatuses, handler })
  → 规范化可信平台上下文
  → resolveUid()（每个请求一次）
  → 校验 identity.status 与 user.status
  → handler({ uid, user, identity })
```

- 默认只允许 `active`；`ensureUser` 显式允许 `pending_deletion`，让冷静期页面仍能读取并展示申请状态。
- `disabled` 永远拒绝；身份处于 `unbound` / `blocked` 时拒绝。
- 鉴权失败直接返回 `{ success:false, code, error, retryable }`，handler 不执行。
- 参数缺失、身份不可用、账号停用、服务暂不可用使用不同错误码；返回和日志不包含 openid、手机号或数据库内部细节。
- 客户端 event 中的 `uid`、`openid`、`appId` 全部被忽略。

### 3.6 验收

- 同一微信上下文第一次调用创建 1 个用户和 1 个有效身份，返回默认昵称、空头像与 `profile_completed_at: null`。
- 串行重复与并发请求均只保留 1 个用户，全部返回相同 `uid`。
- 不同 AppID 或不同 openid 生成不同身份，不串号。
- 伪造的客户端 `uid` / `openid` 不影响结果。
- 默认鉴权拒绝 `pending_deletion` 与 `disabled`；`ensureUser` 可读取冷静期账号，但仍拒绝停用账号。
- 鉴权失败不调用业务 handler；身份解析每个请求只执行 1 次。
- 数据库异常或身份-用户不一致不签发可信上下文，也不泄漏底层错误。
- 客户端并发调用预取只触发一次云函数；失败返回可识别结果且不产生未处理拒绝。
- `node --check`、鉴权单测、同步副本检查和现有 unit 门禁全部通过。

### 3.7 部署顺序

1. 在 CloudBase 创建四个集合，再应用 `cloudbase/database/rules/` 中的规则。
2. 为 `user_identities.uid` 建普通索引，供后续按用户枚举身份；本片身份查询只走主键。
3. 上传并部署 `cloudfunctions/userAccount`（依赖 `wx-server-sdk`）。
4. 先调用两次 `ensureUser`，确认返回同一 `uid`、集合各只有一条记录。
5. 再发布带启动预取的客户端版本。客户端先上线而函数未部署时，预取失败会被吞掉，不影响使用，但不会创建用户。

## 4. 切片 2｜昵称、头像与资料卡

### 4.1 交付

- `userAccount` 增加 `updateProfile`，全部经过统一鉴权；只更新昵称和头像字段。
- 昵称由前后端共用规则去首尾空格、NFC、限制 1–20 个 Unicode 字符并拒绝控制字符；不调用外部内容审核，不新增 OpenAPI 权限。
- 头像使用微信 `chooseAvatar` 取得图片，客户端直接上传到免费 `PRIVATE` 存储下的 `avatars/{uid}/{uploadId}.{jpg|png|webp}`。
- 云函数只校验 file ID 的环境、当前 uid 与路径格式，不下载、不转存图片，也不配置路径级存储规则。
- 资料在 `users/<uid>` 单文档事务中原子更新；成功后尽力删除当前 uid 的旧头像，失败不回滚资料。
- “我的”页用 `ensureUser` 结果展示真实资料，并增加底部编辑弹窗；小程序不显示退出登录。

### 4.2 规则与验收

- 冷启动先显示默认资料，预取成功后替换；预取失败不显示阻断弹窗。
- 资料更新只写当前包装器给出的 `uid`，不能借 event 改他人资料。
- 第一次成功写昵称或头像时设置 `profile_completed_at`；后续编辑保持首次时间。
- 上传失败可重试；上传成功但云函数失败时复用同一 `avatarFileId`；失败不改变已保存资料。
- 旧头像仅在资料成功更新且路径属于当前 uid 时删除；其他 uid 或外部 URL 不删除。
- 本地单测覆盖昵称规则、路径归属、事务、幂等、清理和客户端编排；用户真机覆盖头像选择、昵称输入、上传、重启保留和替换。

## 5. 切片 3｜微信手机号绑定

### 5.1 交付

- 接入 `getPhoneNumber` 临时 code，云函数通过微信开放接口在服务端换取手机号，不信任客户端解析值。
- 用独立服务端密钥计算 `phone_hash`（HMAC）并加密 `phone_ciphertext`；普通资料只读取 `phone_masked`。
- 手机号唯一归属由服务端事务检查；未绑定时给当前 `uid` 新增 `phone` 身份。
- 已绑定时只返回冲突状态，不覆盖原绑定、不自动合并。

### 5.2 规则与验收

- 密钥只从云函数环境变量读取；日志和错误中不出现 code、明文手机号、哈希或密文。
- 同一手机号重复绑定是幂等操作；并发绑定只能有一个 `uid` 获得有效绑定。
- 用户级限频与审计先于开放接口调用，避免被恶意重复换取。
- 绑定时校验 `active`；`pending_deletion` 与 `disabled` 拒绝。隐私说明在收集前展示。
- 测试覆盖手机号规范化、唯一性、脱敏、拒绝/失败恢复；真机覆盖授权、拒绝、取消和重复点击。

## 6. 切片 4｜业务数据切到 `uid`

### 6.1 已确认的数据策略

用户于 2026-12-16 确认：当前没有真实用户数据；保留现有开发/体验数据，并通过一次受控回填把已有 `_openid` 映射到切片 1 建出的 `uid`。不采用长期双写/双读分支；旧 `_openid` 字段可暂时保留作回滚痕迹，但不作为新业务归属依据。

### 6.2 交付

- 把鉴权源码同步到 `taskCrud` 和 `remind`，统一走 `withAuthenticatedUser`；`parseUserInput` 不读写持久化业务数据，不纳入本片。
- 新任务、提醒设置、提醒日志、行为日志和后续业务集合写 `uid`；读取只按当前 `uid`。
- 微信订阅发送仍需 `openid` 时，只能从当前 `user_identities` 的服务端记录取得，不能恢复为业务所有者字段。
- `remindTick` 等系统入口按 `uid` 处理，不冒充交互式业务鉴权。

### 6.3 验收

- 所有业务 action 都先解析当前用户，再把 `uid` 传给查询；客户端传参无法改变所有者。
- 旧 `_openid` 字段只在约定的兼容期内存在，不再决定数据归属。
- 用两套微信身份验证任务、历史、统计、提醒和删除彼此不可见。
- 对每个入口确认：未登录上下文直接失败，handler 不执行；单请求只解析一次身份。

## 7. 切片 5｜账号冲突与合并

### 7.1 交付

- 手机号冲突进入明确确认流程；原账号验证使用绑定 `uid + purpose + target_hash` 的一次性 challenge。
- 合并使用可重试状态机与审计记录，目标为原手机号账号 `uid`，来源固定为当前账号 `uid`。
- 迁移身份、任务、提醒设置、提醒日志、行为日志；任务按内容、时间和状态确定性去重，提醒设置以目标为准。
- 合并未完成前不向客户端暴露部分结果；失败保持源、目标原状或由同一操作 ID 继续执行。

### 7.2 验收

- 未验证原账号或未显式确认时绝不合并。
- 重复提交同一合并请求不重复迁移、不重复去重、不产生多个审计记录。
- 任一步骤故障注入后可重试；最终计数、归属和去重结果与一次成功执行一致。
- 目标昵称头像优先，目标为空时才继承来源；注销冷静期账号禁止发起或接受合并。

## 8. 切片 6｜注销冷静期与清理

### 8.1 交付

- `requestDeletion` / `cancelDeletion` 经高风险 challenge 和统一鉴权；重复申请返回现有日期，不重置冷静期。
- 申请写 `account_deletion_requests` 并把用户置为 `pending_deletion`；7 天内可撤销，资料、手机号、合并入口由账号状态与 action 策略共同拒绝。
- 系统清理任务扫描到期申请，清除用户、身份、头像、任务、提醒与日志中的可识别关联，最后写不可逆的审计结果。

### 8.2 验收

- 申请与撤销幂等；冷静期内普通记录仍可用，但账号敏感操作被拒绝。
- 到期清理只处理已到期且未撤销的申请，故障重试不会重复删或把部分完成标成完成。
- 注销后旧微信身份再次进入可建立全新的 `uid`，不能恢复原任务；去标识化统计不含 `uid`、手机号或可回溯内容。
- 日期边界按服务端时钟计算；真机覆盖申请、撤销、到期前提示和再次进入。

## 9. 跨切片门禁

- 每个切片单测必须进入 `.claude/workflow/manifest.json` 的 `unit`，并保持 `node --check` 通过。
- 每个涉及真实授权的切片至少做 3–5 条真机确认；失败恢复与重复点击是必测项。
- 上线前核对 CloudBase 安全规则实际生效，不能仅以“集合由云函数访问”替代规则配置。
- 每个切片明确是否为客户端先上线或云函数先上线设计兼容；鉴权失败不得阻塞用户记录。
- 合并、注销、手机号与头像切片上线前分别进行独立代码审查，重点检查越权、PII 日志、部分完成和重试。
