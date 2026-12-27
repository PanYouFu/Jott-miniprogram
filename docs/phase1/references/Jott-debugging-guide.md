# Jott — 小程序调试指南

> 日期：2026-11-27 | 层级：L1 研发指南 | 适用范围：原生微信小程序 + 云开发
> 目标：像调试 H5 一样，在微信开发者工具里打断点、看调用栈、调云函数。

---

## 1. 模拟器断点（最接近 H5）

1. 用微信开发者工具打开项目。
2. 打开顶部 **调试器**（或按工具提示的快捷键）。
3. 切到 **Sources**：
   - 页面 JS：`miniprogram/pages/<name>/index.js`
   - 组件 JS：`miniprogram/components/<name>/index.js`
   - 工具函数：`miniprogram/utils/*.js`
4. 在行号上点一下设断点；也可以在代码里写 `debugger;`。
5. 在模拟器里触发交互（点按钮、进页面），代码会停在断点处。

调试器里可用的东西和 Chrome DevTools 基本一致：

- **Call Stack**：谁调用了这个函数
- **Scope**：`this`、局部变量、闭包
- **Watch**：手动加表达式
- **Console**：执行表达式、看 `console.log`
- **Step over / into / out**：单步

本项目的每日回看常用断点：

- `pages/settings/index.js` → `loadDailyReview`、`onReviewChanged`
- `components/daily-review-sheet/index.js` → `load`、`onReserve`、`onTimePicked`
- `utils/daily-review.js` → `describeReview`、`digestBar`、`createDailyReviewClient`
- `cloudfunctions/remind/runtime.js` → 定时入口、`deliver` 调用

---

## 2. WXML / WXSS 调试

小程序不是 DOM，**Elements 面板不适用**。用调试器的 **Wxml** 面板：

- 选中节点，看它的 WXML 结构、class、样式
- 右侧看 computed style
- 改样式是临时的，刷新即失效

布局问题优先看 Wxml + 真机截图；不要用 H5 的 `document.querySelector` 思路。

---

## 3. 云函数调试

### 3.1 远程调用（默认）

模拟器里 `wx.cloud.callFunction` 调的是**已部署**的云函数。你在本地 `cloudfunctions/remind/index.js` 打断点不会命中。

看日志：

- 开发者工具 → 云开发 → 云函数 → 日志
- 或 `console.log` 后看云函数控制台

### 3.2 本地调试（可断点）

1. 右键 `cloudfunctions/remind` → **本地调试 / 开启本地调试**。
2. 在本地 `index.js` 行号上打断点。
3. 从模拟器触发 `remind` 调用。
4. 断点会停在本地 Node 代码里，能看 `event`、`openid`、`db` 调用。

注意：

- 本地调试时，云函数使用的数据库/环境要和开发者工具当前环境一致。
- 本地调试的 `cloud.getWXContext()` 可能和线上有差异，最终以远程日志为准。

---

## 4. 真机调试

1. 开发者工具点 **真机调试**，扫码。
2. 真机调试窗口能看 Console / Network / Storage，但**源码断点不如模拟器完整**。
3. 真机优先用：
   - `console.log` / `console.error`
   - `wx.setEnableDebug({ enableDebug: true })` 打开 vConsole（开发/体验版）
   - 真机调试面板的 Network 看云函数请求

模拟器和真机 JS 引擎不同（iOS 是 JavaScriptCore），**模拟器过了不代表真机过**；F7 的订阅授权、消息发送必须真机验证。

---

## 5. `requestSubscribeMessage` 调试

这是 F7 最容易踩的点：

- 只能在**用户点击**的同步调用链里调用；不能在 `onLoad` / `onShow` 自动弹。
- 自定义组件事件（`triggerEvent`）通常能保留手势；如果失败信息是 `can only be invoked by user TAP gesture`，把调用移到组件按钮的 `bindtap` 方法里，再把结果 `triggerEvent` 给页面。
- 模板 ID 必须是**当前小程序 AppID** 下的模板；类型要匹配（F7 是一次性订阅）。
- 开发者工具里可能直接 `fail`，真机更可靠；`fail` 回调一定要把完整 `err` 打出来：

```js
fail: (err) => {
  console.error('subscribe fail', err);
  // err.errMsg / err.errCode
}
```

- 每次接受只增加 1 条发送额度；额度不足时云端发送会失败，但不应阻塞页面。

---

## 6. 云数据库调试

- `doc.set` / `add` **不会自动建集合**；先在云开发控制台建 `reminder_settings`、`reminder_logs`。
- 权限：
  - 推荐自定义安全规则 `{"read": false, "write": false}`；
  - 没有该入口就选「仅创建者可读写」；
  - 云函数走管理权限，不受安全规则影响。
- 环境：`cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })` 使用函数部署所在环境；确认控制台左上角环境与函数一致。
- 查询报索引错误时，在控制台给对应字段建复合索引（如 `tasks._openid + tasks.created_at`）。

---

## 7. 本项目常用命令

```bash
# F7 无头测试
node scripts/check-f7.js

# 全量 JS 语法检查
find miniprogram cloudfunctions -name '*.js' -not -path '*/node_modules/*' -print0 \
  | xargs -0 -n1 node --check
```

无头测试不能替代真机；订阅授权、模板字段、定时器时区都要真机/控制台确认。

---

## 8. 时间 / 时区（F2 / F6 / F7）

- **小程序端**：`utils/scene-layout.js` 负责 UTC+8 自然日键 `dayKey`、`plannedLabel` 与明天零点倒计时；每日回看文案由 `utils/daily-review.js` 的 `nextReviewAt/slotWord/describeReview/digestBar` 计算。
- **云端**：`cloudfunctions/taskCrud/utc8.js` 统一计算 UTC+8 日期键、日界与钟点；`remind/daily-review.js` 按 UTC+8 的 `planned_at` / `planned_date` 分类今天与明天的事项。
- **AI**：`parseUserInput/prompt.js` 的当前时间按 UTC+8 给出，模型输出带时区的 ISO；`policy.js` 归一化 `planned_at` 与 `routine`，客户端 `utils/capture-draft.js` 直接保留服务端时间与日常标记。
- **排查**：`scripts/check-time.js` 覆盖 scene-layout 的 UTC+8；`check-daily-review-client.js`、`check-daily-review.js` 覆盖回看时间、分类口径与状态；改动时间逻辑后先跑它们。

---

## 9. 调试清单（F7 1A）

1. 进入「我的」页，看 `getSettings` 是否返回 `success`。
2. 打开提醒设置，改时间，点保存：
   - 断点停在 `onSheetSave`
   - `wx.requestSubscribeMessage` 的 `success/fail` 是否触发
   - `saveSettings` 云函数返回什么
3. 云开发控制台看 `reminder_settings` 是否写入、`_id` 是否为 openid。
4. 点「发送测试提醒」：
   - 云函数日志看 `subscribeMessage.send` 的 errCode
   - 真机看是否收到消息
5. 失败时先区分：集合不存在 / 权限 / 模板 ID / 用户未授权 / 配额不足。

---

## 10. 页面等待时间定位（2026-12-24）

开发者工具运行小程序时，`wx.cloud.callFunction` 仍然请求远端云环境；慢不等于“本地电脑跑得慢”。先同时看两端耗时：

- 客户端真机/开发者工具 Network：从发起到收到响应的总时间；
- 云开发日志：函数自身 duration、冷启动标记、慢查询与事务重试。

如果日志只有 100–300ms、客户端却两秒以上，主要看网络、开发者工具、模拟器或冷启动，不是业务 JS 循环。若函数日志本身接近客户端耗时，再看数据库往返次数、缺索引、事务冲突和触发器重叠。首次冷启动、首次访问实例、跨日第一次物化通常比热实例慢；生产环境通常能减少开发链路开销并复用热实例，但不能承诺一定低于两秒，仍要按真实网络监控。

2026-12-24 已针对静态调用链做的优化：

- 首页初次进入：过去先等账号预热，再并行读视图与场景；现在业务视图与账号预热并行，且响应自带场景目录，业务云函数只调一次。
- 全部与历史：首屏业务读取与账号预热并行，不再串行相加。
- 2026-12-27 起场景接口退场：首页「记一下」只调 `getHomeView`、「清单」调 `getChecklists`；详情只调 `getItem`（含日历能力）；清单页调 `getChecklistRun`。保存结果层日历经 `calendar-result-sheet` 调系统 API，不经云函数。以上为本地实现，云端部署后仍需按真实网络复测。
- 无启用日常的账号：当天物化跳过事务；自动数据回收按云函数实例、用户、日期节流，避免每次打开都扫两遍清理集合。
- 全部页视口测量与数据请求并行，测量只校准气泡坐标，不再挡住网络请求。
- 已有微信身份的业务调用改为直接只读 identity/user，只有首次建号才进入并发事务；此前每次调用都开事务，是剩余等待的重要来源。
- 用户版本与各集合快照并行读取，减少一次数据库串行往返。
- 语音松手后延迟 180ms 收尾，最终结果优先且保留更长的中间尾句；兜底等待 2.6 秒，减少最后几个字丢失而不是靠重复录音。

下一步实测时分别记录冷启动与热启动、首页/全部/历史/我的各三次耗时。没有这些数字前，只能确认调用链缩短，不能编造“快了百分之多少”。
