import {title} from '../ingredients/pantry.js';
import {lesson,recipe} from './menu.js';
import {stationName} from './stations.js';
import {demand} from './rules.js';

export function overview(record) {
  demand(record,'no_record','这个小组尚未结课',404);
  return {
    id:record.id,label:record.plan.label,count:record.plan.count,
    menu:recipe(record.plan.menu).title,at:record.at,revision:record.revision,
    ingredients:record.plan.rows.length,steps:Object.keys(record.done).length,
  };
}

function issuedLots(record,step) {
  return record.allocation
    .filter(item => step.uses.includes(item.food) && item.issued > 0)
    .map(({lot,food,issued}) => ({lot,food,issued}));
}

export function detail(record) {
  const head = overview(record);
  const spots = record.spots ?? {};
  return {...head,
    materials:record.plan.rows.map(row => ({
      ...row,lots:record.allocation.filter(item => item.food === row.food).map(({lot,issued}) => ({lot,issued})),
    })),
    completed:record.plan.steps.map(step => ({
      ...step,at:record.done[step.id],
      station:spots[step.id] ? stationName(spots[step.id]) : null,
      lots:issuedLots(record,step),
      explanation:lesson(record.plan.menu,step.id).explanation,
    })),
    transfers:record.history.filter(event => event.kind === 'move').map(event => ({
      at:event.at,station:stationName(event.station),
      returned:event.returned ?? [],added:event.added ?? [],
    })),
  };
}

export function printable(record) {
  const summary = detail(record);
  const lines = [
    '中餐工坊 · 课后记录',summary.label,summary.menu+' · '+summary.count+' 人',
    '工作版 '+summary.revision,'签发 '+summary.at,'','备料明细',
  ];
  for (const row of summary.materials) {
    lines.push(row.name+' · '+row.grams+' g');
    for (const part of row.lots) lines.push('  '+part.lot+' · '+part.issued+' g');
  }
  if (summary.transfers.length) {
    lines.push('','转台记录');
    for (const move of summary.transfers) {
      let line = move.at+' · 转入 '+move.station;
      const notes = [];
      if (move.returned.length) notes.push('退回 '+move.returned.map(item => title(item.food)+' '+item.lot+' '+item.grams+' g').join('、'));
      if (move.added.length) notes.push('追加撒面干粉 '+move.added.map(item => item.lot+' '+item.grams+' g').join('、'));
      if (notes.length) line += ' · '+notes.join(' · ');
      lines.push(line);
    }
  }
  lines.push('','演示记录');
  for (const step of summary.completed) {
    lines.push(step.title+' · '+step.at+(step.station?' · '+step.station:''));
    if (step.lots.length) lines.push('  实发批次 '+step.lots.map(lot => lot.lot+' '+lot.issued+' g').join(' · '));
    lines.push(step.explanation);
  }
  return lines.join('\n')+'\n';
}

export function actionLog(work) {
  return work.history.map(event => {
    if (event.kind === 'issue') {
      const row = work.allocation.find(item => item.lot===event.lot);
      return {...event,label:'领料 '+title(row.food)+' · '+event.lot+' · '+row.grams+' g'};
    }
    if (event.kind === 'step') {
      const spot = event.station ? ' · '+stationName(event.station) : '';
      return {...event,label:'完成 '+lesson(work.plan.menu,event.step).title+spot};
    }
    if (event.kind === 'move') {
      const spot = stationName(event.station);
      const note = event.added?.length ? ' · 改用撒面干粉' : '';
      return {...event,label:'转入 '+spot+note};
    }
    if (event.kind === 'reserve' && event.station) {
      return {...event,label:'锁定备料 · '+stationName(event.station)};
    }
    const labels = {plan:'调整准备稿',reserve:'锁定备料',cancel:'取消准备',finish:'签发课后记录'};
    return {...event,label:labels[event.kind]};
  });
}
