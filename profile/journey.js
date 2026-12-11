import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

export async function walk(page, logger, origin, model) {
  const select = selector => page.locator(selector);
  const click = selector => select(selector).click();
  const see = selector => select(selector).waitFor({state: 'visible'});
  async function text(selector, expected) {
    await page.waitForFunction(({selector, expected}) =>
      document.querySelector(selector)?.textContent.includes(expected), {selector, expected});
  }
  async function view(name, marker, phase) {
    if (phase) logger.boundary(phase);
    await click('[data-view="' + name + '"]');
    await see(marker);
  }
  async function operation(selector, revision, group='morning') {
    await click(selector);
    await text('#notice', '办理完成。');
    assert.equal(model.group(group).revision, revision);
  }
  await page.goto(origin);
  await see('[data-group="morning"]');
  await page.waitForLoadState('networkidle');
  const initial = await logger.metrics();

  logger.boundary('preparation');
  await click('[data-group="morning"]');
  await see('[data-prep="morning"]');
  await select('[name="count"]').fill('4');
  assert.equal(await select('[data-reserve]').isDisabled(), true);

  logger.boundary('forecast');
  await click('[data-forecast]');
  await see('[data-forecast-ready="true"]');
  assert.equal(model.group('morning').revision, 0);
  await operation('[data-save]', 1);
  await text('[data-prep-version]', '1');
  await select('[name="station"]').selectOption('hot-1');
  await operation('[data-reserve]', 2);
  assert.equal(model.group('morning').station, 'hot-1');
  assert.deepEqual(model.group('morning').allocation.filter(item => item.food === 'flour').map(item => [item.lot, item.grams]),
    [['F-A', 280], ['F-B', 40]]);
  const original = model.group('morning');

  logger.boundary('competing-plan');
  await click('[data-group="family"]');
  await see('[data-prep="family"]');
  await select('[name="count"]').fill('10');
  await click('[data-forecast]');
  await see('[data-forecast-ready="false"]');
  await operation('[data-save]', 1, 'family');
  await text('[data-prep-version]', '1');
  assert.equal(await select('[data-reserve]').isDisabled(), true);
  assert.deepEqual(model.group('morning'), original);
  assert.equal(model.group('family').state, 'draft');

  await click('[data-group="morning"]');
  await see('[data-prep="morning"]');
  await view('teaching', '[data-teaching]', 'stages');
  assert.equal(await select('[data-step="mix"]').isDisabled(), true);
  await text('[data-step-status="mix"]', '待领取食材');
  logger.boundary('explanation');
  await click('[data-lesson="mix"]');
  await see('[data-explanation="mix"]');
  await page.getByRole('button', {name:'查看英文'}).click();
  await page.getByText('Compare the labelled quantities.').waitFor();
  await page.getByRole('button', {name:'收起讲解'}).click();

  await view('materials', '[data-materials]', 'materials');
  const issueUrl = origin + '/api/group/morning/issue';
  let intercepted = 0;
  await page.route(issueUrl, async route => {
    if (intercepted++) return route.continue();
    const reply = await route.fetch();
    assert.equal(reply.status(), 201);
    await route.abort('failed');
  });
  await click('[data-issue="F-A"]');
  await text('#notice', '办理回执暂未收到。');
  assert.equal(model.group('morning').revision, 3);
  await page.getByRole('button', {name:'重新确认'}).click();
  await text('#notice', '已取回原办理结果。');
  await page.unroute(issueUrl);
  assert.equal(model.group('morning').history.filter(event => event.kind === 'issue').length, 1);
  assert.equal(model.group('morning').revision, 3);
  await view('teaching', '[data-teaching]');
  assert.equal(await select('[data-step="mix"]').isDisabled(), true);
  await view('materials', '[data-materials]');
  await operation('[data-issue="F-B"]', 4);
  await operation('[data-issue="W-A"]', 5);
  await view('teaching', '[data-teaching]');
  assert.equal(await select('[data-step="fold"]').isDisabled(), true);
  await operation('[data-step="mix"]', 6);
  assert.equal(await select('[data-step="fold"]').isDisabled(), true);
  await view('materials', '[data-materials]');
  await operation('[data-issue="G-A"]', 7);
  await operation('[data-issue="O-A"]', 8);
  await view('teaching', '[data-teaching]');
  assert.equal(await select('[data-step="fold"]').isDisabled(), false);

  logger.boundary('stations');
  await click('#stations');
  await see('[data-stations]');
  await text('[data-station-status="hot-1"]', '可用');
  await click('[data-disable="hot-1"]');
  await text('#notice', '办理完成。');
  assert.equal(model.stations().find(row => row.id === 'hot-1').status, 'maintenance');
  assert.throws(() => model.submit('morning', 'step', 'journey-blocked', {revision:8, step:'fold'}),
    error => error.code === 'station_down');
  await click('[data-group="morning"]');
  await see('[data-prep="morning"]');
  await view('teaching', '[data-teaching]');
  await see('[data-station-down]');
  assert.equal(await select('[data-step="fold"]').isDisabled(), true);
  assert.equal(await select('[data-finish]').isDisabled(), true);
  await click('#stations');
  await see('[data-stations]');
  await select('[data-move-target="morning"]').selectOption('hot-2');
  await click('[data-move="morning"]');
  await text('#notice', '办理完成。');
  assert.equal(model.group('morning').station, 'hot-2');
  assert.equal(model.group('morning').revision, 9);
  await click('[data-enable="hot-1"]');
  await text('#notice', '办理完成。');
  assert.equal(model.stations().find(row => row.id === 'hot-1').status, 'available');

  logger.boundary('resume');
  await click('[data-group="morning"]');
  await see('[data-prep="morning"]');
  await view('teaching', '[data-teaching]');
  await text('[data-station]', '2 号热案台');
  assert.equal(await select('[data-station-down]').count(), 0);
  await operation('[data-step="fold"]', 10);
  await operation('[data-step="tell"]', 11);
  logger.boundary('record');
  await operation('[data-finish]', 12);
  await see('[data-record="morning"]');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', {name:'下载课后记录'}).click(),
  ]);
  const slip = await readFile(await download.path(), 'utf8');
  assert.ok(slip.includes('F-A · 280 g'));
  assert.ok(slip.includes('F-B · 40 g'));
  assert.ok(slip.includes('讲解呈现'));
  assert.ok(slip.includes('1 号热案台'));
  assert.ok(slip.includes('2 号热案台'));

  await view('history', '[data-history]', 'history');
  await page.getByText('领料 面粉 · F-A · 280 g').waitFor();
  await page.getByText('转入 2 号热案台').waitFor();
  await page.getByText('完成 折叠观察 · 2 号热案台').waitFor();
  logger.boundary('pantry');
  await click('#pantry');
  await see('[data-pantry]');
  logger.boundary('stock-detail');
  await click('[data-food-detail="flour"]');
  await see('[data-food="flour"]');
  const flour = model.supply().find(row => row.id === 'flour');
  assert.deepEqual([flour.held, flour.issued, flour.free], [0, 320, 660]);

  logger.boundary('records-index');
  await click('#records');
  await click('[data-record-link="morning"]');
  await see('[data-record="morning"]');
  const recordText = await select('#work').textContent();
  assert.ok(recordText.includes('1 号热案台'));
  assert.ok(recordText.includes('2 号热案台'));

  logger.boundary('cold-transfer');
  await click('[data-group="family"]');
  await see('[data-prep="family"]');
  await select('[name="count"]').fill('2');
  await operation('[data-save]', 2, 'family');
  await select('[name="station"]').selectOption('hot-1');
  await operation('[data-reserve]', 3, 'family');
  assert.equal(model.group('family').station, 'hot-1');
  await view('materials', '[data-materials]');
  await operation('[data-issue="F-B"]', 4, 'family');
  await operation('[data-issue="W-A"]', 5, 'family');
  await view('teaching', '[data-teaching]');
  await operation('[data-step="mix"]', 6, 'family');
  await click('#stations');
  await see('[data-stations]');
  await select('[data-move-target="family"]').selectOption('cold-3');
  await click('[data-move="family"]');
  await text('#notice', '办理完成。');
  const converted = model.group('family');
  assert.equal(converted.station, 'cold-3');
  assert.equal(converted.revision, 7);
  assert.equal(converted.allocation.some(row => row.food === 'oil'), false);
  assert.deepEqual(converted.allocation.filter(row => row.food === 'flour'), [
    {food:'flour', lot:'F-B', grams:160, issued:160},
    {food:'flour', lot:'F-B', grams:20, issued:0},
  ]);
  assert.equal(converted.plan.rows.find(row => row.food === 'flour').grams, 180);
  assert.equal(model.supply().find(row => row.id === 'oil').free, 300);
  await click('[data-group="family"]');
  await see('[data-prep="family"]');
  await view('materials', '[data-materials]');
  await operation('[data-issue="G-A"]', 8, 'family');
  await operation('[data-issue="F-B"]:not([disabled])', 9, 'family');
  await view('teaching', '[data-teaching]');
  await operation('[data-step="fold"]', 10, 'family');
  await operation('[data-step="tell"]', 11, 'family');
  await operation('[data-finish]', 12, 'family');
  await see('[data-record="family"]');
  const familySlip = model.printable('family');
  assert.ok(familySlip.includes('3 号冷案展示台'));
  assert.ok(familySlip.includes('退回 植物油 O-A 10 g'));
  assert.ok(familySlip.includes('追加撒面干粉 F-B 20 g'));
  assert.ok(!familySlip.includes('植物油 · 10 g'));
  const flourAfter = model.supply().find(row => row.id === 'flour');
  assert.deepEqual([flourAfter.held, flourAfter.issued, flourAfter.free], [0, 500, 480]);
  assert.deepEqual(model.group('family').spots, {mix:'hot-1', fold:'cold-3', tell:'cold-3'});

  logger.boundary('switching');
  await click('[data-group="market"]');
  await click('#stations');
  await see('[data-stations]');
  assert.equal(await select('[data-prep]').count(), 0);
  await click('[data-group="morning"]');
  await click('[data-group="market"]');
  await see('[data-prep="market"]');
  assert.equal(await select('[data-prep="morning"]').count(), 0);
  assert.equal(await select('[data-stations]').count(), 0);

  await page.waitForLoadState('networkidle');
  const end = await logger.metrics();
  return {
    requests: logger.rows(),
    initial,
    end,
    result: {
      group: model.group('morning'),
      record: model.record('morning'),
      slip,
      supply: model.supply(),
      competitor: model.group('family'),
      familyRecord: model.record('family'),
      stations: model.stations(),
      history: model.history('morning'),
    },
  };
}
