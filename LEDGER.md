# 变更台账

微改档（micro）的改动记录。标准档/简化档的产物在 `docs/features/<feature>/`，不重复记在这里。

| 日期 | feature | 档位 | 改了什么 | 怎么验的 |
|---|---|---|---|---|
| 2026-10-28 | f2-p0-fixes | micro | `ai-result` 入库前把 AI 返回的中文场景名归一化为场景 id（goout/work/shop）；`taskCrud.getByScene` 改为返回 pending+done 全部未删除任务，并显式排序（pending 优先，同状态按 created_at 升序） | `node --check` 语法检查；场景映射 9 个用例 + 排序 4 条数据逻辑脚本全通过；微信开发者工具真机走查待做 |
