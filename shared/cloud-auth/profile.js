'use strict';

function toPublicUser(user) {
  const source = user && typeof user === 'object' ? user : {};
  return {
    uid: source._id || source.uid || null,
    nickname: source.nickname || 'Jott 用户',
    avatarCloudPath: source.avatar_cloud_path || null,
    status: source.status || 'active',
    theme: source.theme === 'warm' ? 'warm' : 'morning',
    profileCompletedAt: source.profile_completed_at || null,
    createdAt: source.created_at || null,
    updatedAt: source.updated_at || null
  };
}

module.exports = {
  toPublicUser
};
