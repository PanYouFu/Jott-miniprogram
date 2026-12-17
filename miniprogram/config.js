/**
 * Jott — 客户端环境配置
 *
 * 上线正式环境时把 CLOUD_ENV_ID 换成正式环境 ID；
 * 云函数侧已使用 cloud.DYNAMIC_CURRENT_ENV，无需改动。
 */

const CLOUD_ENV_ID = 'cloud1-d2gqzsnkc3928d617';

module.exports = { CLOUD_ENV_ID };
