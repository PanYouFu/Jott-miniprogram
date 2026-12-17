# Jott F2：文字输入 + AI 解析 — 研发文档

> 功能点 ID：F2 | 对应 PRD：阶段一 F2 + F3 | 日期：2026-07-30 | 状态：架构确认，待开发

---

## 一、功能概述

F2 覆盖用户从"记一下"到"待办入库"的完整链路：

```
首页「记一下」
    ├── 点按 → text-input → AI 解析 → ai-result → 确认入库
    └── 长按 → 语音录制 → ai-result → 确认入库
```

两个页面：`text-input`（文字输入）和 `ai-result`（AI 解析结果）。

---

## 二、涉及文件

| 文件                               | 操作     | 说明                |
| -------------------------------- |:------:| ----------------- |
| `pages/text-input/index.js`      | 重写     | 文字输入页逻辑           |
| `pages/text-input/index.wxml`    | 重写     | 文字输入页模板           |
| `pages/text-input/index.wxss`    | 重写     | 文字输入页样式           |
| `pages/ai-result/index.js`       | 重写     | AI 解析结果页逻辑（6 种状态） |
| `pages/ai-result/index.wxml`     | 重写     | AI 解析结果页模板        |
| `pages/ai-result/index.wxss`     | 重写     | AI 解析结果页样式        |
| `cloudfunctions/parseUserInput/` | **新建** | AI 文本拆解云函数        |
| `cloudfunctions/taskCrud/`       | **新建** | 待办 CRUD 云函数       |

---

## 三、设计稿来源

| 页面             | 本地 Stitch         | 说明                         |
| -------------- |:-----------------:| -------------------------- |
| text-input 主页面 | `stitch_jott/_22` | 全屏无边框 textarea + 粘贴 + 解析按钮 |
| ai-result 主页面  | `ai_result/_1`    | 默认态，4 卡片 + 条数 + 滑动交互       |
| ai-result 滑动效果 | `ai_result/_2`    | 红底删除 / 绿底确认 + 虚线添加         |
| ai-result 更多菜单 | `ai_result/_3`    | 底部抽屉：全部选中/清空/设置            |
| ai-result 批量编辑 | `ai_result/_4`    | checkbox 模式 + 取消/完成        |
| ai-result 全局操作 | `ai_result/_5`    | 三点菜单展开详版                   |
| ai-result 长文本  | `ai_result/_6`    | 自适应高度 + 虚线添加               |

> 另有 Stitch 远程 `faca58e5`（文字输入）和 `3e9b3456`（AI 解析结果）作为补充参考。

---

## 四、页面一：text-input（文字输入）

### 4.1 组件树

```
pages/text-input/index
├── header
│   ├── × 关闭按钮（左）→ navigateBack
│   ├── "记一下" 标题（中）
│   └── 🎤 切换语音按钮（右）→ 唤起录音
├── main
│   └── textarea（flex-1，无边框，placeholder）
├── 辅助区
│   ├── 📋「粘贴」胶囊按钮
│   └── ✨ "AI会自动帮你拆解成清单项" 提示
└── footer（fixed bottom）
    └── 「✅ 解析」胶囊按钮（琥珀色，全宽）
```

### 4.2 交互逻辑

| 触发    | 行为                    |
| ----- | --------------------- |
| 页面加载  | textarea 自动聚焦         |
| 点 ×   | navigateBack 回首页      |
| 点 🎤  | 切到语音模式（微信录音 API）      |
| 点「粘贴」 | 从剪贴板读取并填入 textarea    |
| 点「解析」 | 调云函数 → 成功后跳 ai-result |

### 4.3 数据流

```
用户输入文字 → 点「解析」
    │
    ▼
  wx.cloud.callFunction('parseUserInput', {
    text: textarea内容,
    source: 'text'  // 区分文字/语音来源
  })
    │
    ├── 成功 → navigateTo /pages/ai-result/index?results=...
    └── 失败 → Toast "解析失败，请重试"（现由 ai-cost-behavior 收紧为 1.9 秒上游上限，保留原文）
```

### 4.4 关键样式（来自 _22/code.html）

| 属性       | 值                                                                           |
| -------- | --------------------------------------------------------------------------- |
| 背景       | `bg-surface` = `#fff8f3`                                                    |
| textarea | `bg-transparent border-none resize-none`，placeholder `text-outline-variant` |
| 粘贴按钮     | `bg-surface-container-low rounded-full`，内带 icon                             |
| 解析按钮     | `bg-primary text-on-primary rounded-full py-md`，琥珀色全宽胶囊                     |

---

## 五、页面二：ai-result（AI 解析结果）

### 5.1 6 种视图状态

```
┌────────────────────────────────────────────┐
│ 状态 1：默认展示 (_1)                       │
│ ┌ 波形 + 原文卡片 ───────────────────────┐ │
│ │ "识别结果 (N)" + 三点 ⋯ 更多按钮        │ │
│ │ ┌ 卡片 1 ─ 左滑红底删除 / 右滑绿底确认 ┐│ │
│ │ │ 卡片 2 ...                           ││ │
│ │ │ 卡片 N                               ││ │
│ │ └──────────────────────────────────────┘│ │
│ │ ┌ 虚线「+ 添加事项」占位按钮 ──────────┐│ │
│ │ "左右滑动卡片以移除或保留" 引导文字      │ │
│ └────────────────────────────────────────┘ │
│ ┌ ✏️ 修改 ──────────── ✅ 确认添加 ──────┐ │
└────────────────────────────────────────────┘

状态 2：左滑露出红底删除 (_2)
状态 3：右滑露出绿底确认 (_2)
状态 4：三点 → 底部抽屉菜单 (_3)
状态 5：修改 → 批量编辑（checkbox+取消/完成）(_4)
状态 6：长文本 → 卡片自适应撑高 (_6)
```

### 5.2 组件树（默认态）

```
pages/ai-result/index
├── header
│   ├── × 关闭（左）
│   ├── 标题（中）
│   └── spacer（右，对称留白）
├── main（scroll-view 可滚动）
│   ├── 波形动画区（仅 source=voice 显示）
│   │   └── 7 根波形条，交错延迟，琥珀色
│   ├── 转录原文卡片
│   │   └── bg-surface-container-lowest rounded-xl + 斜体
│   ├── 识别结果标题行
│   │   ├── "识别结果 (N)"  + 三点更多按钮
│   │   └── 三点 → 触发底部抽屉菜单
│   ├── 解析卡片列表（wx:for）
│   │   ├── 卡片容器（bg-surface-container-low rounded-xl）
│   │   │   ├── border-l-4 border-primary-container（琥珀左边条）
│   │   │   ├── Material Symbols 图标（由 AI 返回关键词映射）
│   │   │   ├── 任务文字（自适应高度）
│   │   │   └── 时间徽章 / "未设置时间"
│   │   └── 滑动层：touchmove 手势
│   │       ├── 左滑露出红色背景 + 垃圾桶图标
│   │       └── 右滑露出绿色背景 + 勾选图标
│   ├── 虚线「+ 添加事项」按钮
│   └── 滑动引导文字
├── 进度指示（N 个圆点，当前高亮）
└── footer（fixed bottom）
    ├── 「✏️ 修改」（轮廓胶囊）
    └── 「✅ 确认添加」（琥珀实心胶囊）
```

### 5.3 数据流

```
页面接收参数：results (JSON 数组，来自 parseUserInput 云函数)
                或 source=voice&rawText=...（语音来源）

onLoad:
  1. 解析 results 数组 → setData({ items, totalCount })
  2. 如果 source=voice → setData({ showWaveform: true })
  3. 构建图标映射（从 AI 返回的 icon_keywords 查 Material Symbols 名称）

用户操作：
  右滑 → 标记为 confirmed，该卡片变绿底后滑出
  左滑 → 标记为 rejected，该卡片变红底后滑出
  三点 → setData({ showSheet: true }) → 底部抽屉
  虚线添加 → setData({ showAddInput: true }) → 弹出输入框
  修改 → setData({ editMode: true }) → checkbox 批量编辑模式
  确认添加 → 收集 confirmed 项 → 调 taskCrud.batchAdd → navigateBack
```

### 5.4 图标映射逻辑

AI 返回结果中附带 `icon_keywords` 字段，前端维护映射表：

```javascript
const ICON_MAP = {
  '快递': 'package_2',
  '包裹': 'package_2',
  '牛奶': 'water_full',
  '面包': 'bakery_dining',
  '水电': 'water_drop',
  '电费': 'bolt',
  '打卡': 'check_circle',
  // ... 持续扩展
};

function getIcon(taskContent) {
  for (const [keyword, icon] of Object.entries(ICON_MAP)) {
    if (taskContent.includes(keyword)) return icon;
  }
  return 'task_alt'; // 默认图标
}
```

### 5.5 底部抽屉菜单 (_3)

| 选项   | 行为                |
| ---- | ----------------- |
| 全部选中 | 所有卡片标记为 confirmed |
| 清空结果 | 所有卡片标记为 rejected  |
| 识别设置 | 跳转设置页（AI 偏好）      |
| 取消   | 关闭抽屉              |

### 5.6 批量编辑模式 (_4)

| 状态     | 行为                |
| ------ | ----------------- |
| 进入     | 每张卡片左侧出现 checkbox |
| 点击卡片内容 | 调起键盘编辑文字          |
| 点击时间徽章 | 弹出时间选择器           |
| 底部「取消」 | 退出编辑模式，恢复原数据      |
| 底部「完成」 | 保存修改，退出编辑模式       |

### 5.7 长文本处理 (_6)

- 卡片不设固定高度（`min-height` 兜底）
- 文字最多 3 行，超出则末尾省略号
- 时间徽章始终 `position: absolute` 在卡片右上角

---

## 六、云函数设计

### 6.1 parseUserInput

```
入参：{ text: string, source: 'text' | 'voice' }
出参：{
  success: true,
  items: [{
    content: string,       // "取快递"
    time: string | null,    // "2026-07-31T15:00:00" ISO8601
    timeDisplay: string,    // "明天 15:00" 人类可读
    scene: string | null,   // "shop" | "work" | "goout" | null
    icon_keyword: string,  // "快递" → 前端查 ICON_MAP
  }],
  rawText: string           // 回传原文
}

实现：
  1. 调 DeepSeek API（base64 内置 System Prompt）
  2. 解析 JSON 返回
  3. 失败时返回空数组 + success: false
```

当前实现需按
[AI 解析约束与成本保护](../../0-prd/Jott-ai-parse-limits-and-cost-protection.md)
补齐以下服务端约束：

- 输入最多 1000 个 Unicode 字符，超限不调用 LLM。
- 输出最多 15 条，单条最多 120 个 Unicode 字符。
- 时间限制在当前前 30 天到未来 2 年。
- 场景和图标使用服务端白名单，非法值降级为空。
- JSON 结构错误整体失败；字段错误局部修正；裁剪时返回 warning。
- 个人版云函数超时 3 秒，内部安全预算 2.4 秒，DeepSeek 请求上限 1.9 秒，不自动重试（由 `ai-cost-behavior` 落地）。
- `max_tokens = 3000`。
- 业务入口统一经 `resolveUid()`，并执行用户和全站额度检查。
- 相同用户、空白规范化后的相同文本 5 分钟内复用服务端结果，不做语义缓存。
- 限制错误需区分分钟频控、每日额度、全站繁忙、输入超长和结果裁剪。

### 6.2 taskCrud.batchAdd

```
入参：{
  action: 'batchAdd',
  tasks: [{ content, remind_at, scene_id, created_by }]
}
出参：{ success: true, insertedIds: [...] }

实现：
  1. 逐条写入 tasks 集合
  2. 逐条写入 behavior_logs（action: 'add', source: 'manual'/'ai_suggest'）
```

---

## 七、路由与页面通信

```
首页 → text-input
  wx.navigateTo({ url: '/pages/text-input/index' })

text-input → ai-result
  const results = encodeURIComponent(JSON.stringify(items));
  wx.navigateTo({ url: `/pages/ai-result/index?results=${results}&source=text` });

首页（长按语音）→ ai-result
  wx.navigateTo({ url: `/pages/ai-result/index?source=voice&rawText=...` });

ai-result → 首页（确认后）
  wx.navigateBack({ delta: 2 });  // 跳过 text-input
```

---

## 八、TODO

- [ ] text-input 三个文件
- [ ] ai-result 三个文件（含 6 种状态 + 滑动手势）
- [ ] 云函数 `parseUserInput`（含 DeepSeek Prompt 设计）
- [ ] 云函数 `taskCrud`（batchAdd）
- [ ] tasks 集合 + behavior_logs 集合创建
- [ ] ICON_MAP 映射表（从 AI 关键词 → Material Symbols）
- [ ] 微信语音识别 API 接入（长按录音链路）x'x'z'z'x'z'x'c
