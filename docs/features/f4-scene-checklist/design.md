# F4 场景清单 — 设计文档（标准版）

> 日期：2026-10-28 | 状态：设计定稿，待实现
> 本文是 F4 的唯一实现标准。与旧稿 `2026-08-11-f4-scene-checklist-design.md` 冲突时，一律以本文为准。

---

## 0. 一页速览

1. **场景 = 一轮一轮的清单**，同一场景同时最多一个进行中的清单。
2. 清单主体**只展示未完成项**；已完成项收进底部「已完成 N 项」折叠区，可展开、可撤回。
3. 全部做完 → 庆典 → 离开即关闭本轮 → 场景回到空状态。
4. 完成动作：**气泡点按、卡片右滑**；没有弹窗；长按只用于打开详情（F6 起）。
5. 删除就是硬删除，不做回收站。
6. 排序默认「按时间」，可切「按添加」。
7. 清单用 `list_id` 标识，关闭用 `list_closed_at` 标识。
8. 场景上下文继续走 `app.globalData.currentScene`。

实现时先读 §1（模型）→ §3（数据）→ §6（清单页）→ §8（云函数）→ §11（验收）。

---

## 1. 核心模型

### 1.1 三个概念

| 概念 | 定义 |
|---|---|
| **场景 Scene** | 出门 / 上班 / 购物。预设、硬编码在 `app.globalData.presetScenes`，F4 不建 Scene 表 |
| **清单 List** | 一个场景里的一轮任务，用 `list_id` 标识 |
| **任务 Task** | 清单里的一条事项；`scene_id = null` 表示「记一下」的零散待办 |

### 1.2 生命周期

```
场景无进行中清单（首页显示「空」）
        │ 用户在 scene-empty 输入并确认
        ▼
进行中清单（pending > 0）
        │ 完成 / 撤回
        ├── pending > 0 ──────────────► 继续
        └── pending = 0
                ▼
        本轮完成（庆典，禁止添加）
                │ 离开页面 / 点「新建清单」/ 下次进入兜底
                ▼
        关闭清单（list_closed_at 写入）
                ▼
        场景回到「空」，等下一轮
```

### 1.3 必须成立的不变量

1. 一个场景最多一个进行中的清单（`list_closed_at = null`）。
2. 有 `scene_id` 的任务必须有 `list_id`；`scene_id = null` 的任务 `list_id = null`。
3. 只有 `pending = 0` 的清单才能关闭。
4. 关闭清单是幂等操作。
5. 进行中清单的任务不允许软删除；删除一律硬删除（F4 不提供删除入口）。
6. 首页显示「空」当且仅当该场景没有进行中清单。

---

## 2. 页面与路由

### 2.1 首页场景块

| 有进行中清单 | 未完成数 | 显示 | 点击去 |
|:---:|:---:|---|---|
| 否 | — | `空`（浅灰） | `scene-empty` |
| 是 | > 0 | `N项待确认`（琥珀） | `scene-checklist` |
| 是 | = 0 | `✅`（绿，瞬态） | `scene-checklist` |

> `✅` 只会出现在「全部完成但还没关闭」的短暂窗口；正常离开清单页时会自动关闭，回到首页就是「空」。

### 2.2 三条导航链路

| 链路 | 栈 | 动作 |
|---|---|---|
| **记一下**（零散） | home → text-input → ai-result | 确认后 `navigateBack(2)` 回首页 |
| **建场景清单** | home → scene-empty → ai-result → scene-checklist | scene-empty→ai-result 用 `redirectTo`；ai-result→checklist 用 `redirectTo`；返回键回首页 |
| **场景内添加** | home → checklist → text-input → ai-result | 确认后 `navigateBack(2)` 回清单页 |

### 2.3 场景上下文 `app.globalData.currentScene`

```js
{
  sceneId: 'work',        // goout | work | shop
  name: '上班',
  icon: '💼',
  listId: 'l_171xxxx_ab12cd',
  flow: 'create' | 'add'  // 建新清单 / 往现有清单里加
}
```

规则：

- `scene-empty` 进入时生成 `listId`，`flow = 'create'`
- `scene-checklist` 点「+ 添加」时写入当前 `listId`，`flow = 'add'`
- 首页 `onShow()` 一律清空（首页可见 = 不在任何场景流程里）
- `ai-result` 提交成功后清空
- 首页点「记一下」时额外显式清空

---

## 3. 数据模型

### 3.1 Task 字段（标准）

| 字段 | 类型 | 说明 |
|---|---|---|
| `_id` | string | 主键 |
| `content` | string | 事项内容 |
| `icon_name` | string \| null | AI 选的图标名（35 选 1）；手动项为 null |
| `emoji` | string \| null | 兜底 emoji |
| `scene_id` | `'goout' \| 'work' \| 'shop' \| null` | null = 零散待办 |
| `list_id` | string \| null | 场景任务必填；零散待办为 null |
| `status` | `'pending' \| 'done'` | 是否完成 |
| `remind_at` | Date \| null | 提醒时间；参与默认排序 |
| `created_by` | `'ai_suggest' \| 'user'` | AI 解析项 / 用户手动项 |
| `created_at` | Date | 创建时间 |
| `completed_at` | Date \| null | 完成时间；恢复为 pending 时清空 |
| `list_closed_at` | Date \| null | 所属清单的关闭时间；null = 进行中 |
| `_openid` | string | 用户隔离 |

**明确移除**：`deleted_at`。F4 起不再使用软删除；已有带 `deleted_at` 的历史数据按 §10.3 处理。
所有查询条件同步移除 `deleted_at`，新任务也不再写这个字段。

### 3.2 查询口径

| 数据 | 条件 |
|---|---|
| 某场景进行中清单 | `scene_id = X` 且 `list_closed_at = null` |
| 未完成项 | 进行中 + `status = 'pending'` |
| 已完成项（折叠区） | 进行中 + `status = 'done'` |
| 历史清单 | `list_closed_at != null`，按 `list_id` 分组 |

### 3.3 建议索引

CloudBase 控制台为 `tasks` 建复合索引：

- `scene_id + list_closed_at + _openid`
- `list_id + _openid`

数据量小时不建也能跑，但会慢；建议实现时一并创建。

---

## 4. 首页改动

### 4.1 `getSceneStatus` 返回结构

```js
{
  success: true,
  scenes: [
    { sceneId: 'work', hasActiveList: true, pendingCount: 3, totalCount: 5 }
  ]
}
```

- `hasActiveList` = 该场景进行中任务数 > 0
- `pendingCount` = 进行中且 pending
- `totalCount` = 进行中任务总数
- **`hasHistory` 不再参与首页判断**，可以保留字段但前端不使用

### 4.2 首页映射

```js
if (!hasActiveList)        → { status: '空',  statusType: 'empty' }
else if (pendingCount > 0) → { status: `${pendingCount}项待确认`, statusType: 'pending' }
else                       → { status: '✅', statusType: 'done' }
```

### 4.3 最近待办

`getRecentTasks` 增加条件 `list_closed_at: null`，其余不变（pending、按 `created_at` 倒序、最多 3 条）。

---

## 5. scene-empty

### 5.1 页面元素（对齐 `UI/stitch_jott/_f4_empty/code.html`）

```
顶部：← 返回    「{icon} {name}清单」
中部：emoji 云（⏰ 📋 💧 ☕，浮动动画 + AI 角标）
标题：{name}前要记住什么？        // 上班前 / 出门前 / 购物前
副标题：说出来或粘贴文字，AI 帮你整理成清单
输入：药丸形输入框（🎤 + 文本 + ➤）
辅助：「或从模板开始」→ F4 未实现，点击 toast「模板即将上线」
```

- 输入框用 `textarea` + `auto-height`，最多 4 行；不要用单行 input，长文本会难用
- 🎤 点击 toast「语音功能即将上线」（F3 未接入）
- 键盘弹起时隐藏 emoji 云，输入区上移

### 5.2 流程

```
onLoad(options: sceneId, sceneName, sceneIcon)
  ├── 生成 listId
  ├── app.globalData.currentScene = { sceneId, name, icon, listId, flow: 'create' }
  └── 渲染

点击发送
  ├── 文本为空 → toast，返回
  ├── wx.showLoading('AI 正在理解...')
  ├── callFunction('parseUserInput', { text })
  ├── 失败 / 0 项 → toast，停留本页
  └── 成功
        ├── app.globalData.pendingParse = { items, source: 'text', rawText }
        └── wx.redirectTo('/pages/ai-result/index')
```

> **为什么不用 eventChannel**：本链路是 `redirectTo`，用 `globalData.pendingParse` 传数据更稳；`ai-result` 同时兼容原有的 eventChannel 链路。

---

## 6. scene-checklist

### 6.1 页面状态

| 状态 | 条件 | 表现 |
|---|---|---|
| loading | 请求中 | 骨架 / 空白，不闪空状态 |
| active | 有进行中清单且 pending > 0 | 正常清单 |
| completed | pending = 0 | 庆典 + 新建清单 |
| redirect | 无进行中清单 | 自动 `redirectTo` scene-empty |

### 6.2 布局

```
┌──────────────────────────────────────┐
│ ←            💼 上班                 │
│         🤖 AI准备了 4 项              │
│              ◯ 2/5                   │
│              已确认                   │
│                                      │
│   [气泡网格 或 卡片流：只放 pending]     │
│                                      │
│   ▸ 已完成 2 项                       │
│ [按时间⇅][◉气泡]    轻点完成·下方可撤回  │
│              + 添加                   │
└──────────────────────────────────────┘
```

- 顶部：返回、场景标题。**右上角不放任何点击热区**（微信原生胶囊占用，会被遮挡）
- 模式切换（◉ 气泡 / ▣ 卡片）放在底部左侧，与排序切换并排
- AI 标签：`aiCount > 0` 才显示
- 进度环（**仅气泡模式**）：`doneCount / totalCount`，中心「已确认」；卡片模式的进度用卡堆下方的小圆点表示
- 底部：左侧排序切换 + 模式切换、已完成折叠行、操作提示、添加按钮

### 6.3 模式规则

- 默认模式按 **pending 数量**决定：`≤ 5` 气泡，`> 5` 卡片
- 只在 `onLoad` 计算一次；本次会话内完成几项不会自动切模式
- 用户手动切换后记住，写入本地偏好（见 6.6）
- 手动态随时可以切，切换不改变数据

### 6.4 排序

| 模式 | 规则 |
|---|---|
| `due`（默认） | `remind_at` 升序；`null` 排最后；同一时间按 `created_at` 升序 |
| `created` | `created_at` 升序 |

- 只对 **pending** 排序；已完成折叠区固定按 `completed_at` 倒序（最近完成的在前）
- 排序切换入口在底部左侧，文字按钮「按时间 / 按添加」
- 切换只重排 pending，不改变任务状态；切换后气泡重新布局（允许重排）

### 6.5 已完成折叠区

- 收起：「已完成 N 项 ▾」
- 展开：每条一行 `emoji + content + 完成时间`
- **向下直接展开，页面滚动**：展开前把主体高度锁住（`bodyLockHeight`），列表在下方增长，上面的气泡/卡片不位移；收起时恢复固定视口并滚回顶部
- 列表不用白底卡片、不用分割线：透明背景 + 留白分条，只有按下时给一点底色反馈
- **点击一条 → 恢复为 pending**：写 `toggleTask(pending)`，气泡/卡片回到原位置，进度环回退
- 庆典状态下折叠区仍可展开；恢复任意一条会立即关闭庆典、回到 active

### 6.6 偏好存储

```js
const key = `jott:f4:pref:${sceneId}`;
wx.getStorageSync(key) // { mode: 'bubble'|'card', sortMode: 'due'|'created' }
```

- 无记录时：`mode` 按 6.3 计算，`sortMode = 'due'`
- 用户切换后写入
- 本地存储失败要静默降级，不影响页面

### 6.7 添加

- 仅 active 状态显示「+ 添加」
- 点击：`app.globalData.currentScene = { ..., listId, flow: 'add' }` → `navigateTo('/pages/text-input/index')`
- 从 text-input 回来时 `onShow` 重新拉取 `getByScene`，新任务自然出现

### 6.8 完成态与庆典

- 当 pending 从 > 0 变为 0：播放庆典（2.5s）
- 庆典内容：2–3 层涟漪圆环 + emoji 弹入 + 背景渐变；纯 WXSS `@keyframes`
- 庆典后停在完成态：
  - 标题下方显示「✅ 全部搞定」
  - **隐藏「+ 添加」**
  - 显示「新建清单」按钮
- 「新建清单」：`closeList(listId)` → `wx.redirectTo` 到 `scene-empty`（带同样的场景参数）
- 直接返回：`onUnload` 时若 pending = 0 → `closeList`

### 6.9 关闭清单时机

| 时机 | 动作 |
|---|---|
| 完成态下离开页面（back / 新建清单） | 关闭 |
| 页面 `onHide` 且 pending = 0 | 关闭（兜底） |
| 下次进入发现进行中清单 pending = 0 | 先关闭，再跳 scene-empty（兜底） |
| pending > 0 时离开 | **不关闭**，清单保持进行中 |

关闭是幂等的，重复调用无副作用。

---

## 7. 组件与交互

### 7.1 `<bubble-grid/>`（≤5 个 pending）

**布局**

- 110px（约 220rpx）圆形气泡，暖杏 `secondary-fixed` #FCDDBD 底 + `shadow-lg`，文字 #281805
- 气泡内：图标（`jott-icon` 或 emoji）+ 文案（字重 700），图标在上、文案在下
- 右上角时间药丸：主色 #7F561F 底 + 白字；今天 `HH:MM` / `全天` / `明天` / `周X` / `M/D`；无时间不显示；有时间时内容收成 2 行
- 画布 670rpx 宽（750 减去左右各 40rpx padding）× 900rpx 高；使用预设槽位实现有机散落：

| 槽位 | left / top（rpx） |
|---|---|
| 1 | 20 / 40 |
| 2 | 420 / 10 |
| 3 | 60 / 290 |
| 4 | 450 / 350 |
| 5 | 210 / 590 |
| 6 | 450 / 590 |

- 槽位坐标按「圆心距 ≥ 240rpx」手算（气泡直径 220 + 悬浮动画余量），**任意两项都不会重叠**
- 运行时用 `boundingClientRect` 量画布真实尺寸，按 `min(宽/670, 高/900, 1)` **等比缩放槽位与气泡**；小屏画布被 flex 压缩时整体缩小，不会出现下半部分出屏
- 分配顺序即上表顺序：前 5 个是默认气泡模式的主布局，第 6 个供手动切气泡模式时补充

- 实现时预置 **6 个槽位**（上表）；手动切到气泡模式时若 pending > 6，保持卡片模式并 toast「气泡模式最多 6 项」
- 浮动动画各带不同 delay（0 / 0.8s / 1.5s / 2.2s / 1.2s），幅度 ±5rpx
- **槽位在本次会话内固定**：任务完成时释放槽位，其余气泡不重排；恢复时回到原槽位
- 重新进入或切换排序时按当前顺序重新分配槽位（不承诺跨会话空间记忆）

**交互**

| 操作 | 行为 |
|---|---|
| 点按气泡 | 完成：`vibrateShort({type:'light'})` → 气泡缩小打勾 → 飞向底部计数（约 300ms）→ 移出网格、进入已完成折叠区、进度环 +1 |
| 点按已完成后展开的条目 | 恢复：气泡飞回原槽位，状态回 pending，进度环 −1 |
| 长按 | 打开详情（F6 起）；不改变完成状态 |
| 全部完成 | 触发庆典 |

禁止：完成需弹窗确认、双击。长按仅用于详情。

### 7.2 `<card-flow/>`（>5 个 pending）

**布局**

- 3 层卡片堆叠：顶层活跃卡片 + 两张底层（`translateY 3/6`、`scale 0.95/0.90`、透明度递减）
- 卡片宽度撑满内容区（670rpx），高度吃掉主体剩余空间，最高 837rpx（670 × 4:5）；小屏等比变矮，不再固定 620rpx 窄卡
- 卡片比例约 4:5；内容：大 emoji（低透明度背景）+ 任务文字
- AI 项右上角 🍃 图标 + 微橄榄绿边框
- 底部小圆点进度：已完成 / 总数

**手势**

| 手势 | 阈值 | 行为 |
|---|---|---|
| 右滑 | > 100px | 完成：飞出 + 震动 + 进度 +1 + `toggleTask(done)` |
| 左滑 | > 100px | 跳过：飞出，**不改状态**；本次会话不再出现 |
| 未达阈值 | — | 回弹（400ms `cubic-bezier(0.175, 0.885, 0.32, 1.275)`） |

- 拖拽时卡片跟手 + 旋转（`dx / 20` 度）+ 边缘光效（右绿 / 左灰）
- 跳过的任务保留 pending，下次进入按原排序位置出现

**牌堆结束**

| 剩余 pending | 表现 |
|---|---|
| 0 | 庆典 |
| > 0（全部是跳过的） | 结束面板：「还有 N 项没处理」+「再看一遍」（重置牌堆）+「先这样」（返回） |

- 首次进入卡片模式显示一次「右滑完成 · 左滑跳过」提示（本地存 `jott:f4:cardHint`）
- 「先这样」返回不清空跳过记录；下次进入重新从完整 pending 开始

### 7.3 完成撤销条（两种模式共用）

- 任意一项被完成后，页面底部浮出撤销条：`已确认「{content}」  撤销`
- 3 秒内点「撤销」：该任务恢复为 pending，进度环/进度点回退，庆典立即消失
- 3 秒后自动消失；期间再次完成一项则替换为最新一项
- 切换模式/排序、添加、重试牌堆、牌堆结束面板、离开页面时立即清除
- 撤销与「已完成折叠区」点按恢复等价，都写 `toggleTask(pending)`

### 7.3 提示文案

| 位置 | 文案 |
|---|---|
| 气泡底部 | `轻点完成 · 下方可撤回` |
| 卡片底部 | `右滑完成 · 左滑跳过` |
| 已完成折叠行 | `已完成 N 项` |
| 庆典 | `✅ 全部搞定` + `新建清单` |
| 牌堆结束 | `还有 N 项没处理` + `再看一遍` / `先这样` |

---

## 8. 同步与云函数

### 8.1 客户端同步策略

- 每次完成/恢复：**先改本地**（乐观更新），再进队列
- 队列：`Map<taskId, 'pending'|'done'>`，后写覆盖先写
- **debounce 800ms** 立即 flush，不等到离开页面
- `onHide` / `onUnload` 再 flush 一次兜底
- `syncing` 标志防重入；成功后从队列删除，失败保留并在下一次 flush 重试
- 进入页面时**以服务端为准**，本地队列清空
- 离开时如果仍有未同步项，toast「同步失败，稍后重试」一次，不阻塞返回

### 8.2 `taskCrud` action 清单

#### `getByScene { sceneId }`

```js
// 返回该场景进行中清单的任务（pending + done 都返回）
{
  success: true,
  listId: 'l_xxx',
  tasks: [...],       // 原始任务，排序由前端做
  pendingCount, doneCount, totalCount, aiCount
}
```

- 查询条件：`scene_id = sceneId`、`list_closed_at = null`、`_openid`
- 若发现多个 `list_id`（数据异常）：取 `created_at` 最新的一个，`console.warn`，其余忽略
- 无进行中清单：`listId: null, tasks: [], counts: 0`

#### `toggleTask { taskId, status }`

```js
// status ∈ {'pending','done'}
where { _id: taskId, _openid: openid, list_closed_at: null }
update {
  status,
  completed_at: status === 'done' ? new Date() : null
}
```

- 参数校验：`taskId` 必填；`status` 非法直接报错
- `stats.updated === 0` → `{ success:false, error:'任务不存在、已关闭或无权操作' }`
- 返回 `{ success:true, status, completedAt }`

#### `closeList { listId }`

```js
// 关闭前先校验，避免「最后一项的 toggleTask 还没落库就关闭」
const pending = await count({ list_id: listId, status: 'pending', list_closed_at: null, _openid });
if (pending > 0) return { success: false, error: '还有未完成项', pendingCount: pending };

where { list_id: listId, _openid: openid, list_closed_at: null }
update { list_closed_at: new Date() }
```

- 幂等：匹配 0 条也返回 `success:true, closedCount:0`
- **服务端拒绝关闭仍有 pending 的清单**；客户端必须先把最后一次 `toggleTask` 同步成功，再关闭

#### `batchAdd { tasks }`

- 每条任务接受：`content, icon_name, emoji, remind_at, scene_id, list_id, created_by`
- `list_id` 解析规则：
  - `scene_id = null` → `list_id = null`
  - `scene_id` 有值且带了 `list_id` → 直接用
  - `scene_id` 有值但没带 `list_id` → 查该场景进行中清单；没有则生成新 `list_id`（同一批次内同场景复用同一个）
- 写入时 `list_closed_at: null`
- 校验：`content` 为空跳过；`scene_id` 必须是 `goout|work|shop`，否则按 null 处理
- 每批任务写 `behavior_logs`，action `add`

#### `getSceneStatus { sceneIds }`

- 每个场景查两次 count：进行中总数、进行中 pending 数
- 返回 `{ sceneId, hasActiveList, pendingCount, totalCount }`

#### `getRecentTasks { limit }`

- 条件加 `list_closed_at: null`
- 其余不变

#### `deleteTask { taskId }`（预留，F6 实现）

- 硬删除：`where { _id, _openid }.remove()`
- F4 不暴露入口

#### `logBehavior { taskId, action }`（建议，可延后）

- 卡片跳过时记 `action: 'skip'`
- 失败不影响主流程

### 8.3 废弃 `completeTask`

- 从 `switch` 中移除 `completeTask`，删除函数（**F4 实施时执行，不提前动**）
- 它同时写 `status` 和 `deleted_at` 的语义与 F4 冲突，保留会留下两套完成逻辑
- 前端目前没有任何调用（已确认），删除安全
- `quickstartFunctions` 里的 `deleteRecord` 是模板示例、删的是 `sales` 集合，与本项无关，不动

---

## 9. 与 F2 的衔接

### 9.1 `ai-result` 必改点

```js
const currentScene = getApp().globalData.currentScene;

// 入库时
scene_id: currentScene?.sceneId ?? resolveSceneId(t.scene, presetScenes),
list_id:  currentScene?.listId ?? null,
created_by: t._manual ? 'user' : 'ai_suggest',
icon_name: t.icon_name || t.iconName || null,
emoji:     t.emoji || t.iconEmoji || null,
```

- **场景流程下 `currentScene.sceneId` 覆盖 AI 的场景判断**，避免 AI 把「上班清单」里的某项归到「购物」
- 手动添加的条目标记 `_manual: true`（`onConfirmAddItem` 里加）
- 提交成功后：`app.globalData.currentScene = null`

### 9.2 提交后的跳转

| `currentScene.flow` | 成功后 |
|---|---|
| `'create'` | `wx.redirectTo` → `/pages/scene-checklist/index?sceneId=...&sceneName=...&sceneIcon=...` |
| `'add'` | `wx.navigateBack({ delta: 2 })` → 清单页 |
| 无（记一下） | `wx.navigateBack({ delta: 2 })` → 首页 |

### 9.3 `ai-result` 读取数据源

优先读 `app.globalData.pendingParse`（scene-empty 链路），读到了就清空；否则监听原有 `eventChannel`（text-input 链路）。

### 9.4 `text-input`

- 不感知场景，只透传；`currentScene` 由上下游维护
- 原有的 5 分钟解析缓存保留

### 9.5 已完成的前置修复（2026-10-28）

- `miniprogram/utils/scene.js`：中文场景名 → 场景 id
- `ai-result` 入库不再写中文 `scene_id`
- `taskCrud.getByScene` 返回 pending + done，显式排序

---

## 10. 边界与异常

| 情况 | 处理 |
|---|---|
| scene-empty 解析失败 / 0 项 | toast，停留原页，`listId` 保留可重试 |
| batchAdd 失败 | toast，停留 ai-result，不清 `currentScene` |
| 进入清单页但无进行中清单 | `redirectTo` scene-empty |
| 进入清单页发现 pending = 0（关闭失败） | 先 `closeList`，成功再 `redirectTo` scene-empty；失败提示并停留，避免首页挂着 ✅ |
| 完成同步部分失败 | 保留队列，下次 flush 重试；离开时 toast 一次 |
| 小程序被杀，未关闭清单 | 下次进入走「pending = 0 → 关闭 + 跳空」兜底 |
| 重复关闭 | 幂等 |
| 庆典中恢复一项 | 关闭庆典，回到 active，清单继续 |
| 全部完成后点添加 | 不显示添加按钮；只能「新建清单」 |
| 清单超过 100 项 | 单轮清单正常不会到；`get()` 单次上限 100，超过需分页（F4 不做，记录为已知限制） |
| 排序切换 | 只重排 pending；已完成区始终按完成时间倒序 |
| 时区 | `remind_at` 存 Date；显示走本地时间；沿用 F2「不用 toISOString 做用户输入」的约定 |

### 10.3 历史数据清理

F4 上线前检查一次 `tasks`：

1. `scene_id` 为中文（`出门`/`上班`/`购物`）的旧数据 → 映射成 id，无法映射改 null
2. 有 `deleted_at` 的旧数据 → 视为无效，可批量删除
3. 有 `scene_id` 但没有 `list_id` 的旧数据 → 二选一：
   - 直接删除（推荐，符合「不怕破坏性删除」）
   - 或按场景补一个 `legacy_<sceneId>` 的 `list_id`，已完成清单补 `list_closed_at`

> 由于 F2 的 `completeTask` 从未被前端调用，预计第 2、3 类为空；清理前先 count 确认。

---

## 11. 验收清单

### 建清单

- [ ] 首页点空场景 → scene-empty 显示正确的 emoji、名称、「{名}前要记住什么？」
- [ ] 输入一段文字 → 解析成功 → 跳到 ai-result，卡片内容正确
- [ ] 确认添加 → 落到 scene-checklist，任务出现在清单里
- [ ] 任务入库后 `scene_id` 是场景 id、`list_id` 非空、`created_by` 正确
- [ ] 解析失败时有提示，且留在 scene-empty

### 清单页

- [ ] pending ≤ 5 默认气泡；> 5 默认卡片
- [ ] 点气泡：震动 + 动画 + 进入「已完成」折叠区 + 进度环增加
- [ ] 展开「已完成」→ 点条目 → 恢复为 pending，回到原槽位
- [ ] 切换到「按添加」→ pending 顺序变化；切回「按时间」→ 按提醒时间排序，无时间的在最后
- [ ] 卡片右滑完成、左滑跳过；跳过项不改状态、下次进入仍出现
- [ ] 卡片全部跳过后出现结束面板，「再看一遍」能重新开始
- [ ] 清单内「+ 添加」→ 输入 → 确认 → 回到同一清单，新项可见
- [ ] 返回首页时 pending > 0 → 首页显示「N项待确认」

### 完成与关闭

- [ ] 最后一项完成 → 庆典；无「+ 添加」
- [ ] 庆典后返回首页 → 该场景显示「空」
- [ ] 再次进入场景 → scene-empty
- [ ] 庆典中点「新建清单」→ 旧清单关闭，进入新的空状态
- [ ] 完成态恢复一项 → 庆典消失，清单回到 active
- [ ] 杀进程后重进（已完成清单未关闭）→ 自动关闭并进入空状态

### 回归

- [ ] 首页「记一下」→ 文字输入 → 解析 → 确认 → 首页数据刷新正常
- [ ] `getRecentTasks` 不返回已关闭清单里的任务
- [ ] 首页 ✅ / 空 / N项待确认 三种状态正确

---

## 12. 设计稿映射

| 页面 | 设计稿 |
|---|---|
| scene-empty | `UI/stitch_jott/_f4_empty/code.html` |
| scene-checklist 气泡 | `UI/stitch_jott/_f4_bubble/code.html` |
| scene-checklist 卡片 | `UI/stitch_jott/_f4_card/code.html` |

- 颜色/间距/圆角一律用 `miniprogram/app.wxss` 的 CSS 变量，不硬编码
- 设计稿是 Tailwind 类名，换算成 WXSS 时按 `1px = 2rpx`（以 750 设计宽为基准）

---

## 13. 文件改动清单

**新增**

```
miniprogram/pages/scene-empty/*          （替换现有占位）
miniprogram/pages/scene-checklist/*      （替换现有占位）
miniprogram/components/bubble-grid/*
miniprogram/components/card-flow/*
```

**修改**

```
miniprogram/app.js                       globalData.currentScene + 初始化
miniprogram/pages/home/index.js          状态映射 + 清空 currentScene
miniprogram/pages/home/index.wxml        无结构变化（状态文字逻辑不变）
miniprogram/pages/text-input/index.js    场景上下文透传（基本不变）
miniprogram/pages/ai-result/index.js     scene_id / list_id / created_by / 跳转
miniprogram/pages/scene-empty/index.json 注册组件（如需要）
miniprogram/pages/scene-checklist/index.json  usingComponents
cloudfunctions/taskCrud/index.js          getByScene/toggleTask/closeList/batchAdd/getSceneStatus/getRecentTasks
```

**已存在**

```
miniprogram/utils/scene.js               resolveSceneId（F2 P0 修复时新增）
```

---

## 14. 本版拍板的默认值（可改，但改前先更新本文）

| # | 默认值 |
|---|---|
| 1 | 删除 = 硬删除，不做 10 天回收站 |
| 2 | 已完成折叠区按「完成时间倒序」 |
| 3 | 模式默认按 pending 数计算，手动切换后本地记住 |
| 4 | 排序默认按时间，切换后本地记住 |
| 5 | 气泡槽位只在本次会话内固定，不跨会话持久化 |
| 6 | 卡片跳过的项本次会话不再出现，下次进入恢复原排序位置 |
| 7 | 牌堆结束时若有跳过项，显示「再看一遍 / 先这样」 |
| 8 | 完成庆典 2.5s 后停在完成态，不自动跳转 |
| 9 | AI 标签统计 `created_by = 'ai_suggest'`；F2 解析项标记为 ai_suggest，手动添加为 user |
| 10 | 「记一下」的任务若被 AI 归到场景，自动挂到该场景进行中的清单；没有则开新清单 |

---

## 15. 旧稿差异摘要

| 旧稿 | 本版 |
|---|---|
| done 气泡原地变暗 | done 收进底部折叠区 |
| 全部完成后停留在清单页 | 全部完成后离开即关闭，场景回空 |
| done 卡片在卡片流里继续展示 | 卡片流只处理 pending |
| 气泡点按 = 状态翻转（原地） | 点按 = 完成并飞入折叠区，可撤回 |
| 卡片排序 pending/done 混排 | 只排 pending，done 单独按完成时间倒序 |
| `deleted_at` 软删除 + 恢复窗口 | 硬删除，无回收站 |
| 离开时批量同步（5s debounce） | 800ms debounce + 离开兜底 |
| 气泡位置跨会话固定 | 本次会话固定，重进按排序重新分配 |
| `getByScene` 的 `.orderBy('status','asc')` | 显式状态权重 + created_at，不依赖字母序 |
