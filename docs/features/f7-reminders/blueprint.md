# F7 订阅摘要提醒 — 实现蓝图（P3）

> 日期：2026-11-26 | 状态：P5 验收完成 / done（2026-11-30） | 依赖：`brief.md`（P1）、`design.md`（P2）
> Figma：`qCh3fH7wiIz9CV3EXXAISL`，当前节点 `61:643` / `61:641` / `61:642`

---

## 0. 切片重排

原设计把「首页卡 + 我的页 + 弹窗 + 云函数」放在切片 1，预计超过 800 行、涉及 3 个视图。按 `CLAUDE.md` 的拆分信号，P3 拆成 3 片：

| 切片 | 内容 | 可独立验收 |
|---|---|---|
| **1A** | 「我的」页 + 提醒设置弹窗 + `remind` 设置/授权/测试发送 | 能从我的页开启、改三档、保存、收到测试消息 |
| **1B** | 首页首次提示卡 + 资料卡统计 | 首次进入出现卡片；开启/以后再说正确 |
| **2** | 定时器 + 窗口筛选 + AI 摘要 + 日志 | 到点收到摘要；关闭档位不发 |

共享层（`utils/reminder.js`、`remind/settings.js`）在 1A 一次做完，1B/2 复用。

---

## 1. 文件清单

### 新增

| 文件 | 切片 | 作用 |
|---|---|---|
| `cloudfunctions/remind/index.js` | 1A / 2 | 入口分发：settings、sendTest、Timer |
| `cloudfunctions/remind/settings.js` | 1A | 默认值、校验、读写 `reminder_settings` |
| `cloudfunctions/remind/logic.js` | 2 | 窗口筛选、排序、兜底、幂等键、date4 |
| `cloudfunctions/remind/prompt.js` | 2 | AI 摘要 prompt |
| `cloudfunctions/remind/config.json` | 1A / 2 | 1A 配 openapi；2 加 timer trigger |
| `cloudfunctions/remind/package.json` | 1A | `wx-server-sdk`；2 加 `node-fetch` |
| `miniprogram/components/reminder-sheet/index.{js,wxml,wxss,json}` | 1A | 提醒设置底部弹窗 |
| `miniprogram/utils/reminder.js` | 1A | 模板 ID、默认值、校验、摘要、可见性 |
| `scripts/check-f7.js` | 1A / 1B / 2 | 无头自测，按片扩展 |

### 修改

| 文件 | 切片 | 改动 |
|---|---|---|
| `miniprogram/pages/settings/index.{js,wxml,wxss,json}` | 1A | 占位页 → 「我的」页 |
| `miniprogram/components/jott-icon/icons-data.js` | 1A | 新增 `bell` 图标 |
| `cloudfunctions/taskCrud/index.js` | 1B | 新增 `getProfileStats` |
| `miniprogram/pages/home/index.{js,wxml,wxss}` | 1B | 首次提示卡 |
| `.claude/workflow/manifest.json` | 1A | `unit` 加 `check-f7.js` |
| `docs/README.md` | 收尾 | F7 文档索引 |

`miniprogram/app.json` 不改：`pages/settings/index` 已注册。

---

## 2. 共享工具 `miniprogram/utils/reminder.js`

```js
const TEMPLATE_ID = 'LPRr2vYacRme6jsQCSItnSSX2D5plRX5zWygsmVNlO8';
const DEFAULT_TIMES = [
  { key: 'morning', time: '08:30', enabled: true },
  { key: 'noon',    time: '13:30', enabled: true },
  { key: 'evening', time: '20:30', enabled: true },
];
const SLOT_LABELS = { morning: '早间', noon: '午间', evening: '晚间' };
const SLOT_HINTS = {
  morning: '出门·晨间待办',
  noon: '午休·下午规划',
  evening: '复盘·明日准备',
};
```

导出：

| 函数 | 说明 |
|---|---|
| `defaultSettings()` | `{ enabled:false, times: 深拷贝默认值, prompted_at:null }` |
| `normalizeSettings(raw)` | 补全缺失 key、非法值回默认；保持 morning/noon/evening 顺序 |
| `validateTimes(times)` | 三个 key 齐全、`HH:mm`、严格递增；返回 `{ok, error}` |
| `hasEnabledSlot(times)` | 至少一档 `enabled` |
| `isReminderCardVisible(settings)` | `!enabled && !prompted_at` |
| `formatTimesSummary(times)` | `08:30 / 13:30 / 20:30` |
| `formatProfileDays(totalCount, firstCreatedAt, now)` | `{ totalText, daysText }`；无任务「刚刚开始」 |
| `cacheSettings(settings)` / `readCachedSettings()` | 用 `wx.getStorageSync('reminderSettings')`，try/catch |
| `formatSummaryLength(text)` | 按 Unicode 码点截到 20；纯函数，供测试 |

`TEMPLATE_ID` 客户端也要用（`requestSubscribeMessage`），所以放 utils，不藏云端。

---

## 3. 「我的」页 `pages/settings`

### 3.1 数据

```js
data: {
  statusBarHeight: 0,
  navHeight: 44,
  navRightInset: 0,
  loading: true,
  settings: { enabled: false, times: [...], prompted_at: null },
  profile: { name: 'Jott 用户', totalCount: 0, daysText: '刚刚开始' },
  sheetVisible: false,
  saving: false,
}
```

### 3.2 生命周期

- `onLoad`：
  - `wx.getSystemInfoSync()` → `statusBarHeight`、`windowWidth`；
  - `wx.getMenuButtonBoundingClientRect()` → 计算 `navRightInset = windowWidth - menu.left + 8`，齿轮放在胶囊左侧；
  - 计算 `navHeight`（胶囊高度 + 上下间距）。
- `onShow`：并行 `loadSettings()` + `loadProfile()`。
- `loadSettings()`：
  - 先读缓存渲染，避免空白；
  - `wx.cloud.callFunction({ name:'remind', data:{ action:'getSettings' } })`；
  - `normalizeSettings(result)` → 更新 data + 缓存；
  - 失败保留缓存/默认值，toast「设置加载失败」。
- `loadProfile()`：
  - `taskCrud.getProfileStats`；
  - `formatProfileDays` → `已记录 N 件事 · 使用 M 天` / `刚刚开始`。

### 3.3 事件

| 方法 | 行为 |
|---|---|
| `onBack` | `navigateBack`；无栈 `reLaunch('/pages/home/index')` |
| `onGear` | toast「更多设置即将上线」 |
| `onOpenReminder` | `sheetVisible: true` |
| `onSheetClose` | `sheetVisible: false` |
| `onSheetSave(e)` | 见 3.4 |
| `onSheetTest` | `remind.sendTest`，toast 结果 |
| `onComingSoon` | toast「即将上线」 |
| `onLogout` | toast「小程序无需退出登录」 |

### 3.4 保存流程（页面负责云与授权）

`reminder-sheet` 只做本地草稿和校验，`triggerEvent('save', { enabled, times })`。

```
onSheetSave({detail}):
  if detail.enabled:
    requestSubscribeMessage({tmplIds:[TEMPLATE_ID]})
      accept:
        saveSettings({enabled:true, times, prompted:true}) → 成功则关弹窗、更新页面
      reject:
        if 原来已开启:
          saveSettings({enabled:true, times}) → toast「设置已保存，未补充提醒次数」
        else:
          saveSettings({enabled:false, times}) → toast「未开启提醒，可稍后再试」
  else:
    saveSettings({enabled:false, times}) → 关弹窗
  saving 状态贯穿；失败 toast「保存失败，请重试」并保留弹窗
```

- `requestSubscribeMessage` 必须直接在 `bindtap` 的同步调用链里触发；`onSheetSave` 里先调用它，再 await 云函数，不能先 await 云函数。
- 保存成功后 `cacheSettings`，并刷新 `formatTimesSummary`。
- 首次开启但用户拒绝：保持 `enabled:false`，不写 `prompted_at`（页面上仍可再开）。

### 3.5 WXML 结构

```
<view class="page" style="padding-top:{{statusBarHeight}}px">
  <view class="navbar" style="height:{{navHeight}}px; padding-right:{{navRightInset}}px">
    <view class="nav-left"><jott-icon chevron-left bindtap=onBack/></view>
    <text class="nav-title">我的</text>
    <view class="nav-gear" bindtap=onGear><jott-icon settings/></view>
  </view>

  <scroll-view scroll-y class="content">
    <view class="profile-card">头像 / Jott 用户 / 统计</view>

    <view class="group">
      <view class="row" bindtap=onOpenReminder>
        铃铛 提醒设置   {{timesSummary}}  >
      </view>
      <view class="row">AI 建议 [AI] <switch disabled/></view>
      <view class="row" bindtap=onComingSoon>场景管理 出门·上班·购物 ></view>
      <view class="row" bindtap=onComingSoon>常用模板 ></view>
    </view>

    <view class="group">
      <view class="row" bindtap=onComingSoon>反馈建议 ></view>
      <view class="row" bindtap=onComingSoon>关于随记 v1.0 ></view>
    </view>

    <view class="logout" bindtap=onLogout>退出登录</view>
  </scroll-view>

  <reminder-sheet visible="{{sheetVisible}}" settings="{{settings}}"
    saving="{{saving}}" bind:close=onSheetClose bind:save=onSheetSave
    bind:test=onSheetTest />
</view>
```

### 3.6 视觉落点

- 页面背景 `--color-bg`；分组卡白色 `--color-card`，圆角 32rpx；资料卡同上。
- 行高 120rpx；主文字 30rpx；辅助 24rpx；右侧值 26rpx muted。
- 图标 36rpx 暖棕；「AI」徽标用 `--color-ai-light` / `--color-ai`。
- 行间分隔：Figma 有 1px；实现用 `1rpx solid rgba(212,196,181,0.25)`，走查时可改留白。
- 退出登录 `--color-danger`，居中。

---

## 4. 弹窗组件 `components/reminder-sheet`

### 4.1 接口

Properties：

| 名称 | 类型 | 说明 |
|---|---|---|
| `visible` | Boolean | 显示 |
| `settings` | Object | `{enabled, times}` |
| `saving` | Boolean | 保存中 |

Events：

| 事件 | detail |
|---|---|
| `close` | `{}` |
| `save` | `{ enabled, times }` |
| `test` | `{}` |

`options.styleIsolation: 'apply-shared'`，与 `task-detail-sheet` 一致。

### 4.2 Data 与校验

```js
data: {
  leaving: false,
  draftEnabled: false,
  draftTimes: [],
  errorText: '',
}
```

- observer `visible, settings`：`visible` 时深拷贝 `settings.times`，重置 `errorText`；关闭时清空。
- `onToggleEnabled`：切换 `draftEnabled`。
- `onToggleSlot`：`data-key` 找档位；仅在 `draftEnabled` 时生效。
- `onTimeChange`：`data-key`；写 `time`。
- `onSave`：
  1. `validateTimes(draftTimes)`；失败 `errorText`；
  2. `draftEnabled && !hasEnabledSlot` → 「至少开启一档」；
  3. 通过则 `triggerEvent('save', {enabled: draftEnabled, times: draftTimes})`。
- `onBackdrop` / `onClose`：`saving` 时忽略；否则 `triggerEvent('close')`。

### 4.3 WXML 结构

```
<view wx:if="{{visible}}" class="sheet-root {{leaving?'leaving':''}}">
  <view class="sheet-backdrop" bindtap="onBackdrop"></view>
  <view class="sheet" catchtap="onStop">
    <view class="handle"></view>
    <view class="sheet-header">
      <text class="sheet-title">提醒设置</text>
      <text class="sheet-badge {{draftEnabled?'on':''}}">{{draftEnabled?'已开启':'未开启'}}</text>
      <view class="sheet-close" bindtap="onClose"><jott-icon name="x"/></view>
    </view>

    <scroll-view scroll-y class="sheet-body">
      <view class="global-card">
        <view>
          <text>开启待办提醒</text>
          <text>将在设定的时间通过微信服务通知提醒你</text>
        </view>
        <switch checked="{{draftEnabled}}" bindchange="onToggleEnabled" color="#9B6E35"/>
      </view>

      <view class="section-head">
        <text>日常提醒频次</text><text>每日循环</text>
      </view>

      <view class="slot-card">
        <view wx:for="{{draftTimes}}" wx:key="key" class="slot-row">
          <view class="slot-text">
            <text>{{labels[item.key]}}</text>
            <text>{{hints[item.key]}}</text>
          </view>
          <picker mode="time" value="{{item.time}}" data-key="{{item.key}}"
            bindchange="onTimeChange" disabled="{{!draftEnabled}}">
            <text class="time-pill">{{item.time}}</text>
          </picker>
          <switch checked="{{item.enabled}}" data-key="{{item.key}}"
            bindchange="onToggleSlot" color="#9B6E35" disabled="{{!draftEnabled}}"/>
        </view>
      </view>

      <text wx:if="{{errorText}}" class="error">{{errorText}}</text>
    </scroll-view>

    <view class="sheet-footer">
      <button class="save-btn" loading="{{saving}}" disabled="{{saving}}" bindtap="onSave">保存设置</button>
      <text wx:if="{{showTest}}" class="test-link" bindtap="onTest">发送测试提醒</text>
    </view>
  </view>
</view>
```

`labels`/`hints` 从 `utils/reminder.js` 的映射导出，组件 `data` 里初始化。

### 4.4 视觉落点

- 遮罩 `rgba(32,27,20,0.35)`；sheet 圆角 48rpx 顶部；最大高度 66vh（Figma 605/924）；底部 `padding-bottom: env(safe-area-inset-bottom)`。
- 拖动条 80rpx×8rpx，居中。
- 总开关卡 `--color-surface`，圆角 24rpx，内边距 32rpx。
- 三档行高 142rpx / 144rpx；时间药丸 `rgba(155,110,53,0.12)` 底、`--color-primary` 字，圆角 12rpx。
- 保存按钮深棕 `#6B4A1F`（Figma 色）或新增 `--color-primary-deep`；白字，圆角 16rpx，高 94rpx。
- `showTest`：切片 1A/1B 为 true；上线前改 false 或按 `envVersion !== 'release'` 显示。

---

## 5. 首页提示卡 `pages/home`

### 5.1 数据与流程

```js
data: {
  ...,
  reminderCardVisible: false,
}
```

- `onShow` 追加 `loadReminderCard()`。
- `loadReminderCard()`：
  1. `readCachedSettings()`；有缓存且 `isReminderCardVisible` → 先显示；
  2. `remind.getSettings` → `normalizeSettings` → `cacheSettings`；
  3. 更新 `reminderCardVisible`；失败时保留缓存判断，不弹错误。
- `onEnableReminder()`（必须在 tap 同步链里先调订阅）：
  ```
  wx.requestSubscribeMessage({ tmplIds:[TEMPLATE_ID], success(res){
    const accepted = res[TEMPLATE_ID] === 'accept';
    call saveSettings({enabled: accepted, prompted: true})
    hide card; toast accepted ? '已开启提醒' : '随时可在“我的”里开启'
  }, fail(){ hide card; save prompted })
  ```
- `onDismissReminder()`：`saveSettings({prompted:true})`，隐藏；失败也隐藏（本地缓存写 prompted）。

### 5.2 WXML / WXSS

- 插在 `bottom-section` 之后：

```html
<view wx:if="{{reminderCardVisible}}" class="reminder-card">
  <view class="reminder-card-top">
    <view class="reminder-icon"><jott-icon name="bell" size="40" color="#6B4A1F"/></view>
    <view class="reminder-copy">
      <view class="reminder-title">开启待办提醒 <text class="dot"></text></view>
      <view class="reminder-desc">准时通知出门、打卡等重要事项，不再遗漏。</text>
    </view>
  </view>
  <view class="reminder-actions">
    <text class="reminder-later" bindtap="onDismissReminder">以后再说</text>
    <view class="reminder-enable" bindtap="onEnableReminder">开启提醒</view>
  </view>
</view>
```

- 卡片：`width: 100%; max-width: 702rpx; background: var(--color-surface); border-radius: 32rpx; padding: 32rpx; margin-top: 24rpx;`
- 头部 flex；图标圆 80rpx `rgba(155,110,53,0.12)`；标题 32rpx/600；描述 24rpx muted。
- 按钮行右对齐；「开启提醒」深棕 `#6B4A1F` 胶囊，高 56rpx，白字 26rpx。
- 不固定悬浮、不遮底部胶囊。

---

## 6. 云函数 `remind`

### 6.1 `index.js` 分发

```js
exports.main = async (event) => {
  if (event.Type === 'Timer' || event.TriggerName === 'remindTick') {
    return runTimer(event);
  }
  switch (event.action) {
    case 'getSettings': return getSettings(event);
    case 'saveSettings': return saveSettings(event);
    case 'sendTest': return sendTest(event);
    default: return { success:false, error:'未知 action' };
  }
};
```

- 所有 action 从 `cloud.getWXContext().OPENID` 取用户。
- `sendTest` 和 Timer 都需要 `cloud.openapi.subscribeMessage.send` 权限。

### 6.2 `settings.js`

```js
const DEFAULTS = [...];

function defaultTimes() { ... }
function normalizeTimes(times) { ... }        // 补 key / 回默认 / 排序
function validatePayload(payload) { ... }     // enabled, times, HH:mm, 严格递增, 至少一档
async function loadSettings(db, openid) { ... }
async function saveSettings(db, openid, payload) { ... }
```

- `loadSettings`：
  - `db.collection('reminder_settings').doc(openid).get()`；
  - 不存在 → `{ exists:false, enabled:false, times:defaultTimes(), prompted_at:null }`；
  - 存在 → `normalizeTimes` 后返回。
- `saveSettings`：
  - `validatePayload` 失败返回 `{success:false,error}`；
  - 读旧记录，保留 `created_at`；
  - `doc(openid).set({ data: { _openid: openid, enabled, times, timezone:'Asia/Shanghai', prompted_at, created_at, updated_at } })`；
  - `prompted:true` → `prompted_at = new Date()`；否则保留旧值。
- `_id = openid`，一人一条。

### 6.3 `sendTest`

- `loadSettings`；`enabled !== true` → `{success:false,error:'请先开启提醒'}`。
- 查最近 pending 任务（limit 20），有任务用规则摘要；无任务用固定 `上午3件：钥匙、手机、耳机`。
- `date4` = 当前 UTC+8 + 5 分钟，格式化。
- 发送；写 `reminder_logs`，`slot:'test'`，`_id: test_${Date.now()}_${openid}`。
- 返回 `{success, error_code, error_msg}`；不静默，页面 toast。

### 6.4 Timer（切片 2）

- 每 5 分钟触发；UTC+8：
  ```js
  const now = new Date(Date.now() + 8 * 3600 * 1000); // 读 UTC 字段
  const dateStr = now.toISOString().slice(0, 10);
  const nowMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  ```
- 读 settings：`where({enabled:true}).limit(100).skip(offset)` 分页。
- 每用户：
  - `normalizeTimes` 后按 `morning/noon/evening`；`slot.enabled` 为 false → skip；
  - `slotMin = parseHHmm(slot.time)`；`nowMin` 在 `[slotMin, slotMin+5]`（跨午夜用 `(nowMin - slotMin + 1440) % 1440 <= 5`）；
  - `claim = add reminder_logs {_id: `${dateStr}_${key}_${openid}`, status:'pending'}`；冲突 → skip；
  - 查任务：`where({_openid, status:'pending', list_closed_at:null}).limit(100)`；
  - `pickWindowTasks(tasks, times, key, dateStr)`；
  - 空 → `update log status:'skipped'`；
  - `summary = await aiSummary(...) || ruleSummary(...)`；
  - `sendSubscribeMessage`；
  - `update log status:'sent'`；失败 `failed` + error。
- 并发：`mapLimit(settings, 5, handler)`，避免单 tick 超时。
- 函数超时：控制台设为 60s；U 超过 500–1,000 时再拆队列。

### 6.5 `logic.js`

| 函数 | 说明 |
|---|---|
| `parseHHmm(str)` | `08:30` → 510 |
| `buildSlotWall(dateStr, hhmm)` | 返回代表 UTC+8 墙上时间的 `Date.UTC` 毫秒 |
| `pickWindowTasks(tasks, times, slotKey, dateStr)` | 见第 7 节 |
| `ruleSummary(tasks, slotKey)` | 兜底文案 |
| `truncateSummary(text, max=20)` | 按码点截断 + `…` |
| `logId(dateStr, slotKey, openid)` | 幂等键 |
| `formatDate4(dateStr, hhmm)` | `2026年11月26日 08:30` |
| `nextSlotWindow(...)` | 计算 start/end（内部用） |

### 6.6 `prompt.js` / AI

- `buildSummaryPrompt(tasks, slotKey)`。
- 复用 `DEEPSEEK_API_KEY` / `deepseek-v4-flash`；`node-fetch`；5s 超时。
- 输出清洗：去引号、换行、前后空格；`truncateSummary`。
- 失败返回 `null`，由 `ruleSummary` 兜底。

---

## 7. 窗口筛选伪代码

```js
function pickWindowTasks(tasks, times, slotKey, dateStr) {
  const idx = { morning:0, noon:1, evening:2 }[slotKey];
  const start = times[idx].time;
  const end = idx < 2 ? times[idx + 1].time : times[0].time;
  const startWall = buildSlotWall(dateStr, start);
  const endWall = idx < 2
    ? buildSlotWall(dateStr, end)
    : buildSlotWall(dateStr, end) + 24 * 3600 * 1000; // 次日

  const timed = [];
  const noTime = [];
  for (const t of tasks) {
    if (!t.remind_at) { noTime.push(t); continue; }
    const wall = new Date(t.remind_at).getTime() + 8 * 3600 * 1000;
    if (slotKey === 'morning') {
      if (wall < startWall) { timed.push(t); continue; } // 过期
    }
    if (wall >= startWall && wall < endWall) timed.push(t);
  }

  const picked = slotKey === 'morning'
    ? [...timed, ...noTime]
    : timed;

  picked.sort((a, b) => {
    const ta = a.remind_at ? new Date(a.remind_at).getTime() : Infinity;
    const tb = b.remind_at ? new Date(b.remind_at).getTime() : Infinity;
    if (ta !== tb) return ta - tb;
    return new Date(a.created_at) - new Date(b.created_at);
  });
  return picked;
}
```

- 早报：过期 + 窗口内有时间 + 无时间。
- 午/晚报：只窗口内有时间。
- 档位关闭：调用方直接 skip，不进入本函数。
- 改时间：窗口按 `times` 实时计算；日志 `_id` 用 key，不因改时间重发。

---

## 8. 数据契约

### 8.1 `remind.getSettings`

```json
{
  "success": true,
  "exists": true,
  "enabled": true,
  "times": [
    {"key":"morning","time":"08:30","enabled":true},
    {"key":"noon","time":"13:30","enabled":true},
    {"key":"evening","time":"20:30","enabled":true}
  ],
  "prompted_at": "2026-11-26T..."
}
```

### 8.2 `remind.saveSettings`

入参：

```json
{
  "action": "saveSettings",
  "enabled": true,
  "times": [ ... ],
  "prompted": true
}
```

返回：`{success:true}` / `{success:false,error}`。

### 8.3 `remind.sendTest`

入参：`{action:'sendTest'}`；返回 `{success, error_code?, error_msg?}`。

### 8.4 `taskCrud.getProfileStats`

```json
{ "success": true, "totalCount": 127, "firstCreatedAt": "2026-10-23T..." }
```

实现：

```js
case 'getProfileStats':
  return await getProfileStats(openid, db);
```

```js
async function getProfileStats(openid, db) {
  const total = await db.collection('tasks').where({ _openid: openid }).count();
  const first = await db.collection('tasks')
    .where({ _openid: openid })
    .orderBy('created_at', 'asc')
    .limit(1)
    .get();
  return {
    success: true,
    totalCount: total.total,
    firstCreatedAt: first.data.length ? first.data[0].created_at : null,
  };
}
```

### 8.5 集合权限

- `reminder_settings`、`reminder_logs`：**自定义安全规则 `{"read": false, "write": false}`**（或「所有用户不可读写」；没有就选「仅创建者可读写」）；客户端只走云函数，云函数走管理权限不受影响。
- `tasks` 保持现状。

---

## 9. 测试 `scripts/check-f7.js`

### 1A

- `utils/reminder.js`：默认值、normalize、validateTimes（递增/非法/缺 key）、hasEnabledSlot、formatTimesSummary、isReminderCardVisible。
- `cloudfunctions/remind/settings.js`：validatePayload、normalizeTimes（不依赖 `wx-server-sdk`）。
- `reminder-sheet`：实例化 methods，测试时间改值、开关、`onSave` 合法/非法时是否 triggerEvent。
- `settings` 页：`onSheetSave` 的接受/拒绝分支（stub `wx.requestSubscribeMessage` / `wx.cloud.callFunction`）。

### 1B

- `formatProfileDays`：0 任务 → 刚刚开始；1 天/34 天。
- 首页卡片可见性：缓存 + 云返回组合。
- `onEnableReminder`：accept/reject 分支调用 `saveSettings`。

### 2

- `pickWindowTasks`：早报收过期/无时间；午/晚报不收；窗口边界 `[start,end)`；晚报跨天。
- `truncateSummary`：20 码点、含 emoji/中文。
- `ruleSummary`：有时间/无时间/超长。
- `formatDate4`：`2026年11月26日 08:30`。
- `logId`：稳定、含 date/slot/openid。
- 关闭档位：handler 不调用发送（可抽 `shouldSend` 纯函数测试）。

`manifest.json`：

```json
"unit": "node scripts/check-f4.js && node scripts/check-f5.js && node scripts/check-f6.js && node scripts/check-f7.js && node scripts/check-time.js"
```

---

## 10. 部署与配置

1. 新建集合 `reminder_settings`、`reminder_logs`；权限用自定义安全规则 `{"read": false, "write": false}`（或「所有用户不可读写」；没有就选「仅创建者可读写」）。
2. 部署 `cloudfunctions/remind`（云端安装依赖）。
3. `config.json`：
   ```json
   {
     "permissions": { "openapi": ["subscribeMessage.send"] },
     "triggers": [
       { "name": "remindTick", "type": "timer", "config": "0 */5 * * * * *" }
     ]
   }
   ```
   切片 1A 可先只放 `permissions`；切片 2 再加 `triggers` 并**在控制台上传触发器**。
4. 控制台把 `remind` 超时调到 60s。
5. `MINIPROGRAM_STATE` 开发期 `'developer'`；上线前改 `'formal'`。
6. 模板 ID 常量在 `utils/reminder.js` 与 `remind/settings.js` 各一份；上线前核对。
7. 真机测试需要「开发版」小程序；测试消息的 `page` 指向 `pages/all-tasks/index`。

### 上线前必查

- [ ] `remind/index.js` 的 `MINIPROGRAM_STATE` 从 `'developer'` 改为 `'formal'`
- [ ] 云开发控制台确认 `remind` 的定时触发器已上传/启用（`0 */5 * * * * *`）
- [ ] 模板 ID、`thing2` / `date4` 字段、`page` 再核对一次

---

## 11. 分片验收

### 1A

1. 首页齿轮 → 「我的」页；资料卡/分组行按 Figma 呈现。
2. 只有「提醒设置」可操作；其他行 toast。
3. 打开弹窗：总开关、三档开关、时间 picker、保存按钮。
4. 关闭总开关 → 三档不可编辑；保存后「我的」页摘要更新。
5. 时间不递增/三档全关 → 拦截并提示。
6. 首次打开开关 → 系统授权；接受后保存成功；拒绝后开关不生效。
7. 「发送测试提醒」收到消息，`thing2`/`date4` 正确。
8. 记录「总是保持」勾选后的配额行为。

### 1B

1. 首次进入首页出现提示卡；文案/布局按 Figma。
2. 「以后再说」后不再出现。
3. 「开启提醒」→ 授权接受后卡片消失；拒绝后也消失，并能从「我的」再开。
4. 已开启用户不出现卡片；已有缓存不闪卡。
5. 资料卡统计为真实任务数与使用天数。

### 2

1. 三档到点收到摘要；关闭的档位不发。
2. 早报含无时间/过期；午/晚报不重复。
3. 空档 `skipped`；同档当天只发一次。
4. AI 失败收到规则兜底；≤20 字。
5. 配额不足静默；点击消息进全部待办。
6. 改时间后窗口随新时间；当天已发档不重发。

---

## 12. 风险与回滚

| 风险 | 处理 |
|---|---|
| 一次性订阅配额不足 | 发送失败记 `failed`，静默；不反复弹授权 |
| `date4` 格式不被模板接受 | 切片 1A 测试发送时立即调整 |
| AI 超时 | 5s 超时 + 规则兜底 |
| 定时器未上传 | 部署清单明确「控制台上传触发器」 |
| 默认时间集中导致 tick 超时 | 并发 10；U > 500–1,000 再拆队列 |
| 「我的」页新增视觉与旧设计规范冲突 | 分隔线用极淡 1rpx；走查可改留白 |
| 测试入口误上线 | `showTest` 按 `envVersion !== 'release'` 或上线前移除 |

回滚：1A/1B 只新增页面/组件与云函数，不影响现有 F4/F5/F6；切片 2 的 timer 触发器可在控制台停用，云函数保留即可。
