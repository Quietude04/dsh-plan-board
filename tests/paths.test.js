import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { appDirectory, defaultDataRoot, legacyDataRoot, migrateLegacyData, migratePreviousData, previousDataRoot } from '../src/paths.js';

test('data and runtime locations live under the app-owned AppData directories', () => {
  const env = { APPDATA: 'C:\\Users\\me\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' };
  assert.equal(defaultDataRoot(env, 'C:\\Users\\me'), join(env.APPDATA, 'DSH Rising', 'data'));
  assert.equal(appDirectory(env, 'C:\\Users\\me'), join(env.LOCALAPPDATA, 'DSH Rising', 'app'));
  assert.equal(previousDataRoot(env, 'C:\\Users\\me'), join(env.APPDATA, 'DSH PlanBoard', 'data'));
  assert.equal(legacyDataRoot('C:\\Users\\me'), 'C:\\Users\\me\\.dsh\\storages\\dsh-plan-board');
});

test('renaming copies every durable data file from the previous folder without overwriting or moving logs', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-rising-migrate-'));
  t.after(async () => { await rm(temp, { recursive: true, force: true }); });
  const oldRoot = join(temp, 'old');
  const newRoot = join(temp, 'new');
  await mkdir(oldRoot, { recursive: true });
  for (const [name, content] of [
    ['plan.json', '{"goals":[]}'],
    ['timer.json', '{"sessions":[]}'],
    ['quotes.json', '{"version":2,"quotes":[]}'],
    ['widget-state.json', '{"theme":"dark"}'],
    ['settings.json', '{"autostart":false}'],
    ['extras.json', '{"kept":true}'],
    ['bridge.json', '{"pid":1}'],
    ['widget.log', 'transient'],
  ]) await writeFile(join(oldRoot, name), content, 'utf8');

  const result = migratePreviousData(newRoot, oldRoot);
  assert.equal(result.migrated, true);
  for (const name of ['plan.json', 'timer.json', 'quotes.json', 'widget-state.json', 'settings.json', 'extras.json']) {
    assert.equal(await readFile(join(newRoot, name), 'utf8'), await readFile(join(oldRoot, name), 'utf8'));
  }
  await assert.rejects(readFile(join(newRoot, 'bridge.json'), 'utf8'), { code: 'ENOENT' });
  await assert.rejects(readFile(join(newRoot, 'widget.log'), 'utf8'), { code: 'ENOENT' });
  assert.equal(JSON.parse(await readFile(join(newRoot, 'migration-rising.json'), 'utf8')).copied, 6);
  assert.equal(await readFile(join(oldRoot, 'plan.json'), 'utf8'), '{"goals":[]}', 'the old folder stays as a backup');

  await writeFile(join(newRoot, 'plan.json'), '{"goals":["newer"]}', 'utf8');
  assert.equal(migratePreviousData(newRoot, oldRoot).migrated, false);
  assert.equal(await readFile(join(newRoot, 'plan.json'), 'utf8'), '{"goals":["newer"]}');
});

test('first migration copies portable data and saved settings without force-enabling login autostart', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-plan-board-migrate-'));
  t.after(async () => { await rm(temp, { recursive: true, force: true }); });
  const oldRoot = join(temp, 'old');
  const newRoot = join(temp, 'new');
  await mkdir(oldRoot, { recursive: true });
  await writeFile(join(oldRoot, 'plan.json'), '{"format":1,"marker":"old"}', 'utf8');
  await writeFile(join(oldRoot, 'settings.json'), '{"autoWithDSH":true,"autostart":false}', 'utf8');
  await writeFile(join(oldRoot, 'widget-state.json'), '{"theme":"dark"}', 'utf8');
  await writeFile(join(oldRoot, 'widget-profile'), 'not portable', 'utf8');

  const result = migrateLegacyData(newRoot, oldRoot);
  assert.equal(result.migrated, true);
  assert.equal(await readFile(join(newRoot, 'plan.json'), 'utf8'), '{"format":1,"marker":"old"}');
  assert.deepEqual(JSON.parse(await readFile(join(newRoot, 'settings.json'), 'utf8')), { autoWithDSH: true, autostart: false });
  assert.equal(await readFile(join(newRoot, 'widget-state.json'), 'utf8'), '{"theme":"dark"}');
  await assert.rejects(readFile(join(newRoot, 'widget-profile'), 'utf8'), { code: 'ENOENT' });

  // Newer edits survive a second migration, and the old backup remains untouched.
  await writeFile(join(newRoot, 'plan.json'), '{"format":1,"marker":"new"}', 'utf8');
  const second = migrateLegacyData(newRoot, oldRoot);
  assert.equal(second.migrated, false);
  assert.equal(await readFile(join(newRoot, 'plan.json'), 'utf8'), '{"format":1,"marker":"new"}');
  assert.equal(await readFile(join(oldRoot, 'settings.json'), 'utf8'), '{"autoWithDSH":true,"autostart":false}');
});

test('the desktop shortcut script receives the data root separately and quotes it in the shortcut arguments', async () => {
  const vbs = await readFile(new URL('../assets/create-shortcut.vbs', import.meta.url), 'utf8');
  const manager = await readFile(new URL('../src/widget-manager.js', import.meta.url), 'utf8');
  assert.match(vbs, /If a\.Count < 4 Then WScript\.Quit 2/);
  assert.ok(vbs.includes('sc.Arguments = "--data-root=""" & a(1) & """"'));
  assert.ok(manager.includes("runWscript(SHORTCUT_VBS, [targetExe, this.root, this.appDir, 'DSH 日行'])"));
  assert.ok(manager.includes("join(desktop, 'DSH 日行.lnk')"));
  assert.ok(manager.includes("join(desktop, 'DSH 规划台.lnk')"), 'the old shortcut name is retained only for cleanup on upgrade');
  assert.ok(!manager.includes('const dataArg = `--data-root='));
});
