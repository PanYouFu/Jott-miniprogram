# Jott Interaction v2 实现路线图

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement the roadmap plans slice by slice. This file is the dependency map; generate one executable task plan per slice before coding.

**Goal:** 按已冻结的交互逻辑重构 Jott 的数据模型、云函数与小程序页面，同时不把旧清单生命周期、固定场景和失效提醒规则带进新实现。

**Architecture:** 以 v2 数据契约为边界，先建设纯领域逻辑和新的云函数 action，再做新的首页/记录/全部/历史/日常界面，最后替换每日回看和清理旧代码。当前 `list_id/list_closed_at` 清单生命周期、固定 `goout/work/shop` 场景、7 天历史窗口和三档提醒都不再是新领域的规则。

**Tech Stack:** 微信小程序原生（WXML/WXSS/JS）、CloudBase 云数据库与云函数、Node.js 无头脚本测试（`scripts/check-*.js`）、DeepSeek 解析、微信一次性订阅消息。

---

## 1. 基线事实

当前代码与新交互的直接冲突已经确认：

- `cloudfunctions/taskCrud/runtime.js`
  - `SCENES = ['goout', 'work', 'shop']` 写死场景；
  - `batchAdd/getByScene/closeList/getAllTasks/getHistory` 围绕 `list_id`、`list_closed_at`、`pending/done` 与 7 天历史；
  - `recordTaskSkip`、`getRecentTasks`、`getSceneStatus` 服务旧动线。
- `cloudfunctions/parseUserInput/prompt.js`
  - 提示词只允许 `出门/上班/购物` 三个场景；
  - 没有「新场景建议」与用户当前场景注入。
- `cloudfunctions/remind/`
  - 设置是三档提醒；发送内容为全量 pending 摘要；
  - 状态和日志以三档 slot 为中心，不是单次预约。
- `miniprogram/pages/`
  - `home` 仍展示固定场景和数量，仍含首次提醒提示卡；
  - `text-input`、`ai-result` 是独立页面链路；
  - `scene-empty`、`scene-checklist` 支撑旧的一场景一清单、气泡/牌堆和完成区；
  - `all-tasks` 保留 pending+today done、分组与双视图旧规则；
  - `history` 依赖 7 天窗口；
  - `settings` 还有假 `AI 建议`、占位场景管理和常用模板。
- 当前上线清单仍处于提审前；开发环境存在测试数据，不能默认当作必须无损迁移的正式用户数据。

## 2. 关键架构决策

### 2.1 用 v2 领域替代旧清单结构

不要继续在旧 `list_id` / `list_closed_at` 上叠新交互。新领域围绕：

```text
用户
├── 场景 scenes（用户所有、AI 可生成、可改名/合并/删除/排序）
├── 一次性事项 tasks（无清单概念）
├── 每日模板 routines（每日事项的定义）
└── 每日实例（由 routines 按日生成，进入统一事项读模型）
```

建议的数据形状（最终以实现计划中的契约测试为准）：

| 集合 | 责任 | 关键字段 |
|---|---|---|
| `scenes` | 用户的取回线索 | `_id/uid/name/icon/order/origin/created_at/updated_at` |
| `tasks` | 一次性事项；也承载日常的当天实例 | `_id/uid/content/icon_name/emoji/scene_id/scene_label_snapshot/planned_at/status/created_by/created_at/completed_at/kind/routine_id/occurrence_date` |
| `routines` | 每天重复的模板 | `_id/uid/content/icon_name/emoji/scene_id/scene_label_snapshot/planned_time/active/created_at/updated_at` |
| `daily_review_settings` | 每日回看预约状态 | `_id=uid/time/timezone/reserved/reserved_at/next_at/last_sent_at/last_error/updated_at` |
| `daily_review_logs` | 单次尝试幂等与审计 | `_id=尝试ID/uid/date/status/task_count/summary/sent_at/error_code/error` |
| `interaction_operations` | 每用户版本、唯一撤销目标和 24 小时写入回执 | `uid/type/revision/sceneRevision/undo/requestId/expiresAt` |

核心不变量：

- 每个用户只能读写自己的场景、任务、日常与设置。
- 删除场景不删事项；未完成事项改归 `scene_id:null`（或目标场景）。
- 场景改名/合并同步事项与历史读取；场景删除保留已归档事项上的 `scene_label_snapshot`。
- 一次性事项在撤销窗口结束后即可进入历史，不再有 7 天门槛。
- 日常 `routines` 按 UTC+8 自然日物化为当天 `tasks`（`kind:'routine'`），通过确定性的 `routine_id + occurrence_date` 防重复。
- 日常完成只把当天实例标为 `done`；查询历史时排除 `kind:'routine'`；次日生成新实例。
- 关闭「每天重复」：停止模板、把今天的 pending 实例转成普通 `kind:'oneoff'`；删除日常：删除模板与当前实例；两者都不进入历史。
- 计划时间字段叫 `planned_at`，不再用带提醒承诺的 `remind_at`；提醒只由每日回看设置负责。
- 一条规则只存在一种状态源：不再同时保留 `status=done`、完成折叠区、`list_closed_at` 等多套“完成”表示。

### 2.2 直接替换旧接口

- 上线前且不需保留数据：新表、新 action 直接替换旧实现，避免背兼容包袱。
- 每个动作只保留一个实现。`getHistory` 沿用名称，取消 7 天窗口，不按接口版本分派。

### 2.3 先接口契约，后页面

先固定这些接口的输出形状与状态语义，页面只消费读模型，不在各页重复拼状态：

- `getHomeView`：`现在` + 场景视角 + 今日实例；
- `getAllView`：时间分组、未完成事项、轻量 `x/y` 统计、场景标签；
- `getHistory`：一次性完成项即时分页；
- `getScenes` / `createScene` / `updateScene` / `mergeScene` / `deleteScene` / `reorderScenes`；
- `commitReview`：一次提交 AI 审核结果、新场景与新事项（幂等）；
- `getItem` / `updateItem` / `completeItem` / `restoreItem` / `deleteItem` / `toggleRoutine`；
- `getDailyReviewSettings` / `reserveDailyReview` / `changeDailyReviewTime` / `sendDailyReviewNow(dev only)`；
- `ensureTodayRoutines`：在读取或定时任务中幂等补齐当天日常实例。

## 3. 实施切片

每个切片都应生成一份独立计划，按 TDD、频繁提交、可独立验收推进。

### Slice 01：领域契约、数据模型与纯逻辑

**产出：**

- v2 schema/索引/权限说明；
- 纯函数模块与 `scripts/check-*.js` 自测；
- 接口 payload/response/error 契约；
- 时间、状态、日常物化、历史可见性、场景合并/删除、x/y 统计的单元测试。

**主要触及：**

- 在 `cloudfunctions/taskCrud/` 和 `cloudfunctions/remind/` 按业务职责拆分纯逻辑，见[模块表](../../phase1/features/07-交互v2数据契约.md#1-边界声明)，统一通过 `scripts/check-interaction-v2.js` 验证；
- 新增/修改：`docs/phase1/features/06-数据模型与横切逻辑.md` 或新 v2 数据合同文档；
- 不先改页面。

**退出标准：**

- 所有核心状态转换有不依赖数据库的自动测试；
- 能用假数据跑出当前/全部/历史/每日回看/日常各口径；
- 不变量与边界被测试锁定。

### Slice 02：云函数 v2 与存储迁移决策

**产出：**

- `taskCrud` 新 action 或新云函数实现；
- `parseUserInput` 注入用户场景，返回已有场景或新场景建议；
- `remind` 改为单时间单次预约的每日回看；
- 索引与规则文件；
- 使用独立测试数据验证新契约，不迁移旧交互数据。

**关键验收：**

- 重复调用 `commitReview`、`ensureTodayRoutines`、完成、撤销、删除是幂等的；
- 删除/合并场景不会丢失或重复事项；
- 日常在跨日时只生成一份，完成/删除/改模板状态正确；
- 每日回看一次授权最多发送一次；空数据不消耗；失败状态可恢复；
- 旧 `list_id/list_closed_at` 不再出现在新 action 的必填合同里。

### Slice 03：首页主循环

**产出：**

- 新首页：`记着的` 默认视角、动态场景栏、`全部` 入口、`记一下`、`记一下日常`；
- 同层记录组件：输入、处理、结果、字段编辑、失败兜底；
- 事项详情/编辑层：内容/计划时间/场景、`每天重复`、完成、删除；
- 场景管理：新建、改名、图标、排序、合并、删除；
- 统一滑动完成 + 3 秒撤销；
- 记录后回到发起视角 + 新事项入顶高亮。

**依赖：** Slice 01、02。

**退出标准：**

- 用户只在这一条主循环内即可完成普通记录、日常记录、编辑、完成、撤销；
- 首页不再依赖 `scene-empty/scene-checklist/text-input/ai-result` 页面栈；
- 不需要旧提醒卡或任何假入口。

### Slice 04：全部、历史与日常联动

**产出：**

- 「全部」页：时间分组、只展示未完成、卡片列表/气泡、默认按数量 + 用户手动选择记忆、轻量 `x/y`；
- 历史：即时归档、只读、一次性事项；日常排除；
- 首页、场景、全部三处的数据刷新与撤销队列统一；
- 日常每日实例跨日生成、关闭重复、删除、编辑的端到端验收。

**依赖：** Slice 02、03。

**退出标准：**

- 多入口看到同一数据池，状态一致；
- 没有已完成常驻区、7 天断档、场景固定名单或隐藏冲突手势。

### Slice 05：每日回看

**产出：**

- 「我的」页清理：移除假 AI/模板/齿轮等入口，保留并实装「场景管理」；
- 每日回看设置层：单时间、默认 20:30、未预约/已预约/已送达/失败；
- 推送摘要按今日含以往、明天、日常口径；
- 推送点击进入现有「全部」，当次访问显示「预约明晚回看」；
- 真机订阅消息授权/拒绝/额度耗尽/空内容测试。

**依赖：** Slice 02、04。

**退出标准：**

- 一次授权只发一次；
- 空数据不发、不耗预约；
- 用户能只在设置里管理时间/预约，从推送进入的续约路径也完成。

### Slice 06：收口、文档与回归

**产出：**

- 删除旧页面、旧组件、旧 action、旧 prompt 与过期脚本；
- 更新 `docs/phase1/` 为正式口径并保留 review 过程档案；
- 真机回归矩阵：小屏/大屏、iOS/Android、键盘、底部安全区、弱网、语音、订阅授权；
- 版本/备份/回滚说明。

**退出标准：**

- 仓库里不再有假入口、“即将上线”占位或旧固定场景代码；
- 自动化门禁 + 真机走查全部通过；
- 新交互文档与实现一致。

## 4. 测试与验证策略

- **纯逻辑门禁：** 延续 `node scripts/check-*.js` 无头测试，先写失败断言再实现；覆盖状态机、时间键、物化幂等、统计口径、错误映射。
- **云端集成：** 用测试环境/唯一用户做 action 级黑盒脚本，验证索引、事务、幂等与权限；不在日志中输出内容原文、openid 或密钥。
- **页面契约：** 每个页面的读模型只来自服务端 action；页面不重复推断场景/历史/完成等业务规则。
- **真机走查：** 记录层键盘、safe area、滚动与原生 `textarea`；滑动手势；订阅授权；弱网失败；隔日日常；场景合并/删除。
- **回归门禁：** 新功能的检查脚本纳入现有 `typecheck/unit` 流程；不要只依赖开发者工具目测。

## 5. 前置输入（已确认）

1. **旧数据不保留。**
   - 用户已于 2026-12-18 确认不需要保留旧数据。
   - 直接采用 v2 干净数据结构；不再做旧 `list_id/list_closed_at`、固定场景、7 天历史或三档提醒的数据迁移与双读兼容。
   - 需要时仅对开发环境作导出备份，不把兼容旧结构作为实现目标。

2. **最终 UI 设计稿位于 `UI/UI_v1.1/stitch_jott_ui/`。**
   - 以其中的 `jott.md`、`jott_design_system.md` 与 `p01–p16` 的 `code.html` 为实现参考。
   - Stitch 的 HTML 只能作为视觉对照，不能直接当小程序代码；UI 实现以 WXML/WXSS/小程序基础组件重做。
   - 开工前仍需核对设计稿与交互定稿的少量差异（页面路由、缺失状态、术语），见交接稿。

## 6. 推荐开始方式

两个输入已确认，下一次会话应直接产出 **Slice 01 的详细执行计划**并实施。不要把第一项任务设成“改首页”或“改 taskCrud 的 batchAdd”，否则会先把旧表结构带进新 UI，返工更大。

Slice 01 完成后再生成并执行 Slice 02；页面工作等接口契约稳定、Stitch 最终稿入库后再启动 Slice 03。
