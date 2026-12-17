# F3 语音输入 — 实现蓝图

> 日期：2026-12-17 | 状态：P5 真机验收通过，已完成 | harness：standard
> 设计标准：同目录 `design.md`；需求简报：`brief.md`
> 架构选择：**统一语音底座 + 共享视觉层 + 两片交付**

---

## 1. 实施总览

```text
切片 1  语音底座 + 首页链路
  WechatSI 授权 · voice adapter · voice-capture · parse-input · 首页录音/取消/处理/结果
        │
        ▼
切片 2  其余入口 + 结果页收尾
  text-input · scene-empty · ai-result 移除伪波形 · 全量回归
```

| 切片 | 依赖 | 可独立验收 |
|---|---|---|
| 1 | 插件后台授权 | 首页长按录音、上滑取消、松手识别并进入结果页 |
| 2 | 1 | 三个入口共用语音层；结果页无伪波形；场景上下文不丢 |

每片：自测 → 模拟器/真机确认 → 一次提交。

---

## 2. 硬前置

### 2.1 后台插件授权

在小程序管理后台：

```text
设置 -> 第三方设置 -> 插件管理 -> 添加微信同声传译
provider: wx069ba97219f66d99
```

如果后台未添加插件，`requirePlugin('WechatSI')` 和编译都会失败。该步骤必须由小程序管理员完成。

### 2.2 隐私与权限

- `app.json` 增加 `scope.record` 权限说明。
- 小程序后台补齐麦克风用途的隐私声明。
- 首次使用在长按后先调用 `wx.authorize({ scope: 'scope.record' })`，授权期间不启动录音。
- 授权成功后提示用户再次长按；已授权状态在内存缓存，后续长按不再等待授权检查。
- 音频只用于本次识别，不保存到 CloudBase 或本地持久存储。
- 不使用“端侧离线”或“完全不上传”的文案。

---

## 3. 文件改动总表

### 新增

| 文件 | 作用 |
|---|---|
| `miniprogram/utils/voice.js` | WechatSI 适配器、状态机、手势、计时、取消与错误归一化 |
| `miniprogram/utils/parse-input.js` | 文字/语音共用的 `parseUserInput` 调用与短时缓存 |
| `miniprogram/components/voice-capture/index.{js,json,wxml,wxss}` | 全屏录音/处理视觉层，不含业务和手势 |
| `scripts/check-f3.js` | 适配器、手势、解析缓存和页面接入无头测试 |

### 修改

| 文件 | 改动 |
|---|---|
| `miniprogram/app.json` | 声明 `WechatSI` 插件、注册 `voice-capture`、增加麦克风权限说明 |
| `miniprogram/pages/home/index.{js,wxml,wxss,json}` | 首页长按链路、上滑取消、语音层 |
| `miniprogram/pages/text-input/index.js/wxml` | 麦克风长按录音，复用统一解析 |
| `miniprogram/pages/scene-empty/index.js/wxml` | 场景语音入口，保留场景上下文 |
| `miniprogram/pages/ai-result/index.{js,wxml,wxss}` | 移除伪波形，增加静态语音来源标记 |
| `.claude/workflow/manifest.json` | `unit` 增加 `check-f3.js`；`designSource` → F3 |
| `docs/README.md` / `CLAUDE.md` | 补 F3 索引和改动入口 |

### 不新增

- 不新建语音页面。
- 不改 `parseUserInput` 云函数协议。
- 不改任务入库和 AI 结果卡片交互。
- 不引入 `RecorderManager` PCM 或云端 STT。

---

## 4. 切片 1 — 语音底座 + 首页

### 4.1 `WechatSI` 声明

`app.json`：

```json
{
  "plugins": {
    "WechatSI": {
      "version": "0.0.7",
      "provider": "wx069ba97219f66d99"
    }
  },
  "permission": {
    "scope.record": {
      "desc": "用于将你的语音转换为待办文字"
    }
  },
  "usingComponents": {
    "voice-capture": "/components/voice-capture/index"
  }
}
```

### 4.2 `utils/voice.js`

工厂接口：

```js
createVoiceSession({
  onState,       // { state, durationMs, partialText, cancelArmed, error }
  onFinal,       // { text, duration, provider: 'wechat_si' }
  onError,       // { code, message, recoverable }
  onCancel,
}) -> {
  start(),
  touchStart(e),
  touchMove(e),
  touchEnd(e),
  touchCancel(e),
  cancel(reason),
  destroy(),
  getState(),
  capabilities,
}
```

状态：

```text
idle -> listening -> processing -> idle
           ├──────> cancelArmed -> idle
           ├──────> requesting（-30011 自动重试） -> listening
           └──────> error -> idle
```

内部约束：

- `requirePlugin('WechatSI')` 延迟到第一次 `start()`，失败时给出可读错误。
- `getRecordRecognitionManager()` 全局单例。
- `start({ duration: 60000, lang: 'zh_CN' })`。
- 授权已在录音前确认；`start()` 调用后立即进入 `listening` 并开始计时，不等待插件 `onStart`。
- `onStart` 用于确认底层启动、处理排队停止，不作为用户看到聆听态的前置条件。
- `onStart` 前松手先进入 `processing` 并排队停止；`onStart` 到达后立即调用底层 `stop()`，避免 `-30012`，同时不遗留麦克风占用。
- 启动超时后迟到的 `onStart` 仍要执行一次 `stop()` 清理。
- 取消后的未完成启动最多保留 `350ms` 清理窗口；窗口到期后强制解除本地阻塞。
- 清理窗口内再次长按进入 `requesting` 并短暂排队，不向用户报 `BUSY`；清理完成后自动调用新的 `start()`。
- 没有活动会话时收到 `onStart` 一律视为迟到任务，立即调用 `stop()`。
- `stop()` 必须幂等；`onStop` 返回空结果或短录音时不得再次调用底层 `stop()`。
- `start` 遇到 `-30011` 时不直接向用户报错：先调用旧任务 `stop()`，按 `250 / 500 / 900 / 1500ms` 退避重试。
- 重试期间保持 `requesting`；重试成功后立即恢复 `listening`。
- 启动前没有 `onStart` 的 `onStop` 一律视为上一条任务的迟到结果，不得写入当前页面。
- 松手后 `1200ms` 未收到 `onStop` 且已有 `onRecognize` 文本时，以最新中间文字兜底提交。
- 没有最终结果和中间文字时，`5000ms` 后以 `TIMEOUT` 退出处理态，避免无限等待。
- 录制计时使用 `setInterval`，每 `200ms` 更新。
- 上滑阈值 `96rpx`，实现时换算为设备 px：

```js
const cancelPx = 96 * windowWidth / 750;
```

- 松手小于 `500ms` 不进入解析，发 `TOO_SHORT`。
- `cancel()` 调用底层 `stop()`，但设置取消 token，后续 `onStop` 结果丢弃。
- 每次开始生成 session token，旧回调不能覆盖新会话。
- `destroy()` 停止录音、清除计时器和所有 manager 回调。

能力：

```js
{
  partialResult: Boolean,   // 真机 feature detect
  amplitude: false,
}
```

### 4.3 错误归一化

| 内部 code | 来源 | 用户文案 |
|---|---|---|
| `PLUGIN_UNAVAILABLE` | requirePlugin 失败 | 语音暂不可用，可继续输入文字 |
| `PERMISSION_DENIED` | -30001 / 授权错误 | 请在微信设置中开启麦克风权限 |
| `BUSY` | -30011 / 本地并发守卫 | 正在录音，请稍候 |
| `NETWORK_ERROR` | -30004 / -30008 | 网络异常，请重试或改用文字 |
| `RATE_LIMITED` | -40001 | 语音使用人数较多，请稍后再试 |
| `EMPTY_RESULT` | onStop.result 为空 | 没听清，再试一次 |
| `TOO_SHORT` | 本地时长判断 | 按住多说一会儿 |
| `INTERRUPTED` | 录音中断 | 录音已中断，请重试 |
| `TIMEOUT` | 停止后长期无最终结果 | 语音识别超时，请重试 |
| `UNKNOWN` | 其他 | 语音识别失败，请重试 |

### 4.4 `utils/parse-input.js`

把现有文字页解析逻辑抽成共享函数：

```js
parseText(text, { source = 'text' }) -> {
  items,
  rawText,
  source,
}
```

- 成功结果按规范化文本缓存 5 分钟。
- 文字和语音来源共享缓存，AI 结果相同即可复用。
- 只缓存成功且 `items.length > 0` 的结果。
- 云函数错误通过 Error 抛给页面。

### 4.5 `voice-capture` 组件

Properties：

```js
{
  visible: Boolean,
  state: String,          // listening | cancelArmed | processing
  durationText: String,
  reducedMotion: Boolean,
}
```

- 纯视觉组件，不加载插件、不处理手势、不调用云函数。
- `position: fixed; inset: 0; z-index: 999`。
- 底层页面不再接收点击。
- 三层圆环使用 `transform/opacity` 动画。
- 麦克风图标使用固定尺寸包装层，避免图标在行内被裁切或撑出按钮。
- 不展示实时中间转写；识别文字统一进入结果页展示。
- `reducedMotion` 为 true 时关闭扩散动画，保留静态圆环和文字。
- 取消态文案由 danger 色和文字共同表达。

### 4.6 首页接入

数据：

```js
{
  voiceVisible: false,
  voiceState: 'idle',
  voiceDurationText: '00:00',
  voicePartialText: '',
  voiceError: '',
}
```

事件：

```html
<view
  class="jot-button"
  bindtap="onTapJot"
  bindlongpress="onStartVoice"
  bindtouchstart="onVoiceTouchStart"
  bindtouchmove="onVoiceTouchMove"
  bindtouchend="onVoiceTouchEnd"
  bindtouchcancel="onVoiceTouchCancel"
/>
```

关键逻辑：

- 长按开始录音，`voiceVisible = true`。
- `onTapJot` 在本次手势已进入语音时直接返回，避免长按后又打开文字页。
- 识别成功：
  - `wx.navigateTo('/pages/ai-result/index')`
  - 通过 eventChannel 传 `{ items: [], source: 'voice', rawText, parseOnLoad: true }`
- AI 拆解在结果页内继续，失败时由结果页保留原文并允许重新整理。
- `onUnload` / `onHide`：调用 `voiceSession.destroy()`。

### 4.7 切片 1 验证

- 插件后台已授权，开发者工具编译通过。
- 首页长按出现语音层。
- 上滑超过阈值后显示“松开取消”，松手不解析。
- 正常松手后进入处理态并显示 AI 结果。
- 60 秒自动结束。
- 无权限、空结果、网络错误有正确文案。
- `check-f3` 覆盖状态机、取消 token、手势阈值、短录音和解析缓存。

---

## 5. 切片 2 — 其余入口与结果页

### 5.1 文字输入页

- 麦克风按钮由 `bindtap` 改为长按 + touch 手势。
- 短按提示“按住说话”。
- 复用首页同一 `voice-capture` 和 `voice.js`。
- 识别成功直接进入结果页。
- 语音结果通过 `parseOnLoad: true` 交给结果页拆解。
- 文字解析改为调用 `parseText(text, { source: 'text' })`。

### 5.2 场景空状态

- 原麦克风按钮接长按录音。
- 录音成功后使用现有 `app.globalData.currentScene`。
- 识别成功：
  - 写入 `app.globalData.pendingParse`，其中 `items = []`、`rawText = 识别文本`、`parseOnLoad = true`
  - `redirectTo('/pages/ai-result/index')`
- 失败时关闭语音层，把文本填回场景输入框。
- 保留“模板即将上线”入口，不在 F3 处理。

### 5.3 AI 结果页

- 删除：
  - `showWaveform`
  - `.waveform`
  - `.waveform-bar`
  - `@keyframes wave`
- 新增静态来源行：

```html
<view wx:if="{{source === 'voice'}}" class="raw-source">
  <jott-icon name="mic" size="28" color="#9B6E35" />
  <text>原始语音输入</text>
</view>
```

- 原文卡片、结果卡片、编辑、左滑移除和确认添加保持不变。
- `ai-result.onLoad` 对 `parseOnLoad` 数据调用 `parseText`。
- 结果页先显示原文和 AI 整理态，解析完成后填充卡片，失败时提供“重新整理”。
- 语音层只负责 ASR 等待，不等待 AI 解析。

### 5.4 统一页面生命周期

三个页面都要：

- `onUnload` 调 `voiceSession.destroy()`，同时清理最终结果、兜底和超时计时器。
- `onHide` 时如果仍在录音，执行取消。
- 页面重新 `onShow` 时，如果此前使用过语音且当前空闲，调用一次 `release()` 清理插件残留任务。
- 触摸生命周期绑定在页面根节点的 `capture-bind:*`；`touchend / touchcancel` 另加 `bind*` 冒泡兜底，语音层只负责展示和阻止点击穿透。
- 语音层打开时禁止重复开始；`requesting` 也属于忙碌态。
- 页面加载时调用 `voiceSession.preload()` 预热插件。
- 底部按钮和导航不会因触摸穿透被误触。

### 5.5 切片 2 验证

- 三个入口都能录音、取消、识别和进入 AI 结果页。
- 场景入口进入结果页后场景和 `listId` 正确。
- 文字/语音解析共用缓存和错误路径。
- AI 结果页语音来源无伪波形，只显示静态标记。
- 语音失败后原页面文本可继续编辑。
- 全量 typecheck + F3-F8/time 回归。
- 模拟器走查后补 3–5 条真机录音确认。

---

## 6. 测试设计

`scripts/check-f3.js`：

- 插件未授权 → `PLUGIN_UNAVAILABLE`。
- `start` 状态与 60 秒参数。
- 上滑超过阈值进入 `cancelArmed`。
- 取消后迟到的 `onStop` 不触发 `onFinal`。
- 小于 500ms → `TOO_SHORT`。
- 空识别结果 → `EMPTY_RESULT`。
- `onStop` 迟到且已有中间文字 → 使用中间文字兜底。
- `onStop` 缺失且没有中间文字 → `TIMEOUT`，不无限停留处理态。
- `-30011` → 停止旧任务并自动重试，成功后进入 `listening`。
- 首次未授权 → 先授权，不启动录音；授权成功后要求再次长按。
- 长按调用 `start()` 后首状态即为 `listening`。
- 语音层不渲染实时中间文字。
- 错误码映射。
- `parseText` 成功缓存、失败不缓存。
- 首页长按后 tap 抑制。
- 文字输入页 AI 失败保留识别文本。
- 场景空状态传递 `currentScene`。
- `ai-result` WXML/WXSS 不再包含 waveform。

真机：

| # | 场景 | 期望 |
|---|---|---|
| 1 | 首页长按并松手 | 识别并进入结果 |
| 2 | 按住上滑取消 | 不识别、不跳转 |
| 3 | 文字页/场景页长按 | 同一动效和错误行为 |
| 4 | 拒绝麦克风权限 | 正确提示，可改文字 |
| 5 | 60 秒自动停止 | 自动处理，不卡死 |

---

## 7. 发布与运维

- 监控 `WechatSI` 调用量，关注 `250 条/分钟、3 万条/天` 配额。
- 接近 1 万 DAU 且人均约 3 次时提前申请扩容。
- `PLUGIN_UNAVAILABLE`、`RATE_LIMITED` 不自动重试，避免放大限流。
- 这里的 `RATE_LIMITED` 是 WechatSI 语音配额；AI 解析的用户额度、全站熔断另按
  [AI 解析约束与成本保护](../../0-prd/Jott-ai-parse-limits-and-cost-protection.md)
  处理，两者不混用错误码。
- 不上传或持久化音频。

---

## 8. 非目标

- PCM 真实波形。
- 云端 STT。
- APP 原生语音实现。
- 语音唤醒或连续对话。
- 语音结果页全面重做。

## 9. 实施记录

### 切片 1

- `WechatSI` 插件已能通过当前 AppID 编译和加载。
- 统一语音服务、共享 AI 解析、呼吸语音层和首页入口已完成。
- 模拟器验证：长按进入 `listening`，上滑进入 `cancelArmed`，松手取消恢复 `idle`，无运行异常。
- `check-f3.js` 14 条测试通过。

### 切片 2

- 文字输入页、场景空状态和 AI 结果页已接入。
- 结果页伪波形已删除，替换为静态「原始语音输入」来源行。
- 三个入口在模拟器均可进入 `listening`、上滑取消并恢复 `idle`。
- 文字页语音按钮实测 `106 × 50px`，场景页麦克风实测 `48 × 48px`，满足最小热区。
- `check-f3.js` 扩展到 22 条测试；P5 自动门禁通过。
- 真实语音转写、权限拒绝和 60 秒自动停止仍需真机验收。
- 真机反馈的 `-30012` 属于启动/停止竞态：启动前松手改为排队停止，迟到的 `onStart` 必须释放麦克风。
- 真机反馈的 `-30011` 来自上一条插件任务未释放：第二次启动会先停止旧任务，再按退避节奏自动重试；页面重新显示时主动 `release()`。
- 呼吸环提高基础透明度和边框可见度；状态胶囊强制单行。
- `onRecognize` 仅作为内部兜底，不再在录音层展示实时文字。
- ASR 完成后立即进入结果页，AI 解析改在结果页内进行，减少录音遮罩等待。
- 长按授权完成后立即进入 `listening`；首次授权在录音前完成。
- 三个麦克风入口增加固定尺寸图标包装层，避免图标裁切或撑出行高。
- `check-f3.js` 扩展到 31 条测试；P5 自动门禁通过。

### P5 真机验收

- 2026-12-17：用户确认真机验收通过，F3 语音输入收口完成。
- `state.sh advance f3-voice P5` / `done` 与最新 `p5` 门禁记录保持同步。
