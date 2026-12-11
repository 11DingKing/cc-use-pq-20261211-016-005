import {DatabaseSync} from 'node:sqlite';
import {groups,menuList,groupPlan,recipe,lesson} from '../workshop/menu.js';
import {demand,expectRevision} from '../workshop/rules.js';
import {inventory,allocate,reserve,materialStatus} from '../ingredients/allocation.js';
import {forecast,remaining,foodDemand} from '../ingredients/forecast.js';
import {stageStatus,handout,demonstrated,finish} from '../workshop/progress.js';
import {detail,overview,printable,actionLog} from '../workshop/records.js';
import {teachingSummary} from '../workshop/summary.js';
import {stationDefs,stationDef,occupantOf,compatible,transfer} from '../workshop/stations.js';

const decode = row => row && JSON.parse(row.value);
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key,canonical(value[key])]));
}

export function counter(path,clock=()=>new Date()) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY,content TEXT NOT NULL,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS stations (id TEXT PRIMARY KEY,value TEXT NOT NULL);
  `);
  const write = db.prepare('INSERT INTO groups VALUES (?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value');
  const read = db.prepare('SELECT value FROM groups WHERE id=?');
  const all = db.prepare('SELECT value FROM groups ORDER BY rowid');
  const receipt = db.prepare('SELECT content,value FROM receipts WHERE id=?');
  const save = db.prepare('INSERT INTO receipts VALUES (?,?,?)');
  const writeStation = db.prepare('INSERT INTO stations VALUES (?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value');
  const readStation = db.prepare('SELECT value FROM stations WHERE id=?');
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!all.all().length) for (const group of groups) {
      const initial = {id:group.id,state:'draft',revision:0,plan:groupPlan({...group,label:group.title}),
        allocation:[],done:{},spots:{},station:null,record:null,history:[]};
      write.run(group.id,JSON.stringify(initial));
    }
    for (const def of stationDefs) {
      if (!readStation.get(def.id)) writeStation.run(def.id,JSON.stringify({id:def.id,status:'available',history:[]}));
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }
  const works = () => all.all().map(decode);
  function group(id) {
    const result = decode(read.get(id));
    demand(result,'missing_group','找不到这个工坊小组',404);
    return result;
  }
  function stationRow(id) {
    const def = stationDef(id);
    const row = decode(readStation.get(def.id));
    return {...def,status:row?.status ?? 'available',history:row?.history ?? []};
  }
  function stationBrief(id) {
    const row = stationRow(id);
    return {id:row.id,name:row.name,kind:row.kind,status:row.status};
  }
  function stations() {
    const allWorks = works();
    return stationDefs.map(def => {
      const row = stationRow(def.id);
      const occupant = occupantOf(allWorks,def.id);
      return {id:def.id,name:def.name,kind:def.kind,status:row.status,
        group:occupant?.id ?? null,label:occupant?.plan.label ?? null};
    });
  }
  function blockIfDown(work) {
    if (!work.station) return;
    const current = stationRow(work.station);
    demand(current.status === 'available','station_down','工位检修停用中，待恢复或转入其他工位后才能继续',409,
      {station:work.station});
  }
  function list() {
    const allWorks = works();
    return {menus:menuList(),stations:stations(),groups:allWorks.map(work => ({
      id:work.id,label:work.plan.label,menu:recipe(work.plan.menu).title,
      count:work.plan.count,state:work.state,revision:work.revision,
      station:work.station ?? null,
    }))};
  }
  function preview(id,input=null) {
    const work = group(id);
    const plan = input ? groupPlan(input) : work.plan;
    const proposed = !input && work.state !== 'draft'
      ? {allocation:work.allocation,shortages:[],ready:true}
      : allocate(plan,inventory(works(),id));
    return {id,state:work.state,revision:work.revision,station:work.station?stationBrief(work.station):null,
      plan,...proposed};
  }
  function submit(id,action,key,input) {
    demand(typeof key === 'string' && /^[\w-]{8,80}$/u.test(key),'bad_key','需要提供办理编号',400);
    const signature = JSON.stringify(canonical({id,action,input}));
    db.exec('BEGIN IMMEDIATE');
    try {
      const prior = receipt.get(key);
      if (prior) {
        demand(prior.content===signature,'different_request','同一操作号的内容不一致');
        db.exec('COMMIT');
        return {...decode(prior),reused:true};
      }
      const work = group(id);
      expectRevision(work,input.revision);
      const at = clock().toISOString();
      let next;
      if (action === 'plan' || action === 'cancel' || action === 'reserve') {
        demand(['draft','reserved'].includes(work.state),'inactive','已经发料的小组不能改变准备稿');
        if (action==='cancel') demand(work.state==='reserved','not_reserved','没有可取消的准备承诺');
        if (action==='reserve') demand(work.state==='draft','already_reserved','已经锁定备料');
        const plan = action === 'plan' ? groupPlan(input) : work.plan;
        if (action === 'plan' && work.state === 'reserved' && work.station) {
          const current = stationRow(work.station);
          demand(compatible(plan.menu,current.kind),'station_menu','当前工位不能开展该菜单，请先释放备料承诺',409);
        }
        const state = action === 'cancel' ? 'draft' : action === 'reserve' || work.state === 'reserved' ? 'reserved' : 'draft';
        let station = work.station ?? null;
        if (action === 'cancel') station = null;
        if (action === 'reserve') {
          demand(typeof input.station === 'string','no_station','请选择要落位的工位',400);
          const target = stationRow(input.station);
          demand(target.status === 'available','station_down','该工位检修停用中，无法落位',409,{station:target.id});
          demand(compatible(plan.menu,target.kind),'station_menu','该工位不能开展这个菜单的演示',409);
          const occupant = occupantOf(works(),target.id,id);
          demand(!occupant,'station_busy','该工位已有小组占用',409,{group:occupant?.id});
          station = target.id;
        }
        const allocation = state === 'reserved' ? reserve(plan,works(),id) : [];
        next = {...work,revision:work.revision+1,plan,state,station,allocation,
          history:[...work.history,action==='reserve'?{kind:action,at,station}:{kind:action,at}]};
      } else if (action === 'issue') next = handout(work,input.lot,at);
      else if (action === 'step') {
        blockIfDown(work);
        next = demonstrated(work,input.step,at);
      } else if (action === 'move') {
        next = transfer(work,stationRow(input.station),works(),at);
      } else {
        demand(action==='finish','unknown_action','未知操作',404);
        blockIfDown(work);
        next = finish(work,at);
      }
      write.run(id,JSON.stringify(next));
      const output = {id,revision:next.revision,state:next.state,at};
      save.run(key,signature,JSON.stringify(output));
      db.exec('COMMIT');
      return {...output,reused:false};
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function submitStation(id,action,key,input={}) {
    demand(typeof key === 'string' && /^[\w-]{8,80}$/u.test(key),'bad_key','需要提供办理编号',400);
    const signature = JSON.stringify(canonical({scope:'station',id,action,input}));
    db.exec('BEGIN IMMEDIATE');
    try {
      const prior = receipt.get(key);
      if (prior) {
        demand(prior.content===signature,'different_request','同一操作号的内容不一致');
        db.exec('COMMIT');
        return {...decode(prior),reused:true};
      }
      const row = stationRow(id);
      const at = clock().toISOString();
      let status;
      if (action === 'disable') {
        demand(row.status !== 'maintenance','already_down','工位已处于检修停用',409);
        status = 'maintenance';
      } else {
        demand(action==='enable','unknown_action','未知操作',404);
        demand(row.status === 'maintenance','not_down','工位未在检修停用中',409);
        status = 'available';
      }
      writeStation.run(id,JSON.stringify({id,status,history:[...row.history,{kind:action,at}]}));
      const output = {id,status,at};
      save.run(key,signature,JSON.stringify(output));
      db.exec('COMMIT');
      return {...output,reused:false};
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    list,group,preview,submit,submitStation,stations,
    supply:()=>remaining(works()),
    stockDetail:food=>({lots:inventory(works()).filter(row=>row.food===food),demand:foodDemand(works(),food)}),
    forecast:(id,proposal)=>forecast(group(id),proposal,works()),
    materials:id=>{
      const work=group(id);
      return {id,state:work.state,revision:work.revision,
        station:work.station?stationBrief(work.station):null,rows:materialStatus(work)};
    },
    stages:id=>{
      const work=group(id);
      return {id,state:work.state,revision:work.revision,
        station:work.station?stationBrief(work.station):null,
        steps:stageStatus(work),summary:teachingSummary(work)};
    },
    explanation:(id,step)=>lesson(group(id).plan.menu,step),
    history:id=>actionLog(group(id)),
    records:()=>works().filter(work=>work.record).map(work=>overview(work.record)),
    record:id=>detail(group(id).record),
    printable:id=>printable(group(id).record),
    close:()=>db.close(),
  };
}
