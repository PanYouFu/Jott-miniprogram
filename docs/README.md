# docs 文档主索引

> 一期文档体系于 2026-12-17 重构。当前生效文档只有一个入口：`phase1/`；历史与过程材料见 `archive/`；阶段二见 `phase2/`。

## 新体系地图

```text
docs/
├── phase1/          一期正式文档（唯一主入口）
│   ├── README.md                    总索引
│   ├── 01-功能交互数据逻辑.md        功能文档索引
│   ├── features/                    详细章节 × 7（产品/输入链路/清单/提醒历史/账号/AI/数据模型）
│   └── 04-上线与运维.md              发布链路 + 配置速查 + 故障对照
│   └── private/                     02 学习路线、03 简历与面试（本地私有，.gitignore 不入库）
├── phase2/          阶段二（AI 建议/RAG）+ 阶段三（Flutter APP）
│   ├── README.md                    入口索引
│   └── 二阶段计划.md                 范围、前置条件、技术模块、评测、交付物
├── archive/         一期旧文档与素材的收拢总目录（原文件保留作历史）
└── review/          一期代码评审报告 + 上线准备清单（过程产物，保留备查）
```

## 快速导航

| 我要做什么 | 去哪 |
|---|---|
| 了解产品 / 查功能与数据口径 | [phase1/01-功能交互数据逻辑](phase1/01-功能交互数据逻辑.md)（索引）→ `features/` 章节 |
| 学习（前端→全栈→Agent） | `phase1/private/02-学习路线/`（本地私有，不入库） |
| 写简历 / 准备面试 | `phase1/private/03-简历与面试/`（本地私有，不入库） |
| 发布、排障、配置云端 | [phase1/04-上线与运维](phase1/04-上线与运维.md) |
| 规划阶段二 | [phase2/二阶段计划](phase2/二阶段计划.md) |
| 追溯一期开发过程 / 找旧素材 | [archive/一期旧文档与素材收拢](archive/一期旧文档与素材收拢.md) |
| 回看评审结论与修复记录 | [review/Jott-code-review-2026-12-17](review/Jott-code-review-2026-12-17.md) |

## 动代码前先读

| 想改 | 先读 |
|---|---|
| 首页 / 文字输入 / AI 解析 / 语音 | phase1/features/01、05 |
| 场景清单 / 全部待办 / 待办详情 | phase1/features/02 |
| 提醒 / 历史记录 | phase1/features/03 |
| 用户与资料 / 设置反馈 | phase1/features/04 |
| 数据模型 / 时区 / 索引 | phase1/features/06 |
| 发布与云端配置 | phase1/04 |
| 调试方法 | `1-design/Jott-debugging-guide.md`（常青，保留） |
| 视觉还原 | `1-design/Jott-stitch-mapping.md`（常青，保留） |

## 旧文档处理说明

`0-prd/`、`1-design/`、`2-research/`、`features/` 四个目录仍保留原文件，作为开发过程与设计演进的历史档案，**不再维护**（常青的调试指南与 Stitch 映射除外）。其中与当前代码不一致的口径，以 phase1 文档为准；具体对照见 [archive](archive/一期旧文档与素材收拢.md)。
