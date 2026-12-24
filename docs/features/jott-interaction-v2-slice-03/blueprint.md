# Slice 03 首页主循环 · 实施方案（已实施，待真机验证）

依据 [范围](brief.md)、[视觉与交互定稿](design.md)、[数据契约](../../phase1/features/07-交互v2数据契约.md)。沿用原生微信小程序、现有身份会话、云函数与 WechatSI。按三段实现并验收，每段先写失败用例，再实现并复跑。

## Scope budget

文件路径以下以 miniprogram/ 为根。仅改 pages/home/index.{js,json,wxml,wxss}、pages/settings/index.{js,wxml} 的场景入口、app.json 的场景管理路由、下列组件和工具。组件和新页面均使用 index.js、index.json、index.wxml、index.wxss。局部注册组件。共用颜色沿用 app.wxss，新增尺寸只在使用处定义。

仓库根下补充 scripts/check-home-loop.js、scripts/check-capture-sheet.js、scripts/check-item-sheet.js、scripts/check-scene-manage.js 和 scripts/fixtures/ 中的页面替身，更新 scripts/check-f3.js、check-f7.js 的旧首页断言，保留旧页面独立测试。接入 .claude/workflow/manifest.json 的 unit，更新 docs/phase1/features/01、02、03 章及本目录进度。

不改服务端、身份、权限、依赖、数据结构或其他页面流程。不部署。新增授权、改契约、扩大跨页重构或改变手势先确认。全部、历史、回看与旧路由清理另片处理。

## 架构取舍

- 首页持有选中场景、当前列表、分页游标、请求序号和唯一撤销条。记录与详情只管理各自草稿；同时只展开一个面板。按 taskId 更新，禁止按数组下标响应迟到操作。
- 旧 bubble-grid、card-flow 和 task-detail-sheet 仍被旧清单与全部页引用，旧气泡轻点会完成，旧详情使用提醒时间。新建 memory-item 和 item-sheet，避免让同一组件同时维护相反手势。保留原图标、语音会话和底部面板交互经验。后续全部页复用新组件。
- 旧 utils/parse-input.js 仅按文本缓存，无法区分用户与场景。新记录流直接请求 parse，缓存交给已按用户、场景版本隔离的服务端。所有业务写入将首次请求与 requestId 一起保存在当前操作中，结果未知只重试原请求，不把正文写日志或持久化。
- 首页内切换场景，记录和详情同层。场景管理有首页与我的两个入口，复用一个独立 pages/scene-manage/index，返回时刷新。仅用户手选的展示偏好按账号与场景 ID 本地保存。

## 一、首页和场景 · home

- [x] 先运行 node scripts/check-home-loop.js。模拟无数据、有五条、六条、空场景、跨日、账号变化、慢响应覆盖和加载失败。旧首页依赖固定场景，首次应无法通过空态断言。
- [x] utils/interaction-api.js 统一调用 wx.cloud.callFunction，解包 success/data，传递 code 和 retryable。读取 getHomeView、getScenes，场景用 getSceneView 按 nextCursor 续取。用户切换时清空旧结果。首页在 onShow 与跨 UTC+8 零点后刷新，忽略过时请求。版本冲突从第一页重取。
- [x] pages/home 重建布局。全局空首页不渲染场景栏和加号，仍可无场景直接记录。场景栏只展示当前有事项的场景，选中场景清空后回到「现在」；完整场景目录继续用于归类编辑。移除首页三档提醒、预设场景和旧跳页调用，保留我的、全部及键盘与胶囊避让。
- [x] utils/scene-layout.js 用实测内容矩形计算圆心和直径，组件 components/memory-item 仅负责单条渲染与手势。首选按 total 判断 1–5 条气泡、6 条起列表，用户手选优先。五条取短边的 39%，上二中一下二，标题最多两行，短屏先收装饰图标。圆形命中按距离判定，避免方形热区重叠。无足够空间时纵向滚动。
- [x] 对照 design.md 九组尺寸复测。五条全部可见、无相交、末条和主按钮有间隔。覆盖长标题、时间和每天同时出现。手选气泡超过五条可滚动，换场景后记住选择。

## 二、同层记录 · capture，依赖 home

- [x] node scripts/check-capture-sheet.js 先测文字与语音同入口、普通与日常预选、取消后迟到响应、解析失败、批量重复点击和超时重试。
- [x] components/capture-sheet 管理输入、处理、确认、失败和正在保存。复用 utils/voice.js 与 voice-capture，收起键盘后原处整理。语音失败回文字，主动粘贴才访问剪贴板。使用 parseUserInput 的 parse，携带 text、source 及可选 sceneId。
- [x] components/item-fields 复用内容、计划时间、场景和每天字段，记录层另支持提案修改和未归类。保留批内稳定 clientItemId，同提案同步定义。超过 500 字保留编辑，空白与非法字段阻止提交。多条内部滚动，底部主操作常驻。
- [x] commitReview 成功回原视角，按返回 taskIds 高亮可见新事项。保存失败保留草稿，结果不明复用原请求，刷新失败只重读。保留 recordAiReview 匿名行为上报，不阻断保存。
- [x] 复跑本段和上一段脚本，核对脚本 check-f3 的语音拒绝、手势取消与识别失败仍有效。

## 三、详情、完成与场景管理 · actions，依赖 capture

- [x] 运行 node scripts/check-item-sheet.js，覆盖取消、开启或关闭重复同时改时间、删除确认、同毫秒完成两条、撤销到期及慢响应。
- [x] components/item-sheet 从 getItem 初始化独立草稿，复用 item-fields。有修改时只提供取消与保存，updateItem 一次传 revision 与 patch.routine 等变更。未修改时可完成或删除，deleteItem 携带 revision。删除日常明确停止未来重复。
- [x] memory-item 点按与右滑互斥，左滑和纵向移动不写入。详情完成与右滑调用同一 completeItem。按服务端 undoUntil 显示唯一撤销条，restoreItem 与离页 confirmCompletion 均带 taskId、completionId。失败刷新原位，不允许旧请求覆盖新目标。
- [x] 运行 node scripts/check-scene-manage.js。首页有记录时的「＋」及我的入口共用管理页。createScene、updateScene、reorderScenes 处理新增、改名、图标、完整排序。合并先 getSceneMergePreview，显示当前、正式历史和活跃模板数，mergeScene 带 sceneRevision 和 previewKey。冲突后重新预览并确认。deleteScene 明确迁移目标与历史语境。
- [x] 验证管理返回后改名保留选择、合并切到目标、删除回现在。更新旧首页测试，保留其他页面及账号回归。

## 验证和交付

每段按依赖顺序执行，先检查专项脚本，再运行前端 gates.sh --phase p4，最后运行 gates.sh --phase p5 --tail 60 与 git diff --check。按段记录实际改动和验收结果，独立提交。小程序用本地替身核对布局和响应，无可用环境时标明缺口。真实云函数切换前不可发布新首页。

真机走查分三组，每组都需记录设备、可用尺寸和结果。

1. 空首页无场景入口，常见手机五条完整，六条切列表，手选后重开保留。
2. 键盘与语音切换，长文和多条滚动，AI 失败保留原话，弱网保存无重复。
3. 点按与右滑分流、连续完成撤销、重复编辑、场景合并冲突与删除迁移。

## 本地实施记录（2026-12-22）

- **home**：pages/home 改用 getHomeView、getSceneView、getScenes，统一当前池、场景完整分页、气泡/列表偏好和跨日刷新。空首页不渲染「现在」和场景栏。移除固定场景、三档提醒及首页旧跳转。
- **capture**：capture-sheet、item-fields、capture-draft 接入 parse 与 commitReview。覆盖语音/文字、日常预选、AI 提案合并改名、逐条增删编辑、按原话保存、超长内容编辑、失效场景清理和原请求重试。
- **actions**：item-sheet 一次保存内容、时间、场景和重复，冲突保留草稿并载入最新版本核对；memory-item 轻点打开详情、右滑完成。scope 页面完成创建、改名、图标、排序、合并预览及删除迁移。首页按 completionId 保留唯一撤销条，离页确认。
- **门禁**：typecheck 与 unit 通过；新增 check-home-loop、check-capture-sheet、check-item-sheet、check-scene-manage，全部纳入 manifest。旧 check-f3、check-f7 只迁移已替换的首页断言，其余页面继续独立验证。
- **尚未验证**：未部署云端、未接入真机。开发者工具命令可启动，但自动化连接在页面重载时超时，未取得可交互截图或真机尺寸读数。九组尺寸为布局函数与本地静态预览的测量，微信胶囊、键盘、手势与滚动竞争、语音授权和弱网需真机走查。全部、历史、每日回看和我的其余入口仍归后续切片。
