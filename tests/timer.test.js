import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const timer = require('../widget/timer-model.cjs');

const T0 = Date.UTC(2026, 11, 21, 12, 0, 0);

test('timer rejects invalid starts and operations without an active timer', () => {
  const data = timer.emptyTimerData();
  assert.deepEqual(timer.timerSnapshot(data, T0), { version: 1, active: null, history: [], nowMs: T0 });
  assert.throws(() => timer.startTimer(data, { mode: 'egg' }, T0), /mode 必须是/);
  assert.throws(() => timer.startTimer(data, { mode: 'countdown', durationSec: 0 }, T0), /倒计时时长/);
  assert.throws(() => timer.startTimer(data, { mode: 'countdown', durationSec: 86401 }, T0), /倒计时时长/);
  assert.throws(() => timer.pauseTimer(data, T0), /没有进行中的计时/);
  assert.throws(() => timer.resumeTimer(data, T0), /没有可以继续的计时/);
  assert.throws(() => timer.finishTimer(data, T0), /没有可以结束的计时/);
  assert.deepEqual(timer.cancelTimer(data, T0), { cancelled: null, snapshot: timer.timerSnapshot(data, T0) });
  assert.equal(data.nextId, 1);
});

test('stopwatch freezes while paused, accumulates across resume and records a linked goal', () => {
  const data = timer.emptyTimerData();
  let snapshot = timer.startTimer(data, {
    mode: 'stopwatch', goalId: 'g1', stepId: 's2', label: '写验收清单',
  }, T0);
  assert.equal(snapshot.active.id, 't1');
  assert.equal(snapshot.active.elapsedMs, 0);
  assert.equal(snapshot.active.durationMs, null);
  assert.equal(snapshot.active.remainingMs, null);
  assert.equal(timer.timerSnapshot(data, T0 + 65_000).active.elapsedMs, 65_000);

  timer.pauseTimer(data, T0 + 100_000);
  assert.equal(data.active.status, 'paused');
  assert.equal(data.active.accumulatedMs, 100_000);
  assert.equal(timer.timerSnapshot(data, T0 + 500_000).active.elapsedMs, 100_000);
  assert.equal(timer.pauseTimer(data, T0 + 520_000).active.elapsedMs, 100_000);

  timer.resumeTimer(data, T0 + 600_000);
  const running = timer.timerSnapshot(data, T0 + 630_000);
  assert.equal(running.active.elapsedMs, 130_000);
  assert.equal(running.active.runningSince, T0 + 600_000);
  const finished = timer.finishTimer(data, T0 + 630_000);
  assert.deepEqual(finished.record, {
    id: 't1', mode: 'stopwatch', startedAt: T0, endedAt: T0 + 630_000, durationSec: 130,
    plannedSec: null, goalId: 'g1', stepId: 's2', label: '写验收清单', completed: true,
    dailyCheckin: false,
  });
  assert.equal(finished.snapshot.active, null);
  assert.equal(finished.snapshot.history.length, 1);
  assert.equal(data.nextId, 2);
  assert.equal(timer.startTimer(data, { mode: 'stopwatch' }, T0 + 700_000).active.id, 't2');
});

test('a countdown that is finished early records the elapsed time and is not completed', () => {
  const data = timer.emptyTimerData();
  timer.startTimer(data, { mode: 'countdown', durationSec: 60, label: '专注 1 分钟' }, T0);
  let snapshot = timer.timerSnapshot(data, T0 + 20_000);
  assert.equal(snapshot.active.elapsedMs, 20_000);
  assert.equal(snapshot.active.remainingMs, 40_000);
  assert.equal(snapshot.active.durationMs, 60_000);
  timer.pauseTimer(data, T0 + 30_000);
  assert.equal(timer.timerSnapshot(data, T0 + 300_000).active.elapsedMs, 30_000);
  assert.equal(timer.tickTimer(data, T0 + 300_000), null, 'a paused countdown never expires on its own');

  timer.resumeTimer(data, T0 + 400_000);
  const finished = timer.finishTimer(data, T0 + 402_000);
  assert.equal(finished.record.completed, false);
  assert.equal(finished.record.durationSec, 32);
  assert.equal(finished.record.plannedSec, 60);
  assert.equal(finished.record.endedAt, T0 + 402_000);
  assert.equal(data.active, null);
});

test('tickTimer auto-finishes an expired countdown at the exact planned deadline', () => {
  const data = timer.emptyTimerData();
  timer.startTimer(data, { mode: 'countdown', durationSec: 5, goalId: 'g7' }, T0);
  assert.equal(timer.tickTimer(data, T0 + 4_999), null);
  const finished = timer.tickTimer(data, T0 + 9_000);
  assert.equal(finished.record.completed, true);
  assert.equal(finished.record.durationSec, 5);
  assert.equal(finished.record.startedAt, T0);
  assert.equal(finished.record.endedAt, T0 + 5_000);
  assert.equal(finished.record.goalId, 'g7');
  assert.equal(finished.snapshot.active, null);
  assert.equal(timer.tickTimer(data, T0 + 20_000), null);
});

test('cancel discards the active timer without touching history or the id counter', () => {
  const data = timer.emptyTimerData();
  timer.startTimer(data, { mode: 'stopwatch' }, T0);
  timer.finishTimer(data, T0 + 3_000);
  timer.startTimer(data, { mode: 'countdown', durationSec: 30 }, T0 + 5_000);
  const cancelled = timer.cancelTimer(data, T0 + 10_000);
  assert.equal(cancelled.cancelled, 't2');
  assert.equal(cancelled.snapshot.active, null);
  assert.equal(cancelled.snapshot.history.length, 1);
  assert.equal(data.nextId, 3);
  assert.equal(timer.startTimer(data, { mode: 'stopwatch' }, T0 + 20_000).active.id, 't3');
});

test('normalization recovers stale/corrupt state, repairs ids and keeps the newest 200 records', () => {
  const raw = {
    nextId: 1,
    active: { id: 't9', mode: 'countdown', status: 'paused', startedAt: T0, runningSince: T0 + 1, accumulatedMs: 2000, durationSec: 30 },
    history: Array.from({ length: 205 }, (_, index) => ({
      id: `t${index + 1}`, mode: 'stopwatch', startedAt: T0 + index, endedAt: T0 + index + 1000,
      durationSec: 1, completed: true,
    })),
  };
  const data = timer.normalizeTimerData(raw);
  assert.equal(data.history.length, timer.MAX_HISTORY);
  assert.equal(data.history[0].id, 't1');
  assert.equal(data.nextId, 206);
  assert.equal(data.active.id, 't9');
  assert.equal(data.active.runningSince, null);
  assert.equal(data.active.elapsedMs, undefined, 'normalization keeps stored state, not a snapshot projection');
  timer.cancelTimer(data, T0 + 999_000);
  assert.equal(timer.startTimer(data, { mode: 'stopwatch' }, T0 + 999_000).active.id, 't206');

  const corrupt = timer.normalizeTimerData({ nextId: -5, active: { mode: 'countdown', durationSec: 0 }, history: [{ nope: true }] });
  assert.deepEqual(corrupt, { version: 1, nextId: 1, active: null, history: [] });
  assert.deepEqual(timer.normalizeTimerData(null), timer.emptyTimerData());
  assert.equal(timer.normalizeTimerData(raw).active.goalId, null);
  assert.equal(timer.normalizeTimerData(raw).active.label, '');
});

test('pomodoro counts down, auto-finishes at the planned time and keeps its daily check-in intent', () => {
  const data = timer.emptyTimerData();
  assert.equal(timer.isCountdownMode('pomodoro'), true);
  assert.equal(timer.isCountdownMode('stopwatch'), false);
  const started = timer.startTimer(data, {
    mode: 'pomodoro', durationSec: 1500, goalId: 'g1', stepId: 's1', label: '写第一版', dailyCheckin: true,
  }, T0);
  assert.equal(started.active.mode, 'pomodoro');
  assert.equal(started.active.durationSec, 1500);
  assert.equal(started.active.durationMs, 1_500_000);
  assert.equal(started.active.remainingMs, 1_500_000);
  assert.equal(started.active.dailyCheckin, true);
  assert.equal(timer.activeElapsedMs(started.active, T0 + 10_000_000), 1_500_000);
  assert.equal(timer.tickTimer(data, T0 + 1_499_999), null);

  const finished = timer.tickTimer(data, T0 + 2_000_000);
  assert.equal(finished.record.mode, 'pomodoro');
  assert.equal(finished.record.completed, true);
  assert.equal(finished.record.durationSec, 1500);
  assert.equal(finished.record.plannedSec, 1500);
  assert.equal(finished.record.endedAt, T0 + 1_500_000);
  assert.equal(finished.record.goalId, 'g1');
  assert.equal(finished.record.stepId, 's1');
  assert.equal(finished.record.label, '写第一版');
  assert.equal(finished.record.dailyCheckin, true);
  assert.equal(timer.tickTimer(data, T0 + 3_000_000), null);
});

test('a pomodoro finished early is recorded as incomplete and merges parsed dailyCheckin and pomodoro data', () => {
  const data = timer.emptyTimerData();
  timer.startTimer(data, { mode: 'pomodoro', durationSec: 60, dailyCheckin: 'yes' }, T0);
  assert.equal(data.active.dailyCheckin, false, 'only a real boolean true opts in');
  const early = timer.finishTimer(data, T0 + 12_000);
  assert.equal(early.record.mode, 'pomodoro');
  assert.equal(early.record.completed, false);
  assert.equal(early.record.durationSec, 12);
  assert.equal(early.record.plannedSec, 60);

  const normalized = timer.normalizeTimerData({
    nextId: 3,
    active: { id: 't2', mode: 'pomodoro', status: 'running', startedAt: T0, runningSince: T0, accumulatedMs: 0, durationSec: 1500, goalId: 'g1', dailyCheckin: true },
    history: [{ id: 't1', mode: 'pomodoro', startedAt: T0, endedAt: T0 + 60_000, durationSec: 60, plannedSec: 1500, goalId: 'g1', completed: false, dailyCheckin: true }],
  });
  assert.equal(normalized.active.mode, 'pomodoro');
  assert.equal(normalized.active.dailyCheckin, true);
  assert.equal(normalized.history[0].mode, 'pomodoro');
  assert.equal(normalized.history[0].dailyCheckin, true);
  assert.equal(normalized.history[0].completed, false);
});

test('timer history can delete one record or clear all without touching the active timer', () => {
  const data = timer.emptyTimerData();
  timer.startTimer(data, { mode: 'countdown', durationSec: 60, goalId: 'g1', dailyCheckin: true }, T0);
  timer.finishTimer(data, T0 + 60_000);
  timer.startTimer(data, { mode: 'stopwatch', label: 'keep me' }, T0 + 70_000);
  timer.finishTimer(data, T0 + 80_000);
  timer.startTimer(data, { mode: 'countdown', durationSec: 120 }, T0 + 90_000);

  const removed = timer.deleteHistory(data, 't1');
  assert.equal(removed.record.id, 't1');
  assert.deepEqual(data.history.map(item => item.id), ['t2']);
  assert.equal(removed.snapshot.active.id, 't3');
  assert.throws(() => timer.deleteHistory(data, 't1'), /已经不存在/);

  const cleared = timer.clearHistory(data);
  assert.equal(cleared.removedCount, 1);
  assert.deepEqual(cleared.snapshot.history, []);
  assert.equal(data.active.id, 't3');
  assert.equal(data.nextId, 4, 'deleting old records never recycles timer ids');
  assert.equal(timer.clearHistory(data).removedCount, 0);
});
