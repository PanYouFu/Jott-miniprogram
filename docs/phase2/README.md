# 阶段二资料索引

> 层级：阶段二收拢入口 | 状态：索引先行，正式收拢待文档重构（一期代码定稿后） | 日期：2026-12-17

这是阶段二（AI 习惯学习 + 智能建议 + RAG，及随后的跨端 APP）的**入口索引**。当前阶段二没有独立目录，相关材料散落在常青文档和 feature 文档里。这里先建立唯一入口，把已有材料的位置和状态固定下来；等一期代码定稿、做文档重构时，会把下面这些内容正式收拢/摘编进本目录，届时索引指向新文件。

## 一、阶段二的范围与状态

| 主题 | 现状 | 材料位置 |
|---|---|---|
| 阶段二总目标（AI 习惯学习、智能建议、RAG） | 已定义，未启动 | `../0-prd/Jott-product-requirements.md` 第四章（AI-1~AI-5、4.7 交付物） |
| 阶段三（Flutter APP + 系统日历 + 锁屏组件） | 方向已定 | 同上第五章；`../1-design/Jott-app-companion-plan.md` |
| 账号体系（手机号、账号合并与注销） | 身份/资料/业务 uid 已完成；手机号、合并、注销**暂停** | `../0-prd/Jott-user-identity-and-profile.md`；`../features/user-identity-profile/implementation-plan.md`（切片 3/5/6 暂停） |
| 行为数据采集（阶段二的数据底座） | 一期已埋点：add/done/restore/edit/delete/skip/ai_review，不存原文 | `../0-prd/Jott-product-requirements.md` 220 行起；`../features/ai-cost-behavior/blueprint.md` |
| AI 技术预研（prompt/function-calling/RAG/agent） | 参考文档 | `../2-research/Jott-ai-concepts-pseudocode.md` |
| 非当期待办池（走查遗留、配额关注等） | 持续维护 | `../1-design/Jott-backlog.md` |

## 二、启动阶段二前需要先解决的一期遗留

- 代码评审 P0/P1 修复（见 `../review/Jott-code-review-2026-12-17.md`）。
- `behavior_logs` / `ai_parse_cache` 无物理清理（P1-8）：阶段二之前先定 TTL 或清理任务，否则学习数据与缓存混着膨胀。
- 手机号与账号合并是否重启：取决于是否先做 APP 端（阶段三），启动阶段二前重新确认一次即可。

## 三、阶段二立项时应产出的文档（预告）

正式启动时，按一期惯例在 `docs/features/<feature>/` 下逐功能产出 brief/design/blueprint，并同步更新本索引；总计划文档建议定稿在 `docs/phase2/` 下（计划、范围、切片顺序），这也是文档重构时本目录要承载的内容。
