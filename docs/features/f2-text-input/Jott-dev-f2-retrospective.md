# Jott F2 研发回顾：文字输入 + AI 解析

> 日期：2026-08-01 ~ 08-03 | 状态：完成

---

## 一、功能概述

F2 覆盖用户从"记一下"到"待办入库"的完整链路：

```
首页「记一下」点按 → text-input（打字/粘贴）→ AI 解析 → ai-result（审核确认）→ 入库
首页「记一下」长按 → 语音录制 → ai-result → 入库（预留，未接入微信语音 API）
```

---

## 二、新增/修改文件

### 小程序页面

| 文件                            | 操作  | 说明                                 |
| ----------------------------- |:---:| ---------------------------------- |
| `pages/text-input/index.js`   | 重写  | 文字输入逻辑：缓存、粘贴、AI 调用、eventChannel 跳转 |
| `pages/text-input/index.wxml` | 重写  | 匹配 Stitch 新版设计：语音输入+粘贴胶囊按钮         |
| `pages/text-input/index.wxss` | 重写  | 匹配 Stitch 样式                       |
| `pages/ai-result/index.js`    | 重写  | 6 种状态交互：解析展示、滑动、编辑、添加、底部菜单、确认入库    |
| `pages/ai-result/index.wxml`  | 重写  | 完整布局：波形、原文、卡片、添加栏、底部菜单、操作栏         |
| `pages/ai-result/index.wxss`  | 重写  | 匹配 Stitch `_1~_6` 设计稿              |
| `pages/home/index.js`         | 修改  | 动态问候语（上午好/下午好/晚上好）                 |
| `pages/home/index.wxml`       | 修改  | 设置图标移至左侧、改用 Lucide `settings` 图标   |
| `pages/home/index.wxss`       | 修改  | 新增 `.greeting-row` 样式              |

### 云函数

| 文件                                           | 操作  | 说明                                                                        |
| -------------------------------------------- |:---:| ------------------------------------------------------------------------- |
| `cloudfunctions/parseUserInput/index.js`     | 新建  | DeepSeek API 调用，文本拆解为结构化待办                                                |
| `cloudfunctions/parseUserInput/prompt.js`    | 新建  | System Prompt 独立维护，含 35 个可用图标 + Few-shot 示例                               |
| `cloudfunctions/parseUserInput/package.json` | 新建  | 依赖：`wx-server-sdk` + `node-fetch`                                         |
| `cloudfunctions/parseUserInput/config.json`  | 新建  | 超时 8s                                                                     |
| `cloudfunctions/taskCrud/index.js`           | 新建  | 5 个 action：batchAdd、getByScene、completeTask、getRecentTasks、getSceneStatus |
| `cloudfunctions/taskCrud/package.json`       | 新建  | 依赖：`wx-server-sdk`                                                        |
| `cloudfunctions/taskCrud/config.json`        | 新建  | 超时 8s                                                                     |

### 组件

| 文件                                   | 操作  | 说明                               |
| ------------------------------------ |:---:| -------------------------------- |
| `components/jott-icon/index.js`      | 重写  | 拆出图标数据到 `icons-data.js`，组件仅 35 行 |
| `components/jott-icon/icons-data.js` | 新建  | 35 个 Lucide SVG 模板，纯数据维护         |
| `components/jott-icon/index.wxml`    | 重写  | CSS background-image 方案（兼容微信小程序） |
| `components/jott-icon/index.wxss`    | 重写  | inline-flex 宿主                   |

### 已删除

| 文件               | 原因                         |
| ---------------- | -------------------------- |
| `utils/icons.js` | AI 直出 `icon_name`，不再需要本地映射 |

---

## 三、关键设计决策

### 3.1 AI 图标策略

**问题：** 最初的 `icon_keyword → icon_name` 本地映射表无法覆盖所有场景。

**方案：** AI 直接从可用列表选 `icon_name`，匹配不上返回 `null` → 前端用 `emoji` 兜底。

```
AI 返回 → icon_name（35选1或null） + emoji（兜底）
前端    → icon_name 有 → <jott-icon>
        → icon_name 无 → emoji 文字
```

- 可用图标从 6 个扩到 35 个（覆盖运动/旅行/饮食/健康/交通/金融/娱乐/居家/天气）
- Prompt 含 Few-shot 示例，教 AI 何时选 null（"带电脑"→null→💻）
- 手动添加的条目默认 `pencil` 图标

### 3.2 时间日期交互（多次重构）

**最终方案：图标=动作，文案=结果。📅 只管日期，🕐 只管时间，互不越界。**

| 状态     | 展示                    | 触发              |
| ------ | --------------------- |:---------------:|
| 无日期无时间 | 📅 + 🕐（灰色）           | 📅=日期 🕐=时间     |
| 仅日期    | "8月3日" + 🕐（琥珀）       | 🕐=时间           |
| 日期+时间  | "8月3日" · "15:30"（可分点） | 点日期=改日期 点时间=改时间 |

- 选日期时**不绑默认 09:00**，选时间时**未设日期默认今天**
- 卡片和添加栏使用**完全一致的逻辑**
- 时区修复：不用 `toISOString()`，用本地字符串 `"2026-08-01T15:00:00"`

### 3.3 滑动交互

**默认所有条目保留，左滑=移除。** 没有右滑确认——减少交互步骤。

- 左滑超 80px 阈值 → 标记 `rejected`，显示删除线 + "撤回"按钮
- 撤回 → `pending` 恢复
- `totalCount` 实时同步

### 3.4 云函数设计

- `parseUserInput`：用 `fetch` + `node-fetch`（CloudBase Node 不支持原生 fetch）
- `taskCrud`：统一 CRUD 入口，`action` 参数路由 5 种操作
- 所有写操作记录 `behavior_logs`（为阶段二 AI 习惯分析做准备）
- Prompt 独立文件 `prompt.js`，`ICONS` 数组一行加一图标

### 3.5 页面通信

`text-input` → `ai-result` 使用 `eventChannel` 传大数据（避免 URL 参数长度限制）：

```javascript
wx.navigateTo({
  url: '/pages/ai-result/index',
  success: (navRes) => {
    navRes.eventChannel.emit('transferData', { items, source, rawText });
  },
});
```

### 3.6 缓存策略

相同文本 5 分钟内不重复调 AI：

```javascript
const parseCache = new Map();
parseCache.set(text, { items, time: Date.now() });
```

---

## 四、遇到的问题与解决

| #   | 问题                   | 原因                                                | 解决                                    |
| --- | -------------------- | ------------------------------------------------- | ------------------------------------- |
| 1   | CloudBase 云函数 500    | `fetch` 不可用（Node 版本低）                             | 加 `node-fetch` 依赖                     |
| 2   | 真机页面跳转失败             | 微信开发者工具缓存                                         | 重启工具+清除缓存                             |
| 3   | jott-icon 组件不显示      | 多种原因叠加：SVG 标签不支持、`btoa` 不可用、CSS 变量在 data URI 中不解析 | 改用 CSS `background-image` + URL 编码    |
| 4   | 时区偏移                 | `toISOString()` 转 UTC                             | 用本地时间字符串                              |
| 5   | 添加栏失焦误触发             | blur 和 picker 事件时序冲突                              | 放弃 blur 检测，改回车+确认按钮                   |
| 6   | git checkout 误回退     | 命令路径范围过大                                          | 重写 text-input + ai-result 的 WXML 和 JS |
| 7   | add-item-confirm 不直观 | 琥珀色+过大                                            | 绿色 `#006d4a` + 缩小到 48rpx              |
| 8   | 编辑保存后列表消失            | `_editBackup` 未正确保存                               | 进入编辑时深拷贝备份                            |

---

## 五、Prompt 优化手段

| 方法       | 说明                             | F2 应用  |
| -------- | ------------------------------ |:------:|
| Role 设定  | "你是 Jott 的 AI 助手"              | ✅      |
| 可用工具限定   | "仅限以下 N 个图标"                   | ✅ 35 个 |
| Few-shot | 2 个完整示例                        | ✅      |
| 温度控制     | 0.1 稳定输出                       | ✅      |
| JSON 模式  | `response_format: json_object` | ✅      |
| 时间注入     | `new Date().toISOString()`     | ✅      |

---

## 六、代码可维护性改进

### 6.1 文件拆分（数据与逻辑分离）

| 改动                 | 前                | 后                                  |
| ------------------ |:----------------:|:----------------------------------:|
| jott-icon 组件       | 158 行 / 16KB 混合  | 35 行逻辑 + icons-data.js 纯数据         |
| parseUserInput 云函数 | 184 行混合          | 50 行逻辑 + prompt.js 纯 Prompt        |
| 图标扩充               | 改组件 JS + 改云函数 JS | `icons-data.js` + `prompt.js` 各加一行 |

### 6.2 代码审查优化（2026-08-03）

**ai-result/index.js** — 从 143 行压缩单行体 → 290 行结构化

| 优化项    | 具体                                                                        |
| ------ | ------------------------------------------------------------------------- |
| 抽取纯函数  | `formatTime`、`dateLabel`、`buildLocalTime`、`enrichItem` 四个工具函数，消除日期格式化重复逻辑 |
| 抽取常量   | `SWIPE_THRESHOLD=80`、`SWIPE_MAX_OFFSET=200`、`DEFAULT_ICON='pencil'` 消除魔数  |
| 抽取重置对象 | `ADD_RESET` 常量，8 字段一次解构赋值，避免手动逐个清零                                        |
| 私有方法   | `_reject(idx)`、`_snapBack(idx)` 替代内联 setData 链，职责单一                       |
| 函数注释   | 每个方法加 JSDoc，明确入参/返回值/副作用                                                  |

**text-input/index.js** — 消除重复

| 优化项    | 具体                                                                                |
| ------ | --------------------------------------------------------------------------------- |
| 抽取跳转方法 | `_navigateToResult(items, source, rawText)` 消除缓存命中/未命中两处完全一样的 8 行 eventChannel 代码 |

**prompt.js / jott-icon** — 审查通过，无需改动。

### 6.3 优化前后对比

| 指标       | ai-result（优化前）  | ai-result（优化后）         |
| -------- |:---------------:|:----------------------:|
| 行数       | 143             | 290                    |
| 每个函数平均行数 | ~5（多语句挤一行）      | ~8（单语句分行）              |
| 注释覆盖     | 4 个分区标签         | 17 个 JSDoc + 分区标签      |
| 重复逻辑     | 日期格式化散落 3 处     | 集中到 `dateLabel()`      |
| 魔数       | 80/200/10/20 裸写 | 常量 `SWIPE_THRESHOLD` 等 |

---

## 七、待办（Phase 2）

- [ ] 微信语音识别 API 接入
- [ ] `loadSceneStatus` / `loadRecentTasks` 替换 Mock 为云函数调用
- [ ] 数据库 `tasks` / `behavior_logs` 集合创建验证
- [ ] 云函数 `DEEPSEEK_API_KEY` 环境变量配置
- [ ] `ai-result` 编辑模式下日期选择器联动时间选择器
