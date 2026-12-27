# docs 文档主索引

> 目录分层：`phase1`（当前生效）→ `phase2`（未来计划）→ `history`（历史档案）→ `review`（过程产物）。新会话只读本文件 + 对应目录，不整仓通读。

## 目录地图

```text
docs/
├── phase1/                一期正式文档（当前生效，唯一主入口）
│   ├── README.md                   总索引与私有文档说明
│   ├── 01-功能交互数据逻辑.md        功能文档索引
│   ├── features/                   详细章节 × 7（产品全局/输入链路/清单待办/提醒历史/账号资料/AI解析/数据模型）
│   ├── references/                 常青工具文档（调试指南、Stitch 映射）
│   ├── 04-上线与运维.md             发布链路 + 云端配置速查 + 故障对照
│   └── private/                    02 学习路线、03 简历与面试（本地私有，.gitignore 不入库）
├── phase2/                阶段二与阶段三
│   ├── README.md                   入口索引
│   ├── 二阶段计划.md                范围/前置条件/技术模块/评测/交付物
│   └── 参考-AI概念与预研.md          prompt/function-calling/RAG/agent 预研
├── history/               一期开发过程档案（只读，不再维护）
│   ├── README.md                   旧文档与素材收拢总目录（含去向对照）
│   ├── prd/                         产品需求（阶段一/二/三）
│   ├── design/                      总设计/交互·数据/待办池/伴随 APP
│   └── features/                    F1–F8 等 feature 过程文档（brief/design/blueprint）
└── review/                一期代码评审报告 + 上线准备清单（过程产物，保留备查）
```

## 快速导航

| 我要做什么 | 去哪 |
|---|---|
| 了解产品 / 查功能与数据口径 | [phase1/01](phase1/01-功能交互数据逻辑.md) → `features/` 章节 |
| 调试方法 / 视觉还原 | [phase1/references/](phase1/references/) |
| 体验版/生产版准备、排障、配置云端 | [phase1/04-上线与运维](phase1/04-上线与运维.md) |
| 学习（前端→全栈→Agent） | `phase1/private/02-学习路线/`（本地私有，不入库） |
| 写简历 / 准备面试 | `phase1/private/03-简历与面试/`（本地私有，不入库） |
| 规划阶段二 | [phase2/二阶段计划](phase2/二阶段计划.md) |
| 追溯一期过程 / 找旧素材 | [history/README](history/README.md) |
| 查看一期重构后的最新评审与优化优先级 | [review/Jott-code-review-2026-12-24](review/Jott-code-review-2026-12-24.md) |
| 回看第一轮评审与修复记录 | [review/Jott-code-review-2026-12-17](review/Jott-code-review-2026-12-17.md) |
| 查看本次交互重构 | [讨论记录](review/Jott-交互重构讨论记录-2026-12-18.md) / [交互定稿](review/Jott-交互逻辑定稿-2026-12-18.md) / [Stitch 提示词](review/Jott-Stitch提示词-2026-12-18.md) |
| 继续交互重构实现 | [交接稿](review/Jott-交互重构交接-2026-12-18.md) / [v2 实现路线图](superpowers/plans/2026-12-18-jott-interaction-v2-roadmap.md) |
| 继续设计复用核对清单与手机日历提醒 | [需求交接](review/Jott-复用核对清单与手机日历提醒-需求交接-2026-12-26.md) |
| 查看入口更名与引导展示次数 | [确认与实现记录](review/Jott-入口更名与引导展示次数-2026-12-27.md) |
| 查看日历流程优化 01：明确时间选择 | [优化记录](review/Jott-日历优化01-明确时间选择-2026-12-27.md) |
| 查看日历流程优化 02：保存后的衔接 | [优化记录](review/Jott-日历优化02-保存后的衔接-2026-12-27.md) |
| 查看日历流程优化 03：结果层并发互斥 | [优化记录](review/Jott-日历优化03-结果层并发互斥-2026-12-27.md) |

## 动代码前先读

| 想改 | 先读 |
|---|---|
| 首页 / 文字输入 / AI 解析 / 语音 | phase1/features/01、05 |
| 场景清单 / 全部待办 / 待办详情 | phase1/features/02 |
| 提醒 / 历史记录 | phase1/features/03 |
| 用户与资料 / 设置反馈 | phase1/features/04 |
| 数据模型 / 时区 / 索引 | phase1/features/06 |
| 发布与云端配置 | phase1/04 |
| 某 feature 的历史决策与复盘 | history/features/<feature>/（先查 history/README 的对照表） |

## 维护约定

- 代码行为变化 → 改 phase1 对应章节；历史文档**只读不维护**（发现口径冲突以 phase1 为准）。
- 新功能的正式口径只进 phase1 或 phase2；过程产物（brief/design/blueprint）沿用惯例放 `history/features/<feature>/`，结束后在 history/README 登记去向。
