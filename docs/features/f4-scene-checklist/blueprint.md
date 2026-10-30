# F4 场景清单 — 实现蓝图（P3）

> 日期：2026-10-29 | 状态：待评审
> 设计标准：同目录 `design.md`（本文只回答「改哪些文件、按什么顺序、每步怎么验」）

---

## 1. 实施总览

分四个阶段，按依赖顺序推进。每个阶段结束都能独立跑一次真机/模拟器冒烟，不需要等全部完成。

```
A 后端与全局
  taskCrud 新契约 · app.globalData · utils
        │
        ▼
B 建清单链路
  scene-empty → ai-result → scene-checklist 路由闭环
        │
        ▼
C 清单页与组件
  页面壳（加载/关闭/同步） → bubble-grid → card-flow → 头部/底部
        │
        ▼
D 收尾
  首页状态 · 删除 completeTask · 历史数据清理 · 全量回归
```

**依赖关系**

| 阶段 | 依赖 | 可独立验证的点 |
|---|---|---|
| A | 无 | 云函数 action 在控制台/开发者工具能返回正确结构 |
| B | A | 能建出带 `scene_id` + `list_id` 的任务并落到清单页 |
| C | A、B | 能完成、撤回、排序、关闭、回空 |
| D | C | 首页三态正确、记一下不回归 |

---

## 2. 文件改动总表

### 新增

| 文件 | 作用 |
|---|---|
| `miniprogram/pages/scene-empty/`（重写 js/wxml/wxss/json） | 空状态引导 + 输入 + AI 解析 |
| `miniprogram/pages/scene-checklist/`（重写 js/wxml/wxss/json） | 清单页壳 |
| `miniprogram/components/bubble-grid/`（js/wxml/wxss/json） | 气泡网格 |
| `miniprogram/components/card-flow/`（js/wxml/wxss/json） | 卡片流 |
| `miniprogram/utils/time.js` | `formatRemindTime` / `timestamp`（从 home 抽出复用） |

### 修改

| 文件 | 改动 |
|---|---|
| `cloudfunctions/taskCrud/index.js` | 新 action、查询口径、删除 `completeTask` |
| `miniprogram/app.js` | `globalData.currentScene` / `pendingParse` |
| `miniprogram/pages/ai-result/index.js` | 数据源、`scene_id/list_id/created_by/icon`、提交后跳转 |
| `miniprogram/pages/ai-result/index.wxml` | 无结构变化（如加入口提示可微调） |
| `miniprogram/pages/text-input/index.js` | 基本不动；确认不清 `currentScene` |
| `miniprogram/pages/home/index.js` | 状态映射、`onShow` 清 `currentScene`、引用 `utils/time` |
| `miniprogram/pages/scene-empty/index.json` | 注册 `jott-icon` |
| `miniprogram/pages/scene-checklist/index.json` | 注册 `jott-icon` + 两个组件 |

### 已存在

| 文件 | 说明 |
|---|---|
| `miniprogram/utils/scene.js` | `resolveSceneId`，F2 P0 修复时已加 |

---

## 3. Stage A — 后端与全局

### A1. `cloudfunctions/taskCrud/index.js`

#### Action 路由（最终形态）

```js
switch (action) {
  case 'batchAdd':       return await batchAdd(...);
  case 'getByScene':     return await getByScene(...);
  case 'toggleTask':     return await toggleTask(...);
  case 'closeList':      return await closeList(...);
  case 'getRecentTasks': return await getRecentTasks(...);
  case 'getSceneStatus': return await getSceneStatus(...);
  // 删除：completeTask（F4 实施时删掉）
  // 预留：deleteTask（F6 再加）
  default: ...
}
```

#### 内部工具函数

```js
const SCENES = ['goout', 'work', 'shop'];
const makeListId = () => `l_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

// 找某场景当前进行中的清单 id
async function findActiveListId(sceneId, openid, db) {
  const res = await db.collection('tasks')
    .where({ scene_id: sceneId, list_closed_at: null, list_id: _.neq(null), _openid: openid })
    .orderBy('created_at', 'desc')
    .limit(1)
    .get();
  return res.data[0] ? res.data[0].list_id : null;
}

// 返回顺序按 created_at 升序；pending/done 的展示排序由前端负责
```

#### `batchAdd`

逐条处理，新增/修改字段：

```js
const sceneListCache = new Map();   // sceneId → listId，同一批次复用

// for (const task of tasks) { ... }
const sceneId = SCENES.includes(task.scene_id) ? task.scene_id : null;

let listId = null;
if (sceneId) {
  listId = task.list_id
    || sceneListCache.get(sceneId)      // 同一批次同场景复用
    || await findActiveListId(sceneId, openid, db)
    || makeListId();
  sceneListCache.set(sceneId, listId);
}

data: {
  content: task.content,
  icon_name: task.icon_name || null,
  emoji: task.emoji || null,
  scene_id: sceneId,
  list_id: listId,
  status: 'pending',
  remind_at: task.remind_at ? new Date(task.remind_at) : null,
  created_by: task.created_by || 'user',
  created_at: new Date(),
  completed_at: null,
  list_closed_at: null,
  _openid: openid,
}
```

- **不再写 `deleted_at`**
- `behavior_logs` 照旧写 add；`source` 用 `created_by === 'ai_suggest' ? 'ai_suggest' : 'manual'`

#### `getByScene`

```js
const res = await db.collection('tasks')
  .where({
    scene_id: sceneId,
    list_closed_at: null,
    list_id: _.neq(null),      // 排除历史遗留的 list_id 缺失行
    _openid: openid,
  })
  .orderBy('created_at', 'asc')
  .get();
```

- 若出现多个 `list_id`：取 `created_at` 最新的那个，过滤其余并 `console.warn`
- 返回：

```js
{
  success: true,
  listId,
  tasks,                     // pending + done，原始顺序
  pendingCount, doneCount, totalCount, aiCount
}
```

- `aiCount` = `created_by === 'ai_suggest'` 的数量

#### `toggleTask`

```js
async function toggleTask(taskId, status, openid, db) {
  if (!taskId) return { success: false, error: '缺少必填参数: taskId' };
  if (status !== 'pending' && status !== 'done') {
    return { success: false, error: 'status 只能是 pending 或 done' };
  }

  const res = await db.collection('tasks')
    .where({ _id: taskId, _openid: openid, list_closed_at: null })
    .update({
      data: {
        status,
        completed_at: status === 'done' ? new Date() : null,
      },
    });

  if (res.stats.updated === 0) {
    return { success: false, error: '任务不存在、已关闭或无权操作' };
  }

  await db.collection('behavior_logs').add({
    data: {
      task_id: taskId,
      action: status === 'done' ? 'done' : 'restore',
      source: 'manual',
      context: { time: new Date().toISOString(), dayOfWeek: new Date().getDay() },
      created_at: new Date(),
      _openid: openid,
    },
  });

  return { success: true, status };
}
```

#### `closeList`

```js
async function closeList(listId, openid, db) {
  if (!listId) return { success: false, error: '缺少必填参数: listId' };

  // 先确认没有 pending：避免「最后一项的 toggleTask 还在路上就关闭」
  const pendingRes = await db.collection('tasks')
    .where({
      list_id: listId,
      status: 'pending',
      list_closed_at: null,
      _openid: openid,
    })
    .count();

  if (pendingRes.total > 0) {
    return { success: false, error: '还有未完成项', pendingCount: pendingRes.total };
  }

  const res = await db.collection('tasks')
    .where({ list_id: listId, list_closed_at: null, _openid: openid })
    .update({ data: { list_closed_at: new Date() } });

  return { success: true, closedCount: res.stats.updated };
}
```

#### `getSceneStatus`

对每个场景两次 count：

```js
const active = await ...where({
  scene_id: sceneId, list_closed_at: null, list_id: _.neq(null), _openid
}).count();

const pending = await ...where({
  scene_id: sceneId, list_closed_at: null, status: 'pending', list_id: _.neq(null), _openid
}).count();

return { sceneId, hasActiveList: active.total > 0, pendingCount: pending.total, totalCount: active.total };
```

#### `getRecentTasks`

条件增加 `list_closed_at: null`，移除 `deleted_at: null`。

#### 删除

- 删除 `completeTask` 函数和 switch 分支
- 文件头注释同步更新（不再提软删除）
- `behavior_logs.action` 新增 `restore`（恢复）；`skip` 为可选日志

### A2. `miniprogram/app.js`

`globalData` 增加：

```js
currentScene: null,     // { sceneId, name, icon, listId, flow }
pendingParse: null,     // scene-empty → ai-result 的解析结果
```

### A3. `miniprogram/utils/time.js`

从 `home/index.js` 抽出：

```js
function timestamp(value) { ... }          // Date/字符串 → 毫秒；非法返回 Infinity
function formatRemindTime(value) { ... }   // "今天 15:00" / "明天" / "8月3日"
module.exports = { timestamp, formatRemindTime };
```

- `home` 改为引用，删除原来的 `_formatRemindTime`
- `scene-checklist` 用它显示时间徽章和默认排序

### Stage A 验证

1. 微信开发者工具云开发控制台调用 `taskCrud`：
   - `getByScene({sceneId:'work'})` → `{listId:null, tasks:[], counts:0}`
   - `batchAdd({tasks:[{content:'测试', scene_id:'work', created_by:'ai_suggest'}]})` → 返回 id；再 `getByScene` → 有 `list_id`、`list_closed_at:null`
   - `toggleTask({taskId, status:'done'})` → 任务变 done、`completed_at` 有值
   - `toggleTask({taskId, status:'pending'})` → `completed_at:null`
   - `closeList({listId})` → `list_closed_at` 有值；再次调用 `closedCount:0`
2. 首页 `getSceneStatus` 返回 `hasActiveList/pendingCount/totalCount`，不再依赖 `hasHistory`

---

## 4. Stage B — 建清单链路

### B1. `scene-empty`

#### 页面状态

```js
data: {
  statusBarHeight: 0,
  sceneId: '', sceneName: '', sceneIcon: '',
  inputText: '',
  parsing: false,
}
```

非 `data` 的实例字段：`this._listId`（生成一次，重试复用）

#### onLoad

```js
const { sceneId, sceneName, sceneIcon } = options;
const listId = `l_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

app.globalData.currentScene = {
  sceneId, name: sceneName, icon: sceneIcon, listId, flow: 'create',
};
```

#### onSend

```
文本 trim 为空 → toast「先写点什么」
showLoading('AI 正在理解...')
callFunction('parseUserInput', { text, source: 'text' })
  失败 / items 为空 → hideLoading + toast，停留
  成功 →
    hideLoading
    app.globalData.pendingParse = { items, source: 'text', rawText: text }
    wx.redirectTo({ url: '/pages/ai-result/index' })
```

- 不要清 `currentScene`
- 不做 5 分钟缓存（一次性入口）

#### WXML 结构

```
<view class="page">
  <view style="height:{{statusBarHeight}}px"></view>
  <view class="navbar">
    <view bindtap="onBack"><jott-icon name="chevron-left" .../></view>
    <text>{{sceneIcon}} {{sceneName}}清单</text>
    <view class="navbar-placeholder"></view>
  </view>
  <view class="content">
    <view class="emoji-cloud">⏰ 📋 💧 ☕ + AI 角标</view>
    <text class="title">{{sceneName}}前要记住什么？</text>
    <text class="subtitle">说出来或粘贴文字，AI 帮你整理成清单</text>
    <view class="input-pill">
      <view bindtap="onVoice"><jott-icon name="mic" /></view>
      <textarea auto-height maxlength="500" ... />
      <view bindtap="onSend"><jott-icon name="plus" 旋转 45° 或直接用 send 图形</view>
    </view>
    <text class="template-link" bindtap="onTemplate">或从模板开始</text>
  </view>
  <view class="bottom-safe"></view>
</view>
```

- 发送图标可用 `plus` 旋转 45° 模拟 `send`，或直接文字 ➤；不新增图标数据
- `onVoice` / `onTemplate` → toast 即将上线
- `textarea` 的 `auto-height` + `maxlength`；键盘弹起时 emoji 云缩小/隐藏（`focus`/`blur` 控制 class）

#### `index.json`

```json
{ "usingComponents": { "jott-icon": "../../components/jott-icon/index" }, "navigationStyle": "custom" }
```

### B2. `ai-result`

#### 数据源改造

```js
onLoad() {
  const sysInfo = wx.getSystemInfoSync();
  const pending = app.globalData.pendingParse;

  if (pending) {
    app.globalData.pendingParse = null;
    this._applyData(pending, sysInfo.statusBarHeight);
  } else {
    this.getOpenerEventChannel().on('transferData', (data) => {
      this._applyData(data, sysInfo.statusBarHeight);
    });
  }

  this._currentScene = app.globalData.currentScene;   // 提交时用快照
}
```

`_applyData` 就是现有的 setData 逻辑，抽成方法。

#### 入库字段

```js
const scene = this._currentScene;
const presetScenes = getApp().globalData.presetScenes;

kept.map(t => ({
  content: t.content,
  icon_name: t.icon_name || t.iconName || null,
  emoji: t.emoji || t.iconEmoji || null,
  remind_at: t.time || null,
  scene_id: scene?.sceneId ?? resolveSceneId(t.scene, presetScenes),
  list_id: scene?.listId ?? null,
  created_by: t._manual ? 'user' : 'ai_suggest',
}))
```

#### 手动添加标记

`onConfirmAddItem` 生成的 item 增加 `_manual: true`。

#### 提交成功后的跳转

```js
const scene = this._currentScene;
app.globalData.currentScene = null;

if (scene && scene.flow === 'create') {
  const q = `sceneId=${scene.sceneId}&sceneName=${encodeURIComponent(scene.name)}&sceneIcon=${encodeURIComponent(scene.icon)}`;
  wx.redirectTo({ url: `/pages/scene-checklist/index?${q}` });
} else {
  // add 流程与「记一下」都是回退两层
  wx.navigateBack({ delta: 2 });
}
```

> 注意先拼好 URL 再清 `currentScene`。

### B3. `text-input`

- 不改逻辑
- 确认解析成功跳转时**不清** `currentScene`
- 场景内添加时，`currentScene` 已由清单页写好，`ai-result` 直接读

### Stage B 验证

1. 首页点空场景 → 输入 → 解析 → ai-result → 确认 → 落到 scene-checklist
2. 云数据库检查新任务：`scene_id` 正确、`list_id` 非空、`list_closed_at:null`、`completed_at:null`、`icon_name/emoji` 有值（AI 项）
3. 返回键：scene-checklist → 首页（不是回到 scene-empty/ai-result）
4. 首页「记一下」链路仍能正常入库（`scene_id` 可能按 AI 归类，`list_id` 由云函数补）

---

## 5. Stage C — 清单页与组件

### C1. `scene-checklist` 页面壳

#### data

```js
data: {
  statusBarHeight: 0,
  sceneId: '', sceneName: '', sceneIcon: '',
  listId: '',
  mode: 'bubble',          // bubble | card
  sortMode: 'due',         // due | created
  pending: [],             // 已 enrich + 已排序
  done: [],                // completed_at 倒序
  pendingCount: 0,
  doneCount: 0,
  totalCount: 0,
  aiCount: 0,
  doneExpanded: false,
  showCelebration: false,
  deckEnded: false,
  skippedCount: 0,
  loading: true,
  bubbleVersion: 0,
  cardVersion: 0,
}
```

#### 生命周期

| 钩子 | 动作 |
|---|---|
| `onLoad` | 读 options、状态栏、本地偏好；`_firstShow = true` |
| `onShow` | 首次 → `load()`；从添加流程回来（`_needsReload`）→ `load()` |
| `onHide` | `_flush()`；`_maybeClose()` |
| `onUnload` | `_flush()`；`_maybeClose()` |

#### `load()`

```
show 骨架
callFunction('taskCrud', { action:'getByScene', sceneId })
  ├── listId 为空 / tasks 为空 → redirectTo scene-empty，结束
  ├── pendingCount === 0
  │     → await closeList(listId)
  │     → 成功：redirectTo scene-empty
  │     → 失败：toast + 停留（显示「重试」），不要带着未关闭的清单跳走
  └── 正常
        → split pending / done
        → enrich（icon/time）
        → sortPending()
        → mode = 本地偏好 || (pendingCount <= 5 ? bubble : card)
        → setData；loading=false
        → 若 pendingCount === 0 再走关闭兜底
```

#### 统一跳空状态的 URL

```js
_sceneEmptyUrl() {
  const { sceneId, sceneName, sceneIcon } = this.data;
  return `/pages/scene-empty/index?sceneId=${sceneId}`
    + `&sceneName=${encodeURIComponent(sceneName)}`
    + `&sceneIcon=${encodeURIComponent(sceneIcon)}`;
}
```

所有「回空状态」的 `redirectTo` 都走这个方法，避免三处手拼参数。

#### 排序

```js
function sortPending(list, sortMode) {
  const withTs = list.map(t => ({ ...t, _ts: timestamp(t.remind_at) }));
  return withTs.sort((a, b) => {
    if (sortMode === 'created') return +new Date(a.created_at) - +new Date(b.created_at);
    if (a._ts !== b._ts) return a._ts - b._ts;        // null → Infinity 排最后
    return +new Date(a.created_at) - +new Date(b.created_at);
  });
}
```

- `done` 按 `completed_at` 倒序；缺失时用 `created_at` 倒序

#### 完成 / 恢复

```js
onComplete(e) {
  const { taskId } = e.detail;
  const idx = this.data.pending.findIndex(t => t._id === taskId);
  if (idx < 0) return;

  const pending = this.data.pending.slice();
  const [task] = pending.splice(idx, 1);
  const done = [{ ...task, completed_at: new Date().toISOString() }, ...this.data.done];

  const pendingCount = pending.length;
  this.setData({
    pending,
    done,
    pendingCount,
    doneCount: done.length,
    showCelebration: pendingCount === 0,
  });

  this._queueToggle(taskId, 'done');
  if (pendingCount === 0) wx.vibrateShort({ type: 'light' });
}

onRestore(e) {
  const { taskId } = e.detail || e.currentTarget.dataset;
  const idx = this.data.done.findIndex(t => t._id === taskId);
  if (idx < 0) return;

  const done = this.data.done.slice();
  const [task] = done.splice(idx, 1);
  delete task.completed_at;

  const pending = sortPending([...this.data.pending, task], this.data.sortMode);
  this.setData({
    pending,
    done,
    pendingCount: pending.length,
    doneCount: done.length,
    showCelebration: false,
    deckEnded: false,
    cardVersion: this.data.mode === 'card' ? this.data.cardVersion + 1 : this.data.cardVersion,
  });

  this._queueToggle(taskId, 'pending');
}
```

- 恢复后 `showCelebration = false`、`deckEnded = false`
- 气泡模式不增加 `bubbleVersion`，让组件按 `_slotMap` 回到原槽位
- 卡片模式增加 `cardVersion`，重置牌堆快照

#### 同步队列

```js
_queueToggle(taskId, status) {
  this._syncQueue.set(taskId, status);
  clearTimeout(this._syncTimer);
  this._syncTimer = setTimeout(() => this._flush(), 800);
}

async _flush() {
  if (this._syncing || this._syncQueue.size === 0) return;
  this._syncing = true;

  for (const [taskId, status] of [...this._syncQueue]) {
    try {
      const res = await wx.cloud.callFunction({
        name: 'taskCrud',
        data: { action: 'toggleTask', taskId, status },
      });
      // 只有队列里仍是同一个状态时才删除；期间被改过则保留
      if (res.result?.success && this._syncQueue.get(taskId) === status) {
        this._syncQueue.delete(taskId);
      }
    } catch (e) {
      console.warn('[Jott] toggleTask 同步失败，稍后重试', e);
    }
  }

  this._syncing = false;
  if (this._syncQueue.size) this._syncTimer = setTimeout(() => this._flush(), 1500);
}
```

#### 关闭

```js
async _maybeClose() {
  if (this._closed) return;
  if (this.data.pendingCount !== 0) return;
  if (!this.data.listId) return;

  // 先把最后一次 toggleTask 发出去，否则服务端仍看到 pending、会拒绝关闭
  await this._flush();
  if (this._syncQueue.size > 0) return;    // 还没同步成功，下次再关

  this._closed = true;
  try {
    const res = await wx.cloud.callFunction({
      name: 'taskCrud',
      data: { action: 'closeList', listId: this.data.listId },
    });
    if (!res.result || !res.result.success) {
      this._closed = false;                // 服务端仍有 pending（并发/失败）
      console.warn('[Jott] closeList 被拒绝', res.result);
    }
  } catch (e) {
    this._closed = false;                  // 下次再试
    console.warn('[Jott] closeList 失败', e);
  }
}
```

- `onUnload` 里不等待结果（页面已销毁），失败由下次进入的兜底处理
- 「新建清单」走：`await _maybeClose()` → `wx.redirectTo(scene-empty)`

#### 事件绑定

| 事件 | 来源 | 处理 |
|---|---|---|
| `complete` | bubble-grid / card-flow | `onComplete` |
| `skip` | card-flow | `skippedCount++`；可选记 `logBehavior` |
| `deckend` | card-flow | `pendingCount > 0 ? deckEnded = true : 无` |
| `restore` | 折叠区行点击 | `onRestore` |

#### 跳过 / 牌堆结束 / 重开

```js
onSkip() {
  this.setData({ skippedCount: this.data.skippedCount + 1 });
  // 可选：callFunction('taskCrud', { action:'logBehavior', taskId, action:'skip' })
}

onDeckEnd() {
  if (this.data.pendingCount > 0) this.setData({ deckEnded: true });
}

onRetryDeck() {
  this.setData({
    deckEnded: false,
    skippedCount: 0,
    cardVersion: this.data.cardVersion + 1,
  });
}
```

#### 模式 / 排序切换 + 偏好

```js
const PREF_KEY = (sceneId) => `jott:f4:pref:${sceneId}`;

_readPref() {
  try { return wx.getStorageSync(PREF_KEY(this.data.sceneId)) || {}; }
  catch (e) { return {}; }
}

_savePref() {
  try {
    wx.setStorageSync(PREF_KEY(this.data.sceneId), {
      mode: this.data.mode,
      sortMode: this.data.sortMode,
    });
  } catch (e) { /* 本地存储失败不影响使用 */ }
}

onToggleMode() {
  const next = this.data.mode === 'bubble' ? 'card' : 'bubble';
  if (next === 'bubble' && this.data.pending.length > 8) {
    wx.showToast({ title: '气泡模式最多 8 项', icon: 'none' });
    return;
  }
  this.setData({
    mode: next,
    bubbleVersion: this.data.bubbleVersion + 1,
    cardVersion: this.data.cardVersion + 1,
  });
  this._savePref();
}

onToggleSort() {
  const next = this.data.sortMode === 'due' ? 'created' : 'due';
  this.setData({
    sortMode: next,
    pending: sortPending(this.data.pending, next),
    bubbleVersion: this.data.bubbleVersion + 1,
    cardVersion: this.data.cardVersion + 1,
    deckEnded: false,
    skippedCount: 0,
  });
  this._savePref();
}
```

- 手动切气泡但 pending > 8 → toast，保持卡片

#### WXML 组件挂载

```xml
<bubble-grid wx:if="{{mode === 'bubble'}}"
             items="{{pending}}" version="{{bubbleVersion}}"
             bind:complete="onComplete" />

<card-flow wx:elif="{{mode === 'card'}}"
           items="{{pending}}" version="{{cardVersion}}"
           done-count="{{doneCount}}" total-count="{{totalCount}}"
           bind:complete="onComplete"
           bind:skip="onSkip"
           bind:deckend="onDeckEnd" />
```

#### `index.json`

```json
{
  "usingComponents": {
    "jott-icon": "../../components/jott-icon/index",
    "bubble-grid": "../../components/bubble-grid/index",
    "card-flow": "../../components/card-flow/index"
  },
  "navigationStyle": "custom"
}
```

### C2. `<bubble-grid/>`

#### 接口

```js
properties: {
  items:   { type: Array, value: [] },   // 已排序的 pending
  version: { type: Number, value: 0 },   // 变化时重新分配槽位
}

events:
  complete  { taskId }
```

#### 内部

- `_slotMap: { [taskId]: slotIndex }`：本次会话内**不删除**已分配映射，保证恢复回原槽位
- `_freeSlots`：从 8 个槽位里取未占用的
- `observers: { 'items, version'() { ... } }`
  - `version` 变了 → 清空 `_slotMap` 重新按顺序分配
  - 只 `items` 变（完成/恢复）→ 新 id 分配空槽，旧 id 保留原槽
- 点击：

```js
onTap(e) {
  const { id } = e.currentTarget.dataset;
  if (this._leaving) return;
  this._leaving = id;

  wx.vibrateShort({ type: 'light' });

  this.setData({ [`leavingId`]: id });     // 播放缩小/淡出
  setTimeout(() => {
    this._leaving = null;
    this.setData({ leavingId: '' });
    this.triggerEvent('complete', { taskId: id });
  }, 300);
}
```

#### WXML / WXSS 要点

```xml
<view class="bubble-canvas">
  <view wx:for="{{renderItems}}" wx:key="_id"
        class="bubble {{item._id === leavingId ? 'leaving' : ''}}"
        style="top:{{item.slot.top}}%; left:{{item.slot.left}}%;"
        data-id="{{item._id}}" bindtap="onTap">
    <text>{{item.content}}</text>
  </view>
</view>
```

> 不要在 WXML 里调用方法。组件在 observer 里构建本地 `renderItems`（`items.map(t => ({...t, slot: this._slotMap[t._id]}))`），**不要修改 properties 里的 `items`**；WXML 只遍历 `renderItems`。

- 槽位百分比数组 8 项（见 `design.md` §7.1），第 6–8 个补在中下部
- 气泡 220rpx 圆形；`position:absolute`；容器 `position:relative; height: 970rpx` 左右
- 浮动动画 `animation-delay` 用 `slotIndex * 0.7s`
- `leaving`：`transform: scale(0.85); opacity: 0` + 200ms 过渡

#### `index.json`

```json
{ "component": true }
```

### C3. `<card-flow/>`

#### 接口

```js
properties: {
  items:      { type: Array,  value: [] },   // 进入组件时的 pending 快照
  version:    { type: Number, value: 0 },    // 变化时重置牌堆
  doneCount:  { type: Number, value: 0 },    // 进度点用
  totalCount: { type: Number, value: 0 },    // 进度点用
}

events:
  complete  { taskId }
  skip      { taskId }
  deckend   {}
```

#### 内部牌堆

- **组件自己持有 `_deck` 快照**，不跟随父级 `items` 实时收缩，避免 index 错位
- `observers: { 'items, version' }`：`version` 变化时 `_deck = items.slice(); index = 0; skipped = new Set()`
- 完成/跳过：先播动画，再 `index++`，再 `triggerEvent`；父级不需要把缩短后的数组传回来
- `index >= _deck.length` → `deckend`（只触发一次）

#### 手势

```js
const THRESHOLD = 100;

onTouchStart(e) { this._sx = e.touches[0].clientX; this._dragging = true; }
onTouchMove(e)  { dx = ...; setData({ dx, rotate: dx / 20, dir: dx > 20 ? 'right' : dx < -20 ? 'left' : '' }); }
onTouchEnd(e)   { ... }
```

| 结果 | 动画 | 事件 |
|---|---|---|
| `dx > 100` | 500ms 飞出 + opacity 0 | `complete` |
| `dx < -100` | 500ms 飞出 + opacity 0 | `skip` |
| 其他 | 400ms 回弹 | 无 |

#### 渲染

- `_deck.slice(index, index + 3)` 渲染 3 层，第一层为活跃卡
- 卡片内容：`iconName` → `<jott-icon>`，否则 `iconEmoji` / 📋；文字 `content`
- AI 项（`created_by === 'ai_suggest'`）右上角 🍃 + 橄榄绿边框
- 进度点：用 properties 里的 `doneCount / totalCount` 渲染，组件不自己算

#### 牌堆结束

- `deckend` 后父级显示结束面板：
  - 「还有 N 项没处理」
  - 「再看一遍」→ `cardVersion++`
  - 「先这样」→ `navigateBack`
- `skip` 不改状态；下次进入重新从完整 pending 开始

#### `index.json`

```json
{ "component": true, "usingComponents": { "jott-icon": "../jott-icon/index" } }
```

### C4. 头部 / 底部

#### 头部结构

```
[← 返回]                       [◉/▣ 模式切换]
        💼 上班
        🤖 AI准备了 4 项          ← aiCount > 0 才显示
           ◯ 2/5
            已确认
```

- 标题、AI 标签、进度环居中
- 返回和模式切换在左右两端
- AI 标签用 `aiCount`，文案与设计稿一致

#### 进度环：用 canvas 2d，不用内联 SVG

微信 WXML **不支持内联 `<svg>`**（F2 的 jott-icon 已验证过）。进度环用 canvas 2d。
在 `onReady` 里调用 `_initRing()`（此时 canvas 已渲染）；每次 `doneCount/totalCount` 变化后调用 `_drawRing()`。

```xml
<canvas type="2d" id="progressRing" class="ring-canvas"></canvas>
```

```js
_initRing() {
  this.createSelectorQuery()
    .select('#progressRing')
    .fields({ node: true, size: true })
    .exec((res) => {
      const canvas = res[0].node;
      const ctx = canvas.getContext('2d');
      const dpr = wx.getSystemInfoSync().pixelRatio;   // 基础库 2.20.1 兼容
      canvas.width = res[0].width * dpr;
      canvas.height = res[0].height * dpr;
      ctx.scale(dpr, dpr);
      this._ring = { canvas, ctx, size: res[0].width };
      this._drawRing();
    });
}

_drawRing() {
  const { ctx, size } = this._ring;
  const r = size / 2 - 4;
  const c = size / 2;
  const ratio = this.data.totalCount ? this.data.doneCount / this.data.totalCount : 0;

  ctx.clearRect(0, 0, size, size);
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';

  ctx.beginPath();
  ctx.strokeStyle = '#ece1d6';
  ctx.arc(c, c, r, 0, Math.PI * 2);
  ctx.stroke();

  ctx.beginPath();
  ctx.strokeStyle = '#9B6E35';
  ctx.arc(c, c, r, -Math.PI / 2, -Math.PI / 2 + ratio * Math.PI * 2);
  ctx.stroke();
}
```

- `doneCount` / `totalCount` 变化后调用 `_drawRing()`
- canvas 尺寸 128rpx 左右；中心文字用普通 `<view>` 叠在 canvas 上

#### 模式切换

- 右上角两个文字/图形按钮：`◉`（气泡）/ `▣`（卡片）
- 不新增图标数据；用 CSS 画或用 Unicode 字符
- 当前模式高亮

#### 底部

```
[按时间 / 按添加]        [已完成 N 项 ▾]
        轻点完成 · 下方可撤回
                + 添加
```

- 已完成展开后，行可点恢复
- 庆典时隐藏「+ 添加」，显示「新建清单」
- 庆典动画时长 2.5s：2–3 层涟漪 + emoji 弹入，结束后停在完成态（不自动跳转）

### Stage C 验证

1. 首次加载：≤5 pending 是气泡，>5 是卡片
2. 点气泡：震动 → 气泡消失 → 折叠区 +1 → 进度环更新
3. 展开折叠区点一条：回到原槽位，进度环回退
4. 切「按添加」：顺序变化；切回「按时间」：提醒时间升序，无时间在最后
5. 卡片右滑完成、左滑跳过；跳过项下次进入仍在
6. 卡片全部跳过后出现结束面板；「再看一遍」能重开
7. 全部完成：庆典、无添加按钮
8. 返回后首页显示「空」；再进入是 scene-empty
9. 在完成态恢复一项：庆典消失，回到 active
10. 开发者工具 Console 无报错

---

## 6. Stage D — 首页与收尾

### D1. 首页

`loadSceneStatus()` 改成：

```js
const statusMap = {};
(result.scenes || []).forEach((s) => { statusMap[s.sceneId] = s; });

const scenes = this.data.scenes.map((scene) => {
  const s = statusMap[scene.id];
  if (!s || !s.hasActiveList) {
    return { ...scene, status: '空', statusType: 'empty' };
  }
  if (s.pendingCount > 0) {
    return { ...scene, status: `${s.pendingCount}项待确认`, statusType: 'pending' };
  }
  return { ...scene, status: '✅', statusType: 'done' };
});
```

- `onShow()` 增加 `getApp().globalData.currentScene = null`
- `onTapJot()` 增加清空
- 删除本地 `_formatRemindTime`，改用 `utils/time.js`
- `totalPending` 仍按 pending 汇总

### D2. 清理

- 删除 `completeTask` 函数与 switch 分支
- 删除 `deleted_at` 相关查询条件
- 文件头注释更新

### D3. 历史数据清理

上线前在云开发控制台先 count：

| 检查 | 查询 |
|---|---|
| 有软删除痕迹 | `deleted_at != null` |
| 中文场景 id | `scene_id in ['出门','上班','购物']` |
| 场景任务缺 list_id | `scene_id != null && list_id 不存在` |

- 若均为 0：跳过
- 若有：按 `design.md` §10.3 处理（推荐直接删除，符合「不怕破坏性删除」）
- 清理后复查：`getSceneStatus` 不再把历史行算成 active

### D4. 全量回归

按 `design.md` §11 验收清单逐条走查，重点：

- 建清单闭环
- 完成/撤回/排序/双模式
- 关闭 → 首页空 → 再进空
- 记一下链路不受影响
- 开发者工具无 console error

---

## 7. 组件契约汇总

| 组件 | properties | events | 内部状态 |
|---|---|---|---|
| `bubble-grid` | `items`, `version` | `complete {taskId}` | `_slotMap`、`leavingId` |
| `card-flow` | `items`, `version`, `doneCount`, `totalCount` | `complete {taskId}`, `skip {taskId}`, `deckend` | `_deck`、`index`、`skipped`、`dx/rotate/dir` |

**约定**

- `items` 只含 pending，已由页面排好序
- `version` 是「重置信号」：页面在加载、切换排序/模式、恢复（卡片）时自增
- 组件不直接调云函数，所有写操作交给页面
- 组件不修改 `items` 原数组；需要自身快照时自行 `slice`

**observer 必须区分两种变化**

```js
observers: {
  'items, version'(items, version) {
    if (version !== this._lastVersion) {
      this._lastVersion = version;
      // 重置：气泡清空槽位映射；卡片 _deck = items.slice(), index = 0
      return;
    }
    // 只有 items 变：气泡给新 id 补槽位；卡片忽略（自持快照）
  },
}
```

只监听 `items` 而不看 `version`，会在「完成一项导致数组缩短」时把卡片牌堆重置，出现卡在头一张的 bug。

---

## 8. 数据流图

### 8.1 建清单

```
home.onTapScene(empty)
  └─ navigateTo scene-empty?sceneId&sceneName&sceneIcon
        └─ onLoad: 生成 listId, globalData.currentScene = {..., flow:'create'}

用户输入 → onSend
  └─ parseUserInput
        └─ globalData.pendingParse = {items, rawText}
              └─ redirectTo ai-result
                    └─ onLoad 读 pendingParse
                          └─ 确认
                                ├─ batchAdd(scene_id, list_id, icon_name, emoji, created_by)
                                ├─ globalData.currentScene = null
                                └─ redirectTo scene-checklist
                                      └─ getByScene → 渲染
```

### 8.2 完成 / 撤回

```
bubble tap / card swipe
  └─ 组件动画
        └─ triggerEvent('complete', {taskId})
              └─ 页面乐观更新 pending ↔ done
                    ├─ 进度环重绘
                    ├─ queue toggleTask (debounce 800ms)
                    └─ pending=0 → 庆典
```

### 8.3 关闭

```
pending=0
  ├─ 离开页面 (onHide/onUnload) → closeList(listId)
  ├─ 新建清单 → closeList → redirectTo scene-empty
  └─ 下次进入发现 pending=0 → closeList → redirectTo scene-empty
```

---

## 9. 风险与对策

| 风险 | 对策 |
|---|---|
| WXML 不支持内联 SVG，进度环做不出来 | 用 canvas 2d 绘制（§C4） |
| `redirectTo` 的 eventChannel 不保证可用 | scene-empty 走 `globalData.pendingParse`，不依赖 eventChannel |
| `onUnload` 异步请求被中断 | 每次翻转 800ms debounce 立即同步，`onHide` 再兜底；`onUnload` 只做尽力而为 |
| 卡片流 index 与父级数组错位 | 组件自持 `_deck` 快照 + `version` 重置 |
| 气泡完成/恢复后位置跳动 | `_slotMap` 会话内不删除，恢复回原槽位 |
| 历史数据缺 `list_id` / `list_closed_at` 被当成 active | 查询加 `list_id: _.neq(null)`；上线前清理（§D3） |
| 单次 `get()` 上限 100 | 单轮清单正常不会到；超过需分页，F4 记录为已知限制 |
| 本地存储不可用 | `getStorageSync/setStorageSync` 全部 try/catch，降级为默认值 |
| `vibrateShort` 在部分设备/基础库不支持 | try/catch，失败静默 |
| 组件内 CSS 变量不继承 | 组件默认用 `var(--...)`；若隔离导致失效，给组件加 `options: { styleIsolation: 'apply-shared' }` |

---

## 10. P4 实施顺序（工作单元）

| # | 工作单元 | 产出 | 完成判据 |
|---|---|---|---|
| 1 | taskCrud 新契约 | A1 | 控制台 6 个 action 返回符合预期 |
| 2 | app.js + utils/time | A2、A3 | 首页仍能正常显示（改引用后无回归） |
| 3 | scene-empty | B1 | 能解析并跳到 ai-result |
| 4 | ai-result 改造 | B2 | 建清单落到 checklist，字段正确 |
| 5 | checklist 页面壳 | C1 | 能加载、能重定向、能关闭 |
| 6 | bubble-grid | C2 | 点按完成/恢复可用 |
| 7 | card-flow | C3 | 滑动完成/跳过/牌堆结束可用 |
| 8 | 头部/底部/庆典 | C4 | 进度环、模式切换、排序、庆典可用 |
| 9 | 首页 + 清理 | D1、D2 | 三态正确、completeTask 已删 |
| 10 | 数据清理 + 回归 | D3、D4 | 验收清单全绿 |

> 每个单元结束都要在微信开发者工具跑一次真实流程，不攒到最后。仓库没有自动化门禁，P4 的「gate」就是这份人工走查 + 无 console 报错。

---

## 11. P3 验收（请确认）

- [ ] 文件改动清单与实际工程结构一致
- [ ] taskCrud 的 action 契约、字段、校验符合 `design.md` §8
- [ ] 页面/组件接口和事件名可以直接照着写
- [ ] 实施顺序合理，每一步都能独立验证
- [ ] 风险项都有对应处理

确认后 `state.sh advance f4-scene-checklist P3`，进入 P4 实施。
