/**
 * Jott · 记一下 — 应用入口
 *
 * ============================================================================
 * 产品定位
 * ============================================================================
 * Jott 是一款极简的 AI 场景清单助手。不做任务管理工具，做「记忆外挂」。
 * 没有列表、没有勾选框、没有组织焦虑。用户打开即用，用完即走。
 *
 * 核心理念：随用随记、按时提醒、做完即消失。
 *
 * ============================================================================
 * 产品架构（详见 docs/Jott-product-requirements.md）
 * ============================================================================
 *
 *   首页
 *   ├──「记一下」按钮
 *   │     ├── 点按 → text-input 页面（打字/粘贴 → AI 解析）
 *   │     └── 长按 → 语音录制 → ai-result 页面（AI 解析结果）
 *   │
 *   ├── 场景块（出门 / 上班 / 购物）
 *   │     ├── 首次 → scene-empty 页面（引导创建）
 *   │     ├── 有未完成项 → scene-checklist 页面（气泡/卡片双模式）
 *   │     └── 全部完成 → 庆祝状态
 *   │
 *   ├──「全部」入口 / 待办胶囊
 *   │     └── all-tasks 页面（列表/气泡分组双模式）
 *   │           └── 点击条目 → task-detail-sheet 浮层（气泡详情）
 *   │
 *   ├── 设置 → settings 页面
 *   └── 历史记录 → history 页面（按周归档 + 最近删除）
 *
 * ============================================================================
 * 技术栈
 * ============================================================================
 * - 前端：微信小程序原生框架（WXML + WXSS + JS）
 * - 后端：微信云开发 CloudBase（云数据库 + 云函数 + 云存储）
 * - AI：  DeepSeek V4 Pro（通过云函数代理调用，OpenAI 兼容格式）
 *
 * ============================================================================
 * 数据模型（详见 docs/Jott-interaction-data-model.md）
 * ============================================================================
 * Scene（场景）      — 出门/上班/购物，每场景同时只有一个进行中的清单
 * List（清单）       — 用 list_id 标识一轮任务，全部完成后关闭
 * Task（清单项）     — 完成/恢复只改 status，删除为硬删除
 * BehaviorLog（行为）— 记录用户操作，AI 习惯挖掘的唯一数据源
 * UserConfig（配置） — 全局偏好，aiStage 由云函数自动计算
 *
 * ============================================================================
 * 环境配置
 * ============================================================================
 * CloudBase 环境 ID：见 ./config.js（当前为免费开发环境，上线前切换正式环境）
 * 免费额度：数据库 2GB / 云函数 10万次/月 / 云存储 5GB
 * 注意：云函数超时上限 60 秒，各函数超时见各自 config.json
 */

const { ensureUser } = require('./utils/user-account');
const { CLOUD_ENV_ID } = require('./config');

App({
  /**
   * 应用启动
   * 1. 初始化云开发
   * 2. 设置全局数据（场景列表、AI 阶段）
   * 3. 获取用户 openid（用于数据隔离和用户标识）
   */
  onLaunch() {
    // --- 云开发初始化 ---
    // 要求基础库 >= 2.2.3，否则 wx.cloud 不可用
    if (!wx.cloud) {
      console.error("[Jott] 请使用 2.2.3 或以上的基础库以使用云能力");
      return;
    }

    wx.cloud.init({
      env: CLOUD_ENV_ID,
      // traceUser: true — 云函数中可通过 cloud.getWXContext() 获取 openid
      traceUser: true,
    });

    // --- 全局数据 ---
    // globalData 是贯穿整个应用的状态中心
    // 小程序没有 Vuex/Redux，用 app.globalData + 页面 onShow 刷新实现数据共享
    this.globalData = {
      // 用户身份
      userInfo: null,   // 微信用户信息（头像、昵称），目前仅展示用
      currentUser: null, // Jott 统一用户资料，由后台 ensureUser 异步预取

      // AI 阶段控制
      // 1 = 模板辅助（0-10次使用）：语音转文字 + 语义拆分 + 预设模板
      // 2 = 行为学习（10-50次）：发现模式 + 推送建议
      // 3 = 智能接管（50+次）：基于上下文自动生成完整清单
      // 实际切换由云函数根据所有场景 usage_count 汇总自动计算
      aiStage: 1,

      // 场景上下文（F4）
      // scene-empty / scene-checklist 写入，ai-result 读取后清空
      // { sceneId, name, icon, listId, flow: 'create' | 'add' }
      currentScene: null,

      // scene-empty → ai-result 的解析结果（redirectTo 链路不依赖 eventChannel）
      pendingParse: null,

      // 语音识别成功但 AI 解析失败时，交给文字输入页预填
      pendingText: null,

      // 预设场景
      // 每个场景同时只存在一个活跃清单（这是约束也是 feature）
      // 场景状态由 scene-checklist 页面根据数据库查询结果判断：
      //   无记录 → scene-empty（引导创建）
      //   有未完成 → 直接展示
      //   全部完成 → 庆祝状态
      presetScenes: [
        { id: 'goout',  name: '出门', icon: '🚪' },
        { id: 'work',   name: '上班', icon: '💼' },
        { id: 'shop',   name: '购物', icon: '🛒' },
      ],
    };

    // 只做预热，不阻塞首页或输入。失败时页面继续使用默认资料，
    // 真正读写业务数据时仍由云函数独立完成鉴权和建用户。
    this.userReady = ensureUser().then((result) => {
      if (result.success) {
        this.globalData.currentUser = result.user;
      }
      return result;
    });
  },

  /**
   * 获取全局数据
   * @param {string} [key] - 指定键名，不传则返回整个 globalData
   * @returns {*} 全局数据值
   *
   * 用法：
   *   const app = getApp();
   *   const scenes = app.getGlobalData('presetScenes');
   *   const stage  = app.getGlobalData('aiStage');
   */
  getGlobalData(key) {
    return key ? this.globalData[key] : this.globalData;
  },
});
