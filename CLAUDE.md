# Jott — 项目根(单一仓库)

微信小程序「Jott · 记一下」— AI 场景清单助手("记忆外挂",不是任务管理)。原生小程序(WXML/WXSS/JS)+ 微信云开发。上层 `Jott/` 只是容器(仅 `React-code/` 参考,不入库)。

## 省 token 的工作方式

- 要理解全局/找文档 → 只读 `docs/README.md`(文档分级索引),**别整仓通读**。
- 动具体代码前 → 只读对应 feature 文档(下表)+ 目标文件本身;长文/设计细节放 docs,不进本文件。
- 目标文件路径:页面代码在 `miniprogram/pages/<name>/`(注册于 `miniprogram/app.json`);云函数在 `cloudfunctions/<name>/`。

## 改动前必读(功能 → 文档)

| 想改 | 先读 |
|---|---|
| 首页 / text-input / ai-result 链路(F1/F2) | `docs/features/home/`、`docs/features/f2-text-input/` |
| scene-empty / scene-checklist(F4,已实现) | `docs/features/f4-scene-checklist/` |
| all-tasks 全部待办(F5) | `docs/features/f5-all-tasks/` |
| 新功能 | 走 `/frontend-workflow` 产出 brief → blueprint → 实施 |

## 目录与文档约定

- **文档分级**:`docs/0-prd/`(产品)、`docs/1-design/`(总设计/交互·数据/视觉映射)、`docs/2-research/`(预研)= 常青主文档;`docs/features/<feature>/` = 某期 feature 的全部产出(design/dev/retro/blueprint 同放)。
- **视觉**:Stitch 草稿在 `UI/`(gitignore,磁盘在、可读);映射见 `docs/1-design/Jott-stitch-mapping.md`;设计 Token 在 `miniprogram/app.wxss`(CSS 变量)。
- 常青文档才放主层,feature 文档一律进 `features/<feature>/`,别在别处开 specs 目录。

## 技术栈 / 门禁

- 原生小程序,仓库无 npm 级 typecheck/lint/test → `manifest.json` commands 留空,gate 报 "no command configured" 不判失败;验证靠人工走查 + 代码审查。小程序本体难用 Playwright,`UI/` 的 HTML 原型可走查交互。
- harness 锚点 `FW_REPO=本目录`(见 `~/.zshrc`,可 `--repo` 覆盖);机制脚本在 `~/.claude/skills/frontend-workflow/harness/`。
