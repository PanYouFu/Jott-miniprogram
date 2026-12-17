# docs 文档索引 — 分级地图

> 阅读顺序 = 编号顺序(L0 产品 → L1/L2 总设计 → L3 视觉)。横向的 `2-research/` 是 AI 技术预研支线。
> **动代码前**,先读对应 `features/<feature>/` 里的当期文档。

## 文档分层(怎么放新文档)

| 层 | 放哪 | 内容 | git |
|---|---|---|---|
| L0 | `0-prd/` | 产品需求(PRD) | ✅ |
| L1–L3 | `1-design/` | 总设计 / 交互·数据详设 / 视觉·Stitch 映射 | ✅ |
| — | `2-research/` | 技术预研(AI 等,横向参考) | ✅ |
| 当期 | `features/<feature>/` | 每期 feature 的 design → dev → retro → blueprint,同功能同目录 | ✅ |

**约定**:跨功能、长期有效的 → 上面四层;某一次迭代的过程产出 → `features/<feature>/`。文件名稳定、不轻易搬;每份文档顶部保留元信息行 `> 层级:… | 状态:… | 日期`。

## 文档清单

| 层 | 文档 | 一句话 | 状态 |
|---|---|---|---|
| L0 | `0-prd/Jott-product-requirements.md` | PRD:定位 / 核心概念 / 11 屏 / 分阶段功能 | 进行中(部分交付) |
| L0 | `0-prd/Jott-user-identity-and-profile.md` | 主功能：跨端账号、身份、资料、手机号、合并与注销 | 设计已确认；身份、资料和业务 `uid` 切换已完成；手机号/合并/注销暂停 |
| L0 | `0-prd/Jott-ai-parse-limits-and-cost-protection.md` | 主功能：AI 输入输出约束、额度、缓存与成本熔断 | 本地实现完成，待部署与真实环境验证 |
| L1 | `1-design/Jott-design-doc.md` | 总设计:产品定位、场景生命周期、交互总览 | 设计完成 |
| L2 | `1-design/Jott-interaction-data-model.md` | 页面交互详设 + 数据模型 + 手势语义表 | 待打磨 |
| L3 | `1-design/Jott-stitch-mapping.md` | Stitch 设计稿 ↔ 本地 `UI/` 映射与读取优先级 | 工具索引 |
| — | `1-design/Jott-backlog.md` | 非当期待办池（走查/反馈里「先记下」的事项） | 持续维护 |
| L1 | `1-design/Jott-app-companion-plan.md` | 下一大阶段：小程序 + 伴随 APP 的方向与范围 | 方向与账号体系已定，待立项 |
| L1 | `1-design/Jott-debugging-guide.md` | 小程序调试：模拟器断点 / 云函数本地调试 / 真机 / 订阅授权 | 常青 |
| — | `2-research/Jott-ai-concepts-pseudocode.md` | AI 预研:prompt / function-calling / RAG / agent | 参考 |
| — | `review/Jott-code-review-2026-12-17.md` | 一期全量代码评审：P0/P1/P2 问题、优点、验证记录 | P0 已修复，待走查 |
| — | `review/Jott-release-checklist-2026-12-17.md` | 一期上线清单：备案/隐私/环境/集合/索引/云函数/发布包/监控 | 待执行 |
| — | `phase2/README.md` | 阶段二资料索引入口（正式收拢待文档重构） | 索引先行 |
| F1 | `features/home/Jott-dev-home.md` | 首页研发文档(组件树/数据流/动画) | 已完成 |
| F2 | `features/f2-text-input/Jott-dev-f2-text-input-ai-result.md` | 文字输入 → AI 解析 → ai-result 研发文档 | 已完成 |
| F2 | `features/f2-text-input/Jott-dev-f2-retrospective.md` | F2 复盘(关键决策与教训) | 完成 |
| F3 | `features/f3-voice/design.md` | 语音输入：WechatSI、呼吸反馈、上滑取消与统一语音服务 | 已完成（P5 真机验收通过） |
| F4 | `features/f4-scene-checklist/design.md` | 场景清单标准设计（清单生命周期/数据模型/交互/云函数） | 已完成（P5 验收通过） |
| F5 | `features/f5-all-tasks/design.md` | 全部待办：时间线分组、列表/气泡双模式、完成撤销与清单关闭 | 已完成（P5 验收通过） |
| F6 | `features/f6-task-detail/design.md` | 待办详情浮层：全局入口、点气泡完成、编辑/硬删除 | 已完成（P5 验收通过） |
| F7 | `features/f7-reminders/design.md` | 订阅摘要提醒：我的页/提醒弹窗/首页引导卡/定时摘要 | 已完成（P5 验收通过） |
| F8 | `features/f8-history/design.md` | 历史记录：7 天冷却、自然月分组、只读轻列表与分页 | 已完成（P5 验收通过） |
| — | `features/user-identity-profile/implementation-plan.md` | 用户与资料：分片实施顺序、数据/鉴权契约、各片验收与上线门禁 | 切片 1/2/4 已完成并验证；切片 3/5/6 暂停 |
| — | `features/ai-cost-behavior/blueprint.md` | AI 解析成本保护 + 第一层无原文行为事件 | 本地实现与门禁通过，待部署与真机验证 |
| — | `features/ai-cost-behavior/time-budget.md` | AI 解析超时预算（20 秒上限）、缓存/并发锁、错误对照与排障 | 当前实现说明 |
| — | `features/settings-feedback-about/blueprint.md` | 设置页关于 Jott、150 字反馈建议与 user_feedback 落库 | 本地实现与门禁通过，待部署与真机验证 |

## 改动前阅读指引(代码 ↔ 文档)

| 想改 | 先读 |
|---|---|
| 首页 / text-input / ai-result 链路 | `features/home/`、`features/f2-text-input/`、`1-design/Jott-design-doc.md` |
| 语音输入(F3) | `features/f3-voice/` |
| scene-empty / scene-checklist(F4) | `features/f4-scene-checklist/` |
| all-tasks / 日期分组(F5) | `features/f5-all-tasks/` |
| 提醒设置 / 首页提醒卡 / 定时摘要(F7) | `features/f7-reminders/` |
| history 历史记录(F8) | `features/f8-history/` |
| 用户 / 登录 / 资料 / 手机号 / 账号合并与注销 | `0-prd/Jott-user-identity-and-profile.md` |
| 用户与资料的排期、切片边界和上线顺序 | `features/user-identity-profile/implementation-plan.md` |
| AI 输入输出限制 / 额度 / 缓存 / 成本保护 | `0-prd/Jott-ai-parse-limits-and-cost-protection.md` |
| 调试 / 断点 / 云函数本地调试 | `1-design/Jott-debugging-guide.md` |
| 视觉还原 / 找设计稿 | `1-design/Jott-stitch-mapping.md` → `UI/`(gitignore,磁盘在) |
| 全局样式 / 设计 Token | `miniprogram/app.wxss`(CSS 变量) |
