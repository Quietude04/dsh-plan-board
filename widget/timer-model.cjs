// Pure timer state machine shared by the Electron main process and Node tests.
// All timestamps are epoch milliseconds, so pausing or restarting the widget
// never loses time and history can be kept without a background tick.
const TIMER_VERSION = 1;
const MAX_HISTORY = 200;
const MAX_DURATION_SEC = 86400;

function fail(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function text(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function safeId(value) {
  return typeof value === 'string' && value ? value : null;
}

function isCountdownMode(mode) {
  return mode === 'countdown' || mode === 'pomodoro';
}

function cleanMode(mode) {
  return mode === 'countdown' || mode === 'stopwatch' || mode === 'pomodoro' ? mode : null;
}

function cleanActive(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const mode = cleanMode(raw.mode);
  if (!mode) return null;
  let durationSec = null;
  if (isCountdownMode(mode)) {
    if (!Number.isSafeInteger(raw.durationSec) || raw.durationSec < 1 || raw.durationSec > MAX_DURATION_SEC) return null;
    durationSec = raw.durationSec;
  }
  if (!finiteNumber(raw.startedAt)) return null;
  const status = raw.status === 'paused' ? 'paused' : 'running';
  const accumulatedMs = finiteNumber(raw.accumulatedMs) && raw.accumulatedMs >= 0 ? raw.accumulatedMs : 0;
  let runningSince = finiteNumber(raw.runningSince) ? raw.runningSince : null;
  if (status === 'running' && runningSince === null) runningSince = raw.startedAt;
  if (status === 'paused') runningSince = null;
  return {
    id: safeId(raw.id) || 't1',
    mode,
    status,
    startedAt: raw.startedAt,
    runningSince,
    accumulatedMs,
    durationSec,
    goalId: safeId(raw.goalId),
    stepId: safeId(raw.stepId),
    label: text(raw.label, 120),
    dailyCheckin: raw.dailyCheckin === true,
  };
}

function cleanRecord(raw, fallbackId = 't1') {
  if (!raw || typeof raw !== 'object') return null;
  const mode = cleanMode(raw.mode);
  if (!mode || !finiteNumber(raw.startedAt) || !finiteNumber(raw.endedAt)) return null;
  const durationSec = Number.isFinite(raw.durationSec) && raw.durationSec >= 0 ? Math.round(raw.durationSec) : 0;
  return {
    id: safeId(raw.id) || fallbackId,
    mode,
    startedAt: raw.startedAt,
    endedAt: raw.endedAt,
    durationSec,
    plannedSec: isCountdownMode(mode) && Number.isSafeInteger(raw.plannedSec) && raw.plannedSec > 0 ? raw.plannedSec : null,
    goalId: safeId(raw.goalId),
    stepId: safeId(raw.stepId),
    label: text(raw.label, 120),
    completed: raw.completed === true,
    dailyCheckin: raw.dailyCheckin === true,
  };
}

function emptyTimerData() {
  return { version: TIMER_VERSION, nextId: 1, active: null, history: [] };
}

function normalizeTimerData(raw) {
  if (!raw || typeof raw !== 'object') return emptyTimerData();
  const nextId = Number.isSafeInteger(raw.nextId) && raw.nextId >= 1 ? raw.nextId : 1;
  const active = cleanActive(raw.active);
  const allHistory = (Array.isArray(raw.history) ? raw.history : [])
    .map((entry, index) => cleanRecord(entry, `t${index + 1}`))
    .filter(Boolean);
  const history = allHistory.slice(0, MAX_HISTORY);
  const maxSeen = Math.max(0, active ? Number(/^t(\d+)$/.exec(active.id)?.[1] || 0) : 0, ...allHistory.map(item => Number(/^t(\d+)$/.exec(item.id)?.[1] || 0)));
  return { version: TIMER_VERSION, nextId: Math.max(nextId, maxSeen + 1), active, history };
}

function activeElapsedMs(active, nowMs) {
  if (!active) return 0;
  let total = active.accumulatedMs || 0;
  if (active.status === 'running') total += Math.max(0, nowMs - active.runningSince);
  if (isCountdownMode(active.mode) && active.durationSec) total = Math.min(total, active.durationSec * 1000);
  return Math.max(0, total);
}

function timerSnapshot(data, nowMs = Date.now()) {
  const active = data.active
    ? {
        ...data.active,
        elapsedMs: activeElapsedMs(data.active, nowMs),
        durationMs: data.active.durationSec ? data.active.durationSec * 1000 : null,
        remainingMs: data.active.durationSec ? Math.max(0, data.active.durationSec * 1000 - activeElapsedMs(data.active, nowMs)) : null,
      }
    : null;
  return { version: data.version, active, history: data.history.map(entry => ({ ...entry })), nowMs };
}

function startTimer(data, options = {}, nowMs = Date.now()) {
  if (data.active) throw fail('已经有一个计时正在进行，请先暂停或结束它。');
  const mode = options.mode;
  if (!cleanMode(mode)) throw fail('mode 必须是 stopwatch（正计时）、countdown（倒计时）或 pomodoro（番茄钟）。');
  let durationSec = null;
  if (isCountdownMode(mode)) {
    durationSec = Number(options.durationSec);
    if (!Number.isSafeInteger(durationSec) || durationSec < 1 || durationSec > MAX_DURATION_SEC) throw fail('倒计时时长必须是 1 秒到 24 小时之间的整数秒。');
  }
  const active = {
    id: `t${data.nextId++}`,
    mode,
    status: 'running',
    startedAt: nowMs,
    runningSince: nowMs,
    accumulatedMs: 0,
    durationSec,
    goalId: safeId(options.goalId),
    stepId: safeId(options.stepId),
    label: text(options.label, 120),
    dailyCheckin: options.dailyCheckin === true,
  };
  data.active = active;
  return timerSnapshot(data, nowMs);
}

function pauseTimer(data, nowMs = Date.now()) {
  const active = data.active;
  if (!active) throw fail('没有进行中的计时。');
  if (active.status === 'paused') return timerSnapshot(data, nowMs);
  active.accumulatedMs += Math.max(0, nowMs - active.runningSince);
  active.runningSince = null;
  active.status = 'paused';
  return timerSnapshot(data, nowMs);
}

function resumeTimer(data, nowMs = Date.now()) {
  const active = data.active;
  if (!active) throw fail('没有可以继续的计时。');
  if (active.status === 'running') return timerSnapshot(data, nowMs);
  active.status = 'running';
  active.runningSince = nowMs;
  return timerSnapshot(data, nowMs);
}

function finishTimer(data, nowMs = Date.now(), { auto = false } = {}) {
  const active = data.active;
  if (!active) throw fail('没有可以结束的计时。');
  const running = active.status === 'running';
  const elapsed = active.accumulatedMs + (running ? Math.max(0, nowMs - active.runningSince) : 0);
  let endedAt = nowMs;
  let durationSec;
  let completed = false;
  if (isCountdownMode(active.mode)) {
    const durationMs = active.durationSec * 1000;
    completed = auto || elapsed >= durationMs;
    if (completed) {
      durationSec = active.durationSec;
      if (running && elapsed >= durationMs) {
        endedAt = Math.min(nowMs, active.runningSince + Math.max(0, durationMs - active.accumulatedMs));
      }
    } else {
      durationSec = Math.max(1, Math.min(active.durationSec, Math.round(elapsed / 1000)));
    }
  } else {
    completed = true;
    durationSec = Math.max(1, Math.round(elapsed / 1000));
  }
  const record = {
    id: active.id,
    mode: active.mode,
    startedAt: active.startedAt,
    endedAt,
    durationSec,
    plannedSec: isCountdownMode(active.mode) ? active.durationSec : null,
    goalId: active.goalId,
    stepId: active.stepId,
    label: active.label,
    completed,
    dailyCheckin: active.dailyCheckin === true,
  };
  data.history.unshift(record);
  if (data.history.length > MAX_HISTORY) data.history.length = MAX_HISTORY;
  data.active = null;
  return { record: { ...record }, snapshot: timerSnapshot(data, nowMs) };
}

function cancelTimer(data, nowMs = Date.now()) {
  const active = data.active;
  if (!active) return { cancelled: null, snapshot: timerSnapshot(data, nowMs) };
  data.active = null;
  return { cancelled: active.id, snapshot: timerSnapshot(data, nowMs) };
}

function tickTimer(data, nowMs = Date.now()) {
  const active = data.active;
  if (!active || active.status !== 'running' || !isCountdownMode(active.mode)) return null;
  if (activeElapsedMs(active, nowMs) < active.durationSec * 1000) return null;
  return finishTimer(data, nowMs, { auto: true });
}

function deleteHistory(data, id) {
  const index = data.history.findIndex(item => item.id === id);
  if (index < 0) throw fail('这条计时记录已经不存在了，请刷新后再试。', 404);
  const [record] = data.history.splice(index, 1);
  return { record: { ...record }, snapshot: timerSnapshot(data) };
}

function clearHistory(data) {
  const removedCount = data.history.length;
  data.history = [];
  return { removedCount, snapshot: timerSnapshot(data) };
}

module.exports = {
  TIMER_VERSION,
  MAX_HISTORY,
  MAX_DURATION_SEC,
  isCountdownMode,
  emptyTimerData,
  normalizeTimerData,
  activeElapsedMs,
  timerSnapshot,
  startTimer,
  pauseTimer,
  resumeTimer,
  finishTimer,
  cancelTimer,
  tickTimer,
  deleteHistory,
  clearHistory,
};
