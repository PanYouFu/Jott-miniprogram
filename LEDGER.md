# 变更台账

微改档（micro）的改动记录。标准档/简化档的产物在 `docs/history/features/<feature>/`，不重复记在这里。

| 日期 | feature | 档位 | 改了什么 | 怎么验的 |
|---|---|---|---|---|
| 2026-12-17 | f7-test-remind-auth | micro | 「发送测试提醒」改为发送前先 `requestSubscribeMessage` 补一次订阅额度（一次性订阅每次授权只换一条消息，定时提醒会消耗额度，直接发送必然 43101）；云函数 43101/47003 错误码映射为可读文案 | 开发者工具自动化复现原报错（`43101 user refuse`）后修复；待真机点按验证 |
| 2026-10-28 | f2-p0-fixes | micro | `ai-result` 入库前把 AI 返回的中文场景名归一化为场景 id（goout/work/shop）；`taskCrud.getByScene` 改为返回 pending+done 全部未删除任务，并显式排序（pending 优先，同状态按 created_at 升序） | `node --check` 语法检查；场景映射 9 个用例 + 排序 4 条数据逻辑脚本全通过；微信开发者工具真机走查待做 |
