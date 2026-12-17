# Jott 一期代码评审报告

> 层级：评审产物（一期发布前，临时） | 状态：P0 已按决策修复，待走查 | 日期：2026-12-17
> 范围：develop @ d1fc4e0。miniprogram（页面/组件/工具）+ cloudfunctions（parseUserInput / taskCrud / remind / userAccount）+ shared + cloudbase 规则。
> 方法：全量通读约 12,500 行 JS、WXML/WXSS 抽查、16 个门禁脚本全跑、vendor/shared 一致性比对、外部事实核对（DeepSeek 模型名、云函数超时上限、订阅消息参数语义）。

## 一、总体结论

整体质量高于同规模个人项目常见水平：服务端鉴权、成本防护、乐观更新队列、时区纪律这些容易出事的点都处理得相当扎实，功能实现和 feature 文档对得上。**主要风险不在功能代码，而在发布链路**：提醒消息的 `miniprogramState`、定时器超时、AI 解析的 3 秒预算，这三项不处理，线上要么收不到提醒，要么 AI 解析失败率偏高。

评审粒度说明：我没有重新跑真机（依赖开发者工具），结论基于静态审阅 + 全部可离线执行的门禁。

## 二、问题总表

| # | 级别 | 位置 | 问题 | 建议 |
|---|---|---|---|---|
| P0-1 | 阻塞 | [remind/runtime.js](/Users/wj/Documents/my-code/Jott/Jott-miniprogram/cloudfunctions/remind/runtime.js:33) | `miniprogramState` 硬编码 `developer`，正式版用户收不到订阅提醒 | 改为读环境变量，正式环境配 `formal` |
| P0-2 | 阻塞 | [remind/config.json](/Users/wj/Documents/my-code/Jott/Jott-miniprogram/cloudfunctions/remind/config.json:1) | 未声明 `timeout`（平台默认 3 秒），但定时分支要遍历最多 1000 用户 × 多轮查询 + AI 调用，必然超时被杀 | 显式抬高 timeout，并按实际规模收窄单次 tick 处理量 |
| P0-3 | 需决策 | [parseUserInput/config.json](/Users/wj/Documents/my-code/Jott/Jott-miniprogram/cloudfunctions/parseUserInput/config.json:1) | 3 秒硬上限是自设的（平台上限 60 秒），留给 DeepSeek 只有 1.9 秒，叠加冷启动后线上失败率会偏高 | 把超时提到 10–20 秒，成本仍靠额度/熔断控制；口径要同步改文档 |
| P0-4 | 应修 | [taskCrud/runtime.js](/Users/wj/Documents/my-code/Jott/Jott-miniprogram/cloudfunctions/taskCrud/runtime.js:327) | `batchAdd` 不 trim、不限长、`created_by` 接受任意字符串（`updateTask` 却有 500 字上限，口径不一致） | 服务端补 trim + 长度上限 + 字段白名单 |
| P0-5 | 应修 | [taskCrud/runtime.js](/Users/wj/Documents/my-code/Jott/Jott-miniprogram/cloudfunctions/taskCrud/runtime.js:641) | `closeList` 先 count 再 update，非原子；与 `toggleTask` 并发可能把含有未完成项的清单关掉 | 改事务或条件更新，把"无 pending"检查放进同一原子操作 |
| P1-1 | 建议 | 三个云函数 package.json | `wx-server-sdk` 用 `latest`，部署结果不可复现 | 锁精确版本（userAccount 已是 4.0.2） |
| P1-2 | 建议 | [app.js](/Users/wj/Documents/my-code/Jott/Jott-miniprogram/miniprogram/app.js:74) | 环境 ID 硬编码 | 抽成配置；云函数侧已用 `DYNAMIC_CURRENT_ENV`，不用动 |
| P1-3 | 建议 | [parseUserInput/runtime.js](/Users/wj/Documents/my-code/Jott/Jott-miniprogram/cloudfunctions/parseUserInput/runtime.js:11) | `deepseek-v4-flash` 官方已下线、目前是兼容路由到 V4.1 Flash | 后续换官方推荐名 `deepseek-flash`，先不改不影响 |
| P1-4 | 建议 | [home/index.js](/Users/wj/Documents/my-code/Jott/Jott-miniprogram/miniprogram/pages/home/index.js:210) | `loadSceneStatus` 无请求序号，慢响应可能覆盖新响应 | 加 token 防乱序（场景状态刷新频繁） |
| P1-5 | 建议 | [taskCrud/runtime.js](/Users/wj/Documents/my-code/Jott/Jott-miniprogram/cloudfunctions/taskCrud/runtime.js:894) | `getSceneStatus` 7 次 count 串行 | `Promise.all` 并发，首页快一截 |
| P1-6 | 清理 | `miniprogram/pages/task-detail/` | 空壳页面，无逻辑，仍注册在 app.json | 删除注册和目录 |
| P1-7 | 确认 | [taskCrud/history.js](/Users/wj/Documents/my-code/Jott/Jott-miniprogram/cloudfunctions/taskCrud/history.js:37) | 7 天窗口按"自然日边界"算，实际第 8 天才可见 | 与设计文档"完成满 7 天"口径有半天差，确认后改文档即可 |
| P1-8 | 排期 | `ai_parse_cache` / `behavior_logs` / `reminder_logs` | 只有逻辑 TTL/无清理，长期只增不减 | 二期加定时清理或 TTL 索引（免费额度内短期无碍） |
| P1-9 | 知晓 | [time.js](/Users/wj/Documents/my-code/Jott/Jott-miniprogram/miniprogram/utils/time.js:125) | `toLocalWall` 剥掉时区按设备本地解释，非 UTC+8 设备会漂移 | 产品面向国内可接受，文档里写明这个取舍 |
| P1-10 | 建议 | [project.config.json](/Users/wj/Documents/my-code/Jott/Jott-miniprogram/project.config.json:1) | `uploadWithSourceMap: true` | 发布包关闭，避免源码映射随包上传 |

## 三、P0 详解

### P0-1 提醒消息只会发给"开发版"

[runtime.js:33](/Users/wj/Documents/my-code/Jott/Jott-miniprogram/cloudfunctions/remind/runtime.js:33) 把 `miniprogramState` 默认成 `developer`，`index.js` 也没有注入配置。微信侧该参数决定消息指向哪个版本的小程序：`developer` 只服务开发版。也就是说现在代码原样部署，正式版用户的定时提醒和测试提醒都收不到。

修法很小：`const miniprogramState = config.miniprogramState || process.env.MINIPROGRAM_STATE || 'developer'`，然后在正式环境把 `MINIPROGRAM_STATE` 配成 `formal`。开发/体验环境维持现状，测试入口本来也只在这两个环境显示，逻辑不冲突。

### P0-2 定时器分支几乎必然超时

[remind/config.json](/Users/wj/Documents/my-code/Jott/Jott-miniprogram/cloudfunctions/remind/config.json:1) 只声明了 `openapi` 权限和每 5 分钟一次的触发器，没有 `timeout`，部署后按平台默认 3 秒执行。而定时分支（[runtime.js:216](/Users/wj/Documents/my-code/Jott/Jott-miniprogram/cloudfunctions/remind/runtime.js:216) 起）要分页读最多 1000 个开启提醒的用户，每个用户至少 2 次查询，命中档位还要调 DeepSeek 做摘要。3 秒只能处理个位数用户，其余全部被平台杀掉，且这个函数和用户点击的 `getSettings/saveSettings/sendTest` 共用同一个超时配置。

建议：`timeout` 提到 30–60 秒，同时把 `maxTimerUsers` 从默认 1000 收窄到和真实规模匹配的值（比如 200，配合 5 分钟一轮的触发频率，千级用户前都不用拆函数）；真到用户多了，再把"扫描用户"和"逐用户发送"拆成调度器 + 执行器。部署后必须在正式环境确认触发器存在、且首轮 tick 有日志。

### P0-3 AI 解析 3 秒预算

`parseUserInput` 的超时 3 秒是你自己在成本保护设计里定的硬上限（平台上限其实是 60 秒）。当前预算结构：总预算 2.4 秒，留给 DeepSeek 最多 1.9 秒。问题在于冷启动 + 鉴权事务 + 限流事务都发生在发请求之前，冷启动吃掉 1 秒后，真实可用的上游时间可能只剩几百毫秒，线上失败率会明显高于本地测试。

我的建议是把函数超时放到 10–20 秒、上游预算相应放到 5–8 秒，成本仍然由每日次数/字符数/全站额度控制，不会因为超时变长而多花钱——计费的大头是 token，不是执行时长。这涉及你和成本保护文档口径的取舍，所以列成"需决策"，你定了我再动。

### P0-4 batchAdd 输入校验缺失

[runtime.js:338](/Users/wj/Documents/my-code/Jott/Jott-miniprogram/cloudfunctions/taskCrud/runtime.js:338) 只做了 `if (!task.content) continue`：纯空格会入库、单条内容可以无限长（`updateTask` 却限 500 字）、`created_by` 能写任意字符串。客户端目前守规矩，但云函数不该信任客户端。修法：trim、统一 500 字上限、`created_by` 白名单 `['user', 'ai_suggest']`、`icon_name/emoji` 限长。改动集中在一个函数里，顺手把 `scene_id` 之外字段也归一下。

### P0-5 closeList 的竞态窗口

[runtime.js:641](/Users/wj/Documents/my-code/Jott/Jott-miniprogram/cloudfunctions/taskCrud/runtime.js:641) 先 count pending、再 update `list_closed_at`。如果两次调用之间有一个 `toggleTask` 把任务恢复成 pending（用户在另一台设备、或撤销队列刚好落库），清单会带着未完成项被关闭，任务从场景页消失、只能等历史页。概率低但一旦发生用户可见。用 `runTransaction` 把"查 pending 数 + 关清单"包成原子操作即可，CloudBase 事务在这套代码里已有成熟用法（鉴权、额度都是事务写的）。

## 四、P1 简注

- **P1-1** `latest` 版本漂移可能引入不兼容，锁版本后部署可复现，改动一分钟。
- **P1-2** 环境 ID 抽出来，是为"正式环境与开发环境分离"做准备（见上线清单的环境策略）。
- **P1-3** 官方文档明确 `deepseek-v4-flash` 是兼容路由，不紧急，但知道这件事。
- **P1-4** 首页 onShow 刷新频繁，防乱序能让胶囊数字不闪旧值。
- **P1-5** 7 次串行 count 在弱网下感知明显，`Promise.all` 一行半的事。
- **P1-6** task-detail 页面是 F6 转浮层方案后留下的空壳，删掉避免误导。
- **P1-7** 历史页"满 7 天"实际是第 8 天可见（按自然日边界保守处理），不是 bug，确认口径即可。
- **P1-8** 三类日志/缓存集合只进不出，免费额度内短期没事，二期安排清理。
- **P1-9** 时间策略是有意的"墙上时间"取舍，文档写明即可，防止后人"修 bug"。
- **P1-10** 发布包不要带 sourceMap。

## 五、P2 与观察（不阻塞，可按心情处理）

- 文字输入页的"解析"按钮没有本地防连点，目前靠 loading 遮罩兜底，加个 `parsing` 标志更稳。
- `recordAiReview` / `recordTaskSkip` 是 fire-and-forget，失败只 warn；行为数据是二期学习素材，建议至少给个可观测的失败计数（云函数侧已有日志）。
- AI 解析失败的用户提示很友好，但线上没有失败率上报；上线后靠云函数日志 + `ai_usage_daily` 观察。
- `wx.getSystemInfoSync` 已废弃（可用 `wx.getWindowInfo`），目前兼容，不必专程改。
- `parse-input` 的客户端缓存 Map 只在页面生命周期内，无上限问题可忽略。
- `sitemap.json` 全页面允许被索引，个人工具类产品无碍，可留。

## 六、值得保留的做法

这些是目前代码里最值钱的部分，重写文档（第 4 项工作）时建议作为"一期亮点"展开：

- **服务端独立鉴权，openid 不出业务层**：`user_identities` 存渠道三元组的哈希，业务数据全部挂 `uid`；客户端 `ensureUser` 只是预热，真正的鉴权每个云函数自己完成。这比常见"客户端带 openid 查数据"的做法高一档。
- **云函数依赖注入 + 纯函数分层**：runtime 收依赖、policy/logic 纯函数，才能用 16 个无头脚本把时间、限流、鉴权都测起来。
- **AI 成本的多层防护**：分钟/日/全站三级额度 + 缓存 + HMAC 缓存键 + 并发锁，这套在面试里是很好的谈资。
- **乐观更新 + 写入队列**：toggle-queue 的防抖、单飞、`whenIdle` 与撤销/关清单的时序联动，把"最后一项完成后 3 秒自动归档"这种细节做对了。
- **时区纪律**：UTC+8 口径从 AI prompt 一路贯穿到云函数查询边界，历史窗口、定时摘要都有明确的墙上时间定义。
- **隐私姿态**：行为日志不存任务原文、AI 日志只存 uid 哈希、反馈正文不落日志。

## 七、验证记录（本次评审实际执行）

- `node --check`：全部 JS 通过。
- 16 个 `scripts/check-*.js` 门禁：全部 PASS（f3–f8、time、ai-cost、ai-client、ai-behavior、user-auth、user-profile、business-uid 等）。
- vendor/shared 一致性：cloud-auth 四函数 × 5 文件全部一致；user-profile / user-feedback 规则三副本一致。
- 仓库卫生：未发现硬编码密钥；`node_modules` 未被 git 跟踪；8 个服务端集合规则均为 `read/write: false`。
- 外部事实：`deepseek-v4-flash` 为有效模型名（兼容路由至 V4.1 Flash）；云函数超时默认 3 秒、上限 60 秒；`miniprogram_state=developer` 仅指向开发版。

## 八、建议的处理顺序

1. 你先拍板 P0-3（AI 超时预算是否放宽、放宽到多少）。
2. 我按你的决定修 P0 全项 + P1 里成本极低的（1/2/4/5/6/10）。
3. 你走查验收（建议按评审后跑一遍真机回归清单）。
4. 代码定稿后，我再按你的第 4、5 项做文档重构与二期收拢。

## 九、修复记录（2026-12-17 第二轮）

用户拍板 P0-3「听你的」，按评审建议执行：

- **P0-1** 已修：`remind` 的 `miniprogramState` 改为读 `process.env.MINIPROGRAM_STATE`，默认 `developer`；正式环境配 `formal`。
- **P0-2** 已修：`remind/config.json` 显式 `timeout: 60`；`maxTimerUsers` 默认 1000 → 200，注释说明拆函数时机。
- **P0-3** 已修（按放宽方案）：`parseUserInput` 超时 3s → 20s；内部安全预算 2.4s → 18s；上游上限 1.9s → 12s；锁 TTL 5s → 30s（保持 TTL > 函数超时的不可接管性）；`check-ai-cost.js` 断言同步。额度与熔断逻辑不变。
- **P0-4** 已修：`batchAdd` 服务端归一化——trim、单条 500 字上限（超长整批拒绝，返回 `TASK_CONTENT_TOO_LONG`）、`created_by` 白名单、`icon_name/emoji` 限长。
- **P0-5** 已修：`closeList` 的关闭动作只作用于已完成任务，并发恢复为 pending 的任务不会被误关，由下一轮收口。
- **P1-1** 已修：三个云函数 `wx-server-sdk` 锁 `4.0.2`。
- **P1-2** 已修：环境 ID 抽到 `miniprogram/config.js`。
- **P1-4** 已修：首页 `loadSceneStatus` 加请求序号防乱序。
- **P1-5** 已修：`getSceneStatus` 场景统计改为并发 count。
- **P1-6** 已修：删除空壳 `pages/task-detail` 并移出 `app.json`。
- **P1-10** 已修：`uploadWithSourceMap` 关闭。

暂未处理（按评审结论）：P1-3（`deepseek-v4-flash` 兼容路由，官方建议后续换 `deepseek-flash`）、P1-7（历史窗口口径，确认后改文档）、P1-8（缓存/日志集合清理，二期排期）、P1-9（非东八区墙上时间，文档已标注取舍）、P2 观察项。

文档口径已同步：`0-prd/Jott-ai-parse-limits-and-cost-protection.md`、`0-prd/Jott-product-requirements.md`、`1-design/Jott-design-doc.md`、`features/ai-cost-behavior/{time-budget,blueprint,brief}.md`、`features/f2-text-input/`。

验证：`node --check` 全量通过；16 个门禁脚本全部 PASS。**未做真机走查**（依赖开发者工具），上线清单第四节的真机回归项仍是待办。
