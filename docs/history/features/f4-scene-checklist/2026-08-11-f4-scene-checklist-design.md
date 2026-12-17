# F4 场景清单 — 设计文档（旧稿）

> 日期：2026-08-11 | 状态：**已被 `design.md`（2026-10-28）取代，仅作历史参考**
> 现行标准：`docs/history/features/f4-scene-checklist/design.md`

---

## 一、范围

一次性交付，覆盖用户从首页点击场景块后的完整交互链路：

| 页面                | 说明                          |
| ----------------- | --------------------------- |
| `scene-empty`     | 空状态引导页，自带输入区 → AI 解析 → 创建清单 |
| `scene-checklist` | 场景清单页，双模式（气泡网格 + 卡片流）       |

F5（全部待办）的 `_f5_progress` / `_f5_list` 设计稿已归档，后续单独交付。

---

## 二、设计稿映射

| 页面                 | 文件夹                          | Stitch 标题   |
| ------------------ | ---------------------------- | ----------- |
| scene-empty        | `UI/stitch_jott/_f4_empty/`  | 上班清单 - 空状态  |
| scene-checklist 卡片 | `UI/stitch_jott/_f4_card/`   | 出门检查 - 卡片模式 |
| scene-checklist 气泡 | `UI/stitch_jott/_f4_bubble/` | 上班检查 - 气泡模式 |

---

## 三、页面架构

```
scene-empty          → 独立页面（自带输入区，交互独特）
scene-checklist      → 单页面，内部组件切换
  ├── <bubble-grid/>   ≤5 项，浮动气泡 + 点按确认
  └── <card-flow/>     >5 项，滑动卡片 + 跳过/完成
```

### 3.1 文件结构

```
pages/
├── scene-empty/
│   ├── index.js          # 输入区逻辑 + AI 调用 + 跳转 ai-result
│   ├── index.wxml        # Stitch _f4_empty：emoji云 + 引导语 + 输入区 + 按钮
│   └── index.wxss

├── scene-checklist/
│   ├── index.js          # 页面壳：数据加载、模式判断、批量同步
│   ├── index.wxml        # 头部(标题+进度环+AI标签+切换按钮) + 组件容器 + 底部(添加)
│   └── index.wxss

components/
├── bubble-grid/
│   ├── index.js          # 气泡布局 + 点按翻转 + 动画
│   ├── index.wxml        # ≤5 个 110px 浮动气泡 + 有机偏移
│   └── index.wxss

└── card-flow/
    ├── index.js          # 卡片堆叠 + 滑动手势 + 跳过/完成
    ├── index.wxml        # 3 层卡片 + 进度 2/5 + 跳过/完成提示
    └── index.wxss
```

### 3.2 已有文件修改

| 文件                                 | 改动                                        |
| ---------------------------------- | ----------------------------------------- |
| `app.js`                           | 新增 `globalData.currentScene`              |
| `pages/text-input/index.js`        | 读 `globalData.currentScene`，透传给 ai-result |
| `pages/ai-result/index.js`         | 提交时带 `scene_id`                           |
| `cloudfunctions/taskCrud/index.js` | `getByScene` 改排序：pending 在前 / done 在后     |

---

## 四、数据流与状态管理

### 4.1 场景路由决策（首页点击场景块）

```
statusType === 'empty'     → scene-empty   （从未创建过）
statusType === 'pending'   → scene-checklist（有未完成任务）
statusType === 'done'      → scene-checklist（全部完成）
```

**statusType 是场景维度的**，由 `taskCrud.getSceneStatus` 返回的 `pendingCount` 和 `hasHistory` 计算得出，仅用于首页展示和路由决策。

### 4.2 scene-empty 流程

```
进入 scene-empty（带 sceneId, sceneName, sceneIcon）
  │
  ├── 用户打字或语音输入 → 内容填入多行 textarea
  ├── 点击右侧按钮
  ├── cloud.callFunction('parseUserInput', { text })
  ├── app.globalData.currentScene = { sceneId, name, icon }
  └── navigateTo ai-result（eventChannel 传 items + sceneId）
```

### 4.3 scene-checklist 流程

```
onLoad:
  callFunction('taskCrud', { action: 'getByScene', sceneId })
    → tasks 按 pending 在前 / done 在后排序
    → 计算默认 mode: count ≤ 5 ? 'bubble' : 'card'
    → 初始化 toggledItems = {}    // { taskId: 'pending'|'done' }

用户操作:
  → 乐观更新本地 toggledItems + 进度
  → 全部 done → 触发庆祝动画（纯 CSS 涟漪 + emoji 弹入）

离开/后台/5秒无操作:
  → 批量同步 toggledItems 到服务端（completeTask）
  → 清除 app.globalData.currentScene
```

### 4.4 场景上下文传递

用 `app.globalData.currentScene` 存储场景上下文，避免 URL 参数在长链路中丢失：

```javascript
app.globalData.currentScene = { sceneId, name, icon };
// text-input / ai-result 读取此字段
// 离开流程或回到首页时清除
```

---

## 五、气泡网格组件 `<bubble-grid/>`

### 5.1 布局

- 110px 圆形气泡，off-white 背景 + 微妙阴影
- 有机偏移散落，位置**固定**（同一任务每次进入位置一致，支持空间记忆）
- 各带浮动动画（不同延迟，避免同步）

### 5.2 交互

| 操作             | 行为                                        |
| -------------- | ----------------------------------------- |
| 点按气泡           | 状态翻转：`pending` ↔ `done`，加入 `toggledItems` |
| done → pending | 恢复亮色 + 阴影                                 |
| pending → done | 变暗（opacity 0.4）+ 去阴影 + scale(0.92)        |
| 全部 done        | 涟漪动画 → "✅ 全部搞定"                           |

- done 的气泡原地变暗，**不重排**位置
- 松手后 0.15s 弹性动画反馈

### 5.3 头部元素

- 场景标题（emoji + 名称）
- AI 建议标签（如有）：`🤖 AI准备了N项`
- SVG 圆形进度环：中心显示 `2/4` + "已确认"
- 右上角 ◉/▣ 切换按钮

### 5.4 底部

- "轻点确认 · 再点恢复" 文字提示
- "+ 添加" 按钮 → 带场景上下文跳 text-input

---

## 六、卡片流组件 `<card-flow/>`

### 6.1 布局

- 3 层卡片堆叠：顶层活跃卡片 + 背后两张透视缩小露出边角
- 每张卡片：emoji + 任务文字 + 场景标签
- AI 建议项右上角 🍃 叶子图标 + 微橄榄绿边框
- 底部：`跳过 ← 2/5 → 完成` 进度指示 + 圆点进度条

### 6.2 手势

| 手势        | 阈值  | 行为                               |
| --------- |:---:| -------------------------------- |
| 右滑 >100px | 完成  | 卡片飞出 + 加入 `toggledItems` + 进度 +1 |
| 左滑 >100px | 跳过  | 卡片移走，无状态变更，进度不变                  |
| 未达阈值松手    | 回弹  | 弹簧动画归位（0.4s cubic-bezier）        |

- 拖拽时：卡片跟随手指 + 旋转随位移 + 边缘光效（绿色右/灰色左）
- 飞出击穿阈值后：卡片沿方向飞出屏幕 + opacity → 0

### 6.3 排序规则

每次进入页面：

- **pending 项在前**，按 `created_at` 升序
- **done 项在后**，按 `created_at` 升序
- 卡片始终从第一个 pending 项开始展示
- 全部 pending 处理完后显示 done 项（已变暗，提示"已确认"）

---

## 七、庆祝动画

- 触发：全部任务 done
- 实现：纯 WXSS `@keyframes`，2-3 层涟漪圆环扩散 + emoji 缩放弹入 + 渐变色背景过渡
- 小程序不支持 WebGL / Three.js，CSS 方案已在 F1 呼吸动画验证可行
- 动画结束显示「新建清单」按钮 → 带当前场景上下文跳 text-input（globalData）

---

## 八、批量同步策略

- 页面内操作不立即发请求
- 维护 `toggledItems` 集合，仅记录本次页面内被翻转的任务
- 触发同步时机：`onUnload` / `onHide` / 小程序进入后台 / 5 秒无操作
- 同步方式：逐条调用 `taskCrud.toggleTask(taskId, newStatus)`——`newStatus` 为 `'done'` 或 `'pending'`，不设 `deleted_at`，纯状态翻转
- 下次 `onLoad` 以服务端数据为准，`toggledItems` 每次进入重置

---

## 九、云函数改动

### 9.1 taskCrud.getByScene

**当前行为**：只返回 `status: 'pending'` 的任务。

**改动**：返回所有状态的任务（非 soft-deleted），排序改为：

```javascript
.orderBy('status', 'asc')   // 'done' > 'pending' 字母序，pending 在前
.orderBy('created_at', 'asc')
```

### 9.2 taskCrud — 新增 toggleTask

**当前问题**：`completeTask` 同时写 `status='done'` 和 `deleted_at`，不支持翻转恢复。

**新增 action `toggleTask`**：

```javascript
async function toggleTask(taskId, newStatus, openid, db) {
  // newStatus 为 'done' 或 'pending'
  await db.collection('tasks')
    .where({ _id: taskId, _openid: openid })
    .update({
      data: { status: newStatus }
    });
  return { success: true };
}
```

不设 `deleted_at`——完成只是变暗，任务仍可见，不进入软删除。

### 9.3 taskCrud（批量扩展 - 可选）

如批量同步需求增长，可扩展 `batchToggleTasks` action 一次性接收 `[{taskId, status}]`。当前场景清单最多 5 个气泡，逐条调用 `toggleTask` 足够。

---

## 十、设计决策汇总

| #   | 决策    | 结论                                          |
| --- | ----- | ------------------------------------------- |
| 1   | 架构    | 空状态独立页面 + 清单页双组件（方案 C）                      |
| 2   | 模式切换  | ≤5 气泡 / >5 卡片，自动 + 手动切换                     |
| 3   | 场景上下文 | `app.globalData.currentScene`，不用 URL 传参     |
| 4   | 空状态输入 | 自带多行输入区，点击按钮直调 AI 解析                        |
| 5   | 点按确认  | 状态翻转，本地乐观更新，离开时批量同步                         |
| 6   | 气泡位置  | 固定，支持空间记忆                                   |
| 7   | 卡片排序  | pending 在前 / done 在后                        |
| 8   | 卡片跳过  | 不改变状态，仅切换到下一张                               |
| 9   | 庆祝动画  | 纯 CSS，不用 Three.js                           |
| 10  | 添加流程  | 场景内 → text-input → ai-result → 带 sceneId 入库 |
