import {demand} from './rules.js';
import {inventory} from '../ingredients/allocation.js';

const station = (id, name, kind) => Object.freeze({id, name, kind});

// 1、2 号热案台带抽排风与加热，兼容常规抹油工艺与撒面干粉工艺；
// 靠窗 3 号冷案展示台严禁植物油上桌。
export const stationDefs = Object.freeze([
  station('hot-1', '1 号热案台', 'hot'),
  station('hot-2', '2 号热案台', 'hot'),
  station('cold-3', '3 号冷案展示台', 'cold'),
]);

export const DUSTING_EACH = 10;

export function stationDef(id) {
  const found = stationDefs.find(item => item.id === id);
  demand(found, 'missing_station', '没有这张工位', 404);
  return found;
}

export function stationName(id) {
  return stationDefs.find(item => item.id === id)?.name ?? id;
}

// 冷案展示台只承接原本无油的课程；热案台兼容抹油与撒面干粉两种工艺。
export function compatible(menu, kind) {
  return menu === 'cold' || kind === 'hot';
}

const active = work => ['reserved','teaching'].includes(work.state);

export function occupantOf(works, stationId, except = null) {
  return works.find(work => work.id !== except && active(work) && work.station === stationId) ?? null;
}

function kept(work, target, at, extra = {}) {
  return {...work, station: target.id, revision: work.revision + 1,
    history: [...work.history, {kind: 'move', station: target.id, at, ...extra}]};
}

// 跨台转移：已发实物不退，只调整尚未兑现的承诺。
export function transfer(work, target, works, at) {
  demand(active(work), 'inactive', '小组尚未锁定备料或已结课');
  demand(work.station !== target.id, 'same_station', '小组已经在这张工位', 409);
  demand(target.status === 'available', 'station_down', '目标工位检修停用中，无法落位', 409,
    {station: target.id});
  const occupant = occupantOf(works, target.id, work.id);
  demand(!occupant, 'station_busy', '目标工位已有小组占用', 409, {group: occupant?.id});
  if (work.plan.menu === 'cold' || target.kind === 'hot') return kept(work, target, at);
  if (work.done.fold) return kept(work, target, at);
  // folds 尚未完成折叠就转入冷案展示台：植物油必须还没发放上桌。
  const oil = work.allocation.filter(entry => entry.food === 'oil');
  demand(!oil.some(entry => entry.issued > 0), 'oil_issued', '植物油已发放上桌，不能转入冷案展示台', 409);
  const dusting = DUSTING_EACH * work.plan.count;
  const free = inventory(works)
    .filter(lot => lot.food === 'flour' && lot.free > 0)
    .sort((a, b) => a.received - b.received || a.id.localeCompare(b.id));
  const available = free.reduce((sum, lot) => sum + lot.free, 0);
  demand(available >= dusting, 'flour_short', '可用面粉不足每人 10 克撒面干粉，本次转台取消', 409,
    {needed: dusting, available});
  const added = [];
  let need = dusting;
  for (const lot of free) {
    const grams = Math.min(need, lot.free);
    if (grams > 0) added.push({food: 'flour', lot: lot.id, grams, issued: 0});
    need -= grams;
    if (!need) break;
  }
  const allocation = work.allocation.filter(entry => entry.food !== 'oil').map(entry => ({...entry}));
  for (const extra of added) {
    const held = allocation.find(entry => entry.lot === extra.lot && entry.issued === 0);
    if (held) held.grams += extra.grams;
    else allocation.push(extra);
  }
  const plan = {...work.plan,
    rows: work.plan.rows.filter(row => row.food !== 'oil')
      .map(row => row.food === 'flour'
        ? {...row, each: row.each + DUSTING_EACH, grams: row.grams + dusting} : row),
    steps: work.plan.steps.map(step => step.id === 'fold'
      ? {...step, uses: step.uses.map(food => food === 'oil' ? 'flour' : food)} : step),
  };
  return {...kept(work, target, at, {
    returned: oil.map(({lot, grams}) => ({food: 'oil', lot, grams})),
    added: added.map(({lot, grams}) => ({food: 'flour', lot, grams})),
  }), plan, allocation};
}
