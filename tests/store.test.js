import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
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
