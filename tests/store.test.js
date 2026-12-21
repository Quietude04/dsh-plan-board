import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PlanStore, fail } from '../src/store.js';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-plan-board-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  return { dir, store: new PlanStore(join(dir, 'plan.json')), file: join(dir, 'plan.json') };
}

async function rejectsWith(promise, pattern) {
  await assert.rejects(promise, error => {
    assert.match(error.message, pattern);
    return true;
  });
}

test('empty board has no next action and makes no file before first write', async t => {
  const { store, file } = await fixture(t);
  const summary = await store.summary('s1');
  assert.equal(summary.next, null);
  assert.equal(summary.binding.sessionId, null);
  assert.deepEqual(summary.goals, []);
  await assert.rejects(readFile(file, 'utf8'), { code: 'ENOENT' });
});

test('first write auto-binds the conversation and later foreign writes are rejected', async t => {
  const { store, file } = await fixture(t);
  const result = await store.mutateTool('session-a', 'goal.add', {
    horizon: 'short',
    title: '准备下个月的项目分享',
    why: '想把这些天的实践梳理清楚',
    targetDate: '2027-01-15',
    steps: ['定提纲', '写讲稿', '试讲一次'],
  });
  assert.equal(result.autoBoundConversation, true);
  assert.equal(result.binding.sessionId, 'session-a');
  assert.equal(result.isPrimaryConversation, true);
  assert.equal(result.goals.length, 1);
  assert.equal(result.goals[0].steps.length, 3);
  assert.equal(result.next.label, '定提纲');

  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(saved.binding.sessionId, 'session-a');
  assert.equal(saved.counters.goal, 1);
  assert.equal(saved.counters.step, 3);

  await rejectsWith(store.mutateTool('session-b', 'goal.add', { horizon: 'long', title: '不该写入' }), /不是主规划对话/);
  const after = await store.summary('session-b');
  assert.equal(after.goals.length, 1);
  assert.equal(after.isPrimaryConversation, false);

  const rebound = await store.bindSession('session-b');
  assert.equal(rebound.binding.sessionId, 'session-b');
  assert.equal(rebound.isPrimaryConversation, true);
  const added = await store.mutateTool('session-b', 'goal.add', { horizon: 'long', title: '学习一门新语言', steps: ['每天练十分钟'] });
  assert.equal(added.goals.length, 2);
  await rejectsWith(store.mutateTool('session-a', 'goal.update', { goalId: 'g1', expectedVersion: 1, status: 'paused' }), /不是主规划对话/);
});

test('steps, versions, focus and auto-selection behave as a user would expect', async t => {
  const { store } = await fixture(t);
  const before = await store.mutateTool('s1', 'goal.add', { horizon: 'long', title: '做一个自己的小工具', steps: ['确认需求', '写出原型'] });
  const short = await store.mutateTool('s1', 'goal.add', { horizon: 'short', title: '这周整理书桌', steps: ['清空桌面', '分类收纳'] });
  assert.equal(before.next.label, '确认需求');
  assert.equal(short.next.label, '清空桌面');
  assert.equal(short.next.goalId, 'g2');

  await rejectsWith(store.mutateTool('s1', 'step.update', { goalId: 'g2', stepId: 's3', expectedVersion: 999, done: true }), /已在别处更新/);
  const done = await store.mutateTool('s1', 'step.update', { goalId: 'g2', stepId: 's3', expectedVersion: 1, done: true });
  assert.equal(done.next.stepId, 's4');
  assert.equal(done.goals[1].progress.done, 1);
  assert.equal(done.goals[1].version, 2);

  const focused = await store.mutateTool('s1', 'focus.set', { goalId: 'g1', stepId: 's2', note: '先画出第一个界面草图' });
  assert.equal(focused.next.source, 'focus');
  assert.equal(focused.next.label, '先画出第一个界面草图');
  assert.equal(focused.next.stepTitle, '写出原型');
  assert.equal(focused.focus.goalId, 'g1');

  const doneFocused = await store.mutateTool('s1', 'step.update', { goalId: 'g1', stepId: 's2', expectedVersion: 1, done: true });
  assert.deepEqual(doneFocused.focus, { goalId: null, stepId: null, note: '' });
  assert.equal(doneFocused.next.goalId, 'g2');
  assert.equal(doneFocused.next.stepId, 's4');
});

test('goal update can change horizon, pause, finish and clear a date', async t => {
  const { store } = await fixture(t);
  await store.mutateTool('s1', 'goal.add', { horizon: 'short', title: '整理房间', why: '想找回专注', targetDate: '2027-02-01', steps: ['丢垃圾', '整理书架'] });
  const moved = await store.mutateTool('s1', 'goal.update', { goalId: 'g1', expectedVersion: 1, horizon: 'long', status: 'paused', targetDate: null, why: '换了节奏，慢慢来' });
  assert.equal(moved.goals[0].horizon, 'long');
  assert.equal(moved.goals[0].status, 'paused');
  assert.equal(moved.goals[0].targetDate, null);
  assert.equal(moved.goals[0].why, '换了节奏，慢慢来');
  assert.equal(moved.next, null);

  const active = await store.mutateTool('s1', 'goal.update', { goalId: 'g1', expectedVersion: 2, status: 'active' });
  assert.equal(active.goals[0].version, 3);
  assert.equal(active.next.label, '丢垃圾');
});

test('add, reorder, remove and undo restore goals, focus and counters', async t => {
  const { store } = await fixture(t);
  await store.mutateTool('s1', 'goal.add', { horizon: 'short', title: '写一篇文章', steps: ['列提纲', '写初稿', '改一遍'] });
  const added = await store.mutateTool('s1', 'step.add', { goalId: 'g1', expectedVersion: 1, title: '找配图', position: 2 });
  assert.deepEqual(added.goals[0].steps.map(step => step.title), ['列提纲', '找配图', '写初稿', '改一遍']);
  assert.equal(added.goals[0].steps[1].id, 's4');

  const reordered = await store.mutateTool('s1', 'step.update', { goalId: 'g1', stepId: 's4', expectedVersion: 2, position: 4 });
  assert.deepEqual(reordered.goals[0].steps.map(step => step.id), ['s1', 's2', 's3', 's4']);
  const removed = await store.mutateTool('s1', 'step.remove', { goalId: 'g1', stepId: 's4', expectedVersion: 3 });
  assert.deepEqual(removed.goals[0].steps.map(step => step.id), ['s1', 's2', 's3']);
  assert.equal(removed.goals[0].version, 4);

  const undone = await store.undo('s1');
  assert.deepEqual(undone.goals[0].steps.map(step => step.id), ['s1', 's2', 's3', 's4']);
  assert.equal(undone.goals[0].version, 3);
  assert.equal(undone.undoCount, 3);
  await rejectsWith(store.undo('s2'), /不是主规划对话/);
});

test('ui mutations bypass the conversation binding and undo works from the host page', async t => {
  const { store } = await fixture(t);
  await store.mutateTool('s1', 'goal.add', { horizon: 'short', title: '从界面改', steps: ['旧标题'] });
  await store.mutateUi('step.update', { goalId: 'g1', stepId: 's1', expectedVersion: 1, title: '新标题' });
  const view = await store.viewForUi();
  assert.equal(view.goals[0].steps[0].title, '新标题');
  assert.equal(view.recentHistory[0].summary, '修改步骤「新标题」（目标「从界面改」）');
  const undone = await store.undo('ui');
  assert.equal(undone.goals[0].steps[0].title, '旧标题');
});

test('validation catches bad input before changing the file and new instances reload saved data', async t => {
  const { store, dir, file } = await fixture(t);
  await store.mutateTool('s1', 'goal.add', { horizon: 'short', title: '保留我', steps: ['步骤'] });
  const snapshot = await readFile(file, 'utf8');
  await assert.rejects(store.mutateTool('s1', 'goal.add', { horizon: 'short', title: '   ' }), /目标标题/);
  await assert.rejects(store.mutateTool('s1', 'goal.add', { horizon: 'short', title: '坏日期', targetDate: '2026-02-31' }), /有效/);
  await assert.rejects(store.mutateTool('s1', 'focus.set', { goalId: 'g1', stepId: 'nope' }), /不属于/);
  await assert.rejects(store.mutateTool('s1', 'goal.add', { horizon: 'middle', title: '坏分类' }), /horizon/);
  assert.equal(await readFile(file, 'utf8'), snapshot);
  const second = new PlanStore(join(dir, 'plan.json'));
  const summary = await second.summary('s1');
  assert.equal(summary.goals.length, 1);
  assert.equal(summary.goals[0].title, '保留我');
  assert.equal(summary.isPrimaryConversation, true);
});

test('a long checklist can be reordered without losing ids and limits are enforced', async t => {
  const { store } = await fixture(t);
  const steps = Array.from({ length: 12 }, (_, index) => `第 ${index + 1} 步`);
  await store.mutateTool('s1', 'goal.add', { horizon: 'long', title: '一整年的计划', steps });
  await rejectsWith(store.mutateTool('s1', 'goal.add', { horizon: 'short', title: '太多步骤', steps: [...steps, '多一步'] }), /最多 12/);
  const moved = await store.mutateTool('s1', 'step.update', { goalId: 'g1', stepId: 's1', expectedVersion: 1, position: 12 });
  assert.equal(moved.goals[0].steps[11].id, 's1');
  assert.equal(moved.goals[0].steps[0].id, 's2');
  await rejectsWith(store.mutateTool('s1', 'step.update', { goalId: 'g1', stepId: 's1', expectedVersion: 2, position: 13 }), /position/);
});

test('corrupt data is never overwritten and stays readable for recovery', async t => {
  const { store, file } = await fixture(t);
  await store.mutateTool('s1', 'goal.add', { horizon: 'short', title: '原来正常', steps: [] });
  const corrupt = '{"format":1,"revision":1,"goals":"broken"}';
  await import('node:fs/promises').then(fs => fs.writeFile(file, corrupt, 'utf8'));
  await rejectsWith(store.mutateTool('s1', 'goal.add', { horizon: 'short', title: '不能写' }), /格式无效|不是有效 JSON/);
  assert.equal(await readFile(file, 'utf8'), corrupt);
});

test('failure status codes are preserved for HTTP and tool callers', async t => {
  const { store } = await fixture(t);
  await store.mutateTool('s1', 'goal.add', { horizon: 'short', title: '状态测试' });
  await assert.rejects(store.mutateTool('s2', 'goal.add', { horizon: 'short', title: 'x' }), error => {
    assert.equal(error.status, 403);
    return true;
  });
  await assert.rejects(store.mutateTool('s1', 'goal.update', { goalId: 'g-error', expectedVersion: 1, title: 'x' }), error => {
    assert.equal(error.status, 404);
    return true;
  });
  assert.equal(fail('x', 418).status, 418);
});

test('advice and notes live on the goal card with kinds, versions and undo', async t => {
  const { store, file } = await fixture(t);
  const created = await store.mutateTool('s1', 'goal.add', { horizon: 'short', title: '做一个小程序', steps: ['确认需求'] });
  assert.deepEqual(created.goals[0].notes, []);

  const advised = await store.mutateTool('s1', 'note.add', {
    goalId: 'g1', expectedVersion: 1, kind: 'advice', text: '先用最小版本验证需求，再决定要不要加复杂功能。',
  });
  assert.equal(advised.result.created.noteId, 'n1');
  assert.equal(advised.result.created.version, 2);
  assert.equal(advised.goals[0].notes[0].kind, 'advice');
  assert.equal(advised.goals[0].notes[0].text, '先用最小版本验证需求，再决定要不要加复杂功能。');
  assert.equal(advised.next.label, '确认需求');

  const noted = await store.mutateTool('s1', 'note.add', {
    goalId: 'g1', expectedVersion: 2, text: '用户说只有晚上有时间。',
  });
  assert.equal(noted.result.created.note.kind, 'note');
  assert.equal(noted.goals[0].notes.length, 2);
  await rejectsWith(store.mutateTool('s1', 'note.add', { goalId: 'g1', expectedVersion: 2, text: '旧版本写入' }), /已在别处更新/);
  await rejectsWith(store.mutateTool('s1', 'note.add', { goalId: 'g1', expectedVersion: 3, kind: 'rumor', text: '不存在的类型' }), /kind/);
  await rejectsWith(store.mutateTool('s1', 'note.add', { goalId: 'g1', expectedVersion: 3, text: '   ' }), /建议或备注/);
  await rejectsWith(store.mutateTool('s2', 'note.add', { goalId: 'g1', expectedVersion: 3, text: '别的对话不能写' }), /不是主规划对话/);

  const changed = await store.mutateTool('s1', 'note.update', {
    goalId: 'g1', noteId: 'n1', expectedVersion: 3, kind: 'decision', text: '用户已确认：先做最小版本。',
  });
  assert.equal(changed.goals[0].notes[0].kind, 'decision');
  assert.equal(changed.goals[0].notes[0].text, '用户已确认：先做最小版本。');
  assert.equal(changed.goals[0].version, 4);

  const fromUi = await store.mutateUi('note.add', { goalId: 'g1', expectedVersion: 4, kind: 'advice', text: '从桌面挂件添加的建议。' });
  assert.equal(fromUi.created.noteId, 'n3');
  const undoneUi = await store.undo('ui');
  assert.equal(undoneUi.goals[0].notes.length, 2);
  assert.equal(undoneUi.goals[0].notes[0].kind, 'decision');

  const removed = await store.mutateTool('s1', 'note.remove', { goalId: 'g1', noteId: 'n2', expectedVersion: 4 });
  assert.equal(removed.goals[0].notes.length, 1);
  assert.equal(removed.goals[0].notes[0].id, 'n1');
  const undone = await store.undo('s1');
  assert.equal(undone.goals[0].notes.length, 2);

  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(saved.goals[0].notes.length, 2);
  // Undo after the UI-added note rolled the counter back with the rest of the snapshot.
  assert.equal(saved.counters.note, 2);
  assert.ok(saved.history.some(entry => entry.action === 'note.add'));
});

test('v0.3 files load in place: retention defaults, completed time is backfilled, and favorites protect a goal', async t => {
  const { store, file } = await fixture(t);
  const at = new Date(Date.now() - 200 * 86400000).toISOString();
  const legacy = {
    format: 1, revision: 2, updatedAt: at, binding: { sessionId: 'old-session', boundAt: at },
    counters: { goal: 1, step: 1, note: 0 },
    goals: [{
      id: 'g1', horizon: 'short', title: '旧版本已经完成的目标', why: '', targetDate: null, status: 'done', version: 1,
      createdAt: at, updatedAt: at, notes: [], steps: [{ id: 's1', title: '旧步骤', done: true, note: '', createdAt: at, updatedAt: at, completedAt: at }],
    }],
    focus: { goalId: null, stepId: null, note: '' }, history: [], undoStack: [],
  };
  await writeFile(file, JSON.stringify(legacy), 'utf8');

  const loaded = await store.summary('old-session');
  assert.equal(loaded.settings.completedRetentionDays, 90);
  assert.deepEqual(loaded.cleanup, { lastRunAt: null, lastRemovedCount: 0, lastRemovedTitles: [] });
  assert.equal(loaded.goals[0].favorite, false);
  assert.equal(loaded.goals[0].completedAt, at);
  assert.equal(loaded.stats.completedGoals, 1);
  assert.equal(loaded.stats.achievementGoals, 0);
  assert.deepEqual(loaded.goals[0].checkin, {
    enabled: false, dates: [], startedOn: null,
    total: 0, currentStreak: 0, longestStreak: 0, checkedToday: false,
  });

  const favorite = await store.mutateTool('old-session', 'goal.update', { goalId: 'g1', expectedVersion: 1, favorite: true });
  assert.equal(favorite.goals[0].favorite, true);
  assert.ok(favorite.goals[0].favoritedAt);
  assert.equal(favorite.stats.achievementGoals, 1);
  const protectedRun = await store.pruneCompleted({ now: new Date().toISOString(), trigger: 'test' });
  assert.equal(protectedRun.removedCount, 0);
  assert.equal(protectedRun.changed, false);
  assert.equal((await store.summary()).goals.length, 1);
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(saved.format, 1);
  assert.equal(saved.goals[0].favorite, true);
});

test('completion time and favorites follow the goal state, and only done goals can be favorited', async t => {
  const { store } = await fixture(t);
  await store.mutateTool('s1', 'goal.add', { horizon: 'short', title: '先完成这个目标', steps: ['做事'] });
  await rejectsWith(store.mutateTool('s1', 'goal.update', { goalId: 'g1', expectedVersion: 1, favorite: true }), /只能把已完成的目标收藏/);
  const done = await store.mutateTool('s1', 'goal.update', { goalId: 'g1', expectedVersion: 1, status: 'done' });
  assert.ok(done.goals[0].completedAt);
  const favorited = await store.mutateTool('s1', 'goal.update', { goalId: 'g1', expectedVersion: 2, favorite: true });
  assert.equal(favorited.goals[0].favorite, true);
  assert.ok(favorited.goals[0].favoritedAt);
  const restored = await store.mutateTool('s1', 'goal.update', { goalId: 'g1', expectedVersion: 3, status: 'active' });
  assert.equal(restored.goals[0].completedAt, null);
  assert.equal(restored.goals[0].favorite, false);
  assert.equal(restored.goals[0].favoritedAt, null);
});

test('retention cleanup removes only expired ordinary completions, keeps favorites, logs, backs up and undoes', async t => {
  const { store, dir } = await fixture(t);
  for (const title of ['会自动清理的旧条目', '收藏的旧成就', '最近完成的条目']) {
    await store.mutateTool('s1', 'goal.add', { horizon: 'short', title, steps: ['完成它'] });
  }
  for (const id of ['g1', 'g2', 'g3']) {
    const [goal] = (await store.summary('s1')).goals.filter(item => item.id === id);
    await store.mutateTool('s1', 'goal.update', { goalId: id, expectedVersion: goal.version, status: 'done' });
  }
  await store.mutateTool('s1', 'goal.update', { goalId: 'g2', expectedVersion: 2, favorite: true });
  const data = await store.load();
  const nowMs = Date.now();
  const old = new Date(nowMs - 120 * 86400000).toISOString();
  const recent = new Date(nowMs - 20 * 86400000).toISOString();
  Object.assign(data.goals[0], { completedAt: old, updatedAt: old });
  Object.assign(data.goals[1], { completedAt: old, updatedAt: old, favoritedAt: old });
  Object.assign(data.goals[2], { completedAt: recent, updatedAt: recent });
  data.focus = { goalId: 'g1', stepId: 's1', note: '一个过期的重点' };
  await store.save(data);

  const first = await store.pruneCompleted({ trigger: 'unit-test' });
  assert.equal(first.changed, true);
  assert.equal(first.removedCount, 1);
  assert.deepEqual(first.removed.map(item => item.title), ['会自动清理的旧条目']);
  assert.equal(first.retentionDays, 90);
  const after = await store.summary('s1');
  assert.deepEqual(after.goals.map(item => item.id).sort(), ['g2', 'g3']);
  assert.equal(after.goals.find(item => item.id === 'g2').favorite, true);
  assert.equal(after.goals.find(item => item.id === 'g3').favorite, false);
  assert.equal(after.focus.goalId, null);
  assert.equal(after.cleanup.lastRemovedCount, 1);
  assert.equal(after.cleanup.lastRunAt, first.at);
  assert.deepEqual(after.cleanup.lastRemovedTitles, ['会自动清理的旧条目']);
  const uiAfter = await store.viewForUi();
  assert.ok(uiAfter.recentHistory.some(entry => entry.action === 'cleanup.auto'));
  assert.ok(JSON.parse(await readFile(join(dir, 'plan.cleanup-backup.json'), 'utf8')).goals.some(item => item.id === 'g1'));

  const second = await store.pruneCompleted({ trigger: 'unit-test' });
  assert.equal(second.changed, false);
  assert.equal(second.removedCount, 0);
  const undone = await store.undo('ui');
  assert.deepEqual(undone.goals.map(item => item.id).sort(), ['g1', 'g2', 'g3']);
  assert.equal(undone.focus.goalId, 'g1');
});

test('retention setting accepts only 0 or 7–3650 days, can disable cleanup, and an immediate setting change cleans and undoes', async t => {
  const { store } = await fixture(t);
  await store.mutateTool('s1', 'goal.add', { horizon: 'short', title: '普通的旧事项', steps: ['完成'] });
  await store.mutateTool('s1', 'goal.add', { horizon: 'short', title: '永久的成就', steps: ['完成'] });
  await store.mutateTool('s1', 'goal.update', { goalId: 'g1', expectedVersion: 1, status: 'done' });
  await store.mutateTool('s1', 'goal.update', { goalId: 'g2', expectedVersion: 1, status: 'done' });
  await store.mutateTool('s1', 'goal.update', { goalId: 'g2', expectedVersion: 2, favorite: true });
  const data = await store.load();
  const old = new Date(Date.now() - 50 * 86400000).toISOString();
  for (const goal of data.goals) { goal.completedAt = old; goal.updatedAt = old; goal.favoritedAt = goal.favorite ? old : null; }
  await store.save(data);

  for (const bad of [-1, 3, 6, 3651, 8.5]) {
    await rejectsWith(store.mutateTool('s1', 'settings.update', { retentionDays: bad }), /保留天数/);
  }
  const never = await store.mutateTool('s1', 'settings.update', { retentionDays: 0 });
  assert.equal(never.settings.completedRetentionDays, 0);
  assert.equal(never.result.removed.length, 0);
  assert.equal(never.goals.length, 2);
  assert.equal((await store.pruneCompleted()).removedCount, 0);

  const short = await store.mutateTool('s1', 'settings.update', { retentionDays: 30 });
  assert.equal(short.settings.completedRetentionDays, 30);
  assert.deepEqual(short.result.removed.map(item => item.title), ['普通的旧事项']);
  assert.deepEqual(short.goals.map(item => item.id), ['g2']);
  assert.equal(short.goals[0].favorite, true);
  const undone = await store.undo('s1');
  assert.equal(undone.settings.completedRetentionDays, 0);
  assert.deepEqual(undone.goals.map(item => item.id).sort(), ['g1', 'g2']);
});

test('completion snooze needs every step done, survives ticks and title edits, and resets when steps are added', async t => {
  const { store } = await fixture(t);
  await store.mutateTool('s1', 'goal.add', { horizon: 'short', title: '一次完成的小项目', steps: ['准备', '执行'] });
  await store.mutateTool('s1', 'step.update', { goalId: 'g1', stepId: 's1', expectedVersion: 1, done: true });
  await store.mutateTool('s1', 'step.update', { goalId: 'g1', stepId: 's2', expectedVersion: 2, done: true });
  let summary = await store.summary('s1');
  assert.equal(summary.goals[0].version, 3);
  assert.equal(summary.goals[0].completionPromptDismissedFor, '');

  const dismissed = await store.mutateUi('completion.dismiss', { goalId: 'g1', expectedVersion: 3 });
  assert.equal(dismissed.dismissed.signature, 's1|s2');
  summary = await store.summary('s1');
  assert.equal(summary.goals[0].completionPromptDismissedFor, 's1|s2');
  assert.equal(summary.goals[0].status, 'active');
  assert.equal(summary.goals[0].version, 4);

  await store.mutateUi('step.update', { goalId: 'g1', stepId: 's1', expectedVersion: 4, done: false });
  await store.mutateUi('step.update', { goalId: 'g1', stepId: 's1', expectedVersion: 5, done: true });
  summary = await store.summary('s1');
  assert.equal(summary.goals[0].completionPromptDismissedFor, 's1|s2');
  const repeat = await store.mutateUi('completion.dismiss', { goalId: 'g1', expectedVersion: 6 });
  assert.equal(repeat.dismissed.version, 6, 'an already remembered snooze does not bump the version again');

  await store.mutateUi('step.add', { goalId: 'g1', title: '补一个验收小步骤', expectedVersion: 6 });
  await rejectsWith(store.mutateUi('completion.dismiss', { goalId: 'g1', expectedVersion: 7 }), /还没有勾完全部步骤/);
  await store.mutateUi('step.update', { goalId: 'g1', stepId: 's3', expectedVersion: 7, done: true });
  const dismissedAgain = await store.mutateUi('completion.dismiss', { goalId: 'g1', expectedVersion: 8 });
  assert.equal(dismissedAgain.dismissed.signature, 's1|s2|s3');
  summary = await store.summary('s1');
  assert.equal(summary.goals[0].completionPromptDismissedFor, 's1|s2|s3');
  assert.equal(summary.goals[0].version, 9);

  await store.mutateUi('goal.update', { goalId: 'g1', expectedVersion: 9, title: '只是改了标题' });
  const unchanged = await store.mutateUi('completion.dismiss', { goalId: 'g1', expectedVersion: 10 });
  assert.equal(unchanged.dismissed.signature, 's1|s2|s3');
  assert.equal(unchanged.dismissed.version, 10);

  await store.mutateUi('goal.update', { goalId: 'g1', expectedVersion: 10, status: 'done' });
  summary = await store.summary('s1');
  assert.equal(summary.goals[0].completionPromptDismissedFor, '');
  await store.mutateUi('goal.update', { goalId: 'g1', expectedVersion: 11, status: 'active' });
  summary = await store.summary('s1');
  assert.equal(summary.goals[0].completionPromptDismissedFor, '');
});

test('undo keeps only the latest five edits', async t => {
  const { store } = await fixture(t);
  const created = await store.mutateTool('s1', 'goal.add', { horizon: 'short', title: '第 0 版', steps: ['第一步'] });
  let version = created.goals[0].version;
  for (let index = 1; index <= 6; index++) {
    const updated = await store.mutateTool('s1', 'goal.update', { goalId: 'g1', expectedVersion: version, title: `第 ${index} 版` });
    version = updated.goals[0].version;
  }
  assert.equal((await store.viewForUi()).undoCount, 5);

  for (const expected of ['第 5 版', '第 4 版', '第 3 版', '第 2 版', '第 1 版']) {
    const undone = await store.undo('ui');
    assert.equal(undone.goals[0].title, expected);
  }
  assert.equal((await store.viewForUi()).undoCount, 0);
  await rejectsWith(store.undo('ui'), /没有可以撤销/);
});

test('cache cleanup removes only the selected undo and activity data and keeps every goal intact', async t => {
  const { store } = await fixture(t);
  const created = await store.mutateTool('s1', 'goal.add', { horizon: 'long', title: '初始目标', steps: ['第一步'] });
  let version = created.goals[0].version;
  for (let index = 1; index <= 3; index++) {
    const updated = await store.mutateTool('s1', 'goal.update', { goalId: 'g1', expectedVersion: version, title: `名称 ${index}` });
    version = updated.goals[0].version;
  }
  const before = structuredClone(await store.load());
  assert.ok(before.undoStack.length > 0);
  assert.ok(before.history.length > 0);

  const noop = await store.clearCache({});
  assert.deepEqual(noop.removed, { undoStack: 0, history: 0 });
  assert.equal(noop.revision, before.revision, 'nothing selected leaves the file untouched');

  const undoOnly = await store.clearCache({ undoStack: true });
  assert.equal(undoOnly.removed.undoStack, before.undoStack.length);
  assert.equal(undoOnly.historyCount, before.history.length);
  assert.equal(undoOnly.revision, before.revision + 1);
  const afterUndo = await store.load();
  assert.deepEqual(afterUndo.goals, before.goals, 'goals and check-in history survive');
  assert.deepEqual(afterUndo.history, before.history);
  await rejectsWith(store.undo('ui'), /没有可以撤销/);

  const historyOnly = await store.clearCache({ history: true });
  assert.equal(historyOnly.removed.undoStack, 0);
  assert.equal(historyOnly.removed.history, before.history.length);
  const afterHistory = await store.load();
  assert.deepEqual(afterHistory.goals, before.goals);
  assert.deepEqual(afterHistory.history, []);
  assert.equal(afterHistory.revision, before.revision + 2);
  assert.equal(afterHistory.updatedAt >= before.updatedAt, true);
});

test('undo limit is configurable from 1 to 20 and trims old snapshots immediately', async t => {
  const { store } = await fixture(t);
  const created = await store.mutateTool('s1', 'goal.add', { horizon: 'short', title: '第 0 版', steps: ['第一步'] });
  let version = created.goals[0].version;
  for (let index = 1; index <= 6; index++) {
    const updated = await store.mutateTool('s1', 'goal.update', { goalId: 'g1', expectedVersion: version, title: `第 ${index} 版` });
    version = updated.goals[0].version;
  }
  assert.equal((await store.viewForUi()).undoCount, 5);
  const changed = await store.mutateUi('settings.update', { undoLimit: 2 });
  assert.equal(changed.settings.undoLimit, 2);
  assert.equal((await store.viewForUi()).undoCount, 2);
  // Changing a setting is itself undoable, so the first undo restores the
  // previous undo limit together with the state that existed when it changed.
  const undone = await store.undo('ui');
  assert.equal(undone.goals[0].title, '第 6 版');
  assert.equal(undone.settings.undoLimit, 5);
  const undoneAgain = await store.undo('ui');
  assert.equal(undoneAgain.goals[0].title, '第 5 版');
  await rejectsWith(store.undo('ui'), /没有可以撤销/);
  await rejectsWith(store.mutateUi('settings.update', { undoLimit: 21 }), /1.?20|撤销/);
  await rejectsWith(store.mutateUi('settings.update', { undoLimit: 0 }), /1.?20|撤销/);
  await rejectsWith(store.mutateUi('settings.update', { undoLimit: 1.5 }), /1.?20|撤销|整数/);
});

test('any goal can be deleted and restored with undo', async t => {
  const { store } = await fixture(t);
  await store.mutateTool('s1', 'goal.add', { horizon: 'short', title: '短期目标', steps: ['做事'] });
  await store.mutateTool('s1', 'goal.add', { horizon: 'long', title: '长期目标', steps: ['坚持'] });
  await store.mutateUi('goal.update', { goalId: 'g1', expectedVersion: 1, status: 'done' });
  await store.mutateUi('goal.update', { goalId: 'g2', expectedVersion: 1, status: 'dropped' });

  const first = await store.mutateUi('goal.delete', { goalId: 'g1', expectedVersion: 2 });
  assert.deepEqual((await store.summary('s1')).goals.map(goal => goal.id), ['g2']);
  assert.deepEqual(first.removed, { goalId: 'g1', title: '短期目标', horizon: 'short', status: 'done', version: 2 });

  await store.mutateUi('goal.delete', { goalId: 'g2', expectedVersion: 2 });
  assert.deepEqual((await store.summary('s1')).goals, []);

  const restoredSecond = await store.undo('ui');
  assert.deepEqual(restoredSecond.goals.map(goal => goal.id), ['g2']);
  assert.equal(restoredSecond.goals[0].status, 'dropped');
  const restoredFirst = await store.undo('ui');
  assert.deepEqual(restoredFirst.goals.map(goal => goal.id).sort(), ['g1', 'g2']);
  assert.equal(restoredFirst.goals.find(goal => goal.id === 'g1').status, 'done');
});

test('daily check-in requires a long goal, validates dates, is idempotent, keeps history and is undoable', async t => {
  const { store } = await fixture(t);
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  await store.mutateTool('s1', 'goal.add', { horizon: 'short', title: '短期目标', steps: ['做事'] });
  await rejectsWith(store.mutateUi('checkin.enable', { goalId: 'g1', expectedVersion: 1 }), /只有长期目标/);
  await store.mutateTool('s1', 'goal.add', { horizon: 'long', title: '每天阅读', steps: ['读十页'] });
  await rejectsWith(store.mutateUi('checkin.set', { goalId: 'g2', expectedVersion: 1, checked: true, date: today }), /请先开启/);

  const goal = async () => (await store.viewForUi()).goals.find(item => item.id === 'g2');
  await store.mutateUi('checkin.enable', { goalId: 'g2', expectedVersion: 1 });
  let current = await goal();
  assert.equal(current.checkin.enabled, true);
  assert.equal(current.version, 2);
  assert.match(current.checkin.startedOn, /^\d{4}-\d{2}-\d{2}$/);
  const startedOn = current.checkin.startedOn;
  const undoCount = (await store.viewForUi()).undoCount;
  await store.mutateUi('checkin.enable', { goalId: 'g2', expectedVersion: 2 });
  current = await goal();
  assert.equal(current.version, 2);
  assert.equal((await store.viewForUi()).undoCount, undoCount);

  await rejectsWith(store.mutateUi('checkin.set', { goalId: 'g2', expectedVersion: 2, date: '2999-01-01', checked: true }), /未来/);
  await rejectsWith(store.mutateUi('checkin.set', { goalId: 'g2', expectedVersion: 2, date: '2026-02-30', checked: true }), /日期/);
  const checked = await store.mutateUi('checkin.set', { goalId: 'g2', expectedVersion: 2, date: today, checked: true });
  current = await goal();
  assert.equal(checked.checkin.checked, true);
  assert.equal(current.checkin.checkedToday, true);
  assert.equal(current.checkin.currentStreak, 1);
  assert.equal(current.checkin.total, 1);
  assert.deepEqual(current.checkin.dates, [today]);
  assert.equal(current.version, 3);
  await store.mutateUi('checkin.set', { goalId: 'g2', expectedVersion: 3, date: today, checked: true });
  current = await goal();
  assert.equal(current.version, 3);
  await store.mutateUi('checkin.set', { goalId: 'g2', expectedVersion: 3, date: today, checked: false });
  current = await goal();
  assert.deepEqual(current.checkin.dates, []);
  assert.equal(current.version, 4);
  await store.mutateUi('checkin.set', { goalId: 'g2', expectedVersion: 4, date: today, checked: true });
  current = await goal();
  assert.equal(current.version, 5);

  await store.mutateUi('goal.update', { goalId: 'g2', expectedVersion: 5, horizon: 'short' });
  current = await goal();
  assert.equal(current.checkin.enabled, false);
  assert.deepEqual(current.checkin.dates, [today]);
  await rejectsWith(store.mutateUi('checkin.enable', { goalId: 'g2', expectedVersion: 6 }), /只有长期目标/);
  await store.mutateUi('goal.update', { goalId: 'g2', expectedVersion: 6, horizon: 'long' });
  current = await goal();
  assert.equal(current.checkin.enabled, false);
  assert.deepEqual(current.checkin.dates, [today]);
  await store.mutateUi('checkin.enable', { goalId: 'g2', expectedVersion: 7 });
  current = await goal();
  assert.equal(current.checkin.enabled, true);
  assert.equal(current.checkin.startedOn, startedOn);
  const undone = await store.undo('ui');
  assert.equal(undone.goals[1].checkin.enabled, false);
});
