# 阶段二资料索引

> 层级：阶段二收拢入口 | 状态：已收拢为计划文档 | 日期：2026-12-17

这是阶段二（AI 习惯学习 + 智能建议 + RAG，及随后的跨端 APP）的**入口索引**。散落在常青文档里的二期材料已摘编收拢到 [二阶段计划](二阶段计划.md)，作为立项和推进的唯一正式文档。

## 一、阶段二的范围与状态

| 主题 | 现状 | 材料位置 |
|---|---|---|
| 阶段二总目标（AI 习惯学习、智能建议、RAG） | 已定义，未启动 | `../history/prd/Jott-product-requirements.md` 第四章（AI-1~AI-5、4.7 交付物） |
| 阶段三（Flutter APP + 系统日历 + 锁屏组件） | 方向已定 | 同上第五章；`../history/design/Jott-app-companion-plan.md` |
| 账号体系（手机号、账号合并与注销） | 身份/资料/业务 uid 已完成；手机号、合并、注销**暂停** | `../history/prd/Jott-user-identity-and-profile.md`；`../history/features/user-identity-profile/implementation-plan.md`（切片 3/5/6 暂停） |
| 行为数据采集（阶段二的数据底座） | 一期已埋点：add/done/restore/edit/delete/skip/ai_review，不存原文 | `../history/prd/Jott-product-requirements.md` 220 行起；`../history/features/ai-cost-behavior/blueprint.md` |
| AI 技术预研（prompt/function-calling/RAG/agent） | 参考文档 | [参考-AI概念与预研](参考-AI概念与预研.md) |
| 非当期待办池（走查遗留、配额关注等） | 持续维护 | `../history/design/Jott-backlog.md` |

## 二、启动阶段二前需要先解决的一期遗留

- 代码评审 P0/P1 修复（见 `../review/Jott-code-review-2026-12-17.md`）。
- `behavior_logs` / `ai_parse_cache` 无物理清理（P1-8）：阶段二之前先定 TTL 或清理任务，否则学习数据与缓存混着膨胀。
- 手机号与账号合并是否重启：取决于是否先做 APP 端（阶段三），启动阶段二前重新确认一次即可。

## 三、阶段二立项时应产出的文档（预告）

正式启动时，按一期惯例在 `docs/history/features/<feature>/` 下逐功能产出 brief/design/blueprint，并同步更新本索引；正式计划与范围持续维护在本目录的 [二阶段计划](二阶段计划.md)。

## 四、材料出处对照

| 主题 | 原文档 | 现去向 |
|---|---|---|
| 阶段目标/前置条件/能力/技术模块/评测/交付物 | `../history/prd/Jott-product-requirements.md` 第四、五章 | [二阶段计划](二阶段计划.md) 1–7 节 |
| 伴随 APP 方向与账号体系 | `../history/design/Jott-app-companion-plan.md` | [二阶段计划](二阶段计划.md) 第 8 节 |
| 暂停切片与待办池 | `../history/prd/Jott-user-identity-and-profile.md`、`../history/design/Jott-backlog.md` | [二阶段计划](二阶段计划.md) 第 8 节 |
| AI 技术预研 | [参考-AI概念与预研](参考-AI概念与预研.md) | 立项时参考 |
