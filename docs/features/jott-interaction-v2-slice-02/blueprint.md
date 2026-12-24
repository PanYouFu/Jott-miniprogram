# Slice 02 云函数与存储实施蓝图（已确认，本地实施记录）

目标是让三个云函数按[接口契约](contract.md)处理真实形状的请求，通过本地数据库和微信替身验证。遵循[后端设计](backend-design.md)和[客户端消费约定](frontend-design.md)。本蓝图是唯一实施计划，状态由 fullstack-workflow 记录。

## Scope budget

- 本片限 taskCrud、parseUserInput、remind 三个云函数、下列共享源与生成副本、六个本地规则声明、索引说明、测试、门禁和对应文档。单人按依赖顺序执行。先核对现有 Slice 01 拆分，保留未提交改动。
- 不修改小程序页面、账号模型、身份策略、AI 配额或依赖。不迁移旧数据，不保留版本路由，不配置密钥、建云资源、部署或发真实消息。
- 如需第七个集合、扩大权限、增加外部服务、改变保留期、放宽原子性或自动重发结果不明的推送，先说明影响并确认。
- 每片先写失败用例，记录首个预期失败，再实现并复跑同一命令。每次只提交该片文件，记录实际检查结果。所有片的前端实现与发布均不适用，前端通过响应样例验收，真实页面归 Slice 03–05。

## 公共测试约定

在 scripts/fixtures/interaction.js 复用 scripts/check-business-uid.js 的数据库替身模式，注入可信用户 A、B 和可推进的 UTC 时钟。测试替身支持事务回滚、并发冲突重试、分页以及指定写入失败，不触网。各脚本从仓库根执行，断言失败退出非零。示例请求直接来自 F2，令 now 为 2026-12-22T04:00:00.000Z。

```js
const now = Date.parse('2026-12-22T04:00:00.000Z')
const request = {
  action: 'commitReview', requestId: now + '_' + 'a'.repeat(32), source: 'text',
  items: [{clientItemId:'a', content:'带充电器', planned_at:null,
    scene:{proposalId:'p', name:'出差', icon:null}, routine:false},
    {clientItemId:'b', content:'吃维生素', planned_at:null, scene:null, routine:true}]
}
```

## 1. operations · 事务、回执与权限

- [x] 新增 scripts/check-operations.js 和上述替身。运行 `node scripts/check-operations.js`，先确认缺少写入模块。断言同一 uid 与 requestId 并发只提交一次，同 ID 改负载或动作返回 CONFLICT，B 使用相同 ID 独立执行。
- [x] shared/interaction/operations.js 统一校验请求时间、规范化摘要、读取回执、比较 revision 和保存 head。以服务端密钥计算摘要，缺配置拒绝写。复用 scripts/sync-cloud-auth.js 模式，新增 scripts/sync-interaction.js，同步到 taskCrud、remind 的 vendor/interaction/。parseUserInput 只读场景快照。事务外返回成功，回调内禁止发送消息。
- [x] 在 cloudbase/database/rules/ 下为 scenes、tasks、routines、daily_review_settings、daily_review_logs、interaction_operations 各建同名 JSON，内容为 `{"read":false,"write":false}`。cloudbase/database/README.md 列查询索引、顶层 expiresAt 与账号清理要求，区分声明和实际环境。
- [x] 复跑专项及 `node scripts/sync-interaction.js --check`。验证有效期 24h 前 1ms 可重放，满 24h 即使回执已清理也拒绝，未来超过 5 分钟拒绝。检查 head 无顶层过期字段，回执无正文，失败时业务、head、回执均无残留。

## 2. capture · 确认记录与日常生成，依赖 operations

- [x] 新增 scripts/check-capture.js，运行 `node scripts/check-capture.js`，先验证旧入口拒绝 commitReview。以上样例应得到 2 个任务 ID、1 个新场景 ID、1 个模板。模拟最后一次写失败，断言整批回滚。
- [x] taskCrud/commit-review.js 校验批内 clientItemId、场景归属、提案一致性及时间。服务端生成 ID，事务内写业务和回执。taskCrud/runtime.js 接入可信 uid 与新动作。自动生成部分提取到 shared/interaction/occurrences.js，经同步脚本分发，taskCrud/routines.js 保留开关和编辑所需逻辑。相关时间与校验依赖随包同步，禁止引用兄弟云函数。
- [x] 复跑专项与 `node scripts/check-interaction-v2.js`。并发读取与定时补齐只能生成一份。原 ID 转日常、今日已完成、重复模板、昨日遗留均不得多生成。删除后重放原请求只返回原 ID，不能复活事项。

## 3. lifecycle · 事项、撤销与读模型，依赖 capture

- [x] 新增 scripts/check-item-actions.js，运行 `node scripts/check-item-actions.js`，先观察缺失动作和旧历史窗口失败。覆盖 2999ms、3000ms、同毫秒连续完成 A/B、离页确认迟到、撤销后再次完成和跨用户伪造。
- [x] taskCrud/item-actions.js 和 taskCrud/views.js 调用 items.js、routines.js、task-views.js。在同一事务更新事项、模板和 head.undo。确认与恢复校验 completionId。历史仅取正式完成的一次性事项，过期直接可见。读取不向页面暴露 uid 或操作记录。
- [x] 复跑专项。用超过 100 条及相同时间的记录验证首页 5 条、场景不截断、游标无重复、整组 x/y 和历史倒序。旧 revision 拒绝覆盖，跨日旧实例不可写，回看和列表均由服务端日期决定。

## 4. scenes · 场景变更，依赖 lifecycle

- [x] 新增 scripts/check-scene-actions.js，运行 `node scripts/check-scene-actions.js`，先验证缺少场景动作。构造跨页历史、当前事项、模板及 B 的同名场景。
- [x] taskCrud/scene-actions.js 调用 scenes.js。读 head 后分页收集引用，事务内重查 revision、sceneRevision 与归属，变更后只返回影响数量及场景变化。改名与合并同步历史，删除时保留历史名称。超单事务能力整批拒绝并报告限制。
- [x] 复跑专项，注入扫描间新增事项、目标失效和末次写失败。不得丢引用、部分提交或影响 B。校验图标修改、完整排序和无场景冷启动。

## 5. parse · AI 场景建议，依赖 scenes

- [x] 新增 scripts/check-scene-parse.js，运行 `node scripts/check-scene-parse.js`，先复现相同文本在改名后仍命中旧缓存。
- [x] 修改 parseUserInput/{runtime,policy,prompt}.js。服务端读取有序场景，加入提示词与缓存输入。复查场景版本，非法归属降为未归类并告警。提议只返回确认层，不写场景。保留预算锁、额度、超时和日志脱敏。
- [x] 复跑专项、`node scripts/check-ai-cost.js` 和 `node scripts/check-ai-behavior.js`。覆盖场景切换、删除、合并、处理中变更、未知 ID、错误输出、同用户缓存和跨用户隔离。

## 6. review · 单次每日回看，依赖 lifecycle

- [x] 新增 scripts/check-daily-review.js，运行 `node scripts/check-daily-review.js`，先复现旧三档设置和当日重约日志冲突。用可控发送替身计数。
- [x] remind/runtime.js 调用 review-settings.js、daily-review.js 和新增 delivery.js。校验可信触发来源和收件人。补齐当日实例后按方案 A 统计，预约版本与 sending_at 在事务内抢占。每次尝试生成独立 ID，事务外发送，按原尝试回写。跨午夜仍记原尝试。结果未知时阻止自动重发。
- [x] 复跑专项及 `node scripts/check-interaction-v2.js`，更新原日期主键断言。今天日常已完成且明天只有模板时发送 0 次，预约顺延。明天另有取件时发送 1 次。覆盖并发触发、拒绝后再约、迟到回调、超时、伪造定时事件与开发入口限制。

## 7. integration · 联合回归，依赖 parse、review

- [x] 新增 scripts/check-interaction-contract.js，运行 `node scripts/check-interaction-contract.js`。用同一用户走解析、确认、编辑、场景调整、完成、撤销、历史和回看，另一用户逐项验证越权拒绝。检查响应字段和错误映射。
- [x] 逐个替换 runtime.js 中已淘汰动作，保留 getProfileStats 及 recordAiReview 的现有资料与隐私保障。核对 scripts/check-{business-uid,ai-behavior,ai-cost,f3,f7,f8,time}.js，随各片同步替换过时服务端断言，保留客户端与权限回归。禁止跳过失败脚本。新旧页面联调缺口逐项登记。
- [x] 在 .claude/workflow/manifest.json 的 unit 和 contract 接入专项与同步校验。更新 docs/phase1/features/ 下 05、06、07 章，标清本地实现和未部署状态。依次执行下列命令，检查退出码、gates.log、改动范围及单套接口约束。

```sh
/Users/wj/.agents/skills/fullstack-workflow/harness/gates.sh --phase f4
/Users/wj/.agents/skills/fullstack-workflow/harness/gates.sh --phase f5 --tail 60
git diff --check
```

## 发布边界

本片止于本地实现与验证。上线前另验 SDK 事务容量、索引与权限、回执清理、定时器来源、真实订阅和真机页面。页面就绪后协调切换，先停旧触发器。回滚时先停新发送入口，避免重复推送。任何远程变更需另行授权。

## 本地核对记录

| 范围 | 首轮观察与处理 |
|---|---|
| 操作和记录 | 写入模块缺失，旧入口拒绝确认。补齐后验证回执过期、并发、密钥缺失和回执写入失败全量回滚 |
| 事项与场景 | 接线前越权调用返回内部错误、创建缺少结果。接线后覆盖同毫秒完成、分页、过期撤销、扫描中插入和模板写失败 |
| 解析 | 首次请求没有携带场景，替身拒绝。验证改名后缓存失效、处理中删除、用户隔离与预算 |
| 回看 | 旧设置没有单次预约结果。替身验证空内容顺延、并发抢占、明确拒绝、未知结果、跨午夜与过时回写 |
| 联合检查 | 解析后确认缺失创建来源，补充可选 created_by。保留已有客户端检查，替换已移除的服务端模块断言。页面接入差异见 [接入约定](frontend-design.md) |

复核中修正了日期自动进位、空白密钥、读模型私有字段及历史分页。复核为本地自查，未进行独立人员审查。超过单事务限制依赖数据库原子回滚，已知容量错误映射为 TRANSACTION_TOO_LARGE。真实容量、8 秒任务函数超时与大场景写入性能均待实测。

定时器仅接受服务端 SOURCE 为 timer、无 OPENID、匹配 remindTick 的触发，收件人须在 APPID 下唯一。开发即时发送仅在服务端 JOTT_REVIEW_ENV 为 develop 时开放。上线前核对平台来源、APPID、模板字段和运行环境，未匹配时不发消息。
