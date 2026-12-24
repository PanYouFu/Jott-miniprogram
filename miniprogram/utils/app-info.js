/**
 * 小程序版本与运行环境信息。
 *
 * 发布版本优先使用微信注入的版本号；开发/体验环境没有版本号时回退。
 */

const FALLBACK_APP_VERSION = '1.0.0';
const ENV_LABELS = Object.freeze({
  release: '正式版',
  trial: '体验版',
  develop: '开发版'
});

function normalizeVersion(value) {
  if (typeof value !== 'string') return FALLBACK_APP_VERSION;
  const text = value.trim().replace(/^v/i, '');
  if (!/^\d+(?:\.\d+){1,3}(?:[-.][0-9A-Za-z-]+)*$/.test(text)) {
    return FALLBACK_APP_VERSION;
  }
  return text;
}

function getAppInfo(wxApi) {
  const api = wxApi || (typeof wx !== 'undefined' ? wx : null);
  let miniProgram = {};
  try {
    const info = api && typeof api.getAccountInfoSync === 'function'
      ? api.getAccountInfoSync()
      : null;
    if (info && info.miniProgram && typeof info.miniProgram === 'object') {
      miniProgram = info.miniProgram;
    }
  } catch (error) {
    miniProgram = {};
  }

  const version = normalizeVersion(miniProgram.version);
  const envVersion = ENV_LABELS[miniProgram.envVersion] ? miniProgram.envVersion : 'develop';
  return {
    version,
    versionLabel: `v${version}`,
    envVersion,
    envLabel: ENV_LABELS[envVersion]
  };
}

module.exports = {
  ENV_LABELS,
  FALLBACK_APP_VERSION,
  getAppInfo,
  normalizeVersion
};
