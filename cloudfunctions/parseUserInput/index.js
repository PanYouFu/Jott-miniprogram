/**
 * Jott — parseUserInput 云函数
 *
 * 接收用户自由文本，调用 DeepSeek LLM 拆解为结构化待办事项。
 * Prompt 维护：./prompt.js   图标数据：../../miniprogram/components/jott-icon/icons-data.js
 */
const cloud = require('wx-server-sdk');
const fetch = require('node-fetch');
const { buildSystemPrompt } = require('./prompt');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const DEEPSEEK_API_KEY = String(process.env.DEEPSEEK_API_KEY || '').trim();
const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';

exports.main = async (event) => {
  const { text } = event;

  if (!text || !text.trim()) {
    return { success: false, error: '输入文本为空', items: [] };
  }

  if (!DEEPSEEK_API_KEY) {
    return {
      success: false,
      error: 'AI 服务未配置，请联系管理员',
      items: [],
      rawText: text,
    };
  }

  try {
    const response = await fetch(`${DEEPSEEK_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${DEEPSEEK_API_KEY}`,
      },
      body: JSON.stringify({
        model: 'deepseek-v4-flash',
        messages: [
          { role: 'system', content: buildSystemPrompt() },
          { role: 'user', content: text },
        ],
        temperature: 0.1,
        max_tokens: 2000,
        response_format: { type: 'json_object' },
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('[parseUserInput] HTTP', response.status, errorText);
      return { success: false, error: `API 请求失败 (${response.status})`, items: [], rawText: text };
    }

    const data = await response.json();
    const content = data.choices[0].message.content;
    const parsed = JSON.parse(content);
    const items = Array.isArray(parsed) ? parsed : (parsed.items || []);

    return { success: true, items, rawText: text };
  } catch (error) {
    console.error('[parseUserInput] 调用失败:', error);
    return { success: false, error: error.message, items: [], rawText: text };
  }
};
