# Jott — 项目根(单一仓库)

微信小程序「Jott · 记一下」— AI 场景清单助手("记忆外挂",不是任务管理)。原生小程序(WXML/WXSS/JS)+ 微信云开发。上层 `Jott/` 只是容器(仅 `React-code/` 参考,不入库)。

## 省 token 的工作方式

- 要理解全局/找文档 → 只读 `docs/README.md`(文档分级索引),**别整仓通读**。一期正式文档在 `docs/phase1/`(功能索引 + `features/` 详细章节 + 上线运维),旧文档已归档到 `docs/archive/`,阶段二在 `docs/phase2/`。`docs/phase1/private/` 是用户私有材料,**已被 .gitignore,任何情况下都不要 add/commit 它**(加密打包走 `scripts/docs-private.sh pack`)。
- 动具体代码前 → 只读对应 feature 文档(下表)+ 目标文件本身;长文/设计细节放 docs,不进本文件。
- 目标文件路径:页面代码在 `miniprogram/pages/<name>/`(注册于 `miniprogram/app.json`);云函数在 `cloudfunctions/<name>/`。

## 改动前必读(功能 → 文档)

| 想改 | 先读 |
|---|---|
| 首页 / text-input / ai-result 链路(F1/F2) | `docs/features/home/`、`docs/features/f2-text-input/` |
| 语音输入(F3) | `docs/features/f3-voice/` |
| scene-empty / scene-checklist(F4,已实现) | `docs/features/f4-scene-checklist/` |
| all-tasks 全部待办(F5) | `docs/features/f5-all-tasks/` |
| task-detail 待办详情(F6) | `docs/features/f6-task-detail/` |
| 提醒设置 / 首页提醒卡 / 定时摘要(F7) | `docs/features/f7-reminders/` |
| history 历史记录(F8) | `docs/features/f8-history/` |
| 用户 / 登录 / 资料 / 手机号 / 账号合并与注销 | `docs/0-prd/Jott-user-identity-and-profile.md` |
| AI 输入输出限制 / 额度 / 缓存 / 成本保护 | `docs/0-prd/Jott-ai-parse-limits-and-cost-protection.md` |
| 新功能 | 先按边界选工作流：纯前端走 `frontend-workflow`；纯后端走 `backend-workflow`；同时改变客户端、共享契约/数据或发布顺序走 `fullstack-workflow`。三者共用 `workflow-core` 与 `.claude/workflow/<feature>/`，并都可通过 Codex / Claude Code 调用；不能因主要代码在服务端就把跨端任务降成纯后端 |

## 推进方式（用户 2026-11-12 定）

- 标准档仍走 P1–P5，但一期拆成 **2–3 个可独立验收的垂直切片**；每片单独自测 → 3–5 条真机确认 → 一次提交，再进下一片。
- 共享层重构（队列、布局、工具等）单独成片或单独提交，不和功能切片混在一起。
- **六类决策必须先问用户，不得自行默认**：产品语义、范围边界、交互/手势、数据/兼容、风险取舍、不可逆/对外。只有用户明确说「你定」时才用默认值。
- 实现细节（文件拆分、命名、测试桩、可逆小样式、图标选型）由 Claude 决定，在切片说明里标注。
- 拆分信号：一个 P4 要动 3 个以上组件、2 个以上视图，或 diff 超过约 800 行。

## 目录与文档约定

- **文档分级**:`docs/0-prd/`(产品)、`docs/1-design/`(总设计/交互·数据/视觉映射)、`docs/2-research/`(预研)= 常青主文档;`docs/features/<feature>/` = 某期 feature 的全部产出(design/dev/retro/blueprint 同放)。
- **视觉**:Stitch 草稿在 `UI/`(gitignore,磁盘在、可读);映射见 `docs/1-design/Jott-stitch-mapping.md`;设计 Token 在 `miniprogram/app.wxss`(CSS 变量)。
- 常青文档才放主层,feature 文档一律进 `features/<feature>/`,别在别处开 specs 目录。

## 技术栈 / 门禁

- 原生小程序，无 npm 级 lint/build。`manifest.json` 已配真实门禁：`typecheck`（全量 `node --check`）+ `unit`（`scripts/check-f4.js && check-f5.js`）；`lint` 留空。验证仍以真机走查 + 代码审查为主。小程序本体难用 Playwright，`UI/` 的 HTML 原型可走查交互。
- harness 锚点 `FW_REPO=本目录`(见 `~/.zshrc`,可 `--repo` 覆盖);共享机制在 `~/.agents/skills/workflow-core/`，三个 profile 的脚本分别在其同名目录的 `harness/`，Claude Code 通过 `~/.claude/skills/` 软链使用同一份文件。
