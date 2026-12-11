import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {counter} from '../counter/book.js';
import {fixture,operator,reject,conservation} from './helpers.js';

test('workstations start available and empty; groups bind on lock and release on cancel or finish',t=>{
  const model=fixture(t);
  assert.deepEqual(model.stations().map(row=>[row.id,row.name,row.kind,row.status,row.group]),[
    ['hot-1','1 号热案台','hot','available',null],
    ['hot-2','2 号热案台','hot','available',null],
    ['cold-3','3 号冷案展示台','cold','available',null],
  ]);
  const morning=operator(model);
  assert.equal(morning.group().station,null);
  morning.action('reserve');
  assert.equal(morning.group().station,'hot-1');
  assert.equal(model.stations().find(row=>row.id==='hot-1').group,'morning');
  morning.action('cancel');
  assert.equal(morning.group().station,null);
  assert.equal(model.stations().find(row=>row.id==='hot-1').group,null);
  morning.action('reserve');
  morning.finish();
  assert.equal(morning.group().station,null);
  assert.equal(model.stations().find(row=>row.id==='hot-1').group,null);
  conservation(model);
});

test('locking requires a compatible free workstation',t=>{
  const model=fixture(t);
  const morning=operator(model);
  reject('no_station',()=>model.submit('morning','reserve','key-no-station',{revision:0}));
  reject('missing_station',()=>morning.action('reserve',{station:'hot-9'}));
  reject('station_menu',()=>morning.action('reserve',{station:'cold-3'}));
  morning.action('reserve');
  const family=operator(model,'family');
  reject('station_busy',()=>family.action('reserve',{station:'hot-1'}));
  family.action('reserve');
  assert.equal(family.group().station,'hot-2');
  const market=operator(model,'market');
  market.action('reserve');
  assert.equal(market.group().station,'cold-3');
  reject('station_busy',()=>market.action('move',{station:'hot-1'}));
  conservation(model);
});

test('cold menu groups may lock the cold display station directly and finish there',t=>{
  const model=fixture(t);
  const market=operator(model,'market');
  market.action('reserve');
  assert.equal(market.group().station,'cold-3');
  market.finish();
  const record=model.record('market');
  assert.ok(record.completed.every(row=>row.station==='3 号冷案展示台'));
  conservation(model);
});

test('disabling an empty station blocks new locks and moves until restored',t=>{
  const model=fixture(t);
  const morning=operator(model);
  morning.station('hot-1','disable');
  assert.equal(model.stations().find(row=>row.id==='hot-1').status,'maintenance');
  reject('station_down',()=>morning.action('reserve',{station:'hot-1'}));
  morning.action('reserve',{station:'hot-2'});
  reject('station_down',()=>morning.action('move',{station:'hot-1'}));
  reject('already_down',()=>morning.station('hot-1','disable'));
  morning.station('hot-1','enable');
  assert.equal(model.stations().find(row=>row.id==='hot-1').status,'available');
  reject('not_down',()=>morning.station('hot-1','enable'));
  morning.action('move',{station:'hot-1'});
  assert.equal(morning.group().station,'hot-1');
  conservation(model);
});

test('disabling an occupied station blocks steps and finish until move or restore',t=>{
  const model=fixture(t);
  const morning=operator(model);
  morning.action('reserve');
  morning.station('hot-1','disable');
  // 发料仍可继续，确认环节与签发被阻塞
  morning.action('issue',{lot:'F-A'});
  morning.action('issue',{lot:'W-A'});
  reject('station_down',()=>morning.action('step',{step:'mix'}));
  reject('station_down',()=>morning.action('finish'));
  const blocked=morning.group();
  assert.equal(blocked.station,'hot-1');
  morning.action('move',{station:'hot-2'});
  morning.action('step',{step:'mix'});
  reject('station_down',()=>morning.action('move',{station:'hot-1'}));
  morning.station('hot-1','enable');
  morning.action('move',{station:'hot-1'});
  assert.equal(morning.group().spots.mix,'hot-2');
  morning.finish();
  const record=model.record('morning');
  assert.equal(record.completed.find(row=>row.id==='mix').station,'2 号热案台');
  assert.equal(record.completed.find(row=>row.id==='fold').station,'1 号热案台');
  conservation(model);
});

test('folds groups moving between hot stations keep promises, issued lots and completed steps',t=>{
  const model=fixture(t);
  const morning=operator(model);
  morning.plan(4);
  morning.action('reserve');
  morning.action('issue',{lot:'F-A'});
  morning.action('issue',{lot:'F-B'});
  morning.action('issue',{lot:'W-A'});
  morning.action('step',{step:'mix'});
  const before=morning.group();
  morning.action('move',{station:'hot-2'});
  const moved=morning.group();
  assert.equal(moved.station,'hot-2');
  assert.deepEqual(moved.allocation,before.allocation);
  assert.deepEqual(moved.plan,before.plan);
  assert.equal(moved.done.mix,before.done.mix);
  assert.equal(moved.spots.mix,'hot-1');
  assert.equal(model.stations().find(row=>row.id==='hot-1').group,null);
  assert.equal(model.stations().find(row=>row.id==='hot-2').group,'morning');
  morning.finish();
  const record=model.record('morning');
  assert.equal(record.completed.find(row=>row.id==='mix').station,'1 号热案台');
  assert.equal(record.completed.find(row=>row.id==='tell').station,'2 号热案台');
  conservation(model);
});

test('cold groups can move to any free station keeping issued lots and completed steps',t=>{
  const model=fixture(t);
  const market=operator(model,'market');
  market.action('reserve');
  market.action('issue',{lot:'T-A'});
  market.action('issue',{lot:'G-A'});
  market.action('step',{step:'identify'});
  const before=market.group();
  market.action('move',{station:'hot-1'});
  assert.equal(market.group().station,'hot-1');
  assert.deepEqual(market.group().allocation,before.allocation);
  market.action('move',{station:'cold-3'});
  assert.equal(market.group().station,'cold-3');
  market.finish();
  const record=model.record('market');
  assert.equal(record.completed.find(row=>row.id==='identify').station,'3 号冷案展示台');
  assert.equal(record.completed.find(row=>row.id==='caption').station,'3 号冷案展示台');
  conservation(model);
});

test('folds group with fold done may carry issued records onto the cold display station',t=>{
  const model=fixture(t);
  const morning=operator(model);
  morning.action('reserve');
  morning.issueAll();
  morning.action('step',{step:'mix'});
  morning.action('step',{step:'fold'});
  morning.action('move',{station:'cold-3'});
  const moved=morning.group();
  assert.equal(moved.station,'cold-3');
  assert.ok(moved.allocation.some(row=>row.food==='oil'&&row.issued>0));
  morning.action('step',{step:'tell'});
  morning.action('finish');
  const record=model.record('morning');
  assert.equal(record.completed.find(row=>row.id==='tell').station,'3 号冷案展示台');
  assert.ok(record.materials.some(row=>row.food==='oil'));
  conservation(model);
});

test('folds group with oil already issued cannot move onto the cold display station',t=>{
  const model=fixture(t);
  const morning=operator(model);
  morning.action('reserve');
  morning.action('issue',{lot:'O-A'});
  const before=morning.group();
  reject('oil_issued',()=>morning.action('move',{station:'cold-3'}));
  assert.deepEqual(morning.group(),before);
  assert.equal(morning.group().station,'hot-1');
  conservation(model);
});

test('folds group moving cold before fold returns oil and locks dusting flour',t=>{
  const model=fixture(t);
  const morning=operator(model);
  morning.action('reserve');
  morning.action('issue',{lot:'F-A'});
  morning.action('issue',{lot:'W-A'});
  morning.action('step',{step:'mix'});
  const oilBefore=model.supply().find(row=>row.id==='oil');
  assert.equal(oilBefore.held,15);
  morning.action('move',{station:'cold-3'});
  const moved=morning.group();
  assert.equal(moved.station,'cold-3');
  assert.equal(moved.allocation.some(row=>row.food==='oil'),false);
  assert.deepEqual(moved.allocation.filter(row=>row.food==='flour'),[
    {food:'flour',lot:'F-A',grams:240,issued:240},
    {food:'flour',lot:'F-A',grams:30,issued:0},
  ]);
  assert.equal(moved.plan.rows.find(row=>row.food==='flour').grams,270);
  assert.equal(moved.plan.rows.some(row=>row.food==='oil'),false);
  assert.deepEqual(moved.plan.steps.find(row=>row.id==='fold').uses,['greens','flour']);
  const oil=model.supply().find(row=>row.id==='oil');
  assert.deepEqual([oil.held,oil.issued,oil.free],[0,0,320]);
  const flour=model.supply().find(row=>row.id==='flour');
  assert.deepEqual([flour.held,flour.issued,flour.free],[30,240,710]);
  // fold 须等撒面干粉与青菜全部领齐
  reject('not_ready',()=>morning.action('step',{step:'fold'}));
  morning.action('issue',{lot:'G-A'});
  reject('not_ready',()=>morning.action('step',{step:'fold'}));
  morning.action('issue',{lot:'F-A'});
  morning.action('step',{step:'fold'});
  morning.action('step',{step:'tell'});
  morning.action('finish');
  const record=model.record('morning');
  assert.equal(record.completed.find(row=>row.id==='mix').station,'1 号热案台');
  assert.equal(record.completed.find(row=>row.id==='fold').station,'3 号冷案展示台');
  assert.equal(record.materials.find(row=>row.food==='flour').grams,270);
  assert.equal(record.materials.some(row=>row.food==='oil'),false);
  const slip=model.printable('morning');
  assert.ok(slip.includes('3 号冷案展示台'));
  assert.ok(!slip.includes('植物油 · 15 g'));
  assert.ok(slip.includes('退回 植物油 O-A 15 g'));
  assert.ok(slip.includes('追加撒面干粉 F-A 30 g'));
  const history=model.history('morning');
  assert.ok(history.some(row=>row.kind==='move'&&row.label.includes('3 号冷案展示台')));
  conservation(model);
});

test('move to the cold display station is refused atomically when dusting flour is short',t=>{
  const model=fixture(t);
  const morning=operator(model);
  morning.plan(4);
  morning.action('reserve');
  morning.finish();
  const family=operator(model,'family');
  family.plan(8);
  family.action('reserve');
  assert.equal(model.supply().find(row=>row.id==='flour').free,20);
  const before=family.group();
  const supply=model.supply();
  reject('flour_short',()=>family.action('move',{station:'cold-3'}));
  assert.deepEqual(family.group(),before);
  assert.deepEqual(model.supply(),supply);
  assert.equal(family.group().station,'hot-2');
  assert.ok(family.group().allocation.some(row=>row.food==='oil'&&row.grams===40));
  conservation(model);
});

test('move validation rejects inactive groups, same station and unknown stations',t=>{
  const model=fixture(t);
  const morning=operator(model);
  reject('inactive',()=>morning.action('move',{station:'hot-2'}));
  morning.action('reserve');
  reject('same_station',()=>morning.action('move',{station:'hot-1'}));
  reject('missing_station',()=>morning.action('move',{station:'cold-9'}));
  reject('missing_station',()=>morning.action('move',{}));
  assert.equal(morning.group().station,'hot-1');
  conservation(model);
});

test('station operations and moves are idempotent through operation receipts',t=>{
  const model=fixture(t);
  const first=model.submitStation('hot-1','disable','receipt-disable',{});
  assert.equal(first.reused,false);
  const again=model.submitStation('hot-1','disable','receipt-disable',{});
  assert.deepEqual(again,{...first,reused:true});
  reject('different_request',()=>model.submitStation('hot-2','disable','receipt-disable',{}));
  const morning=operator(model);
  morning.action('reserve',{station:'hot-2'});
  const revision=morning.group().revision;
  // 办理失败不留回执，同一操作号可换内容继续办理
  reject('station_down',()=>model.submit('morning','move','receipt-move',{revision,station:'hot-1'}));
  const moved=model.submit('morning','move','receipt-move',{revision,station:'cold-3'});
  assert.equal(moved.reused,false);
  assert.equal(morning.group().station,'cold-3');
  const replay=model.submit('morning','move','receipt-move',{revision,station:'cold-3'});
  assert.deepEqual(replay,{...moved,reused:true});
  reject('different_request',()=>model.submit('morning','move','receipt-move',{revision,station:'hot-2'}));
  assert.equal(morning.group().station,'cold-3');
  conservation(model);
});

test('workstation state, bindings and per-step stations survive a restart',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'workshop-stations-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const database=join(directory,'work.sqlite');
  let clock=0;
  const time=()=>new Date(Date.UTC(2026,0,1,0,0,clock++));
  const first=counter(database,time);
  const morning=operator(first);
  morning.action('reserve');
  morning.action('issue',{lot:'F-A'});
  morning.action('issue',{lot:'W-A'});
  morning.action('step',{step:'mix'});
  first.submitStation('hot-1','disable','persist-disable',{});
  morning.action('move',{station:'hot-2'});
  const snapshot={group:first.group('morning'),stations:first.stations(),supply:first.supply()};
  first.close();
  const second=counter(database,time);
  t.after(()=>second.close());
  assert.deepEqual(second.group('morning'),snapshot.group);
  assert.deepEqual(second.stations(),snapshot.stations);
  assert.deepEqual(second.supply(),snapshot.supply);
  assert.equal(second.stations().find(row=>row.id==='hot-1').status,'maintenance');
  assert.equal(second.group('morning').station,'hot-2');
  const resumed=operator(second,'morning','resumed');
  resumed.finish();
  const record=second.record('morning');
  assert.equal(record.completed.find(row=>row.id==='mix').station,'1 号热案台');
  assert.equal(record.completed.find(row=>row.id==='fold').station,'2 号热案台');
  assert.equal(second.stations().find(row=>row.id==='hot-2').group,null);
  conservation(second);
});
