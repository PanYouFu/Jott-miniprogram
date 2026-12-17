# Jott AI 概念实战 — 伪代码演示

> 2026-07-23

---

## 场景设定

用户小明长按「记一下」说了一句话：

> "明天下午三点记得取快递，顺便买牛奶和面包，对了后天要交水电费"

下面每个概念都用这个场景来演示。

---

## 1. Prompt 设计（最基础、最重要）

Prompt 就是写给 LLM 的"说明书"。同一个模型，Prompt 写得好坏，结果天差地别。

```javascript
// 云函数：parseUserInput
// 这个函数在 CloudBase 云函数里运行

const SYSTEM_PROMPT = `
你是 Jott 的 AI 助手。用户会用语音或文字记录想做的事。你的任务：

1. 拆成独立待办项，每项一句话，去掉口语冗余（如"记得""顺便""对了"）
2. 提取时间信息，转换为标准格式（今天=当前日期，明天=当前日期+1，后天=当前日期+2）
3. 判断每项属于哪个场景：出门/上班/购物/其他

返回纯 JSON 数组，不要任何解释文字。
格式：[{"content":"...", "time":"ISO8601或null", "scene":"场景名或null"}]

当前时间：${new Date().toISOString()}
`;

async function parseUserInput(userText) {
  const response = await fetch('https://api.xxx.com/v1/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'deepseek-chat',
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userText }
      ],
      temperature: 0.1,  // 低温度 = 输出更稳定，解析类任务不建议发散
      response_format: { type: 'json_object' }
    })
  });

  const result = await response.json();
  return JSON.parse(result.choices[0].message.content);
}

// 调用：
const items = await parseUserInput(
  "明天下午三点记得取快递，顺便买牛奶和面包，对了后天要交水电费"
);

// 返回：
// [
//   { content: "取快递",    time: "2026-07-24T15:00:00", scene: null },
//   { content: "买牛奶",    time: null,                    scene: "购物" },
//   { content: "买面包",    time: null,                    scene: "购物" },
//   { content: "交水电费",  time: "2026-07-25T00:00:00", scene: null }
// ]
```

---

## 2. LLM 调用（云函数里的实际代码）

微信小程序不能直接调 LLM API（域名限制+不安全）。正确做法：**小程序 → 云函数 → LLM API**。

```
┌──────────┐      ┌──────────────┐      ┌──────────┐
│  小程序   │ ───→ │ 云函数(中间层) │ ───→ │ LLM API  │
│          │ ←─── │              │ ←─── │          │
└──────────┘      └──────────────┘      └──────────┘
   前端             后端+安全+计费          AI 大脑
```

```javascript
// ===== 小程序端 =====
// pages/voice-result/voice-result.js

async function parseVoice(text) {
  wx.showLoading({ title: 'AI 解析中...' });

  const res = await wx.cloud.callFunction({
    name: 'parseUserInput',   // 调云函数
    data: { userText: text }
  });

  wx.hideLoading();

  if (res.result.success) {
    this.setData({ items: res.result.items }); // 展示拆解卡片
  } else {
    wx.showToast({ title: '解析失败，再试一次' });
  }
}


// ===== 云函数端 =====
// cloud/functions/parseUserInput/index.js

const CLOUDBASE = require('@cloudbase/node-sdk');

exports.main = async (event) => {
  const { userText } = event;
  const uid = CLOUDBASE.getWXContext().OPENID;

  // 1. 调 LLM
  const items = await callLLM(userText);

  // 2. 存入数据库
  const db = CLOUDBASE.database();
  for (const item of items) {
    await db.collection('tasks').add({
      data: {
        content: item.content,
        scene_id: item.scene ? await getSceneId(item.scene) : null,
        remind_at: item.time ? new Date(item.time) : null,
        created_by: 'user',
        status: 'pending',
        created_at: new Date()
      }
    });
  }

  // 3. 记录行为
  await db.collection('behavior_logs').add({
    data: {
      action: 'add',
      source: 'manual',
      item_count: items.length,
      created_at: new Date(),
      _openid: uid
    }
  });

  return { success: true, items };
};
```

---

## 3. Function Calling（让 LLM 调用你的工具）

不是让 LLM 自己操作数据库，而是 LLM 返回"我要调哪个函数+什么参数"，你的代码来执行。

```javascript
// 云函数：smartAssistant
// 场景：用户在场景页说了一句话，AI 判断它是添加、查询还是修改

const TOOLS = [
  {
    name: 'addTask',
    description: '添加待办事项',
    parameters: {
      content: '事项内容',
      scene: '所属场景：出门/上班/购物/其他',
      time: '提醒时间，ISO8601，没有则 null'
    }
  },
  {
    name: 'searchHistory',
    description: '搜索历史待办',
    parameters: {
      keyword: '搜索关键词',
      days: '搜索最近多少天'
    }
  },
  {
    name: 'markDone',
    description: '标记某事项为已完成',
    parameters: {
      taskContent: '要完成的事项内容'
    }
  }
];

async function smartAssistant(userText) {
  // 1. 告诉 LLM 它有哪些工具
  const response = await callLLMWithTools(userText, TOOLS);

  // 2. LLM 返回它想调哪个工具
  const toolCall = response.choices[0].message.tool_calls[0];

  // 3. 你的代码执行，不是 LLM 执行
  switch (toolCall.function.name) {
    case 'addTask':
      return await addTask(toolCall.function.arguments);
    case 'searchHistory':
      return await searchHistory(toolCall.function.arguments);
    case 'markDone':
      return await markDone(toolCall.function.arguments);
  }
}

// 用户说"帮我把取快递加到购物清单"
// → LLM 判断要调 addTask
// → toolCall = { name: "addTask", arguments: { content: "取快递", scene: "购物" } }
// → 你的代码执行 addTask()
```

**为什么不让 LLM 直接操作数据库？** 因为你不能信任它。LLM 可能删错东西、可能注入攻击。永远是：LLM 说出意图 → 你的代码执行。

---

## 4. Embedding + 向量搜索（RAG 的前半段）

把文字变向量，相近意思的向量距离近。Jott 用它来找"和当前场景相关的历史事项"。

```javascript
// ===== 离线阶段：把用户历史事项向量化存储 =====

async function indexUserHistory(userId) {
  const db = CLOUDBASE.database();

  // 获取用户所有历史事项
  const tasks = await db.collection('tasks')
    .where({ _openid: userId, status: 'done' })
    .get();

  for (const task of tasks.data) {
    const content = task.content; // 如 "取快递"

    // 调 Embedding API，把文字变成向量（一串数字）
    const embedding = await getEmbedding(content);
    // 如：[-0.023, 0.451, -0.112, ...]（通常 768 或 1536 维）

    // 存到向量数据库（或 CloudBase 加一个向量字段）
    await db.collection('task_embeddings').add({
      data: {
        task_id: task._id,
        content: content,
        scene_id: task.scene_id,
        embedding: embedding, // 向量字段
        created_at: new Date()
      }
    });
  }
}

async function getEmbedding(text) {
  const response = await fetch('https://api.xxx.com/v1/embeddings', {
    method: 'POST',
    body: JSON.stringify({
      model: 'text-embedding-3-small', // OpenAI 兼容的 Embedding 模型
      input: text
    })
  });
  const result = await response.json();
  return result.data[0].embedding;
}


// ===== 在线阶段：找出相似的历史 =====

async function findSimilarTasks(userText) {
  // 1. 把用户当前输入也向量化
  const queryEmbedding = await getEmbedding(userText);

  // 2. 向量搜索：找最接近的几条
  const db = CLOUDBASE.database();
  const similarTasks = await db.collection('task_embeddings')
    .aggregate()
    .vectorSearch({
      queryVector: queryEmbedding,
      path: 'embedding',  // 向量字段名
      limit: 5,           // 取最近 5 条
      numCandidates: 20   // 粗筛 20 条再精排
    })
    .end();

  return similarTasks;
  // 如输入"拿包裹" → 找到历史"取快递""拿外卖"（语义接近）
}
```

---

## 5. RAG 全流程（检索 + 生成）

把向量搜索和 LLM 拼接起来：先检索相关信息，和用户问题一起给 LLM。

```javascript
// 场景：用户在"出门"场景，AI 想知道他之前出门常做什么

async function suggestChecklistItems(sceneName, userId) {
  // === Step 1: Retrieval（检索）===
  const sceneEmbedding = await getEmbedding(`${sceneName} 出门检查清单`);
  const similarTasks = await vectorSearch(sceneEmbedding, userId, 10);

  // 搜出来的可能是：
  // [{ content: "带钥匙", scene: "出门", count: 23 },
  //  { content: "关空调", scene: "出门", count: 18 },
  //  { content: "倒垃圾", scene: "出门", count: 15 }, ...]

  // === Step 2: Augmented（增强）===
  // 把历史数据和当前上下文拼成一段 Prompt
  const context = similarTasks
    .map(t => `- ${t.content}（历史执行 ${t.count} 次，最近：${t.lastUsed}）`)
    .join('\n');

  const currentContext = `当前时间：${new Date().toLocaleString()}，天气：${await getWeather()}`;

  // === Step 3: Generation（生成）===
  const prompt = `
你是 Jott 的 AI 助手。用户正在准备「${sceneName}」清单。

## 用户历史习惯
${context}

## 当前上下文
${currentContext}

## 任务
基于以上信息，生成一份建议清单（最多5项）。每项一行。
如果是下雨天且用户历史有关门窗的习惯，建议"关窗户"。
如果是周五且用户历史有拿快递习惯，建议"取快递"。
`;

  const response = await callLLM(prompt);

  // 返回：["带钥匙", "关空调", "倒垃圾", "关窗户（今天有雨）"]
  return response.split('\n').filter(Boolean);
}
```

```
RAG 本质就是三件事：
  搜资料 → 拼进 Prompt → 让 LLM 基于资料回答

不是让 LLM 背下你的全部历史（不可能），而是每次只找最相关的几条。
```

---

## 6. Agent（自主多步执行）

Agent 不是一次问答，是**自主循环**，直到完成任务。Jott 暂时不需要，但了解一下：

```javascript
// 伪 Agent 循环（Jott 可以不做这个）
async function agentLoop(userGoal) {
  const MAX_STEPS = 10;
  let step = 0;
  let result = '';

  while (step < MAX_STEPS) {
    // 1. 观察当前状态
    const state = await getCurrentState();

    // 2. 让 LLM 思考下一步做什么
    const thought = await callLLM(`
      目标：${userGoal}
      当前状态：${JSON.stringify(state)}
      可用工具：addTask, searchHistory, deleteTask
      下一步做什么？如果需要操作，告诉我调哪个工具。
    `);

    // 3. 执行 LLM 决定的动作
    if (thought.action === 'done') break;
    if (thought.action === 'call_tool') {
      result = await executeTool(thought.toolName, thought.args);
    }

    step++;
  }

  return result;
}

// Jott 的 AI 能力其实不需要 Agent——
// 你的场景是单步 LLM 调用 + Prompt + 可能的 Function Calling，
// 这已经够用了。Agent 适合"帮我规划下周所有出行"这种开放式任务。
```

---

## 总结：Jott 实际需要的

| 概念               | Jott MVP 要不要 | 什么时候用                  |
| ---------------- |:------------:| ---------------------- |
| Prompt 设计        | ✅            | 第一天就需要                 |
| 云函数调 LLM         | ✅            | 第一天就需要                 |
| Function Calling | ⚠️ 可选        | 如果 LLM 输出不稳定，用它强制结构化输出 |
| Embedding + 向量   | ❌            | 阶段二：习惯分析时用             |
| RAG              | ❌            | 阶段二：把向量搜索和 LLM 拼起来     |
| Agent 循环         | ❌            | 暂时不需要                  |

**MVP 只需要 Prompt + 云函数调 LLM。** 剩下的是阶段二的事，到时候再学。
