# F8 历史记录 — 实现蓝图

> 日期：2026-11-30 | 状态：P5 验收通过 | harness：standard
> 设计标准：同目录 `design.md`；需求简报：`brief.md`
> 架构选择：**两片交付**，后端窗口查询与页面展示分开验收

---

## 1. 实施总览

```text
切片 1  历史查询
  UTC+8 7 天窗口 · completed_at 查询 · counts · skip 分页 · check-f8 纯逻辑
        │
        ▼
切片 2  历史页与入口
  轻列表 · 自然月分组 · 滚动加载 · 空/错/更多状态 · “我的”入口 · 行真机走查
```

| 切片 | 依赖 | 可独立验收 |
|---|---|---|
| 1 | 无 | 云函数返回满 7 天记录；测试覆盖边界、分组、分页、计数 |
| 2 | 1 | 从“我的”进入；分组、长内容换行、滚动加载、空状态正确 |

每片：自测 → 3–5 条真机确认 → 一次提交。

---

## 2. 文件改动总表

### 新增

| 文件 | 作用 |
|---|---|
| `cloudfunctions/taskCrud/history.js` | UTC+8 7 天窗口、自然月边界、安全分页参数等纯函数 |
| `miniprogram/utils/history.js` | 记录归一化、自然月分组、日期/场景标签、去重合并 |
| `scripts/check-f8.js` | 后端窗口/分页和页面分组/状态的无头测试 |

### 修改

| 文件 | 改动 |
|---|---|
| `cloudfunctions/taskCrud/index.js` | 新增 `getHistory` action 和查询实现 |
| `miniprogram/pages/history/index.{js,wxml,wxss,json}` | 占位页 → 只读历史页 |
| `miniprogram/pages/settings/index.{js,wxml}` | 新增“历史记录”行和跳转处理 |
| `.claude/workflow/manifest.json` | `unit` 增加 `check-f8.js`；`designSource` → F8 |
| `docs/README.md` | 补 F8 文档索引 |
| `CLAUDE.md` | 在改动前必读表中补 F8 |

### 不新增

- 不新增页面路由；`pages/history/index` 已注册。
- 不新增通用列表组件；历史行与现有可交互 `task-row` 职责不同。
- 不新增数据库集合或字段。
- 不修改完成、撤销、删除和清单关闭逻辑。

---

## 3. 切片 1 — 历史查询

### 3.1 时间窗口

全部使用 UTC+8 自然日，服务端计算，不信任客户端传入的边界。

```js
historyWindow(now = new Date()) -> {
  cutoff,                  // 今天 UTC+8 零点往前 7 天的绝对时间
  currentMonthStart,       // 当前自然月开始
  previousMonthStart,      // 上一个自然月开始
}
```

示例：今天是 2026-11-30：

- `cutoff` 是 2026-11-23 00:00:00 UTC+8 的绝对时间。
- `completed_at <= cutoff` 才允许进入历史。
- 11 月 23 日完成的记录进入历史；11 月 24 日完成的不进入。

`historyWindow` 不依赖云 SDK，放入 `cloudfunctions/taskCrud/history.js`，便于本地测试。

### 3.2 API

```js
{
  action: 'getHistory',
  limit: 30,
  skip: 0
}
```

成功响应：

```js
{
  success: true,
  records: [
    {
      _id,
      content,
      scene_id,
      completed_at,
      list_id
    }
  ],
  hasMore: true,
  nextSkip: 30,
  counts: {
    currentMonth: 12,
    previousMonth: 8,
    earlier: 41
  }
}
```

- `limit` 默认 30，范围 1–50。
- `skip` 默认 0，必须为非负整数。
- `nextSkip = skip + records.length`。
- `hasMore = records.length === limit`。
- `counts` 只在首屏 `skip = 0` 时返回；后续页为 `null`。
- 计数查询失败时隐藏组头数量，不阻塞记录加载。

### 3.3 查询

```js
db.collection('tasks')
  .where({
    _openid: openid,
    status: 'done',
    completed_at: _.lte(cutoff)
  })
  .orderBy('completed_at', 'desc')
  .skip(safeSkip)
  .limit(safeLimit)
  .get()
```

约束：

- 不使用 `list_closed_at` 过滤，清单未关闭也允许任务按时间进入历史。
- 不返回 pending、无 `completed_at` 或已完成但未满 7 天的任务。
- 硬删除的任务自然不存在；撤销完成会因 `status` 变化自动退出结果。
- 返回前裁剪字段，不把 `_openid`、日志等无关数据发给客户端。

### 3.4 分组计数

首屏额外执行三个 `count()`：

| 分组 | 条件 |
|---|---|
| 本月归档 | `completed_at >= currentMonthStart && <= cutoff` |
| 上月归档 | `completed_at >= previousMonthStart && < currentMonthStart` |
| 更早 | `completed_at < previousMonthStart` |

三个查询都带 `_openid` 和 `status = done`。使用 `Promise.all`，任一失败则 `counts = null`。

### 3.5 分页策略

本期沿用仓库已有的 `skip + limit` 模式，不自造复杂游标：

- 历史记录全部超过 7 天，正常浏览时新增数据不会进入当前批次。
- 客户端按 `_id` 去重，避免撤销/重新完成导致的边界重复。
- 单次最多 50 条，防止响应体和渲染压力过大。

### 3.6 复合索引

部署前在 CloudBase 控制台确认 `tasks` 具备：

```text
_openid ASC, status ASC, completed_at DESC
```

如果没有索引，以控制台实际提示为准补齐；索引属于部署步骤，不写入仓库模拟配置。

### 3.7 测试

`scripts/check-f8.js` 首片覆盖：

- 当前日减 7 天边界包含/排除。
- 跨月、跨年窗口。
- 当前月、上月、更早的边界。
- `limit`/`skip` 非法值回退。
- 字段裁剪和分页 `nextSkip`/`hasMore`。

---

## 4. 切片 2 — 历史页与入口

### 4.1 `miniprogram/utils/history.js`

只放可测试纯函数：

```js
normalizeHistoryRecord(raw) -> HistoryView
groupHistory(records, countsByMonth, now) -> [
  { key, label, count, items }
]
mergeHistoryPage(existing, incoming) -> HistoryView[]
formatHistoryDate(completedAt) -> '11月23日'
```

`groupHistory` 规则：

- 固定顺序：`current`、`previous`、`earlier`。
- 本月和上月能精确判断；更早统一归入 `earlier`。
- 空组不渲染。
- 组内保持服务端 `completed_at DESC` 顺序。
- 组头数量优先用服务端 counts；没有 counts 时显示已加载条数。

场景标签：

- 复用 `app.globalData.presetScenes`。
- `scene_id` 为空或未知时显示「记一下」。

### 4.2 页面数据

```js
data: {
  statusBarHeight: 0,
  loading: true,
  loadError: false,
  groups: [],
  empty: false,

  hasMore: false,
  loadingMore: false,
  loadMoreError: false
}
```

页面私有状态：

```js
_records = [];
_counts = null;
_fetched = 0;
_loadToken = 0;
_unloaded = false;
```

### 4.3 加载流程

`onLoad`：

1. 读取状态栏高度。
2. 发起首屏 `getHistory(limit = 30, skip = 0)`。

首屏成功：

- 归一化记录。
- 保存 counts。
- 分组并派生 empty。
- `_fetched = result.nextSkip`。

首屏失败：

- `loadError = true`。
- 显示轻量「加载失败」和重试按钮。

滚动到底：

- `onReachBottom` 调用 `loadMore()`。
- 只有 `hasMore && !loadingMore && !loadMoreError` 时发起。
- 请求期间显示底部「加载中...」。

加载更多成功：

- 与服务端结果合并。
- `mergeHistoryPage` 按 `_id` 去重。
- 重新分组，不改变当前滚动位置。

加载更多失败：

- 保留已有记录。
- 底部显示「加载失败，点击重试」。

### 4.4 页面结构

```text
$.page
  navbar
    back-button
    title「历史记录」
  scroll/body
    loading skeleton
    error state
    empty state
    group-list
      group
        group-header
        history-row × N
    load-more
```

不引入新组件：

- 历史行数量有限且结构简单，直接写在页面 WXML。
- 页面整页滚动，使用 `onReachBottom`；不使用内层 `scroll-view`。

### 4.5 行渲染

```html
<view class="history-row">
  <text class="history-content {{item.completed ? 'is-done' : ''}}">
    {{item.content}}
  </text>
  <view class="history-meta">
    <text>{{item.dateLabel}}</text>
    <text class="history-tag">{{item.sceneLabel}}</text>
  </view>
</view>
```

样式要点：

- Grid：内容 `minmax(0, 1fr)`，元信息 `auto`。
- `history-content` 不使用 ellipsis，不固定行数。
- `history-meta` 不换行，不压缩字号。
- 行之间只用上下 padding/留白，不使用 1px 分割线或卡片阴影。
- 375px 和 390px 均无横向滚动。

### 4.6 页面状态

| 状态 | 实现 |
|---|---|
| 首屏加载 | 3–4 行轻骨架 |
| 首屏空 | 只显示「还没有完成记录」 |
| 首屏失败 | 「加载失败」+ 重试 |
| 加载更多 | 底部「加载中...」 |
| 更多失败 | 「加载失败，点击重试」 |
| 没有更多 | 隐藏加载区，不显示“到底了” |

### 4.7 “我的”页入口

`settings/index.wxml` 在“提醒设置”行后新增“历史记录”行：

```html
<view class="row" bindtap="onOpenHistory" hover-class="row-pressed">
  <view class="row-left">
    <jott-icon name="clock" size="36" color="#9B6E35" />
    <text class="row-label">历史记录</text>
  </view>
  <view class="row-right">
    <jott-icon name="chevron-right" size="28" color="#827568" />
  </view>
</view>
```

`onOpenHistory`：

```js
wx.navigateTo({ url: '/pages/history/index' });
```

不新增图标；现有 `clock` 图标直接复用。

### 4.8 页面测试

`scripts/check-f8.js` 第二片覆盖：

- 空结果。
- 本月/上月/更早分组和固定顺序。
- 跨年分组。
- 组内倒序。
- 两页合并去重。
- counts 缺失时回退已加载条数。
- 未知/空 `scene_id` → 「记一下」。
- 长内容不做 ellipsis（检查 WXSS 规则）。
- “我的”页入口调用正确路径。

真机走查：

| # | 场景 | 期望 |
|---|---|---|
| 1 | 无历史记录 | 只显示空状态 |
| 2 | 本月、上月、更早混合 | 三组顺序与数量正确 |
| 3 | 长任务 + 长日期 | 内容换行，无横向滚动，右侧信息可读 |
| 4 | 两页以上数据 | 滚动触发加载，无重复记录 |
| 5 | 从“我的”进入并返回 | 路由与返回正常 |

---

## 5. 错误与边界

- 服务端始终计算 7 天窗口；客户端不能扩大范围。
- `completed_at` 非法或无值的记录不返回。
- `scene_id` 未知按「记一下」展示，不阻断页面。
- 首屏失败必须可重试；更多失败不能清空已加载记录。
- 页面卸载后丢弃迟到响应，避免重复 setData。
- 跨零点不主动刷新；重新进入页面时重新计算窗口。
- 历史页不监听任务完成事件，不在后台自动插入新记录。

---

## 6. 验证与验收

### 自动门禁

```text
typecheck: node --check 全量 JS
unit: check-f4 + check-f5 + check-f6 + check-f7 + check-f8 + check-time
```

`manifest.json` 在切片 2 收尾时更新；切片 1 先单独运行 `check-f8.js`。

### 提交边界

| 提交 | 内容 | 门禁 |
|---|---|---|
| 1 | 历史窗口、`getHistory`、纯逻辑、`check-f8` 后端部分 | typecheck + check-f8 |
| 2 | 历史页、入口、页面测试、文档与 manifest | 全量 unit + 真机 |

### 不包含

- 最近删除、恢复和定时清理。
- 搜索、筛选、排序、折叠和详情。
- 月度统计、AI 回顾、分享。
- 首页入口和底部导航。

---

## 7. 实施记录

### 切片 1

- `getHistory` 已部署到 `cloud1-d2gqzsnkc3928d617`。
- 真实首屏调用返回 `hasMore = true`、`nextSkip = 2` 和三个分组计数。
- 真实第二页调用返回 `nextSkip = 4`、`counts = null`，分页协议符合预期。
- `check-f8.js` 10 条纯逻辑测试通过。

### 切片 2

- 历史页、自然月分组、分页、空/错/加载更多状态和“我的”页入口已完成。
- `check-f8.js` 扩展到 19 条测试，覆盖页面分组、分页合并、入口和长内容规则。
- 微信开发者工具真实走查：首屏 30 条，第二页累计 35 条；分页正常。
- 模拟器无运行异常，430px 宽度下无横向溢出。
- P5 门禁通过：typecheck + F4/F5/F6/F7/F8/time 全量回归；lint 未配置。
