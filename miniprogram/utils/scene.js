/**
 * 场景标识归一化
 *
 * AI 解析结果的 scene 是中文名（出门 / 上班 / 购物），
 * 而数据库和云函数统一使用场景 id（goout / work / shop）。
 * 入库前必须归一化，否则任务会写进一个永远查不到的场景。
 */

/**
 * 中文场景名 / 场景 id → 场景 id
 *
 * @param {string|null} scene - AI 返回的场景名，或已经是场景 id
 * @param {Array<{id: string, name: string}>} presetScenes - app.globalData.presetScenes
 * @returns {string|null} 场景 id；无法识别返回 null（宁可不归类，也不写脏数据）
 */
function resolveSceneId(scene, presetScenes) {
  if (!scene) return null;

  const hit = (presetScenes || []).find(
    (preset) => preset.id === scene || preset.name === scene
  );

  return hit ? hit.id : null;
}

module.exports = { resolveSceneId };
