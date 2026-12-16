# business-uid-cutover — 迁移与验证清单

> 未获得用户明确授权前，不执行 `--apply`、云函数部署或任何远程写入。

## 云函数权限与配置

- `taskCrud`：无 OpenAPI 权限变化。
- `remind`：保持现有 `subscribeMessage.send` 权限和 `remindTick` 定时触发器，不新增权限。
- 不新增集合、索引或付费能力。

## 1. 实现前基线

- 先把 `profile-edit` 收口提交，排除 `project.private.config.json`。
- 运行新增的 F3/F4/F5 门禁。

## 2. 迁移前只读检查

1. 备份 `tasks`、`behavior_logs`、`reminder_settings`、`reminder_logs`。
2. 记录当前文档计数：66 / 244 / 1 / 53。
3. 确认 active `wechat_mp` 身份与四类 owner 全部可映射，没有缺失/冲突。
4. 确认本机 CloudBase CLI 仍是已登录状态，然后运行只读 dry-run：

   ```bash
   node scripts/migrate-business-uid.js --env cloud1-d2gqzsnkc3928d617
   ```

   确认输出：
   - 任务与行为日志全部可补 uid；
   - 提醒日志全部可补 uid；
   - 提醒设置目标 uid 文档可创建，legacy 文档可禁用；
   - 无冲突、无未映射记录。

## 3. 经授权后迁移与部署

1. 执行非提醒设置的回填（必须在用户明确授权后）：

   ```bash
   node scripts/migrate-business-uid.js \
     --env cloud1-d2gqzsnkc3928d617 \
     --phase data \
     --apply --confirm-env cloud1-d2gqzsnkc3928d617
   ```

   脚本会按“普通集合补 uid → 创建 uid 提醒设置 → 禁用 legacy 提醒设置”顺序写入，
   并在写入后自动重新只读核对是否仍有剩余动作。
2. 部署新版 `taskCrud`、`remind`。
3. 部署完成后迁移提醒设置：

   ```bash
   node scripts/migrate-business-uid.js \
     --env cloud1-d2gqzsnkc3928d617 \
     --phase settings \
     --apply --confirm-env cloud1-d2gqzsnkc3928d617
   ```

   确认新 uid 提醒设置存在、legacy 文档 disabled。
4. 只读核对四类文档数量、uid 完整率 100%。

## 4. 真机/模拟器验证

- 新增任务、完成、恢复、编辑、删除均正常。
- 首页场景状态和最近任务数量正确。
- 全部任务、历史分页、按周/月分组正常。
- “我的”页统计与迁移前一致。
- 提醒设置读取/保存成功；数据库按 uid 存取；测试提醒发送成功。
- 停用或失效身份时，业务 action 返回统一失败且不修改数据。
- 日志中不出现 openid、任务内容、完整设置或迁移映射。

## 5. 反馈

```text
迁移 dry-run：通过/失败
数据保持：通过/失败
任务流程：通过/失败
历史/统计：通过/失败
提醒设置/发送：通过/失败
隔离与鉴权：通过/失败
远程版本/日志：通过/失败
```

真实环境证据齐全前，`business-uid-cutover` 的 verify 不标记为 verified。

## 6. 2026-12-16 F7 提醒口径复测（通过）

远程回读：`remind` 为 `Active / Nodejs16.13 / timeout 3s`，下载远端代码与本机
`index.js`、`runtime.js`、`logic.js`、`settings.js`、`prompt.js`、`config.json`
哈希一致。CloudBase CLI 回读的本次证据：

- 19:50:07 `remind` 进入 timer 分支，状态 `200`，耗时 `2535ms`，返回 `sent=1`；
- `reminder_logs` 当天 `evening`、`slot_time=19:50` 为 `sent`，`task_count=13`，与当前 pending 任务数 13 一致；
- `ai_failed=true` 时仍通过规则摘要完成发送；
- 用户确认真机收到 19:50 服务通知。

复测步骤：

1. 保留至少一条未完成待办（无时间、过期或未来任务都可以）。
2. 在「我的 → 提醒设置」保留总开关和一个即将到来的开启档位，先确认仍有一次性订阅额度，再保存。
3. 等到该档位后的下一个 5 分钟触发窗口，检查是否收到含当前未完成待办的摘要。
4. 在云开发控制台 `reminder_logs` 查当天、该 `slot` 的 `uid` 日志：成功应为 `sent`；`failed` 且错误码 `43101` 表示微信侧订阅授权/额度不足，不是窗口筛选逻辑故障。
5. 若当天该档位已是 `skipped/failed`，把档位改到更晚时间并保存，确认可以重试；一旦 `sent`，再改时间不应重复发送。

免费套餐约束：`remind` 的 3 秒属于固定限制，不通过控制台调高。
函数内 AI 请求上限为 3 秒，与云函数总超时相同；若 AI 请求恰好占满 3 秒，
可能由平台直接终止，无法保证继续走规则兜底。该版本已重新部署 `remind`，可按上面的步骤复测。
