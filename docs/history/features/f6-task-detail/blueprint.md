# F6 待办详情气泡 — 实现蓝图（P3）

> 日期：2026-11-24 | 状态：已确认（P3） | harness：standard，P3
> 设计标准：同目录 `design.md`；需求简报：`brief.md`
> 架构：**共享浮层组件 + 两个页面各自持有状态**；按 3 片交付

---

## 1. 实施总览

```
切片 1  共享详情 + 全部入口 + 完成
  task-detail-sheet（展示态）· bubble-grid/card-flow/task-row 长按/点击 · F4/F5 接入 · 长按提示
        │
        ▼
切片 2  编辑内容 + 时间
  updateTask · 编辑态 · 保存 / 重排 / 清空时间
        │
        ▼
切片 3  删除
  deleteTask · 原生确认 · 最后一项关闭清单
```

| 切片 | 依赖 | 可独立验收 |
|---|---|---|
| 1 | 无 | 四个入口打开详情；点泡泡完成/撤销；长按提示 |
| 2 | 1 | 编辑内容/时间；清空归随时；F5 切组、F4 重排 |
| 3 | 1、2 | 硬删除；最后一项分别关清单/回空 |

每片：自测 → 3–5 条真机走查 → 一次提交。

---

## 2. 文件改动总表

### 新增

| 文件 | 作用 |
|---|---|
| `miniprogram/components/task-detail-sheet/` | 共享详情/编辑浮层 |
| `scripts/check-f6.js` | F6 无头测试（按片扩展） |

### 修改

| 文件 | 改动 |
|---|---|
| `cloudfunctions/taskCrud/index.js` | `updateTask`、`deleteTask` |
| `miniprogram/components/task-row/*` | 轻点 → detail；长按 → detail；滑动后抑制 tap |
| `miniprogram/components/bubble-grid/*` | `bindlongpress` → `detail`；长按后抑制完成 |
| `miniprogram/components/card-flow/*` | `bindlongpress` → `detail`；拖动时取消长按 |
| `miniprogram/pages/all-tasks/*` | 挂浮层/提示；打开、完成、保存、删除 |
| `miniprogram/pages/scene-checklist/*` | 挂浮层/提示；打开、完成、保存、删除 |
| `miniprogram/utils/time.js` | `buildLocalDateTime` / 本地日期时间格式化 |
| `miniprogram/app.json` | 注册 `task-detail-sheet`（或在两个页面 json 注册） |
| `.claude/workflow/manifest.json` | `unit` 增加 `check-f6.js`；`designSource` → F6 |
| `docs/history/features/f4-scene-checklist/design.md` | 长按从「无动作」改为「详情」 |
| `docs/history/features/f5-all-tasks/design.md` | 增加长按详情入口 |
| `docs/history/design/Jott-interaction-data-model.md` | 手势表更新 |
| `docs/README.md` / `CLAUDE.md` | 补 F6 行/入口 |

---

## 3. 切片 1 — 共享详情 + 全部入口 + 完成

### 3.1 `task-detail-sheet` 组件

```js
properties: {
  visible: Boolean,
  task: Object,        // 已 enrich
  canEdit: Boolean,    // 切片 1 = false；切片 2 起 true
  canDelete: Boolean,  // 切片 1/2 = false；切片 3 起 true
  saving: Boolean,
}
events:
  close
  complete { taskId }
  save { taskId, content, remindAt }
  delete { taskId }
```

- 内部 `mode: 'view' | 'edit'`；切片 1 只实现 view
- `visible` 变 true 时从 `task` 初始化；关闭时清空草稿
- 展示态：遮罩 + 卡 + 动作区（按 canEdit/canDelete 显示）
- 卡与遮罩用 `catchtap` 分离：点遮罩 `close`；点卡 `complete`；动作区 `catchtap` 阻止冒泡
- 组件不调云函数、不改 `task`

### 3.2 入口

**`task-row`**
- WXML：`bindtap="onTap"`、`bindlongpress="onLongPress"`
- `onTap`：若 `_suppressTap` 为真则忽略；否则 `triggerEvent('detail', {taskId})`
- `onTouchStart`：`_suppressTap = false`
- `onTouchMove` 进入横向滑动：`_suppressTap = true`
- `onLongPress`：`_suppressTap = true`，`triggerEvent('detail')`
- `onTouchEnd` 后保留抑制 350ms，避免滑完立刻触发 tap

**`bubble-grid`**
- WXML 气泡：`bindlongpress="onLongPress"`
- `onLongPress`：记录 `_longPressed = id`，`triggerEvent('detail', {taskId})`
- `onTap`：若 `_longPressed === id`，清标记并返回；否则完成
- 400ms 后自动清 `_longPressed`

**`card-flow`**
- 顶卡：`bindlongpress="onLongPress"`
- `onTouchStart` 重置 `_moved`；`onTouchMove` 位移 >5px 时 `_moved = true`
- `onLongPress`：若 `_moved`/`_animating` 则返回；否则 `triggerEvent('detail',{taskId})`

### 3.3 页面接入

**F5 `all-tasks`**

```js
data: { detailVisible, detailTask, detailSaving, detailHintVisible, detailHintText }
```

- `onOpenDetail(e)`：从 `_rawPending` 找 task，`enrichTask` 后设置 `detailTask`，`detailVisible = true`，隐藏提示
- `onDetailComplete(e)`：关闭浮层 → `this.onComplete({ detail: { taskId } })`（复用撤销/关闭计时）
- `onDetailClose`：关闭
- 包装层：`<task-detail-sheet ... bind:close/complete/save/delete>`
- 提示：`onShow` 每次调用 `_showDetailHint()`，2.2s 后隐藏；列表模式文案「轻点查看 · 长按也可」，气泡模式「长按可查看/编辑」；`_detailHintTimer` 在 `onUnload` 清理

**F4 `scene-checklist`**

- 同样持有 detail 状态；从 `this.data.pending` 找 task
- `onDetailComplete` → 关闭 → `this.onComplete({ detail: { taskId } })`（复用庆典/撤销/关闭）
- 提示：每次 `onShow` 显示「长按可查看/编辑」，2.2s
- 浮层挂在 `.body` 外层，`z-index` 高于庆典/撤销条

### 3.4 完成语义

- 详情内点卡 = 调用所在页面的 `onComplete`
- F5：3 秒撤销 + 最后一项 `_armClose`
- F4：庆典、撤销条、最后一项 `_maybeClose`/`onBack` 等原逻辑不变
- 浮层只负责关闭自己，不直接关清单

### 3.5 测试

- `check-f6.js`：`task-row` 的 tap/longpress/滑动抑制；组件 view 打开/关闭；F5/F4 `onDetailComplete` 走 `onComplete`
- 真机：四个入口、长按不误完成、点遮罩/返回关闭、提示出现

---

## 4. 切片 2 — 编辑内容 + 时间

### 4.1 云函数 `updateTask`

```js
{ action:'updateTask', taskId, content, remindAt } // remindAt ISO 或 null
```

- 校验：`taskId`、`content.trim()` 1–500 字、`remindAt` 可解析或 null
- `where({_id, _openid, list_closed_at:null}).update({ content, remind_at })`
- `remind_at` 写 `new Date(remindAt)` 或 null
- `behavior_logs.action = 'edit'`
- `updated === 0` → 明确错误

### 4.2 组件编辑态

- 点「编辑」→ `mode = 'edit'`，初始化草稿：
  - `draftContent = task.content`
  - 有 `remind_at` → 本地日期/时间字符串；无 → 空
  - `hasTime` 标记
- date picker：只选日期时若没有时间，补 `00:00`（「全天」）
- time picker：只选时间时，日期补今天
- 「清除时间」→ `hasTime = false`，日期/时间清空
- 保存：内容非空才可点；`triggerEvent('save', { taskId, content, remindAt })`
- 取消：回 view
- 点遮罩退出编辑（丢弃草稿）
- `saving` 时禁用保存按钮

### 4.3 `buildLocalDateTime`

`utils/time.js` 新增：

```js
buildLocalDateTime(dateStr, timeStr) -> ISO string | null
// dateStr 'YYYY-MM-DD'，timeStr 'HH:MM'；缺日期返回 null；缺时间按 00:00
```

- 组件用它产出 `remindAt`
- `check-f6` 覆盖：日期+时间、只有日期、两者都空

### 4.4 页面保存

**F5**
- `updateTask` → 成功后更新 `_rawPending` 中该 task 的 `content/remind_at` → `_recompute({ focusGroup: classifyRemind(remindAt) })` → 关闭浮层
- 失败：toast，保留浮层

**F4**
- 更新 `this.data.pending` 中该 task（`enrich` 重算 `timeLabel`）→ `sortPending` 重排 → setData
- 卡片模式 `cardVersion++`；气泡模式保持槽位映射
- 失败：toast，保留浮层

### 4.5 测试/真机

- 内容/时间保存；清空时间归「随时」；F5 气泡模式切新组；F4 卡片不串位；保存失败保留浮层

---

## 5. 切片 3 — 删除

### 5.1 云函数 `deleteTask`

```js
{ action:'deleteTask', taskId }
```

- `where({_id, _openid, list_closed_at:null}).remove()`
- `stats.removed === 0` → 拒绝（已关闭/无权）
- `behavior_logs.action = 'delete'`
- 返回 `{ success, removed }`

### 5.2 页面删除

**F5**
- 点删除 → `wx.showModal({title:'删除这条待办？', content:'删除后不可恢复'})`
- 确认：`countPendingByList(_rawPending)` 先记 `remaining`
- `deleteTask` 成功 → 从 `_rawPending` 移除 → `_recompute()` → 关闭浮层
- 若 `remaining === 1 && listId` → 立即 `_finalizeClose(listId)`（无撤销；服务端 pending 校验兜底）
- 失败：toast，保留浮层

**F4**
- 确认后 `deleteTask` 成功 → 从 `pending` 移除
- `pendingCount === 0`：`await _closeNow()` → 成功 `redirectTo(scene-empty)`；失败 toast
- 否则：`sortPending`/setData；卡片模式 `cardVersion++`；气泡正常移除
- 失败：toast，保留浮层

### 5.3 测试/真机

- 原生确认；硬删除；F5 最后一项关清单；F4 最后一项回空；普通删除后列表/计数正确

---

## 6. 风险与对策

| 风险 | 对策 |
|---|---|
| 长按后 tap 又触发完成 | 组件内 `_longPressed`/`_suppressTap` 抑制，400ms 后清除 |
| 列表滑动误开详情 | 横向位移即抑制 tap；真机验证 |
| 卡片拖动与长按冲突 | `_moved` 时忽略长按；长按只对静止手势生效 |
| 点动作按钮误触完成 | 动作区 `catchtap` 阻止冒泡；编辑态卡不触发完成 |
| 编辑键盘顶起浮层 | textarea `adjust-position`；卡 `max-height:70vh` 内滚动 |
| F4/F5 逻辑分叉 | 共享组件 + 各自页面方法；`check-f6` 同时测两页 |
| 删除最后一项与关闭竞态 | 删除成功后再 `_finalizeClose`/`_closeNow`；服务端 pending 校验 |
| 每次提示打扰 | `DETAIL_HINT_MS`/`DETAIL_HINT_ENABLED` 常量，可一键关 |
| 长按与 F4/F5 旧约定冲突 | 同步修订 F4/F5 design 与手势表 |

---

## 7. P4 实施顺序

| # | 工作单元 | 完成判据 |
|---|---|---|
| 1 | `task-detail-sheet` 展示态 + 入口事件（row/bubble/card） | 四个入口打开同一浮层 |
| 2 | F5/F4 页面接入 + 完成 + 提示 | 点泡泡完成/撤销；长按提示 |
| 3 | `check-f6` 第一片 + 真机 | 长按不误完成，关闭正常 |
| 4 | `updateTask` + 编辑态 + 页面保存 | 内容/时间/清空/重排 |
| 5 | `check-f6` 第二片 + 真机 | F5 切组、F4 重排、卡片不串位 |
| 6 | `deleteTask` + 页面删除 + 最后一项 | F5 关清单、F4 回空 |
| 7 | `check-f6` 第三片 + 文档/门禁 | 三片全绿，F4/F5 回归 |

---

## 8. P3 验收（请确认）

- [ ] 共享组件接口与事件能直接照着写
- [ ] 四个入口的长按/轻点/滑动互斥规则合理
- [ ] F4/F5 的完成、编辑、删除职责清晰，不互相污染
- [ ] `updateTask` / `deleteTask` 契约与错误处理完整
- [ ] 三片顺序可独立验收
- [ ] F4/F5 旧「禁止长按」文档会同步修订

确认后 `state.sh advance f6-task-detail P3`，进入切片 1 实施。
