# Jott 首页 — 研发文档

> 功能点 ID：2 | 日期：2026-07-28 | 状态：已完成，已 Review

---

## 一、功能概述

首页是 Jott 的枢纽页面，所有用户路径从这里出发。

### 页面职责

| 入口            | 触发方式 | 目标页面                              | 参数                              |
| ------------- | ---- | --------------------------------- | ------------------------------- |
| "记一下"按钮       | 点按   | `text-input`                      | —                               |
| "记一下"按钮       | 长按   | （语音录制后） `ai-result`               | `source=voice, text=...`        |
| 场景块（出门/上班/购物） | 点按   | `scene-empty` 或 `scene-checklist` | `sceneId, sceneName, sceneIcon` |
| "全部"入口        | 点按   | `all-tasks`                       | —                               |
| 待办胶囊          | 点按   | `all-tasks`                       | —                               |
| 设置图标 ⚙️       | 点按   | `settings`                        | —                               |

---

## 二、涉及文件

| 文件                      | 说明                                           |
| ----------------------- | -------------------------------------------- |
| `pages/home/index.js`   | 页面逻辑：生命周期、Mock 数据加载、事件处理、reduced-motion 检测   |
| `pages/home/index.wxml` | 页面模板：导航栏 + 按钮(含 .breathing class) + 场景块 + 底部 |
| `pages/home/index.wxss` | 页面样式：Stitch 精确匹配 + 呼吸动画 + 5 层视觉              |
| `app.wxss`              | 全局样式：字体栈 `--font-sans` 覆盖 iOS/Android 系统字体   |

---

## 三、架构设计

### 3.1 组件树（当前全内联，未拆分组件）

```
pages/home/index
├── .navbar
│   ├── .greeting              ← "下午好"（左上）
│   └── .settings-icon         ← ⚙️（问候语右侧）
├── .main-content
│   ├── .jot-button-wrapper
│   │   ├── .jot-button.breathing  ← 圆形琥珀按钮 + 呼吸浮动
│   │   └── .jot-button-hint       ← "点按打字 · 长按说话"
│   ├── .scene-blocks
│   │   └── .scene-block ×3    ← wx:for 渲染，Stitch 精确样式
│   │       ├── .scene-block-left  (emoji + 名称)
│   │       └── .scene-block-right (状态文字)
│   └── .bottom-section
│       ├── .all-entry          ← "全部" + 待办数，胶囊背景
│       └── .recent-capsule     ← 待办胶囊（条件渲染）
```

### 3.2 数据流

```
app.globalData.presetScenes
        │
        ▼
  loadSceneStatus()  ← 当前 Mock，后续替换云函数
        │
        ├── pendingCount > 0  →  statusType: 'pending'
        ├── pendingCount = 0  →  statusType: 'done' (有历史) / 'empty' (无历史)
        │
        ▼
  setData({ scenes, totalPending })
        │
        ▼
  WXML wx:if 根据 statusType 渲染不同颜色文字


  loadRecentTasks()   ← 当前 Mock，后续替换云函数
        │
        ├── 最多取 3 条
        ├── 展示 2 条 + "+N项"
        │
        ▼
  setData({ recentTasks, recentMoreCount })
```

### 3.3 场景状态逻辑

| 数据库状态       | data.statusType | 显示文字    | 颜色  | 跳转目标              |
| ----------- |:---------------:| ------- | --- | ----------------- |
| 无任何 Task 记录 | `empty`         | "空"     | 灰色  | `scene-empty`     |
| 有未完成 Task   | `pending`       | "5项待确认" | 琥珀色 | `scene-checklist` |
| 全部已完成       | `done`          | "✅"     | 绿色  | `scene-checklist` |

---

## 四、交互规范

### 4.1 视觉层级

| 层级  | 元素      | 视觉权重  | 说明                                |
|:---:| ------- |:-----:| --------------------------------- |
| 1   | "记一下"按钮 | 最强    | 琥珀渐变 + 呼吸浮动 + 阴影投影，唯一焦点           |
| 2   | 场景块     | 次强    | 暖米色 + 微阴影 + 极淡描边 + scale(0.95) 按压 |
| 3   | 全部入口    | 弱     | 胶囊背景 (#f7ece1)，无阴影                |
| 4   | 待办胶囊    | 最弱    | 几乎融入背景                            |
| 5   | 导航栏     | 几乎不可见 | 仅角落两个小元素                          |

### 4.2 按压反馈

- "记一下"按钮：暂停呼吸动画 + `scale(0.95)` + 阴影减弱
- 场景块：`scale(0.95)`（Stitch active:scale-95 精确匹配）
- 全部入口 / 待办胶囊：`opacity` 变化

### 4.3 呼吸动画

- **触发**：页面加载后自动播放，通过 `.breathing` class 控制
- **效果**：3s 循环，上下浮动 ±6rpx + 阴影同步脉动
- **按压**：`hover-class` 时 `animation: none`，松手恢复
- **无障碍**：`breathingEnabled` 默认为 `true`，后续检测 `prefers-reduced-motion` 后禁用

```css
@keyframes float-btn {
  0%, 100% { transform: translateY(0); }
  50%      { transform: translateY(-6rpx); }
}
@keyframes shadow-pulse {
  0%, 100% { box-shadow: 0 8rpx 40rpx rgba(245,158,11,0.30); }
  50%      { box-shadow: 0 6rpx 28rpx rgba(245,158,11,0.22); }
}
```

### 4.4 动画参数

- 呼吸循环：3s ease-in-out
- 按压/释放：0.15s~0.2s ease
- 遵循设计规范：轻量、不拖沓

---

## 五、设计对照（Stitch 精确匹配）

### 5.1 场景块

| 属性  | 设计值                                                     | 来源                   |
| --- | ------------------------------------------------------- | -------------------- |
| 背景  | `#fdf2e7` (surface_container_low)                       | Stitch 22e49b2f HTML |
| 高度  | `112rpx` (h-[56px])                                     | 同上                   |
| 宽度  | `70%` (w-[70%])                                         | 同上                   |
| 圆角  | `24rpx` (rounded-xl)                                    | 同上                   |
| 描边  | `1rpx solid rgba(212,196,181,0.3)` (outline-variant/30) | 同上                   |
| 按压  | `scale(0.95)`                                           | 同上                   |

### 5.2 按钮

| 属性  | 设计值                               | 来源              |
| --- | --------------------------------- | --------------- |
| 渐变  | `#F59E0B → #FCD34D` (customColor) | Stitch 原始设计     |
| 文字  | "记一下"（无 emoji 图标）                 | Stitch 22e49b2f |
| 提示  | "点按打字 · 长按说话"                     | 同上              |

### 5.3 "全部"入口

| 属性  | 设计值                           | 来源              |
| --- | ----------------------------- | --------------- |
| 背景  | `#f7ece1` (surface_container) | Stitch 22e49b2f |
| 圆角  | `rounded-full`                | 同上              |

---

## 六、全局设计系统变更

### 6.1 按钮颜色修正

`app.wxss` 中 `--color-primary` 保持 `#9B6E35`（文字/强调用），但按钮使用独立色值 `#F59E0B→#FCD34D`。原因是 Stitch 自动计算的 primary 偏深，不适合 Hero 按钮。

### 6.2 字体栈

新增 `--font-sans` 变量，按优先级排列各平台最优系统字体：

```
-apple-system → PingFang SC(苹方) → HarmonyOS Sans(鸿蒙)
→ Noto Sans SC(思源) → Microsoft YaHei → Helvetica Neue → sans-serif
```

并启用 `-webkit-font-smoothing: antialiased`。

---

## 七、当前阶段技术决策

### 7.1 Mock 数据

`loadSceneStatus()` 和 `loadRecentTasks()` 使用硬编码 Mock，标记了 `TODO` 替换为云函数。

### 7.2 语音功能

`onLongPressJot()` 占位实现（Toast），等接入微信语音识别 API。

### 7.3 组件拆分

首页所有 UI 未拆分组件。候选：

- `.scene-block` — 可在 settings 场景管理页复用
- `.recent-capsule` — 暂不需要复用

### 7.4 Emoji 图标

场景图标（🚪💼🛒）目前用 emoji，不同 OS 渲染有差异。问题较轻，后续可选替换为 SVG/图片。

### 7.5 prefers-reduced-motion

微信小程序目前不支持此 API。`breathingEnabled` 默认为 `true`，等微信支持后替换为实际检测。

---

## 八、TODO

- [ ] `loadSceneStatus()` — 替换 Mock 为云函数 `getSceneStatus`
- [ ] `loadRecentTasks()` — 替换 Mock 为云函数 `getRecentTasks`
- [ ] `onLongPressJot()` — 接入微信语音识别 API
- [ ] `prefers-reduced-motion` — 微信支持后接入
- [ ] 场景图标 emoji → SVG（可选）
- [ ] 数据库 `Scene` / `Task` 集合创建

---

## 九、2026-12-02 首页极简改版

设计目标：让用户进入首页后先使用「记一下」，场景只作为次级快捷入口。

- 主按钮扩大到 `312rpx`，使用 `#f3bc7c` 实色和更明显的呼吸阴影，保持唯一强焦点。
- 场景由纵向大卡片改为横向低对比胶囊，不再展示“待确认/已完成”文字，只保留数量或状态点。
- 「全部」入口与场景胶囊同排，继续展示 `totalPending` 总数。
- 首页移除最近待办胶囊和对应请求，减少与主按钮竞争的信息。
- 导航栏保持原布局：问候语与设置图标在左侧同排。
- 场景快捷区标题为“场景查看”，三个场景占一行，“全部”单独放在下一行。
- 语音层改为四层高对比涟漪，扩散到 `2.35x`，同时增加柔和浮动粒子；继续不使用伪音量波形。
