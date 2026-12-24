'use strict';

function toPublicUser(user) {
  const source = user && typeof user === 'object' ? user : {};
  return {
    uid: source._id || source.uid || null,
    nickname: source.nickname || 'Jott 用户',
    avatarCloudPath: source.avatar_cloud_path || null,
    status: source.status || 'active',
    // 旧版本没有显式选择标记，历史默认值 morning 也按新默认暖纸读取；只有用户主动选择过晨光才保留晨光。
    theme: source.theme_explicit === true && source.theme === 'morning' ? 'morning' : 'warm',
    profileCompletedAt: source.profile_completed_at || null,
    createdAt: source.created_at || null,
    updatedAt: source.updated_at || null
  };
}

module.exports = {
  toPublicUser
};
