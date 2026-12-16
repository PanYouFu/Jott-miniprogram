# CloudBase 数据库声明

本目录记录用户与资料功能需要人工在 CloudBase 控制台配置的数据库事实。仓库目前没有自动部署数据库规则的流水线。

## 账号集合

以下集合禁止小程序客户端直接读写；所有访问必须经云函数及管理权限完成：

| 集合 | 客户端规则文件 | 用途 |
|---|---|---|
| `users` | `rules/users.json` | 稳定 `uid` 与公开资料 |
| `user_identities` | `rules/user_identities.json` | 登录身份、手机号哈希/密文 |
| `auth_challenges` | `rules/auth_challenges.json` | 验证码与高风险操作 challenge |
| `account_deletion_requests` | `rules/account_deletion_requests.json` | 注销冷静期状态机 |

规则文件的 `read`、`write` 均为 `false`。部署切片 1 前先创建前两个集合并应用对应规则；后两个集合可在各切片开始前创建，但规则文件先固定下来，避免届时误开放客户端权限。

## 切片 1 索引

- `user_identities.uid`：普通升序索引，供后续按用户枚举登录身份。
- `user_identities._id`：主键，已由确定性身份哈希承担渠道唯一键。
- `users._id`：主键，即稳定 `uid`。

后续切片需要再配置：

- `user_identities.phone_hash`：在确认控制台支持唯一、稀疏索引后建立唯一约束；应用层事务校验仍保留。
- `account_deletion_requests(status, execute_after)`：供到期清理扫描。
- `auth_challenges(uid, purpose, expires_at)`：供高风险操作查询和清理。

## 业务数据归属（business-uid-cutover）

- `tasks`、`behavior_logs`、`reminder_settings`、`reminder_logs` 的归属统一使用 `uid`。
- 当前无真实用户；现有开发/体验数据保留，并通过一次受控回填将 `_openid` 映射到 `uid`。
- 迁移后的旧 `_openid` 可暂时保留作回滚痕迹，但新业务代码不得用它查询/写入归属；最终清理另立后续切片。
- 不默认新增索引；如新查询需要索引，先停下确认。

### 当前环境执行记录（2026-12-16）

- 已在写入前备份 `tasks`、`behavior_logs`、`reminder_settings`、`reminder_logs`。
- 数据阶段：`tasks 66`、`behavior_logs 244`、`reminder_logs 55` 全部补齐 `uid`，冲突 0。
- 提醒阶段：创建 1 条 `_id=uid` 的 `reminder_settings`，并禁用 legacy openid 设置；当前总设置 2 条、仅 1 条 enabled。
- 再次 dry-run：`toUpdate=0`、`toCreate=0`、`toDisable=0`、`conflicts=0`。
- 真机任务/历史/统计/提醒验证待用户确认。

## 部署检查

1. 在控制台确认集合规则显示为“所有用户不可读写”。
2. 用普通小程序端数据库调用分别尝试读取和写入服务器集合，两项都必须被拒绝。
3. 用云函数侧调用 `ensureUser` 验证管理权限可正常读写，并核对只创建一条用户和一条身份。

## 当前环境执行记录

2026-12-15 已在授权环境完成：

- 确认 `users` 已存在，并创建 `user_identities`、`auth_challenges`、`account_deletion_requests`。
- `users`、`user_identities`、`auth_challenges`、`account_deletion_requests` 均为自定义规则 `read: false / write: false`，并已回读确认。
- 为 `user_identities.uid` 创建普通升序索引 `uid_1`。
- 未修改 `tasks`、`behavior_logs`、`reminder_settings`、`reminder_logs` 的既有数据。

第 2 项客户端拒绝读写与第 3 项真实会话下的 `ensureUser` 幂等，仍需按上节在微信开发者工具中完成运行态验收。
