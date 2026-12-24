# Jott 一期上线准备清单

> 层级：评审产物（一期发布前，临时） | 状态：待执行 | 日期：2026-12-17
> 使用方式：按第六节的顺序执行；打勾项以"已核"标注，未打勾就是还没做。
> 前置：先完成代码评审报告里 P0 的修复决策与实施。
> 进度（2026-12-17）：代码侧 P0 已全部修复（见评审报告第九节），环境/合规/部署/走查仍待执行。

## 零、阻塞项速览

| 事项 | 现状 | 是否阻塞提审 |
|---|---|---|
| 小程序备案（ICP） | 未开始 | 是（不备案无法上传代码） |
| 服务类目选择 | 待确认 | 是 |
| 隐私保护指引 + 隐私政策入口 | 代码里还没有入口 | 是（涉及麦克风/剪贴板/AI 处理必配） |
| 订阅消息模板 | 待核对模板 ID 与字段 | 是（提醒功能相关） |
| 正式环境 `DEEPSEEK_API_KEY` | 待配置 | 是（AI 解析不可用） |
| `MINIPROGRAM_STATE=formal` | 代码待修（P0-1） | 是（否则提醒不送达） |
| remind 定时器超时 | 待修（P0-2） | 是（否则提醒不触发） |

## 一、平台合规（周期最长，先启动）

1. **备案**：小程序后台 →「设置 → 基本设置 → 备案」走完五步（信息填写、平台初审、短信核验、通管局审核、备案完成）。个人主体可以备案，但类目、名称、简介要与备案材料一致。
2. **类目**：按"效率工具/记事"类选一个与功能匹配的类目；类目影响订阅消息模板库和审核，选错会被驳回。
3. **名称与头像**：Jott · 记一下，需通过名称审核；简介里别写"AI 生成内容"等敏感表述，写"随记待办、语音转文字、定时提醒"。
4. **隐私保护指引**：小程序后台配置《用户隐私保护指引》，逐项声明本次用到的能力——麦克风（`scope.record`）、剪贴板（`wx.getClipboardData`）、头像昵称（`button open-type="chooseAvatar"`）、订阅消息、云存储。缺声明会直接审核拒绝。
5. **隐私政策与用户协议**：代码里加两个页面（settings 页两行入口即可，文案可在文档重构时成稿），说明：收集 openid/待办内容/语音转写文本；AI 解析通过 DeepSeek 接口处理（明确第三方处理与去标识化：不传 openid，仅传内容）；数据用于提醒与统计，不用于公开。
6. **AI 合规自查**：调用了生成式 AI 服务。以个人主体接入已备案模型（DeepSeek），是否需要大模型登记/算法备案建议按官方指引和咨询确认，这里不做结论；至少要做的：隐私政策里披露 AI 处理、App 内 AI 生成内容已有"AI准备了 N 项"标识、保留 `ai_usage_daily` 等日志供事后审计。
7. **订阅消息模板**：后台「功能 → 订阅消息 → 一次性订阅」选好模板，确认模板 ID 与代码里 `TEMPLATE_ID = LPRr2vYacRme6jsQCSItnSSX2D5plRX5zWygsmVNlO8` 一致，字段为 `thing2`（摘要）+ `date4`（时间）。一次性订阅是"授权一次发一条"，每天三档提醒需要用户持续补充授权——现有设置页已有"补充提醒次数"路径，产品上成立，但要在页面上让用户理解这件事。

## 二、云开发环境

1. **环境策略**：建议正式环境与开发环境分离（新建一个正式环境），原因：开发数据（66 条任务、244 条行为日志）不该带进线上，且配额/告警互相独立。云函数已用 `cloud.DYNAMIC_CURRENT_ENV`，不用改；小程序端把 `app.js` 里硬编码的环境 ID 改成配置读取（P1-2），部署时指向正式环境。
2. **集合创建**（正式环境需要逐个创建）：`tasks`、`behavior_logs`、`reminder_settings`、`reminder_logs`、`users`、`user_identities`、`auth_challenges`、`account_deletion_requests`、`user_feedback`、`ai_usage_daily`、`ai_quota_whitelist`、`ai_parse_cache`。后 8 个必须应用 `cloudbase/database/rules/` 里的 `read/write: false` 规则（仓库有 8 个规则文件）；`tasks` 等业务集合客户端本来就不直连（全部走云函数），规则保持默认即可。
3. **索引**：与开发环境核对并重建。查询模式清单：`tasks(uid, scene_id, list_closed_at, created_at)`、`tasks(uid, status, list_closed_at, created_at)`、`tasks(uid, completed_at)`、`tasks(uid, list_id, status)`、`reminder_settings(enabled)`、`user_identities(uid)`。漏索引会报"查询需索引"错误，体验版走查时按页面逐个触发一遍即可发现。
4. **环境变量**（正式环境云函数配置）：`DEEPSEEK_API_KEY`（必配）；`MINIPROGRAM_STATE=formal`（P0-1 修复后）；可选覆盖 5 个额度变量 `AI_USER_MINUTE_LIMIT / AI_USER_DAILY_LIMIT / AI_USER_DAILY_CHARS / AI_GLOBAL_DAILY_LIMIT / AI_GLOBAL_DAILY_CHARS`（默认 5/30/2万/1000/30万，见 [policy.js](/Users/wj/Documents/my-code/Jott/Jott-miniprogram/cloudfunctions/parseUserInput/policy.js:21)）。
5. **存储**：正式环境保持默认 `PRIVATE`，头像路径 `avatars/{uid}/...` 校验逻辑与开发环境一致，无需额外配置。
6. **套餐与计费**：免费额度（云函数调用、2GB 数据库、5GB 存储）个人冷启动阶段够用，但免费层有并发与 SLA 限制。建议上最低付费档（云开发基础套餐，约 ¥19.9/月），换取稳定性和告警；DeepSeek 按 token 单独计费，记得充值和设余额告警。粗账：AI 解析按每次约 1.5k token、日 30 次/人估算，单用户月成本在个位数人民币量级。
7. **备份**：上线前在开发环境导出一份数据库 JSON 存档；正式环境开启自动备份（控制台支持）。
8. **同声传译配额**：全站共享 3 万条/天、250 条/分钟，上线后监控用量；扩容需按官方模板发邮件申请（backlog 已有记录）。

## 三、云函数发布

1. 修完 P0/P1 后，先跑 `node scripts/sync-cloud-auth.js --check` 等三个同步脚本，确认 vendor 无漂移。
2. 锁 `wx-server-sdk` 版本（P1-1），四个函数统一。
3. 部署顺序：先集合/规则/索引 → `parseUserInput`（按 P0-3 决策调整 timeout）→ `taskCrud` → `userAccount` → `remind`（timeout + miniprogramState + 触发器）。
4. `remind` 上传时确认 `config.json` 的定时触发器一起部署；正式环境触发器列表应看到 `remindTick`（每 5 分钟）。
5. 部署后冒烟：真实小程序依次走 `ensureUser → getSceneStatus → batchAdd → getByScene → toggleTask → closeList → parseText → getSettings/saveSettings/sendTest`，再等一个定时 tick 看 `reminder_logs` 有没有产生记录。
6. 云函数日志保留 + 错误告警（控制台「日志」和「告警」），至少覆盖 `parseUserInput`、`remind` 两个函数。

## 四、小程序发布包

1. **版本号**：1.0.0 起步，每次提交递增一位（1.0.1…），和 git tag 对应。
2. **上传设置**：`uploadWithSourceMap` 关掉（P1-10）；minify 已开；`libVersion` 用当前稳定基础库（已 3.18.0，没问题）。
3. **包体**：主包约 750KB，2MB 上限内无压力；提审前用「详情 → 代码依赖分析」确认 WechatSI 插件体积占用正常。
4. **体验版回归**：找 2–3 个微信好友走一遍完整链路——记一下（打字/语音）→ AI 解析 → 改时间/删条目 → 入库 → 场景清单完成/撤销 → 全部完成自动归档 → 全部待办双视图 → 历史记录 → 提醒开启 + 测试消息 → 资料头像昵称 → 反馈。重点验证真机上的语音授权、订阅授权弹窗、iOS/安卓双端。
5. **提审**：上传 → 设体验版 → 提交审核，附测试账号说明和操作路径截图。常见被拒点：隐私声明缺失、类目不符、名称与功能不符、含未开放类目能力。
6. **发布与回滚**：审核通过后手动全量发布；发布后如果出问题，后台可以回退到上一个线上版本，所以提审前给当前版本打 git tag 保留可复现状态。

## 五、上线后监控

- 每日看一次：`parseUserInput` / `remind` 错误率与耗时、`ai_usage_daily` 全站计数是否触限、`reminder_logs` 发送成功率、DeepSeek 余额。
- 每周清一次 `user_feedback` 里 `status:'new'` 的反馈（控制台看）。
- 关注同声传译配额余量和订阅消息授权转化（用户"补充提醒次数"的入口是否好找）。

## 六、建议执行顺序

1. 你定 P0-3 决策 → 我修代码（P0 全项 + 低成本的 P1）。
2. 并行启动：备案（周期最长）+ 类目/名称/模板/隐私材料准备。
3. 正式环境搭建：集合、规则、索引、环境变量、套餐。
4. 部署云函数 → 冒烟。
5. 体验版真机回归（按第四节清单）。
6. 上传提审 → 发布 → 上线首周监控。
