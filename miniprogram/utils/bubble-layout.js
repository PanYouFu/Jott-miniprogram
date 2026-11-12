/**
 * 气泡布局：F4 / F5 两套设计画布与槽位分配
 *
 * 坐标单位 rpx；运行时按容器真实尺寸等比缩放。
 */

const LAYOUTS = {
  // F4 场景清单：670 × 900，最多 6 个
  f4: {
    width: 670,
    height: 900,
    slots: [
      { top: 40, left: 20 },
      { top: 10, left: 420 },
      { top: 290, left: 60 },
      { top: 350, left: 450 },
      { top: 590, left: 210 },
      { top: 590, left: 450 },
    ],
  },

  // F5 全部待办：670 × 920，6 个普通 + 第 7 个「+N」
  f5: {
    width: 670,
    height: 920,
    slots: [
      { top: 10, left: 0 },
      { top: 10, left: 340 },
      { top: 240, left: 170 },
      { top: 250, left: 450 },
      { top: 470, left: 0 },
      { top: 490, left: 340 },
      { top: 700, left: 170 },
    ],
  },
};

const SLOTS = LAYOUTS.f4.slots;

function layoutOf(layout) {
  return LAYOUTS[layout] || LAYOUTS.f4;
}

/** 按画布真实尺寸等比缩放设计稿坐标 */
function computeMetrics(width, height, unit, layout = 'f4') {
  const cfg = layoutOf(layout);
  const wRpx = width / unit;
  const hRpx = height / unit;
  const scale = Math.min(wRpx / cfg.width, hRpx / cfg.height, 1);

  return {
    unit,
    scale,
    offsetX: (wRpx - cfg.width * scale) / 2,
    offsetY: (hRpx - cfg.height * scale) / 2,
  };
}

/**
 * 给可见任务分配槽位
 *
 * @param {string[]} ids 当前可见的 id（按显示顺序）
 * @param {{ map: object, free: number[] }} state 上一次的分配状态
 * @param {{ maxVisible?: number, recycle?: boolean }} options
 *   maxVisible > 0 时限制槽位数；recycle=true 只保留可见 id 的槽位
 * @returns {{ map: object, free: number[], ordered: Array<{id:string, slot:number}> }}
 */
function assignSlots(ids, state, { maxVisible = 0, recycle = false } = {}) {
  const list = ids || [];
  const oldMap = (state && state.map) || {};
  const slotCount = maxVisible > 0
    ? maxVisible
    : LAYOUTS.f4.slots.length;

  const map = recycle ? {} : { ...oldMap };

  if (recycle) {
    // 只保留仍可见、且槽位合法的映射
    list.forEach((id) => {
      const slot = oldMap[id];
      if (slot !== undefined && slot >= 0 && slot < slotCount) {
        map[id] = slot;
      }
    });
  }

  const used = new Set(Object.values(map));
  const free = [];
  for (let i = 0; i < slotCount; i++) {
    if (!used.has(i)) free.push(i);
  }

  const visibleSet = new Set(list);

  // 把槽位给 id 时，清掉「已不可见」的旧持有者，避免恢复时两个 id 共用同一槽
  const claim = (id, slot) => {
    Object.keys(map).forEach((key) => {
      if (key !== id && map[key] === slot && !visibleSet.has(key)) {
        delete map[key];
      }
    });
    map[id] = slot;
  };

  list.forEach((id) => {
    if (map[id] !== undefined) return;
    if (free.length > 0) {
      claim(id, free.shift());
      return;
    }
    // 兜底：槽位耗尽时用当前可见项尚未占用的最小槽，并清掉旧持有者
    const visibleUsed = new Set(list.map((key) => map[key]).filter((v) => v !== undefined));
    for (let i = 0; i < slotCount; i++) {
      if (!visibleUsed.has(i)) {
        claim(id, i);
        return;
      }
    }
    claim(id, 0);
  });

  return {
    map,
    free,
    ordered: list.map((id) => ({ id, slot: map[id] })),
  };
}

module.exports = {
  LAYOUTS,
  SLOTS,
  layoutOf,
  computeMetrics,
  assignSlots,
};
