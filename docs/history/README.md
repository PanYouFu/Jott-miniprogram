# 一期旧文档与素材收拢

> 层级：归档 | 状态：历史档案，不再维护 | 日期：2026-12-17
> 目的：把一期开发过程留下的文档和素材收拢成一份总目录。当前生效的文档以 [phase1](../phase1/README.md) 为准；本文件只用于溯源。

## 一、收拢原则

1. 原文件保留在磁盘与 git 历史中，**不移动、不删除**（避免断链和丢失溯源）；本文件是它们的唯一入口。
2. 主索引（`docs/README.md`）不再展开旧文档细节，只指向 phase1 / history / phase2 / review。
3. 旧文档里与当前代码冲突的内容，以「去向」列声明最新口径。

## 二、文档总目录

| 位置 | 内容 | 状态 | 去向 |
|---|---|---|---|
| `docs/history/prd/Jott-product-requirements.md` | 产品需求：定位、11 屏、阶段一/二/三 | 阶段一已交付 | 功能口径 → phase1/features/；阶段二/三 → phase2/二阶段计划 |
| `docs/history/prd/Jott-user-identity-and-profile.md` | 账号、身份、资料、手机号、合并与注销 | 身份/资料/业务 uid 已完成，手机号/合并/注销暂停 | 已完成部分 → phase1/features/04；暂停部分 → phase2 |
| `docs/history/prd/Jott-ai-parse-limits-and-cost-protection.md` | AI 输入输出约束、额度、缓存、熔断 | 已实现；超时口径已按 20 秒修订 | phase1/features/05、phase1/04-上线与运维 |
| `docs/history/design/Jott-design-doc.md` | 总设计：定位、场景生命周期、交互 | 设计完成 | phase1/features/00 |
| `docs/history/design/Jott-interaction-data-model.md` | 交互详设 + 数据模型 + 手势语义 | 已实现，待打磨的部分并入 phase1/features/06 | phase1/features/06 |
| `docs/phase1/references/Jott-stitch-mapping.md` | Stitch 设计稿 ↔ 本地 `UI/` 映射 | 工具索引 | 保留原处，做视觉还原时用 |
| `docs/phase1/references/Jott-debugging-guide.md` | 模拟器断点/云函数调试/真机/订阅授权 | 常青 | 保留原处，phase1/02 引用 |
| `docs/history/design/Jott-backlog.md` | 非当期待办池 | 持续维护 | phase2/README 引用 |
| `docs/history/design/Jott-app-companion-plan.md` | 小程序 + 伴随 APP 方向 | 待立项 | phase2/二阶段计划 |
| `docs/phase2/参考-AI概念与预研.md` | AI 预研：prompt/function-calling/RAG/agent | 参考 | phase1/private/02 学习线三引用 |
| `docs/history/features/home/` | 首页研发文档 | 已完成 | phase1/features/01 |
| `docs/history/features/f2-text-input/` | 文字输入研发文档 + 复盘 | 已完成 | phase1/features/01；复盘是面试素材 |
| `docs/history/features/f3-voice/` | 语音输入 | P5 真机验收通过 | phase1/features/01 |
| `docs/history/features/f4-scene-checklist/` | 场景清单 | P5 验收通过 | phase1/features/02 |
| `docs/history/features/f5-all-tasks/` | 全部待办 | P5 验收通过 | phase1/features/02 |
| `docs/history/features/f6-task-detail/` | 待办详情浮层 | P5 验收通过 | phase1/features/02 |
| `docs/history/features/f7-reminders/` | 订阅提醒（含内容口径修订） | P5 验收通过 | phase1/features/03、phase1/04-上线与运维 |
| `docs/history/features/f8-history/` | 历史记录 | P5 验收通过 | phase1/features/03 |
| `docs/history/features/user-identity-profile/` | 身份资料实施计划与切片 | 切片 1/2/4 完成，3/5/6 暂停 | phase1/features/04、phase2 |
| `docs/history/features/ai-cost-behavior/` | 成本保护 + 无原文行为记录 | 已实现并部署 | phase1/features/05 |
| `docs/history/features/settings-feedback-about/` | 设置/反馈/关于 | 已实现并部署 | phase1/features/04 |
| `docs/review/` | 一期代码评审 + 上线清单 | 评审报告保留（含修复记录），上线清单被 phase1/04 吸收 | phase1/04、本文件 |
| `LEDGER.md` | 微改档台账 | 持续 | 仓库根 |
| `CLAUDE.md` / `README.md`（仓库根） | 项目约定、目录地图 | 有效，README 技术栈部分已随修复更新 | 仓库根 |

## 三、素材总目录

| 位置 | 内容 | 用途 | 状态 |
|---|---|---|---|
| 仓库根 `figma-*.png`（17 张） | Figma 设计截图 | 视觉参考快照 | 归档保留；正式设计稿在 Stitch |
| 仓库根 `f4-layout-375.png` | F4 气泡布局坐标稿 | bubble-layout 槽位来源 | 已固化进代码 |
| `UI/`（gitignore） | Stitch 草稿与 HTML 原型 | AI/工具读取、交互走查 | 磁盘保留 |
| `React-code/`（仓库外层，未入库） | React + Vite 原型 | 早期交互原型 | 仅参考，不进小程序 |
| `Jott-miniprogram/images/jott_logo.png` | Logo | 小程序资源 | 在用 |

## 四、关键结论摘录（旧文档里仍值得记的）

- **F2 复盘教训**：AI 返回的中文场景名必须归一化为场景 id 再入库，否则写进永远查不到的场景；入库要显式排序，不依赖数据库顺序。
- **F3 语音配额**：同声传译全站共享 3 万条/天、250 条/分钟，约 1 万 DAU 且人均 3 次时基本无余量，接近阈值需向官方申请扩容。
- **F7 内容口径**：提醒只发「当前全部未完成待办」摘要，不做时间窗口过滤；skipped/failed 后改档位时间允许当天重试。
- **AI 超时历史**：3 秒 →（误判为个人版上限）→ 20 秒嵌套预算，详见 phase1/01 第 11 节。
