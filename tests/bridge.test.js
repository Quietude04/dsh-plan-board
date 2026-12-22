import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { mock } from 'node:test';
import { PlanStore } from '../src/store.js';
import { makeBridge } from '../src/index.js';
import { appDirectory, defaultDataRoot, migrateLegacyData } from '../src/paths.js';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-plan-board-bridge-'));
  t.after(async () => { const { rm } = await import('node:fs/promises'); await rm(dir, { recursive: true, force: true }); });
  return dir;
}

test('data and app paths live outside the DSH profile', () => {
  const home = 'C:\\Users\\tester';
  assert.equal(defaultDataRoot({ APPDATA: 'C:\\Users\\tester\\AppData\\Roaming' }, home), 'C:\\Users\\tester\\AppData\\Roaming\\DSH Rising\\data');
  assert.equal(appDirectory({ LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local' }, home), 'C:\\Users\\tester\\AppData\\Local\\DSH Rising\\app');
  assert.equal(defaultDataRoot({}, home), 'C:\\Users\\tester\\AppData\\Roaming\\DSH Rising\\data');
});

test('legacy data is copied once, never overwritten, and the saved autostart preference is kept', async t => {
  const base = await fixture(t);
  const legacy = join(base, 'legacy');
  const root = join(base, 'new');
  await mkdir(legacy, { recursive: true });
  await writeFile(join(legacy, 'plan.json'), '{"legacy":true}', 'utf8');
  await writeFile(join(legacy, 'settings.json'), JSON.stringify({ autoWithDSH: true, autostart: false }), 'utf8');

  const first = migrateLegacyData(root, legacy);
  assert.equal(first.migrated, true);
  assert.equal(await readFile(join(root, 'plan.json'), 'utf8'), '{"legacy":true}');
  const settings = JSON.parse(await readFile(join(root, 'settings.json'), 'utf8'));
  assert.equal(settings.autoWithDSH, true);
  assert.equal(settings.autostart, false);
  assert.ok(existsSync(join(root, 'migration.json')));

  await writeFile(join(legacy, 'plan.json'), '{"legacy":false}', 'utf8');
  await writeFile(join(legacy, 'settings.json'), JSON.stringify({ autostart: false }), 'utf8');
  const second = migrateLegacyData(root, legacy);
  assert.equal(second.migrated, false);
  assert.equal(await readFile(join(root, 'plan.json'), 'utf8'), '{"legacy":true}');
  assert.equal(JSON.parse(await readFile(join(root, 'settings.json'), 'utf8')).autostart, false);
  assert.deepEqual((await readdir(root)).filter(name => name.startsWith('plan.json.')), []);
});

test('startup check writes a heartbeat, checks data locally, and never prompts a conversation', async t => {
  const dir = await fixture(t);
  const store = new PlanStore(join(dir, 'plan.json'));
  await store.mutateTool('primary-session', 'goal.add', { horizon: 'short', title: '整理书桌', steps: ['清空桌面'] });
  let prompts = 0;
  const ctx = { sessionController: { prompt: async () => { prompts += 1; throw new Error('startup must not prompt a conversation'); } } };
  const bridge = makeBridge(ctx, dir, store);
  bridge.write();
  assert.ok(existsSync(join(dir, 'bridge.json')));
  assert.equal(bridge.bridge.pid, process.pid);

  await bridge.runStartupCheck({ bootId: 'boot-local' });
  assert.equal(prompts, 0, 'startup check must not depend on sessionController');
  assert.equal(bridge.bridge.sessionId, 'primary-session');
  assert.equal(bridge.bridge.lastNotifyOk, true);
  assert.equal(bridge.bridge.lastNotifyMessage, '本次启动只做本地数据检查，不会写入主对话。');
  assert.equal(bridge.bridge.lastCheckOk, true);
  assert.equal(bridge.bridge.lastCheckMessage, '已连接主对话 · 前方道路拥堵，但您仍在最优路线上');
  const disk = JSON.parse(await readFile(join(dir, 'bridge.json'), 'utf8'));
  assert.equal(disk.sessionId, 'primary-session');
  const marker = JSON.parse(await readFile(join(dir, 'startup-check.json'), 'utf8'));
  assert.equal(marker.mode, 'local');
  assert.equal(marker.bootId, 'boot-local');
  assert.equal(marker.ok, true);

  await bridge.runStartupCheck({ bootId: 'boot-local' });
  assert.equal(prompts, 0, 'repeated startup checks remain local');
  assert.equal(bridge.bridge.lastNotifyOk, true);
  bridge.remove();
  assert.equal(existsSync(join(dir, 'bridge.json')), false);
});

test('startup check stays local without a bound conversation and reports board gaps without a conversation service', async t => {
  const dir = await fixture(t);
  const store = new PlanStore(join(dir, 'plan.json'));
  const bridge = makeBridge({}, dir, store);
  await bridge.runStartupCheck();
  assert.equal(bridge.bridge.sessionId, null);
  assert.equal(bridge.bridge.lastNotifyOk, true);
  assert.match(bridge.bridge.lastNotifyMessage, /只做本地数据检查/);
  assert.match(bridge.bridge.lastCheckMessage, /尚未指定主规划对话/);
  assert.equal(JSON.parse(await readFile(join(dir, 'startup-check.json'), 'utf8')).mode, 'local');
  bridge.remove();

  const secondDir = await fixture(t);
  const secondStore = new PlanStore(join(secondDir, 'plan.json'));
  await secondStore.mutateTool('s1', 'goal.add', { horizon: 'short', title: '测试通知' });
  const localOnly = makeBridge({}, secondDir, secondStore);
  await localOnly.runStartupCheck();
  assert.equal(localOnly.bridge.lastNotifyOk, true);
  assert.match(localOnly.bridge.lastNotifyMessage, /只做本地数据检查/);
  assert.match(localOnly.bridge.lastCheckMessage, /还没有步骤/);
  assert.equal(JSON.parse(await readFile(join(secondDir, 'startup-check.json'), 'utf8')).mode, 'local');
  localOnly.remove();
});

test('the DSH bridge keeps moving its heartbeat timestamp so an idle widget stays connected', async t => {
  const dir = await fixture(t);
  const store = new PlanStore(join(dir, 'plan.json'));
  mock.timers.enable({ apis: ['setInterval', 'Date'] });
  t.after(() => mock.timers.reset());
  const bridge = makeBridge({}, dir, store);
  bridge.write();
  const before = bridge.bridge.heartbeatAt;
  const writtenBefore = JSON.parse(await readFile(join(dir, 'bridge.json'), 'utf8')).heartbeatAt;
  assert.equal(writtenBefore, before);
  mock.timers.tick(6000);
  assert.notEqual(bridge.bridge.heartbeatAt, before);
  assert.equal(JSON.parse(await readFile(join(dir, 'bridge.json'), 'utf8')).heartbeatAt, bridge.bridge.heartbeatAt);
  bridge.remove();
});
