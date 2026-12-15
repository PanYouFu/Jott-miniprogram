# F7 订阅摘要提醒 — 设计（P2）

> 日期：2026-11-26 | 状态：P5 验收完成 / done（2026-11-30） | 依赖：`brief.md`（P1 通过）
> 模板：`LPRr2vYacRme6jsQCSItnSSX2D5plRX5zWygsmVNlO8`
> Figma：`qCh3fH7wiIz9CV3EXXAISL`
> - 随记首页 - 开启提醒引导版（node `51-320`）
> - 我的设置 - 小程序适配版（node `51-385`）
> - 我的设置 - 提醒设置弹窗版（node `51-472`）

---

## 1. 设计原则

- **轻**：不新增 Tab；首页只加一张一次性提示卡；「我的」页只让提醒设置可操作。
- **少打扰**：一天最多 3 条；空档不发；配额不足静默跳过；授权只主动问一次。
- **失败不阻塞**：AI 失败走规则兜底；发送失败只记日志；保存失败给一次轻提示。
- **平台限制照实做**：一次性订阅，一次授权一条；不假设长期订阅。

---

## 2. 首页提示卡

### 2.1 展示条件

满足全部：

1. `getSettings` 成功返回；
2. `enabled !== true`；
3. `prompted_at` 为空。

任一次「开启提醒 / 以后再说」后写 `prompted_at`，不再主动展示。用户在「我的 → 提醒设置」开启后也不再展示。

### 2.2 位置与结构

在 `.main-content` 内、`bottom-section` 之后，随页面流式排列；不固定悬浮、不遮待办胶囊。

```
┌──────────────────────────────────┐
│ (铃铛)  开启待办提醒 •            │
│         准时通知出门、打卡等重要事项，│
│         不再遗漏。                │
│                    以后再说  [开启提醒] │
└──────────────────────────────────┘
```

Figma 规格（390px 宽画板）：

| 项 | 值 |
|---|---|
| 卡片宽度 | 351px（左右各 19.5px 边距） |
| 背景 | `#FDF2E7` 一类暖米色（用 `var(--color-surface)`） |
| 圆角 | 16px |
| 内边距 | 16px |
| 图标 | 40px 圆形浅琥珀底 + 铃铛线性图标（深棕） |
| 标题 | 16px / 600 / `var(--color-text)`，末尾一个小圆点装饰 |
| 副文案 | 12px / `var(--color-text-muted)`，1.5 行高 |
| 次按钮 | 「以后再说」纯文字，13px，`var(--color-text-secondary)` |
| 主按钮 | 「开启提醒」胶囊，`var(--color-primary)` 底、白字，13px，高 32px |
| 按钮行 | 右对齐，卡片底部 |

实现用 rpx 等比换算（设计稿 390px ≈ 750rpx，1px ≈ 1.92rpx）。

### 2.3 交互

- `onEnableReminder`：`wx.requestSubscribeMessage` → 接受则 `saveSettings({ enabled: true, prompted: true })`，卡片消失；拒绝则 `saveSettings({ enabled: false, prompted: true })`，卡片消失并 toast「随时可在“我的”里开启」。
- `onDismissReminder`：`saveSettings({ prompted: true })`，卡片消失。
- 云函数失败：本地缓存先隐藏，不阻塞首页；下次启动若仍未落库会再次出现（可接受）。
- 首页首次渲染先用 `wx.getStorageSync('reminderSettings')` 缓存判断，避免已有用户闪一下卡片；无缓存时等云函数返回再决定。

---

## 3. 「我的」页

现有 `pages/settings/index` 是占位页，本次按 Figma「我的设置 - 小程序适配版」实现。

### 3.1 导航

- 自定义导航：`statusBarHeight` + 44px。
- 左侧返回：`chevron-left`，`navigateBack`；无栈时 `reLaunch` 首页。Figma 未画返回，但小程序 `navigateTo` 进入必须有可见返回。
- 标题「我的」24px / 600。
- 右上齿轮：按设计保留；位置用胶囊安全区计算，放在胶囊左侧 16px。点击 toast「更多设置即将上线」。

### 3.2 内容结构

```
我的
┌────────────────────────────────┐
│ (头像) Jott 用户                │
│        已记录 N 件事 · 使用 M 天 │
└────────────────────────────────┘

┌────────────────────────────────┐
│ 🔔 提醒设置      08:30 / 13:30 / 20:30 > │
│ 🤖 AI 建议  [AI]            [开关·禁用] │
│ 📁 场景管理       出门·上班·购物 >      │
│ ▦ 常用模板                        > │
└────────────────────────────────┘

┌────────────────────────────────┐
│ 💬 反馈建议                        > │
│ 📖 关于随记                    v1.0 > │
└────────────────────────────────┘

            退出登录
```

### 3.3 视觉

| 元素 | 值 |
|---|---|
| 页面背景 | `var(--color-bg)` |
| 资料卡/分组卡 | `var(--color-card)` 白色，圆角 16px，无阴影、无 1px 分割线 |
| 卡片间距 | 12px |
| 行高 | 60px |
| 主文字 | 15px / `var(--color-text)` |
| 辅助文字 | 12px / `var(--color-text-muted)` |
| 右侧值 | 13px / `var(--color-text-muted)` |
| 图标 | 18px，暖棕色；铃铛需新增 `bell` 图标 |
| 退出登录 | 红色文字，居中，14px |

### 3.4 数据与行为

- 进页并行调用：
  - `remind.getSettings`：拿总开关、三档、`prompted_at`。
  - `taskCrud.getProfileStats`（新增只读 action）：返回 `{ totalCount, firstCreatedAt }`。
- 资料卡：
  - 头像：当前默认圆形占位；后续由“用户与资料”主功能替换为统一真实头像。
  - 名字：当前 `Jott 用户`；后续使用统一用户昵称。
  - 统计：`已记录 N 件事 · 使用 M 天`；`M` 由 `firstCreatedAt` 到今天的自然日差计算；无任务时显示「刚刚开始」。
- 「提醒设置」行：右侧显示 `HH:mm / HH:mm / HH:mm`；点击打开提醒设置弹窗。
- 其他行：只做视觉。
  - AI 建议开关：`disabled`，不改变状态。
  - 场景管理、常用模板、反馈建议、关于随记：点击 toast「即将上线」。
  - 退出登录：当前点击 toast「小程序无需退出登录」；正式账号体系不在小程序提供应用内退出。

---

## 4. 提醒设置弹窗

### 4.1 形态

- 底部弹窗 + 半透明遮罩；顶部拖动条；顶部圆角 24px。
- 最大高度约 66vh（Figma 605/924）；内容超出时弹窗内滚动；底部按钮固定，带 `safe-area-inset-bottom`。
- 打开/关闭用 `translateY` 过渡；遮罩点击关闭；关闭前若有未保存修改，直接丢弃（轻量，不弹二次确认）。

### 4.2 结构（按 Figma）

```
        ── 拖动条 ──
提醒设置   [已开启]                    ✕

┌────────────────────────────────┐
│ 开启待办提醒                 [开关] │
│ 将在设定的时间通过微信服务通知提醒你   │
└────────────────────────────────┘

日常提醒频次                    每日循环

┌────────────────────────────────┐
│ 早间提醒   出门·晨间待办  08:30 [开关] │
│ 午间提醒   午休·下午规划  13:30 [开关] │
│ 晚间提醒   复盘·明日准备  20:30 [开关] │
└────────────────────────────────┘

[ 保存设置 ]

[ 发送测试提醒 ]   ← 切片 1 临时，仅 develop/trial 显示
```

- 不做「+ 添加自定义提醒时间」（用户已定不做）。
- 三档行没有分割线，用 16px 行间距。
- 时间用 `picker mode="time"`，点击时间药丸打开；显示 `HH:mm`。
- 总开关关闭时：三档行整体透明度 0.45，档位开关与时间 picker 均不可点。
- 至少保留一档开启；总开关开但三档全关时，保存提示「至少开启一档」。

### 4.3 视觉

| 元素 | 值 |
|---|---|
| 弹窗背景 | `#FFFBF7` 一类暖白（可用 `var(--color-bg)`） |
| 遮罩 | `rgba(32,27,20,0.35)` |
| 标题 | 20px / 700 |
| 状态徽标 | 12px，浅米底、棕字，胶囊 |
| 总开关卡 | `var(--color-surface)`，圆角 12px，内边距 16px |
| 总开关标题 | 16px / 600 |
| 总开关说明 | 13px / muted |
| 分组小标题 | 13px / muted |
| 档位标题 | 15px / 500 |
| 档位副文案 | 12px / muted |
| 时间药丸 | 浅米底、棕字，13px，圆角 8px，内边距 6px 10px |
| 主按钮 | 深棕 `var(--color-primary)` 底、白字，14px，圆角 8px，高 46px |
| 开关 | 原生 `switch`，`color="#9B6E35"` |

### 4.4 保存流程

1. 校验三个时间严格递增（早 < 午 < 晚）；不满足 → toast「时间需按早→午→晚顺序」，不保存。
2. 总开关开且三档全关 → toast「至少开启一档」，不保存。
3. 若总开关为开：
   - 调 `wx.requestSubscribeMessage` 补 1 次配额。
   - 接受 → 保存全部设置。
   - 拒绝：
     - 原本已开启 → 保存设置（保持开启），toast「设置已保存，未补充提醒次数」。
     - 原本未开启 → 不开启；保存时间但 `enabled: false`，toast「未开启提醒，可稍后再试」。
4. 若总开关为关：直接保存，不请求订阅。
5. 保存成功：关闭弹窗、刷新「我的」页时间摘要、更新本地缓存。
6. 保存失败：保留弹窗与修改，toast「保存失败，请重试」。
7. `sendTest`：仅切片 1；调 `remind.sendTest`，toast 结果；消耗 1 次配额。

### 4.5 状态

- `draft`: `{ enabled, times: [{key,time,enabled}] }`
- `saving`: 保存中，按钮 loading/禁用。
- 弹窗关闭再打开：从页面已保存的设置重新初始化，丢弃草稿。
- 加载失败：页面使用默认值并 toast「设置加载失败」，允许重新打开重试。

---

## 5. 授权与配额

### 5.1 状态机

```
未提示 ──首次进首页──> 提示卡
提示卡 ──开启/接受──> 已开启（1 次配额）
提示卡 ──以后再说/拒绝──> 已提示未开启
已提示未开启 ──我的→提醒设置→保存──> 已开启（1 次配额）
已开启 ──保存设置──> 已开启（+1 次配额）
已开启 ──关闭总开关──> 已关闭（微信侧授权仍在）
```

### 5.2 请求时机

只在**用户点击**里调用 `wx.requestSubscribeMessage`：

| 场景 | 目的 |
|---|---|
| 首页「开启提醒」 | 首次授权 |
| 提醒弹窗「保存设置」 | 首次/补充配额 |

不在任务添加、页面 onShow、定时器等非手势场景调用。

### 5.3 配额现实

- 一次性订阅：每次接受 = 1 条可发送额度。
- 用户勾选「总是保持以上选择」时，后续调用可能不再弹窗，但仍按次计额度。
- 额度用完 → `subscribeMessage.send` 返回错误，云端记 `failed` 并**静默跳过**，不重试、不推送“额度不足”。
- 弹窗底部用一行说明让用户知道机制，不额外做额度查询（微信未开放查询）。

---

## 6. 数据模型

两个新集合均由云函数读写；客户端不直连数据库。集合权限用**自定义安全规则 `{"read": false, "write": false}`**（或控制台的「所有用户不可读写」；没有该选项就选「仅创建者可读写」）。云函数走管理权限，不受安全规则影响。

### 6.1 `reminder_settings`

```js
{
  _id: openid,                 // 一人一条，天然防重
  _openid: openid,
  enabled: true,
  times: [
    { key: 'morning', time: '08:30', enabled: true },
    { key: 'noon',    time: '13:30', enabled: true },
    { key: 'evening', time: '20:30', enabled: true }
  ],
  timezone: 'Asia/Shanghai',   // 目前只支持 UTC+8
  prompted_at: Date | null,
  created_at: Date,
  updated_at: Date
}
```

- `getSettings` 不存在时返回 `{ exists: false, enabled: false, times: defaults, prompted_at: null }`，不写库。
- `saveSettings` 用 `_id = openid` 做 upsert：有则 `update`，无则 `add`。
- 时间校验：`/^([01]\d|2[0-3]):[0-5]\d$/`；三个 key 必须齐全；严格递增；非法返回错误。
- 档位开关布尔值；总开关关闭时档位值保留。

### 6.2 `reminder_logs`

```js
{
  _id: `${date}_${slot}_${openid}`,   // 幂等键；slot 是 key，不是时间
  _openid: openid,
  date: '2026-11-26',                 // UTC+8 日期
  slot: 'morning' | 'noon' | 'evening' | 'test',
  slot_time: '08:30',
  status: 'pending' | 'sent' | 'skipped' | 'failed',
  task_count: 3,
  summary: '上午3件：钥匙、手机、耳机',
  ai_failed: false,
  error_code: null,
  error_msg: null,
  created_at: Date,
  sent_at: Date | null
}
```

- 发送前先 `add` 一条 `pending` 占位；`_id` 重复 → 本档已处理，直接跳过。
- 发送成功 → `sent`；空档/档位关闭 → `skipped`；发送失败 → `failed`。
- 测试发送用 `_id = test_${Date.now()}_${openid}`，不占正式档位。

### 6.3 任务查询

不新增复合索引。按用户取全部进行中 pending，再在内存里按窗口筛选：

```js
db.collection('tasks')
  .where({ _openid: openid, status: 'pending', list_closed_at: null })
  .limit(100)
  .get()
```

- 个人工具量级足够；超过 100 条时只取最近 100 条，文档记录该上限。
- 已关闭清单、已完成、已删除任务天然被过滤。

### 6.4 `taskCrud.getProfileStats`（新增只读 action）

```js
// 返回 { success, totalCount, firstCreatedAt }
const total = await tasks.where({ _openid }).count();
const first = await tasks.where({ _openid }).orderBy('created_at', 'asc').limit(1).get();
```

- F7 当前只用于占位资料卡统计；后续用户与资料主功能实施后按 `uid` 统计并接入真实资料。
- 无任务时 `totalCount: 0`、`firstCreatedAt: null`。

---

## 7. 云函数 `remind`

### 7.1 入口分发

| 入参 | 分支 |
|---|---|
| `event.Type === 'Timer'` | 定时摘要 |
| `event.action === 'getSettings'` | 读取设置 |
| `event.action === 'saveSettings'` | 保存设置 |
| `event.action === 'sendTest'` | 立即发一条测试 |

所有 action 分支从 `cloud.getWXContext().OPENID` 取用户；不接受客户端传 openid。

### 7.2 定时器

`config.json`：

```json
{
  "permissions": { "openapi": ["subscribeMessage.send"] },
  "triggers": [
    { "name": "remindTick", "type": "timer", "config": "0 */5 * * * * *" }
  ]
}
```

- 每 5 分钟一次。
- 时区：云函数运行在 UTC；统一用 `nowUtc8 = new Date(Date.now() + 8 * 3600 * 1000)`，后续只用 `getUTC*` 读取。
- 档位匹配：当前时间落在 `[slot, slot + 5min]` 内即视为到点。用户设置任意分钟时，最多晚 5 分钟。
- 迟到不影响摘要窗口：窗口仍按用户设置的 `slot` 计算。
- 档位 `enabled === false` → 不发，不写日志（或写 `skipped`，见 7.3）。

### 7.3 发送流程

```
读取 enabled=true 的 settings（分页，每页 100）
for each user:
  for each slot:
    if slot.enabled === false: continue
    if nowUtc8 不在 [slot.time, slot.time+5min]: continue
    claim = add reminder_logs {_id: date_slot_openid, status:'pending'}
    if claim 冲突: continue
    tasks = 查询用户 pending 任务（<=100）
    picked = pickWindowTasks(tasks, slot, date)
    if picked.length === 0:
      update log status='skipped', reason='empty'
      continue
    summary = await aiSummary(picked, slot) || ruleSummary(picked, slot)
    try:
      await cloud.openapi.subscribeMessage.send({
        touser: openid,
        templateId: TEMPLATE_ID,
        page: 'pages/all-tasks/index',
        miniprogramState: MINIPROGRAM_STATE,
        lang: 'zh_CN',
        data: {
          thing2: { value: summary },
          date4:  { value: formatDate4(slotDate) }
        }
      })
      update log status='sent'
    catch err:
      update log status='failed', error_code/error_msg
      // 静默，不重试
```

### 7.4 AI 摘要

- 复用 `parseUserInput` 的 DeepSeek 配置：`DEEPSEEK_API_KEY` 环境变量优先，仓库内常量兜底；模型 `deepseek-v4-flash`。
- 5 秒超时；失败/超长/空结果 → 规则兜底。
- 输入只给该窗口内任务的 `content` 与 `remind_at`，不传 openid、不传历史。
- Prompt 要求：只输出一句中文，≤20 字，不带引号，不说“提醒你”。

### 7.5 规则兜底

按紧急度排序：过期 → 有时间 → 无时间；取前 3 条：

- 早报无时间任务：`上午3件：钥匙、手机、耳机`
- 有时间任务：`10点评审会；取快递`
- 超过 20 字：截到 19 字 + `…`
- 超过 3 条：末尾加 `等N件`，仍受 20 字限制

`thing2` 长度按 Unicode 码点计数（中文 1 个字）。

### 7.6 `date4`

格式：`2026年11月26日 08:30`（UTC+8，月/日不补零，时/分补零）。
切片 1A 用测试发送验证模板是否接受该格式；不接受则调整为模板要求的格式。

---

## 8. 摘要窗口

以 UTC+8、用户设置的各档 `slot.time` 为界：

| 档位 | 默认时间 | 有时间任务 | 无时间 / 过期 |
|---|---|---|---|
| 早报 | 08:30 | `remind_at ∈ [08:30, 13:30)` | 全部并入 |
| 午报 | 13:30 | `remind_at ∈ [13:30, 20:30)` | 不并入 |
| 晚报 | 20:30 | `remind_at ∈ [20:30, 次日 08:30)` | 不并入 |

- 无时间/过期任务只在早报出现；午/晚报不重复。
- 任务按 `remind_at` 升序；无时间任务按 `created_at` 升序。
- 摘要最多呈现 5 条；AI 负责压缩，兜底最多列 3 条。
- 档位关闭：该档窗口内的任务不提醒、不并入下一档。
- 窗口边界随用户改时间而变；改时间当天已发过的档位不会重发（`_id` 用 key）。
- **已知边界**：摘要只覆盖发送时已存在的任务；某档发送后新增、且在下一档之前的任务不会补发。理由：这是轻记忆提示，不是逐条闹钟。

---

## 9. 模板与消息

| 项 | 值 |
|---|---|
| 模板 ID | `LPRr2vYacRme6jsQCSItnSSX2D5plRX5zWygsmVNlO8` |
| 类型 | 一次性订阅 / 日程提醒 / 备忘录 |
| `thing2` | 提醒内容，≤20 字 |
| `date4` | 日程时间 |
| 点击落地 | `pages/all-tasks/index` |
| 语言 | `zh_CN` |
| 小程序版本 | 开发期 `developer`，上线前改 `formal` |

模板里的「场景说明 / 早中晚轻度提醒」不使用。

---

## 10. 边界与异常

| 场景 | 处理 |
|---|---|
| 用户拒绝订阅 | 不重试、不反复弹；「我的」页可再开 |
| 配额耗尽 | `send` 失败 → 记 `failed`，静默 |
| 空窗口 | 记 `skipped`，不发 |
| 档位关闭 | 不发送、不写日志；该档任务不并入下一档 |
| 三档全关且总开关开 | 保存时拦截，至少开启一档 |
| 时间不递增 | 保存时拦截，toast 提示 |
| 定时器晚到 ≤5 分钟 | 正常发送，窗口按原 slot 算 |
| 同一档重复 tick | `reminder_logs._id` 冲突 → 跳过 |
| 发送后任务被完成/删除 | 不撤回消息；下次摘要不再包含 |
| AI 超时/返回空 | 规则兜底，仍发送 |
| 设置读取失败 | 首页不展示提示卡；「我的」页用默认值并 toast |
| 跨天晚报 | 次日 08:30 前的任务归入当晚晚报 |
| 时区 | 固定 UTC+8；不随设备时区变化 |

---

## 11. 切片与验收

> P3 蓝图把原切片 1 拆成 **1A / 1B**，详细文件清单与验收见 `blueprint.md` 第 0 / 11 节。

### 切片 1A：我的页、提醒弹窗、发送验证

**文件**：

- 新增 `cloudfunctions/remind/index.js`、`config.json`、`package.json`
- 新增 `cloudfunctions/remind/settings.js`（默认值、校验、upsert）
- 新增 `miniprogram/components/reminder-sheet/index.{js,wxml,wxss,json}`
- 新增 `miniprogram/utils/reminder.js`（默认时间、提示卡可见性、时间校验、统计格式化）
- 改 `miniprogram/pages/settings/index.{js,wxml,wxss,json}`（「我的」页 + 弹窗接入）
- 改 `miniprogram/components/jott-icon/icons-data.js`（新增 `bell` 图标）
- 新增 `scripts/check-f7.js`，并加入 `.claude/workflow/manifest.json` 的 `unit`
- 集合：`reminder_settings`、`reminder_logs`

**验收**：

1. 「我的」页按 Figma 呈现；只有「提醒设置」可操作，其他行只 toast。
2. 弹窗三档可独立开关、可改时间、可保存；时间不递增/三档全关被拦截。
3. 关闭总开关后三档不可编辑；保存后「我的」页同步。
4. 首次打开开关拉起系统授权；接受后保存成功；拒绝后开关不生效。
5. `sendTest` 能收到消息，`thing2` / `date4` 显示正确。
6. 记录「总是保持」勾选后再次保存是否静默补充配额。

### 切片 1B：首页提示卡、资料卡统计

**文件**：

- 改 `miniprogram/pages/home/index.{js,wxml,wxss}`（提示卡 + 缓存判断）
- 改 `cloudfunctions/taskCrud/index.js`（新增 `getProfileStats`）
- 扩展 `scripts/check-f7.js`

**验收**：

1. 首次进入首页出现提示卡；文案/布局按 Figma。
2. 「以后再说」后不再出现。
3. 「开启提醒」授权接受后卡片消失；拒绝后也消失，并能从「我的」再开。
4. 已开启用户不出现卡片；已有缓存不闪卡。
5. 资料卡统计为真实任务数与使用天数。

### 切片 2：定时摘要

**文件**：

- 改 `cloudfunctions/remind/index.js`（Timer 分支、发送、日志）
- 新增 `cloudfunctions/remind/logic.js`（窗口筛选、排序、兜底、幂等键、date4）
- 新增 `cloudfunctions/remind/prompt.js`（AI 摘要 prompt）
- 扩展 `scripts/check-f7.js`
- `config.json` 加 timer trigger（控制台上传触发器）

**验收**：

1. 三档到点收到摘要；关闭的档位不发。
2. 早报包含无时间/过期任务，午/晚报不重复。
3. 空档不发，`reminder_logs` 记 `skipped`。
4. AI 失败时收到规则兜底文案。
5. 配额不足静默；同一档当天只发一次。
6. 点消息进入全部待办。

---

## 12. 规模与成本

以**开启了提醒的用户数 U**衡量，不是总用户数；未开启的用户只多一条 settings 记录，不参与发送。

### 12.1 估算公式

```
发送次数/月      ≈ 90 × U            （3 档 × 30 天）
DB 调用/月       ≈ 8,640 × ceil(U/100) + 270 × U
                    └ 每 5 分钟扫 settings ┘   └ 每次发送约 3 次读写 ┘
```

按 2026-10 微信云开发资源点单价（1,000 点 ≈ 1 元，数据库 200 点/万次）：

| 开启提醒用户 U | 发送/月 | DB 调用/月 | 资源点/月（含函数） | 折合 |
|---|---|---|---|---|
| 1 | 90 | ~0.9 万 | ~200 | ~0.2 元 |
| 100 | 9,000 | ~3.6 万 | ~1,000 | ~1 元 |
| 1,000 | 90,000 | ~36 万 | ~1 万 | ~10 元 |
| 10,000 | 900,000 | ~356 万 | ~10 万 | ~100 元 |

- 免费体验版 3,000 点/月：大约够 300 个开启用户（还要扣除现有 AI 解析等用量）。
- 19.9 元基础版 40,000 点/月：大约够 4,000–5,000 个开启用户。
- 199 元标准版 330,000 点/月：大约够 3–4 万开启用户。
- 订阅消息本身不按条收费，消耗的是用户的订阅额度；DeepSeek 摘要按 token 另计，1,000 用户约几十元/月量级。

### 12.2 真正的瓶颈不是费用

如果大量用户都保留默认 08:30，早报会在**同一个 tick** 集中处理所有早间用户：

- 1,000 个早间用户 → 一个 tick 内 1,000 次 AI + 发送；串行会超过云函数超时。
- 处理方式：用户间限制并发（如 10–20 个一批），并给函数留足超时；U 超过约 500–1,000 时，按档位拆函数或走队列。
- 再往上加 `next_run_at` 字段，每次只查“下次发送 <= 现在”的用户，避免每 5 分钟扫全表。

**F7 的预期规模是个人工具（U < 100），串行或小并发足够；上表用于以后放量时判断。**

## 13. 风险与待验证

| 风险 | 验证方式 |
|---|---|
| 「总是保持」是否真的能静默补配额 | 切片 1A 测试发送 + 保存观察 |
| `date4` 接受的日期格式 | 切片 1A 测试发送 |
| 一次性订阅配额消耗速度（3 条/天） | 切片 1A 记录；不足则接受静默跳过 |
| 云函数定时器时区/延迟 | 切片 2 真机观察 |
| DeepSeek 在云函数内的超时 | 5 秒超时 + 兜底 |
| 100 条 pending 上限 | 个人量级可接受，文档记录 |
| 「我的」页资料卡当前无真实用户资料 | 当前用占位头像 + `Jott 用户`；后续由用户与资料主功能替换 |

---

## 14. 非目标

- 系统日历、长期订阅、逐条任务提醒、APP 推送、位置提醒
- 自定义提醒时间、额度查询/提醒历史页
- 当前 F7 不实现「我的」页除提醒设置外的真实逻辑
- 用户体系、头像上传、手机号绑定、合并与注销由
  [用户与资料主文档](../../0-prd/Jott-user-identity-and-profile.md) 单独承接
