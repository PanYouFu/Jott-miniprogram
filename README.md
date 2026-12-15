# Jott（记一下）— AI 场景清单助手

极简的 AI 场景清单小程序。不做任务管理工具，做「记忆外挂」。

## 产品定位

- **随用随记**：打开就一个大按钮，点按打字、长按说话
- **按时提醒**：微信订阅消息 + 可导入系统日历
- **做完即消失**：全部确认后自动归档，不积压
- **AI 加持**：语义拆解 + 时间提取 + 场景归类 +（阶段二）习惯预测

## 阶段规划

| 阶段 | 内容 | 状态 |
|------|------|:---:|
| 阶段一 | 微信小程序 MVP（9页面 + AI 基础能力） | 🔨 开发中 |
| 跨端基础 | 用户与资料：账号、手机号、合并与注销 | 🧱 身份与鉴权基础已实现，其余待逐片实施 |
| AI 稳定性 | 输入输出约束、额度、缓存与成本熔断 | 📋 设计已确认 |
| 阶段二 | AI 习惯学习 + 智能建议 + RAG | 📋 待启动 |
| 阶段三 | Flutter APP + 系统日历 + 锁屏组件 | 📋 待启动 |

## 项目结构

```
Jott-miniprogram/                 # 项目根（唯一 git 仓库，Jott 全家桶）
├── CLAUDE.md                     # 项目约定 + 目录地图（新会话先读）
├── docs/                         # 常青主设计文档（提交）
│   ├── Jott-product-requirements.md
│   ├── Jott-user-identity-and-profile.md
│   ├── Jott-ai-parse-limits-and-cost-protection.md
│   ├── Jott-design-doc.md
│   ├── Jott-interaction-data-model.md
│   ├── Jott-ai-concepts-pseudocode.md
│   ├── f4-scene-checklist/design.md
│   └── features/<feature>/       # per-feature 工作论文（brief/design/blueprint）
├── UI/                           # Stitch 设计草稿（gitignore，磁盘保留供 AI/工具读取）
├── miniprogram/
│   ├── app.js                    # 应用入口（CloudBase 初始化 + 全局数据）
│   ├── app.json                  # 页面注册 + 窗口配置（自定义导航栏）
│   ├── app.wxss                  # 全局样式 + 设计 Token（CSS 变量）
│   ├── pages/
│   │   ├── home/                 # 首页（记一下按钮 + 场景块 + 待办胶囊）
│   │   ├── text-input/           # 文字输入页（打字/粘贴 → AI 解析）
│   │   ├── ai-result/            # AI 解析结果（语音+文字共用）
│   │   ├── scene-empty/          # 场景空状态（引导创建）
│   │   ├── scene-checklist/      # 场景清单（气泡网格 ⇄ 卡片流）
│   │   ├── all-tasks/            # 全部待办（列表 ⇄ 气泡分组）
│   │   ├── task-detail/          # 待办详情气泡（点击即完成）
│   │   ├── history/              # 历史记录（按周归档 + 最近删除）
│   │   └── settings/             # 我的（设置 + 统计 + 场景管理）
│   └── components/               # 可复用组件
├── cloudfunctions/
│   ├── parseUserInput/           # AI 文本拆解（DeepSeek 代理，F2 已交付）
│   └── taskCrud/                 # 待办 CRUD（batchAdd/getByScene/completeTask 等）
└── project.config.json           # 微信开发者工具项目配置
```

## 技术栈

- **前端**：微信小程序原生（WXML + WXSS + JavaScript）
- **后端**：微信云开发 CloudBase（云数据库 + 云函数 + 云存储）
- **AI**：DeepSeek V4 Pro（通过云函数代理，OpenAI 兼容格式）
- **设计**：Stitch 项目 `15847866826445414294`

## 设计系统速览

| Token | 值 | 用途 |
|-------|-----|------|
| `--color-primary` | `#9B6E35` | 主操作按钮、选中态 |
| `--color-bg` | `#fff8f3` | 页面背景 |
| `--color-card` | `#ffffff` | 卡片/气泡背景 |
| `--color-success` | `#006d4a` | 完成状态 |
| `--color-ai` | `#5b6230` | AI 建议标签 |
| `--radius-full` | `9999rpx` | 胶囊/气泡 |
| `--shadow-bubble` | 8rpx blur | 气泡专用阴影 |

## 开始开发

1. 微信开发者工具打开 `Jott-miniprogram/` 目录
2. 确保云开发环境 `cloud1-d2gqzsnkc3928d617` 已开通
3. 部署云函数（`cloudfunctions/` 目录右键 → 上传并部署）
4. 编译运行

## 变更台账

微改档（micro）的改动记录见 [LEDGER.md](LEDGER.md)。

## 相关链接

- [微信云开发文档](https://developers.weixin.qq.com/miniprogram/dev/wxcloud/basis/getting-started.html)
- [DeepSeek API 文档](https://platform.deepseek.com/api-docs)
- [Stitch 设计项目](https://stitch.google.com/)
