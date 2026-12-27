# Jott（记一下）

Jott 是一个很轻的随手记工具：想到什么，就写一句，或者按住说一声。它帮你记下担心会忘记的小事，把内容整理成事项、时间和场景，在合适的时候轻声提醒；不要求分类、排优先级，也不把记录变成做不完的清单。

## 当前能力

- **随手记录**：首页同层完成打字、语音、粘贴和确认编辑；语音由 WechatSI 转成文字。
- **智能整理**：服务端约束输入输出、时间、动态场景和日常建议，整理结果由用户确认后才写入。
- **动态场景**：用户可新建、改名、排序、合并、删除场景，历史保留场景名称快照。
- **一次性事项与日常**：支持计划时间、每天重复、UTC+8 自然日实例和自动清理。
- **完成与撤销**：点按查看编辑，向右滑完成；首页场景和全部时间分组可左右滑切换，只允许撤销服务端确认的最近三秒操作。
- **每日回看**：一次订阅授权预约一次回看，只汇总今天与明天的数量，空内容顺延。
- **个人资料与主题**：默认暖纸，可主动切换晨光；昵称、头像和主题按账号保存。
- **隐私与注销**：站内提供《隐私与数据说明》，用户二次确认后可自助注销当前账号并清理关联数据与头像。

## 项目状态

一期开发与交互重构已完成，本地语法和业务门禁全部通过；当前处于体验版部署与真机验证准备阶段，尚未据此宣称正式发布。

后续阶段规划与预研见 [phase2](docs/phase2/README.md)，正式功能口径以 [phase1](docs/phase1/README.md) 为准。

## 技术结构

- **客户端**：微信小程序原生 WXML / WXSS / JavaScript，无额外构建链。
- **云端**：微信云开发 CloudBase，包含云数据库、云函数、云存储、定时触发器和订阅消息。
- **整理服务**：`parseUserInput` 调用 DeepSeek，对模型输出做结构校验、字段收敛、额度、缓存和超时控制。
- **质量检查**：Node.js 无头脚本、全量语法检查和 GitHub Actions。

```text
Jott-miniprogram/
├── miniprogram/                 小程序客户端
│   ├── pages/                   8 个页面
│   ├── components/              8 个可复用组件
│   └── utils/                   视图、主题、语音、整理草稿与注销交互
├── cloudfunctions/
│   ├── parseUserInput/          输入整理、额度、缓存与超时
│   ├── taskCrud/                事项、场景、日常、历史与统计
│   ├── remind/                  每日回看、定时发送与结果核实
│   └── userAccount/             身份、资料、反馈与账号注销
├── shared/                      跨云函数复用的身份与交互契约
├── cloudbase/database/rules/    客户端禁读写规则声明
├── scripts/                     32 个专项检查与统一 verify.js
├── docs/                        产品、数据、运维和评审文档
└── .github/workflows/verify.yml 持续集成门禁
```

### 页面

| 页面 | 职责 |
|---|---|
| `home` | 记一下/清单双入口、首页小贴士与使用帮助浮层、气泡/列表、记录与详情浮层 |
| `all-tasks` | 以往、今天、明天、更晚、随时五组 |
| `history` | 已完成一次性事项的只读历史 |
| `settings` | 资料、主题、每日回看、历史、场景管理与入口 |
| `scene-manage` | 场景新建、改名、图标、排序、合并和删除迁移 |
| `feedback` | 用户反馈建议 |
| `about` | 产品定位与隐私说明入口 |
| `privacy` | 数据处理说明、联系入口和自助注销 |

### 数据与权限

当前运行代码访问 13 个活动集合：

- 身份与资料：`users`、`user_identities`
- 事项与行为：`tasks`、`scenes`、`routines`、`interaction_operations`、`behavior_logs`
- 整理服务：`ai_usage_daily`、`ai_parse_cache`、`ai_quota_whitelist`
- 每日回看：`daily_review_settings`、`daily_review_logs`
- 反馈：`user_feedback`

所有活动集合均通过云函数访问，仓库规则声明客户端 `read:false / write:false`。另有 `auth_challenges`、`account_deletion_requests` 两个当前未写入的预留集合。

## 开始开发

1. 使用微信开发者工具打开仓库根目录 `Jott-miniprogram/`。
2. 确认 `miniprogram/config.js` 指向目标云环境，并在该环境创建活动集合、应用禁读写规则和所需索引。
3. 在四个云函数目录选择“上传并部署：云端安装依赖”，不要把开发机的 `node_modules` 上传；`wx-server-sdk`、`sax` 和兼容性依赖已锁定。
4. 配置目标环境变量，例如 `DEEPSEEK_API_KEY`、`MINIPROGRAM_STATE`；开发即时发送调试另见上线手册。
5. 编译运行。体验版和正式版应使用独立环境，或明确安排数据清理与消息环境切换窗口。

云端集合、索引、超时、触发器和体验/生产步骤详见 [上线与运维](docs/phase1/04-上线与运维.md)。

## 本地验证

```bash
node scripts/verify.js
```

该入口依次执行全量 `node --check` 和 manifest 中的全部业务检查，包括身份与资料、反馈、自助注销、整理服务额度与缓存、语音收尾与状态机、左右滑导航冲突、撤销、场景、分页、每日回看状态、主题、集合规则和依赖锁定。

本地替身检查不能替代真实云环境与真机验证；部署后的规则拒绝、索引查询、定时发送、订阅授权和双端手势仍需按上线手册验收。

## 设计

默认「暖纸」：`#FFF8F3` 背景、`#9B6E35` 主色、`#FCDDBD` 气泡。用户可主动切换「晨光」：`#FAF9F7` 背景、`#465D50` 主色。两套主题只切换颜色变量，字号、间距、圆角和布局保持一致。

## 文档入口

- [文档主索引](docs/README.md)
- [上线与运维](docs/phase1/04-上线与运维.md)
- [最新代码评审](docs/review/Jott-code-review-2026-12-24.md)
- [调试指南](docs/phase1/references/Jott-debugging-guide.md)
- [二阶段计划](docs/phase2/二阶段计划.md)

## 外部文档

- [微信云开发文档](https://developers.weixin.qq.com/miniprogram/dev/wxcloud/basis/getting-started.html)
- [DeepSeek API 文档](https://platform.deepseek.com/api-docs)
