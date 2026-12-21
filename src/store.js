import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { deriveNext, localDateKey, progressOf, publicGoal, statsOf, summarize } from './view.js';

export const HORIZONS = ['short', 'long'];
export const STATUSES = ['active', 'paused', 'done', 'dropped'];
export const NOTE_KINDS = ['note', 'advice', 'decision'];
export const MUTATING_ACTIONS = ['goal.add', 'goal.update', 'goal.delete', 'step.add', 'step.update', 'step.remove', 'focus.set', 'note.add', 'note.update', 'note.remove', 'settings.update', 'completion.dismiss', 'checkin.enable', 'checkin.disable', 'checkin.set'];
export const DEFAULT_RETENTION_DAYS = 90;
export const MIN_RETENTION_DAYS = 7;
export const MAX_RETENTION_DAYS = 3650;
export const UNDO_LIMIT = 5;
export const MIN_UNDO_LIMIT = 1;
export const MAX_UNDO_LIMIT = 20;
export const fail = (message, status = 400) => Object.assign(new Error(message), { status });

const DEFAULT_FOCUS = () => ({ goalId: null, stepId: null, note: '' });
const DEFAULT_SETTINGS = () => ({ completedRetentionDays: DEFAULT_RETENTION_DAYS, undoLimit: UNDO_LIMIT });
const DEFAULT_CLEANUP = () => ({ lastRunAt: null, lastRemovedCount: 0, lastRemovedTitles: [] });
const DEFAULT_CHECKIN = () => ({ enabled: false, dates: [], startedOn: null });
const NOTE_LABELS = { note: '备注', advice: '建议', decision: '已确认的决定' };
export function emptyData() {
  return {
    format: 1,
    revision: 0,
    updatedAt: null,
    binding: { sessionId: null, boundAt: null },
    counters: { goal: 0, step: 0, note: 0 },
    goals: [],
    focus: DEFAULT_FOCUS(),
    settings: DEFAULT_SETTINGS(),
    cleanup: DEFAULT_CLEANUP(),
    history: [],
    undoStack: [],
  };
}

function text(value, label, max, { empty = false } = {}) {
  if (typeof value !== 'string') throw fail(`${label}需要文字。`);
  const trimmed = value.trim();
  if ((!empty && trimmed.length === 0) || trimmed.length > max) {
    throw fail(`${label}需为${empty ? '不超过' : '1 至'} ${max} 字的文字。`);
  }
  return trimmed;
}

function dateValue(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw fail('日期请使用 YYYY-MM-DD 格式，例如 2027-03-31。');
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw fail('日期不是有效的日历日期。');
  return value;
}

function expectedVersion(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw fail('expectedVersion 必须是 plan_get 返回的正整数版本号。');
  return value;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function noteText(value) {
  const cleaned = text(value, '建议或备注', 2000);
  return cleaned;
}

function noteKind(value, { fallback = 'note' } = {}) {
  const kind = value === undefined ? fallback : value;
  if (!NOTE_KINDS.includes(kind)) throw fail('kind 必须是 advice（建议）、note（备注）或 decision（已确认的决定）。');
  return kind;
}

function ensureNoteCounter(data) {
  if (Number.isSafeInteger(data.counters.note) && data.counters.note >= 0) return;
  let maximum = 0;
  for (const goal of data.goals) {
    for (const note of goal.notes || []) {
      const match = /^n(\d+)$/.exec(note.id);
      if (match) maximum = Math.max(maximum, Number(match[1]));
    }
  }
  data.counters.note = maximum;
}

export function ensureCheckin(goal) {
  if (!goal.checkin || typeof goal.checkin !== 'object') goal.checkin = DEFAULT_CHECKIN();
  if (typeof goal.checkin.enabled !== 'boolean') goal.checkin.enabled = false;
  if (!Array.isArray(goal.checkin.dates)) goal.checkin.dates = [];
  goal.checkin.dates = [...new Set(goal.checkin.dates.filter(item => typeof item === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item)))].sort();
  if (typeof goal.checkin.startedOn !== 'string') goal.checkin.startedOn = null;
  return goal.checkin;
}

function validRetentionDays(value) {
  return Number.isSafeInteger(value) && (value === 0 || (value >= MIN_RETENTION_DAYS && value <= MAX_RETENTION_DAYS));
}

function retentionDays(value) {
  if (!validRetentionDays(value)) throw fail(`保留天数必须是 0（永不自动清理）或 ${MIN_RETENTION_DAYS}–${MAX_RETENTION_DAYS} 之间的整数。`);
  return value;
}

export function undoLimitValue(value) {
  if (!Number.isSafeInteger(value) || value < MIN_UNDO_LIMIT || value > MAX_UNDO_LIMIT) {
    throw fail(`撤销步数必须是 ${MIN_UNDO_LIMIT}–${MAX_UNDO_LIMIT} 之间的整数。`);
  }
  return value;
}

export function completedAtOf(goal) {
  return goal.completedAt || goal.updatedAt || goal.createdAt || null;
}

export function isExpiredCompleted(goal, days, nowMs) {
  if (days === 0 || goal.status !== 'done' || goal.favorite) return false;
  const stamp = Date.parse(completedAtOf(goal) || '');
  if (!Number.isFinite(stamp)) return false;
  return nowMs - stamp > days * 86400000;
}

/** Changes only when the set of steps changes, so a snooze survives restarts and plain title edits. */
export function stepsSignature(goal) {
  return goal.steps.map(step => step.id).sort().join('|');
}

/** Fill fields added after 0.3 without changing existing values. */
export function normalizeData(data) {
  if (!data || typeof data !== 'object') return data;
  if (!data.settings || typeof data.settings !== 'object') data.settings = DEFAULT_SETTINGS();
  if (data.settings.completedRetentionDays === undefined) data.settings.completedRetentionDays = DEFAULT_RETENTION_DAYS;
  if (!Number.isSafeInteger(data.settings.undoLimit) || data.settings.undoLimit < MIN_UNDO_LIMIT || data.settings.undoLimit > MAX_UNDO_LIMIT) data.settings.undoLimit = UNDO_LIMIT;
  if (Array.isArray(data.undoStack) && data.undoStack.length > data.settings.undoLimit) {
    data.undoStack.splice(0, data.undoStack.length - data.settings.undoLimit);
  }
  if (!data.cleanup || typeof data.cleanup !== 'object') data.cleanup = DEFAULT_CLEANUP();
  if (data.cleanup.lastRunAt === undefined) data.cleanup.lastRunAt = null;
  if (data.cleanup.lastRemovedCount === undefined) data.cleanup.lastRemovedCount = 0;
  if (!Array.isArray(data.cleanup.lastRemovedTitles)) data.cleanup.lastRemovedTitles = [];
  for (const goal of Array.isArray(data.goals) ? data.goals : []) {
    if (!goal || typeof goal !== 'object') continue;
    if (goal.favorite === undefined) goal.favorite = false;
    if (goal.favorite && goal.favoritedAt === undefined) goal.favoritedAt = goal.updatedAt || goal.createdAt || null;
    if (!goal.favorite && goal.favoritedAt === undefined) goal.favoritedAt = null;
    if (goal.status === 'done') {
      if (!goal.completedAt) goal.completedAt = goal.updatedAt || goal.createdAt || null;
    } else if (goal.completedAt === undefined) {
      goal.completedAt = null;
    }
    if (typeof goal.completionPromptDismissedFor !== 'string') goal.completionPromptDismissedFor = '';
    ensureCheckin(goal);
  }
  return data;
}

function assertValid(data) {
  const invalid = () => fail('规划数据格式无效，已停止写入以保护原数据。', 500);
  if (!data || data.format !== 1 || !Number.isSafeInteger(data.revision) || data.revision < 0) throw invalid();
  if (!data.binding || (data.binding.sessionId !== null && typeof data.binding.sessionId !== 'string')) throw invalid();
  if (!data.counters || !Number.isSafeInteger(data.counters.goal) || data.counters.goal < 0 || !Number.isSafeInteger(data.counters.step) || data.counters.step < 0) throw invalid();
  if (data.counters.note !== undefined && (!Number.isSafeInteger(data.counters.note) || data.counters.note < 0)) throw invalid();
  if (!Array.isArray(data.goals) || !Array.isArray(data.history) || !Array.isArray(data.undoStack)) throw invalid();
  if (!data.focus || !('goalId' in data.focus) || !('stepId' in data.focus) || typeof data.focus.note !== 'string') throw invalid();
  if (!data.settings || !validRetentionDays(data.settings.completedRetentionDays) || !Number.isSafeInteger(data.settings.undoLimit) || data.settings.undoLimit < MIN_UNDO_LIMIT || data.settings.undoLimit > MAX_UNDO_LIMIT) throw invalid();
  if (!data.cleanup || (data.cleanup.lastRunAt !== null && typeof data.cleanup.lastRunAt !== 'string') || !Number.isSafeInteger(data.cleanup.lastRemovedCount) || data.cleanup.lastRemovedCount < 0 || !Array.isArray(data.cleanup.lastRemovedTitles) || data.cleanup.lastRemovedTitles.some(title => typeof title !== 'string')) throw invalid();
  const goalIds = new Set();
  const stepIds = new Set();
  for (const goal of data.goals) {
    if (!goal || typeof goal.id !== 'string' || goalIds.has(goal.id)) throw invalid();
    goalIds.add(goal.id);
    if (!HORIZONS.includes(goal.horizon) || !STATUSES.includes(goal.status) || typeof goal.title !== 'string' || typeof goal.why !== 'string' || typeof goal.version !== 'number') throw invalid();
    if (!Array.isArray(goal.steps)) throw invalid();
    if (goal.notes !== undefined && !Array.isArray(goal.notes)) throw invalid();
    if (goal.favorite !== undefined && typeof goal.favorite !== 'boolean') throw invalid();
    if (goal.favorite === true && goal.status !== 'done') throw invalid();
    if (goal.favoritedAt !== undefined && goal.favoritedAt !== null && typeof goal.favoritedAt !== 'string') throw invalid();
    if (goal.completedAt !== undefined && goal.completedAt !== null && typeof goal.completedAt !== 'string') throw invalid();
    if (goal.completionPromptDismissedFor !== undefined && typeof goal.completionPromptDismissedFor !== 'string') throw invalid();
    if (goal.checkin !== undefined) {
      const checkin = goal.checkin;
      if (!checkin || typeof checkin !== 'object' || typeof checkin.enabled !== 'boolean' || !Array.isArray(checkin.dates) || !checkin.dates.every(item => typeof item === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item)) || (checkin.startedOn !== null && typeof checkin.startedOn !== 'string')) throw invalid();
      if (checkin.enabled && goal.horizon !== 'long') throw invalid();
    }
    const noteIds = new Set();
    if ((goal.notes || []).length > 30) throw invalid();
    for (const note of goal.notes || []) {
      if (!note || typeof note.id !== 'string' || !note.id || noteIds.has(note.id) || !NOTE_KINDS.includes(note.kind) || typeof note.text !== 'string' || note.text.length === 0 || note.text.length > 2000) throw invalid();
      noteIds.add(note.id);
    }
    for (const step of goal.steps) {
      if (!step || typeof step.id !== 'string' || stepIds.has(step.id) || typeof step.title !== 'string' || typeof step.done !== 'boolean' || typeof step.note !== 'string') throw invalid();
      stepIds.add(step.id);
    }
  }
  for (const entry of data.undoStack) {
    if (!entry || !entry.state || !Array.isArray(entry.state.goals)) throw invalid();
  }
  return data;
}

export class PlanStore {
  constructor(file) {
    this.file = file;
  }

  async load() {
    let raw;
    try {
      raw = await readFile(this.file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return emptyData();
      throw fail(`规划数据读取失败：${error.message}`, 500);
    }
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw fail('规划数据不是有效 JSON，已停止写入以保护原文件。', 500);
    }
    return assertValid(normalizeData(data));
  }

  async lock() {
    await mkdir(dirname(this.file), { recursive: true });
    const lockPath = `${this.file}.lock`;
    for (let attempt = 0; attempt < 120; attempt++) {
      let handle;
      try {
        handle = await open(lockPath, 'wx', 0o600);
        await handle.writeFile(String(process.pid));
        return async () => {
          await handle.close().catch(() => {});
          await unlink(lockPath).catch(() => {});
        };
      } catch (error) {
        if (handle) {
          await handle.close().catch(() => {});
          await unlink(lockPath).catch(() => {});
          throw error;
        }
        if (error.code !== 'EEXIST') throw error;
        try {
          const pid = Number(await readFile(lockPath, 'utf8'));
          if (Number.isSafeInteger(pid) && pid > 0) {
            try { process.kill(pid, 0); }
            catch (probe) { if (probe.code === 'ESRCH') await unlink(lockPath).catch(() => {}); }
          } else if (Date.now() - (await stat(lockPath)).mtimeMs > 30000) {
            await unlink(lockPath).catch(() => {});
          }
        } catch (probe) {
          if (probe.code !== 'ENOENT') throw probe;
        }
        await new Promise(resolve => setTimeout(resolve, 30));
      }
    }
    throw fail('日行正在保存，请稍后重试。', 409);
  }

  async save(data) {
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
      await rename(temporary, this.file);
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }

  async writeCleanupBackup(data) {
    const backup = /plan\.json$/.test(this.file) ? this.file.replace(/plan\.json$/, 'plan.cleanup-backup.json') : `${this.file}.cleanup-backup.json`;
    const temporary = `${backup}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
      await rename(temporary, backup);
    } finally {
      await unlink(temporary).catch(() => {});
    }
    return backup;
  }

  pushUndo(data, label, sessionId, now) {
    data.undoStack.push({
      at: now,
      label,
      sessionId,
      state: clone({ goals: data.goals, focus: data.focus, counters: data.counters, settings: data.settings }),
    });
    const limit = data.settings?.undoLimit ?? UNDO_LIMIT;
    if (data.undoStack.length > limit) data.undoStack.splice(0, data.undoStack.length - limit);
  }

  removeExpired(data, days, nowMs, now) {
    const removed = data.goals.filter(goal => isExpiredCompleted(goal, days, nowMs));
    if (removed.length === 0) return removed;
    const ids = new Set(removed.map(goal => goal.id));
    data.goals = data.goals.filter(goal => !ids.has(goal.id));
    if (data.focus.goalId && ids.has(data.focus.goalId)) data.focus = DEFAULT_FOCUS();
    data.cleanup = {
      lastRunAt: now,
      lastRemovedCount: removed.length,
      lastRemovedTitles: removed.map(goal => goal.title).slice(0, 12),
    };
    return removed;
  }

  log(data, action, summary, sessionId, now) {
    data.history.push({ at: now, action, summary, sessionId });
    if (data.history.length > 80) data.history.splice(0, data.history.length - 80);
    data.revision++;
    data.updatedAt = now;
  }

  findGoal(data, goalId) {
    const goal = data.goals.find(item => item.id === goalId);
    if (!goal) throw fail('目标不存在，请先调用 plan_get 获取最新目标 id。', 404);
    return goal;
  }

  touch(goal, now) {
    goal.version++;
    goal.updatedAt = now;
  }

  assertBindingForWrite(data, sessionId) {
    if (!sessionId) throw fail('无法识别当前对话，暂时不能写入规划。请从 DSH 对话中调用规划工具。', 503);
    if (!data.binding.sessionId) {
      data.binding = { sessionId, boundAt: new Date().toISOString() };
      return true;
    }
    if (data.binding.sessionId !== sessionId) {
      throw fail('当前对话不是主规划对话，未写入。若用户明确要把这个对话设为规划主对话，请先调用 plan_bind_here；否则只读取，不要修改。', 403);
    }
    return false;
  }

  applyAction(data, action, args, sessionId, now) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw fail('需要规划操作参数。');
    switch (action) {
      case 'goal.add': {
        const horizon = args.horizon;
        if (!HORIZONS.includes(horizon)) throw fail('horizon 必须是 short（短期）或 long（长期）。');
        const title = text(args.title, '目标标题', 120);
        const why = text(args.why ?? '', '目标原因', 600, { empty: true });
        const targetDate = dateValue(args.targetDate);
        const stepTitles = args.steps ?? [];
        if (!Array.isArray(stepTitles) || stepTitles.length > 12) throw fail('steps 必须是最多 12 条步骤标题的数组。');
        const cleanSteps = stepTitles.map((value, index) => text(value, `第 ${index + 1} 条步骤`, 200));
        this.pushUndo(data, `新增目标「${title}」`, sessionId, now);
        const goal = {
          id: `g${++data.counters.goal}`,
          horizon,
          title,
          why,
          targetDate,
          status: 'active',
          favorite: false,
          favoritedAt: null,
          completedAt: null,
          completionPromptDismissedFor: '',
          checkin: DEFAULT_CHECKIN(),
          version: 1,
          createdAt: now,
          updatedAt: now,
          notes: [],
          steps: cleanSteps.map(value => ({
            id: `s${++data.counters.step}`,
            title: value,
            done: false,
            note: '',
            createdAt: now,
            updatedAt: now,
            completedAt: null,
          })),
        };
        data.goals.push(goal);
        this.log(data, action, `新增${horizon === 'short' ? '短期' : '长期'}目标「${title}」${goal.steps.length ? `，含 ${goal.steps.length} 步` : ''}`, sessionId, now);
        return { created: { goalId: goal.id, version: goal.version, stepIds: goal.steps.map(step => step.id), goal: publicGoal(goal) }, message: '目标已添加。' };
      }
      case 'goal.update': {
        const goal = this.findGoal(data, args.goalId);
        if (expectedVersion(args.expectedVersion) !== goal.version) throw fail('该目标已在别处更新，请先 plan_get 并用最新 version 重试。', 409);
        const fields = ['title', 'why', 'targetDate', 'horizon', 'status', 'favorite']
          .filter(key => Object.hasOwn(args, key) && args[key] !== undefined);
        if (fields.length === 0) throw fail('请至少提供一个要修改的目标字段。');
        if (args.horizon !== undefined && !HORIZONS.includes(args.horizon)) throw fail('horizon 必须是 short 或 long。');
        if (args.status !== undefined && !STATUSES.includes(args.status)) throw fail('status 必须是 active、paused、done 或 dropped。');
        if (args.favorite !== undefined && typeof args.favorite !== 'boolean') throw fail('favorite 必须是 true 或 false。');
        this.pushUndo(data, `修改目标「${goal.title}」`, sessionId, now);
        if (args.title !== undefined) goal.title = text(args.title, '目标标题', 120);
        if (args.why !== undefined) goal.why = text(args.why, '目标原因', 600, { empty: true });
        if (args.targetDate !== undefined) goal.targetDate = dateValue(args.targetDate);
        if (args.horizon !== undefined) {
          goal.horizon = args.horizon;
          if (goal.horizon === 'short') ensureCheckin(goal).enabled = false;
        }
        if (args.status !== undefined) {
          const previousStatus = goal.status;
          const wasDone = goal.status === 'done';
          goal.status = args.status;
          if (goal.status !== previousStatus) goal.completionPromptDismissedFor = '';
          if (goal.status === 'done' && !wasDone) goal.completedAt = now;
          if (goal.status !== 'done') {
            goal.completedAt = null;
            goal.favorite = false;
            goal.favoritedAt = null;
          }
        }
        if (args.favorite !== undefined) {
          if (args.favorite && goal.status !== 'done') throw fail('只能把已完成的目标收藏为成就。');
          if (args.favorite !== goal.favorite) {
            goal.favorite = args.favorite;
            goal.favoritedAt = args.favorite ? now : null;
          }
        }
        this.touch(goal, now);
        const changed = fields.map(key => ({ title: '标题', why: '原因', targetDate: '目标日期', horizon: '期限类型', status: '状态', favorite: '成就收藏' }[key])).join('、');
        this.log(data, action, `修改${args.horizon !== undefined ? (goal.horizon === 'short' ? '短期' : '长期') : ''}目标「${goal.title}」（${changed}）`, sessionId, now);
        return { updated: { goalId: goal.id, version: goal.version, goal: publicGoal(goal) }, message: '目标已更新。' };
      }
      case 'goal.delete': {
        const goal = this.findGoal(data, args.goalId);
        if (expectedVersion(args.expectedVersion) !== goal.version) throw fail('该目标已在别处更新，请先刷新后再试。', 409);
        this.pushUndo(data, `删除目标「${goal.title}」`, sessionId, now);
        data.goals = data.goals.filter(item => item.id !== goal.id);
        if (data.focus.goalId === goal.id) data.focus = DEFAULT_FOCUS();
        this.log(data, action, `删除目标「${goal.title}」`, sessionId, now);
        return { removed: { goalId: goal.id, title: goal.title, horizon: goal.horizon, status: goal.status, version: goal.version }, message: '目标已删除，可用撤销恢复。' };
      }
      case 'completion.dismiss': {
        const goal = this.findGoal(data, args.goalId);
        if (expectedVersion(args.expectedVersion) !== goal.version) throw fail('该目标已在别处更新，请先刷新后再试。', 409);
        if (goal.status !== 'active') throw fail('只有进行中的目标需要判断是否已完成。');
        if (goal.steps.length === 0 || !goal.steps.every(step => step.done)) throw fail('还没有勾完全部步骤，暂时不需要判断目标是否完成。');
        const signature = stepsSignature(goal);
        if (goal.completionPromptDismissedFor === signature) {
          return { dismissed: { goalId: goal.id, version: goal.version, signature }, message: '好的，之后再手动标记完成即可。' };
        }
        goal.completionPromptDismissedFor = signature;
        this.touch(goal, now);
        this.log(data, action, `暂不把目标「${goal.title}」标记为已完成`, sessionId, now);
        return { dismissed: { goalId: goal.id, version: goal.version, signature }, message: '好的，之后可以手动标记完成；添加新步骤后会再次提醒。' };
      }
      case 'checkin.enable':
      case 'checkin.disable': {
        const goal = this.findGoal(data, args.goalId);
        if (expectedVersion(args.expectedVersion) !== goal.version) throw fail('该目标已在别处更新，请先刷新后再试。', 409);
        if (goal.horizon !== 'long') throw fail('只有长期目标可以开启每日打卡。');
        if (goal.status !== 'active' && goal.status !== 'paused') throw fail('只有进行中或暂停的长期目标可以每日打卡。');
        const checkin = ensureCheckin(goal);
        const want = action === 'checkin.enable';
        if (checkin.enabled === want) {
          return { checkin: { goalId: goal.id, version: goal.version, goal: publicGoal(goal), ...checkin }, message: want ? '每日打卡已经开启。' : '每日打卡已经关闭，历史记录仍保留。' };
        }
        this.pushUndo(data, `${want ? '开启' : '关闭'}目标「${goal.title}」的每日打卡`, sessionId, now);
        checkin.enabled = want;
        if (want && !checkin.startedOn) checkin.startedOn = localDateKey(new Date(now));
        this.touch(goal, now);
        this.log(data, action, `${want ? '开启' : '关闭'}目标「${goal.title}」的每日打卡`, sessionId, now);
        return { checkin: { goalId: goal.id, version: goal.version, goal: publicGoal(goal), ...checkin }, message: want ? '每日打卡已开启，每天完成后点一下「今日已打卡」。' : '每日打卡已关闭，历史打卡记录仍保留。' };
      }
      case 'checkin.set': {
        const goal = this.findGoal(data, args.goalId);
        if (expectedVersion(args.expectedVersion) !== goal.version) throw fail('该目标已在别处更新，请先刷新后再试。', 409);
        if (goal.horizon !== 'long') throw fail('只有长期目标可以每日打卡。');
        if (goal.status !== 'active' && goal.status !== 'paused') throw fail('只有进行中或暂停的长期目标可以每日打卡。');
        const checkin = ensureCheckin(goal);
        if (!checkin.enabled) throw fail('请先开启这个长期目标的每日打卡。');
        if (typeof args.checked !== 'boolean') throw fail('checked 必须是 true 或 false。');
        const date = dateValue(args.date ?? localDateKey(new Date(now)));
        if (!date) throw fail('请提供打卡日期，格式为 YYYY-MM-DD。');
        const today = localDateKey(new Date(now));
        if (date > today) throw fail('不能为未来的日期打卡。');
        const had = checkin.dates.includes(date);
        if (args.checked === had) {
          return { checkin: { goalId: goal.id, date, checked: had, version: goal.version, goal: publicGoal(goal), ...checkin }, message: '打卡记录没有变化。' };
        }
        this.pushUndo(data, `${args.checked ? '完成' : '取消'}目标「${goal.title}」${date} 的打卡`, sessionId, now);
        if (args.checked) checkin.dates.push(date); else checkin.dates = checkin.dates.filter(item => item !== date);
        checkin.dates = [...new Set(checkin.dates)].sort();
        this.touch(goal, now);
        this.log(data, action, `${args.checked ? '完成' : '取消'}目标「${goal.title}」${date} 的每日打卡`, sessionId, now);
        return { checkin: { goalId: goal.id, date, checked: args.checked, version: goal.version, goal: publicGoal(goal), ...checkin }, message: args.checked ? '今天的打卡已记下。' : '已取消这一天的打卡。' };
      }
      case 'step.add': {
        const goal = this.findGoal(data, args.goalId);
        if (expectedVersion(args.expectedVersion) !== goal.version) throw fail('该目标已在别处更新，请先 plan_get 并用最新 version 重试。', 409);
        const title = text(args.title, '步骤标题', 200);
        let position = goal.steps.length;
        if (args.position !== undefined) {
          if (!Number.isSafeInteger(args.position) || args.position < 1 || args.position > goal.steps.length + 1) throw fail(`position 必须在 1 到 ${goal.steps.length + 1} 之间。`);
          position = args.position - 1;
        }
        this.pushUndo(data, `给目标「${goal.title}」添加步骤`, sessionId, now);
        const step = { id: `s${++data.counters.step}`, title, done: false, note: '', createdAt: now, updatedAt: now, completedAt: null };
        goal.steps.splice(position, 0, step);
        this.touch(goal, now);
        this.log(data, action, `给目标「${goal.title}」添加步骤「${title}」`, sessionId, now);
        return { created: { goalId: goal.id, stepId: step.id, version: goal.version }, message: '步骤已添加。' };
      }
      case 'step.update': {
        const goal = this.findGoal(data, args.goalId);
        if (expectedVersion(args.expectedVersion) !== goal.version) throw fail('该目标已在别处更新，请先 plan_get 并用最新 version 重试。', 409);
        const step = goal.steps.find(item => item.id === args.stepId);
        if (!step) throw fail('步骤不存在，请先 plan_get 获取最新步骤 id。', 404);
        const fields = ['title', 'done', 'note', 'position'].filter(key => args[key] !== undefined);
        if (fields.length === 0) throw fail('请至少提供一个要修改的步骤字段。');
        if (args.done !== undefined && typeof args.done !== 'boolean') throw fail('done 必须是 true 或 false。');
        let title = step.title;
        if (args.title !== undefined) title = text(args.title, '步骤标题', 200);
        let note = step.note;
        if (args.note !== undefined) note = text(args.note, '步骤备注', 500, { empty: true });
        let nextIndex = goal.steps.indexOf(step);
        if (args.position !== undefined) {
          if (!Number.isSafeInteger(args.position) || args.position < 1 || args.position > goal.steps.length) throw fail(`position 必须在 1 到 ${goal.steps.length} 之间。`);
          nextIndex = args.position - 1;
        }
        this.pushUndo(data, `修改步骤「${step.title}」`, sessionId, now);
        step.title = title;
        step.note = note;
        if (args.done !== undefined && args.done !== step.done) {
          step.done = args.done;
          step.completedAt = args.done ? now : null;
          if (args.done && data.focus.stepId === step.id) data.focus = DEFAULT_FOCUS();
        }
        if (args.position !== undefined) {
          goal.steps.splice(goal.steps.indexOf(step), 1);
          goal.steps.splice(nextIndex, 0, step);
        }
        step.updatedAt = now;
        this.touch(goal, now);
        let summary;
        if (args.done === true) summary = `完成步骤「${title}」`;
        else if (args.done === false) summary = `把步骤「${title}」恢复为未完成`;
        else summary = `修改步骤「${title}」`;
        this.log(data, action, `${summary}（目标「${goal.title}」）`, sessionId, now);
        return { updated: { goalId: goal.id, stepId: step.id, version: goal.version, goal: publicGoal(goal) }, message: args.done === true ? '步骤已完成。' : '步骤已更新。' };
      }
      case 'step.remove': {
        const goal = this.findGoal(data, args.goalId);
        if (expectedVersion(args.expectedVersion) !== goal.version) throw fail('该目标已在别处更新，请先 plan_get 并用最新 version 重试。', 409);
        const index = goal.steps.findIndex(item => item.id === args.stepId);
        if (index < 0) throw fail('步骤不存在，请先 plan_get 获取最新步骤 id。', 404);
        const removed = goal.steps[index];
        this.pushUndo(data, `删除步骤「${removed.title}」`, sessionId, now);
        goal.steps.splice(index, 1);
        if (data.focus.stepId === removed.id) data.focus = DEFAULT_FOCUS();
        this.touch(goal, now);
        this.log(data, action, `删除步骤「${removed.title}」（目标「${goal.title}」）`, sessionId, now);
        return { removed: { goalId: goal.id, stepId: removed.id, version: goal.version }, message: '步骤已删除。' };
      }
      case 'note.add': {
        const goal = this.findGoal(data, args.goalId);
        if (expectedVersion(args.expectedVersion) !== goal.version) throw fail('该目标已在别处更新，请先 plan_get 并用最新 version 重试。', 409);
        const notes = Array.isArray(goal.notes) ? goal.notes : (goal.notes = []);
        if (notes.length >= 30) throw fail('这个目标已经记录了 30 条建议/备注，请先整理或删除旧条目。');
        const kind = noteKind(args.kind ?? 'note');
        const body = noteText(args.text);
        ensureNoteCounter(data);
        this.pushUndo(data, `给目标「${goal.title}」添加${NOTE_LABELS[kind]}`, sessionId, now);
        const note = { id: `n${++data.counters.note}`, kind, text: body, createdAt: now, updatedAt: now };
        notes.push(note);
        this.touch(goal, now);
        this.log(data, action, `给目标「${goal.title}」添加${NOTE_LABELS[kind]}`, sessionId, now);
        return { created: { goalId: goal.id, noteId: note.id, version: goal.version, note, goal: publicGoal(goal) }, message: `${NOTE_LABELS[kind]}已添加。` };
      }
      case 'note.update': {
        const goal = this.findGoal(data, args.goalId);
        if (expectedVersion(args.expectedVersion) !== goal.version) throw fail('该目标已在别处更新，请先 plan_get 并用最新 version 重试。', 409);
        const notes = Array.isArray(goal.notes) ? goal.notes : [];
        const note = notes.find(item => item.id === args.noteId);
        if (!note) throw fail('这条建议或备注不存在，请先 plan_get 获取最新内容。', 404);
        const fields = ['text', 'kind'].filter(key => args[key] !== undefined);
        if (fields.length === 0) throw fail('请至少提供 text 或 kind 中的一项来修改。');
        const nextText = args.text === undefined ? note.text : noteText(args.text);
        const nextKind = args.kind === undefined ? note.kind : noteKind(args.kind);
        this.pushUndo(data, `修改目标「${goal.title}」的${NOTE_LABELS[note.kind]}`, sessionId, now);
        note.text = nextText;
        note.kind = nextKind;
        note.updatedAt = now;
        this.touch(goal, now);
        this.log(data, action, `修改目标「${goal.title}」的${NOTE_LABELS[nextKind]}`, sessionId, now);
        return { updated: { goalId: goal.id, noteId: note.id, version: goal.version, note, goal: publicGoal(goal) }, message: '建议/备注已更新。' };
      }
      case 'note.remove': {
        const goal = this.findGoal(data, args.goalId);
        if (expectedVersion(args.expectedVersion) !== goal.version) throw fail('该目标已在别处更新，请先 plan_get 并用最新 version 重试。', 409);
        const notes = Array.isArray(goal.notes) ? goal.notes : [];
        const index = notes.findIndex(item => item.id === args.noteId);
        if (index < 0) throw fail('这条建议或备注不存在，请先 plan_get 获取最新内容。', 404);
        const removed = notes[index];
        this.pushUndo(data, `删除目标「${goal.title}」的${NOTE_LABELS[removed.kind]}`, sessionId, now);
        notes.splice(index, 1);
        this.touch(goal, now);
        this.log(data, action, `删除目标「${goal.title}」的${NOTE_LABELS[removed.kind]}`, sessionId, now);
        return { removed: { goalId: goal.id, noteId: removed.id, version: goal.version }, message: '建议/备注已删除。' };
      }
      case 'focus.set': {
        const note = args.note === undefined ? undefined : text(args.note, '下一步说明', 300, { empty: true });
        const goalId = args.goalId || null;
        const stepId = args.stepId || null;
        if (!goalId && stepId) throw fail('指定 stepId 时必须同时提供 goalId。');
        if (!goalId) {
          const nextFocus = { goalId: null, stepId: null, note: note ?? '' };
          if (JSON.stringify(nextFocus) === JSON.stringify(data.focus)) return { focus: data.focus, message: '下一步没有变化。' };
          this.pushUndo(data, '调整下一步', sessionId, now);
          data.focus = nextFocus;
          this.log(data, action, nextFocus.note ? '设置下一步说明' : '恢复自动选择下一步', sessionId, now);
          return { focus: data.focus, message: '下一步已更新。' };
        }
        const goal = this.findGoal(data, goalId);
        if (goal.status !== 'active') throw fail('只能把进行中的目标设为下一步。');
        let step = null;
        if (stepId) {
          step = goal.steps.find(item => item.id === stepId);
          if (!step) throw fail('步骤不属于该目标，请先 plan_get 核对。', 404);
          if (step.done) throw fail('这个步骤已经完成，请选择未完成的步骤。');
        }
        const nextFocus = { goalId: goal.id, stepId: step?.id || null, note: note ?? '' };
        if (JSON.stringify(nextFocus) === JSON.stringify(data.focus)) return { focus: data.focus, message: '下一步没有变化。' };
        this.pushUndo(data, '调整下一步', sessionId, now);
        data.focus = nextFocus;
        this.log(data, action, `设置下一步：${nextFocus.note || step?.title || goal.title}`, sessionId, now);
        return { focus: data.focus, message: '下一步已更新。' };
      }
      case 'settings.update': {
        if (args.retentionDays === undefined && args.undoLimit === undefined) throw fail('settings.update 需要 retentionDays 或 undoLimit。');
        const oldDays = data.settings.completedRetentionDays;
        const oldLimit = data.settings.undoLimit ?? UNDO_LIMIT;
        const days = args.retentionDays === undefined ? oldDays : retentionDays(args.retentionDays);
        const limit = args.undoLimit === undefined ? oldLimit : undoLimitValue(args.undoLimit);
        if (days === oldDays && limit === oldLimit) {
          return { settings: data.settings, cleanup: data.cleanup, removed: [], message: '保留期限没有变化。' };
        }
        const parts = [];
        if (days !== oldDays) parts.push(days === 0 ? '把已完成保留期限改为永不自动清理' : `把已完成保留期限改为 ${days} 天`);
        if (limit !== oldLimit) parts.push(`把撤销步数改为 ${limit} 步`);
        const summary = parts.join('，');
        this.pushUndo(data, summary, sessionId, now);
        data.settings.completedRetentionDays = days;
        data.settings.undoLimit = limit;
        if (data.undoStack.length > limit) data.undoStack.splice(0, data.undoStack.length - limit);
        this.log(data, action, summary, sessionId, now);
        const removed = this.removeExpired(data, days, Date.parse(now), now);
        if (removed.length) this.log(data, 'cleanup.auto', `按新的保留期限清理 ${removed.length} 个过期已完成条目`, sessionId, now);
        return {
          settings: data.settings,
          cleanup: data.cleanup,
          removed: removed.map(goal => ({ goalId: goal.id, title: goal.title })),
          message: removed.length ? `${summary}，并清理了 ${removed.length} 个过期已完成条目。` : `${summary}。`,
        };
      }
      default:
        throw fail('不支持的规划操作。');
    }
  }

  async mutateTool(sessionId, action, args) {
    if (!MUTATING_ACTIONS.includes(action)) throw fail('不支持的规划操作。');
    const release = await this.lock();
    try {
      const data = await this.load();
      const now = new Date().toISOString();
      const boundNow = this.assertBindingForWrite(data, sessionId);
      if (action === 'settings.update') await this.writeCleanupBackup(data);
      const result = this.applyAction(data, action, args ?? {}, sessionId, now);
      assertValid(data);
      await this.save(data);
      return { ...summarize(data, sessionId, { result }), autoBoundConversation: boundNow };
    } finally {
      await release();
    }
  }

  async mutateUi(action, args) {
    if (!MUTATING_ACTIONS.includes(action)) throw fail('不支持的规划操作。');
    const release = await this.lock();
    try {
      const data = await this.load();
      const now = new Date().toISOString();
      if (action === 'settings.update') await this.writeCleanupBackup(data);
      const result = this.applyAction(data, action, args ?? {}, 'ui', now);
      assertValid(data);
      await this.save(data);
      return result;
    } finally {
      await release();
    }
  }

  /**
   * Clear generated caches without touching goals, steps, notes or check-in
   * history. This is deliberately not an undoable action.
   */
  async clearCache({ undoStack = false, history = false } = {}) {
    const release = await this.lock();
    try {
      const data = await this.load();
      const removed = { undoStack: 0, history: 0 };
      if (undoStack === true && data.undoStack.length) {
        removed.undoStack = data.undoStack.length;
        data.undoStack = [];
      }
      if (history === true && data.history.length) {
        removed.history = data.history.length;
        data.history = [];
      }
      if (removed.undoStack || removed.history) {
        data.revision++;
        data.updatedAt = new Date().toISOString();
        assertValid(data);
        await this.save(data);
      }
      return {
        removed,
        undoCount: data.undoStack.length,
        historyCount: data.history.length,
        revision: data.revision,
      };
    } finally {
      await release();
    }
  }

  async bindSession(sessionId) {
    if (!sessionId) throw fail('无法识别当前对话，不能绑定。请在 DSH 的对话中使用此工具。', 503);
    const release = await this.lock();
    try {
      const data = await this.load();
      const now = new Date().toISOString();
      const changed = data.binding.sessionId !== sessionId;
      data.binding = { sessionId, boundAt: now };
      if (changed) this.log(data, 'binding.bind', '把当前对话设为主规划对话', sessionId, now);
      assertValid(data);
      await this.save(data);
      return summarize(data, sessionId, { message: changed ? '已把当前对话设为主规划对话。' : '当前对话已经是主规划对话。' });
    } finally {
      await release();
    }
  }

  async undo(actor) {
    const release = await this.lock();
    try {
      const data = await this.load();
      const now = new Date().toISOString();
      if (actor !== 'ui') {
        if (!actor) throw fail('无法识别当前对话，不能撤销。', 503);
        if (!data.binding.sessionId || data.binding.sessionId !== actor) throw fail('当前对话不是主规划对话，未撤销。', 403);
      }
      const entry = data.undoStack.pop();
      if (!entry) throw fail('没有可以撤销的修改。');
      data.goals = entry.state.goals;
      data.focus = entry.state.focus;
      data.counters = entry.state.counters;
      if (entry.state.settings) data.settings = entry.state.settings;
      normalizeData(data);
      // Keep revisions monotonic even when versions from the snapshot are restored.
      for (const goal of data.goals) {
        if (!Number.isSafeInteger(goal.version) || goal.version < 1) goal.version = 1;
      }
      this.log(data, 'undo', `撤销：${entry.label}`, actor, now);
      assertValid(data);
      await this.save(data);
      return summarize(data, actor === 'ui' ? null : actor, { message: `已撤销：${entry.label}` });
    } finally {
      await release();
    }
  }

  async summary(sessionId = null) {
    const data = await this.load();
    return summarize(data, sessionId);
  }

  async viewForUi() {
    const data = await this.load();
    return {
      format: data.format,
      revision: data.revision,
      updatedAt: data.updatedAt,
      binding: data.binding,
      goals: data.goals.map(goal => publicGoal(goal)),
      focus: data.focus,
      derivedNext: deriveNext(data),
      stats: statsOf(data),
      settings: data.settings,
      cleanup: data.cleanup,
      undoCount: data.undoStack.length,
      recentHistory: data.history.slice(-8).reverse(),
    };
  }

  async pruneCompleted({ now = new Date().toISOString(), trigger = 'manual' } = {}) {
    const release = await this.lock();
    try {
      const data = await this.load();
      const days = data.settings.completedRetentionDays;
      const nowMs = Date.parse(now);
      if (!Number.isFinite(nowMs)) throw fail('清理时间无效。');
      const candidates = data.goals.filter(goal => isExpiredCompleted(goal, days, nowMs));
      if (candidates.length === 0) {
        return { removed: [], removedCount: 0, at: now, trigger, retentionDays: days, cleanup: data.cleanup, changed: false };
      }
      await this.writeCleanupBackup(data);
      this.pushUndo(data, `自动清理 ${candidates.length} 个过期已完成条目`, 'system', now);
      const removed = this.removeExpired(data, days, nowMs, now);
      this.log(data, 'cleanup.auto', `自动清理 ${removed.length} 个过期已完成条目（${trigger}）`, 'system', now);
      assertValid(data);
      await this.save(data);
      return {
        removed: removed.map(goal => ({ goalId: goal.id, title: goal.title, completedAt: completedAtOf(goal) })),
        removedCount: removed.length,
        at: now,
        trigger,
        retentionDays: days,
        cleanup: data.cleanup,
        changed: true,
      };
    } finally {
      await release();
    }
  }
}

export function validateData(data) {
    return assertValid(normalizeData(data));
}
