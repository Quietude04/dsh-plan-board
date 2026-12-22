(() => {
  'use strict';

  const bridge = window.planBoard;
  const UI_KEY = 'planboard.ui.v2';
  const DEFAULT_UI = { collapsed: { short: false, long: false, done: true, achievements: true, dropped: true }, limits: { short: 3, long: 3, done: 3, achievements: 3, dropped: 3 }, steps: {} };
  const PRESET_ACCENTS = [
    { name: '松绿', value: '' },
    { name: '海蓝', value: '#2f6b9e' },
    { name: '鸢尾', value: '#6653a3' },
    { name: '落日', value: '#b25b36' },
    { name: '莓果', value: '#a34a6b' },
    { name: '石墨', value: '#4d5b63' },
  ];
const THEME_LABELS = { system: '跟随系统', light: '浅色', dark: '深色' };
  const TOOLBAR_SORTABLE = ['quotes', 'timer', 'appearance', 'settings', 'undo'];
  const TOOLBAR_REORDER_ENABLED = true;
  function normalizeToolbarOrder(value) {
    if (!TOOLBAR_REORDER_ENABLED) return [...TOOLBAR_SORTABLE];
    const order = [];
    if (Array.isArray(value)) {
      for (const key of value) if (TOOLBAR_SORTABLE.includes(key) && !order.includes(key)) order.push(key);
    }
    // A preference saved before a toolbar button existed has no slot for it.
    // Insert that new button at its default place instead of appending it:
    // "加油" should sit directly beside "新建目标" for existing users too.
    for (let index = 0; index < TOOLBAR_SORTABLE.length; index += 1) {
      const key = TOOLBAR_SORTABLE[index];
      if (!order.includes(key)) order.splice(Math.min(index, order.length), 0, key);
    }
    return order;
  }
  const THEME_NEXT = { system: 'light', light: 'dark', dark: 'system' };
  const NOTE_LABELS = { advice: '建议', note: '备注', decision: '已确认' };
  const NOTE_KIND_OPTIONS = [['advice', '建议'], ['note', '备注'], ['decision', '已确认的决定']];
  const RETENTION_OPTIONS = [['7', '7 天'], ['15', '15 天'], ['30', '30 天'], ['60', '60 天'], ['90', '90 天'], ['180', '180 天'], ['365', '365 天'], ['0', '永不自动清理']];
  const DEFAULT_RETENTION_DAYS = 90;
  const DAY_MS = 86400000;
  const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const TIMER_MODES = [['countdown', '倒计时'], ['stopwatch', '正计时'], ['pomodoro', '番茄钟']];
  function isCountdownMode(mode) { return mode === 'countdown' || mode === 'pomodoro'; }

  function isAchievement(goal) { return goal && goal.status === 'done' && goal.favorite === true; }
  function completedMs(goal) { return Date.parse(goal.completedAt || goal.updatedAt || goal.createdAt || '') || 0; }
  function stepsSignature(goal) { return (goal?.steps || []).map(step => step.id).sort().join('|'); }
  function allStepsDone(goal) { return Boolean(goal?.steps?.length) && goal.steps.every(step => step.done); }
  function pad2(value) { return String(Math.max(0, Math.floor(Number(value) || 0))).padStart(2, '0'); }
  function localDateKey(date = new Date()) {
    const day = date instanceof Date ? date : new Date(date);
    return `${day.getFullYear()}-${pad2(day.getMonth() + 1)}-${pad2(day.getDate())}`;
  }
  function dateFromKey(key) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
    if (!match) return null;
    return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  }
  function dateKeyOffset(key, offset) {
    const date = dateFromKey(key);
    if (!date) return '';
    date.setDate(date.getDate() + offset);
    return localDateKey(date);
  }
  function formatClock(totalSeconds) {
    const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const hours = Math.floor(safe / 3600);
    const minutes = Math.floor((safe % 3600) / 60);
    const seconds = safe % 60;
    return hours > 0 ? `${hours}:${pad2(minutes)}:${pad2(seconds)}` : `${pad2(minutes)}:${pad2(seconds)}`;
  }
  function timerModeLabel(mode) { return mode === 'countdown' ? '倒计时' : mode === 'pomodoro' ? '番茄钟' : '正计时'; }
  function timerActiveMs(active, now = Date.now()) {
    if (!active) return 0;
    let total = Number.isFinite(active.accumulatedMs) ? active.accumulatedMs : 0;
    if (active.status === 'running' && Number.isFinite(active.runningSince)) total += Math.max(0, now - active.runningSince);
    if (isCountdownMode(active.mode) && active.durationSec) total = Math.min(total, active.durationSec * 1000);
    return Math.max(0, total);
  }
  function timerDisplaySeconds(active, now = Date.now()) {
    if (!active) return 0;
    const elapsed = timerActiveMs(active, now);
    if (isCountdownMode(active.mode) && active.durationSec) return Math.max(0, Math.ceil((active.durationSec * 1000 - elapsed) / 1000));
    return Math.floor(elapsed / 1000);
  }
  function formatDurationText(seconds) {
    const safe = Math.max(0, Math.round(Number(seconds) || 0));
    if (safe < 60) return `${safe} 秒`;
    const minutes = Math.floor(safe / 60);
    if (minutes < 60) return `${minutes} 分钟`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
  }
  function timerGoalTitle(goal) { return goal ? goal.title : ''; }

  function loadUi() {
    try {
      const raw = JSON.parse(localStorage.getItem(UI_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return structuredClone(DEFAULT_UI);
      return {
        collapsed: { ...DEFAULT_UI.collapsed, ...(raw.collapsed || {}) },
        limits: Object.fromEntries(Object.keys(DEFAULT_UI.limits).map(key => [key, Number.isFinite(raw.limits?.[key]) ? Math.max(3, Math.floor(raw.limits[key])) : 3])),
        steps: raw.steps && typeof raw.steps === 'object' ? raw.steps : {},
      };
    } catch { return structuredClone(DEFAULT_UI); }
  }

  const state = {
    plan: null,
    bridge: null,
    undoCount: 0,
    missing: true,
    error: null,
    pinned: true,
    theme: 'system',
    accent: '',
    defaultHorizon: 'short',
    promptOnAllSteps: true,
    syncOnStartup: true,
    version: '',
    timer: null,
    quotes: null,
    connected: false,
    hadPlanConnection: false,
    toolbarOrder: [...TOOLBAR_SORTABLE],
    quoteBusy: false,
    summaryToken: 0,
    summaryRestartTimer: null,
    summaryAnimation: null,
    windowState: { edgeDock: true, ballMode: false, ballExpanded: false, dockMode: 'normal' },
    ui: loadUi(),
    modal: null,
    toast: null,
    busy: false,
    loaded: false,
  };
  const nodes = {
    syncText: document.getElementById('syncText'),
    footerText: document.getElementById('footerText'),
    updatedText: document.getElementById('updatedText'),
    statusDot: document.getElementById('statusDot'),
    content: document.getElementById('content'),
    modalRoot: document.getElementById('modalRoot'),
    toast: document.getElementById('toast'),
    pinBtn: document.getElementById('pinBtn'),
    ballModeBtn: document.getElementById('ballModeBtn'),
    appearanceBtn: document.getElementById('themeBtn'),
    minBtn: document.getElementById('minBtn'),
    closeBtn: document.getElementById('closeBtn'),
    ballRoot: document.getElementById('ballRoot'),
    ballCompact: document.getElementById('ballCompact'),
    ballTime: document.getElementById('ballTime'),
    ballMini: document.getElementById('ballMini'),
    ballSub: document.getElementById('ballSub'),
    ballRing: document.getElementById('ballRing'),
    ballExpanded: document.getElementById('ballExpanded'),
    ballExpTitle: document.getElementById('ballExpTitle'),
    ballExpTime: document.getElementById('ballExpTime'),
    ballExpSub: document.getElementById('ballExpSub'),
    ballExpTask: document.getElementById('ballExpTask'),
    ballMainBtn: document.getElementById('ballMainBtn'),
    ballPanelBtn: document.getElementById('ballPanelBtn'),
  };
  let toolbarDrag = null;
  let toolbarClickBlockedUntil = 0;
  const ICONS = {
    system: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.3"/><path d="M12 3.7a8.3 8.3 0 0 1 0 16.6z" fill="currentColor" stroke="none"/></svg>',
    light: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.9"/><path d="M12 2.6v2.1M12 19.3v2.1M2.6 12h2.1M19.3 12h2.1M5.4 5.4l1.5 1.5M17.1 17.1l1.5 1.5M18.6 5.4l-1.5 1.5M6.9 17.1l-1.5 1.5"/></svg>',
    dark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.6A8.6 8.6 0 0 1 9.4 4a8.8 8.8 0 1 0 10.6 10.6z"/></svg>',
    empty: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4.5h10a1.5 1.5 0 0 1 1.5 1.5v12a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 18V6A1.5 1.5 0 0 1 7 4.5z"/><path d="M8.5 9h7M8.5 12.3h5M8.5 15.6h3"/><path d="M14.5 15.7l1.4 1.4 2.5-3"/></svg>',
    completed: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 12.5l4 4 9-9.5"/></svg>',
    chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 9.5l5 5 5-5"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 19.5l3.7-.8L19 7.9l-2.9-2.9L5.3 15.8l-.8 3.7z"/><path d="M14.8 6.3l2.9 2.9"/></svg>',
    heart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20.4S4.6 16 4.6 10.2A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 7.4 3c0 5.8-7.4 10.2-7.4 10.2z"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 7h14M9.5 7V4.8h5V7M7.2 7l.8 12.2h8L16.8 7M10.2 10.5v5.3M13.8 10.5v5.3"/></svg>',
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function append(parent, ...children) { for (const child of children) if (child) parent.append(child); return parent; }
  function button(className, content, title) {
    const node = el('button', className);
    node.type = 'button';
    if (title) node.title = title;
    if (content instanceof Node) node.append(content); else node.textContent = content || '';
    return node;
  }
  function icon(name) { const span = el('span', 'svg-icon'); span.setAttribute('aria-hidden', 'true'); span.innerHTML = ICONS[name]; return span; }
  function setQuoteActionGlyph(buttonEl, glyphName) {
    if (!buttonEl || buttonEl.dataset.glyph === glyphName) return;
    const holder = buttonEl.querySelector('.svg-icon');
    const glyph = icon(glyphName);
    glyph.classList.add(glyphName === 'trash' ? 'quote-delete' : 'quote-heart');
    if (holder) holder.replaceWith(glyph); else buttonEl.prepend(glyph);
    buttonEl.dataset.glyph = glyphName;
  }
  function persistUi() { try { localStorage.setItem(UI_KEY, JSON.stringify(state.ui)); } catch { /* local UI state is optional */ } }
  function horizonLabel(horizon) { return horizon === 'short' ? '短期' : horizon === 'long' ? '长期' : ''; }
  function statusLabel(status) { return status === 'paused' ? '已暂停' : status === 'done' ? '已完成' : status === 'dropped' ? '已放弃' : '进行中'; }
  function formatTime(value) {
    if (!value) return '';
    const date = new Date(value); if (Number.isNaN(date.getTime())) return '';
    const now = new Date();
    const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
    const hhmm = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    if (sameDay) return hhmm;
    return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')} ${hhmm}`;
  }
  function shortDate(value) { return /^\d{4}-\d{2}-\d{2}$/.test(value || '') ? `${value.slice(5, 7)}/${value.slice(8, 10)}` : ''; }

  function deriveNext(plan) {
    const goals = Array.isArray(plan.goals) ? plan.goals : [];
    const active = goals.filter(goal => goal.status === 'active' && Array.isArray(goal.steps));
    const focus = plan.focus || { goalId: null, stepId: null, note: '' };
    if (focus.goalId) {
      const goal = active.find(item => item.id === focus.goalId);
      if (goal) {
        let step = focus.stepId ? goal.steps.find(item => item.id === focus.stepId && !item.done) : null;
        if (!step && goal.steps.length) step = goal.steps.find(item => !item.done) || null;
        if (focus.note) return { source: 'focus', goalTitle: goal.title, horizon: goal.horizon, stepTitle: step ? step.title : '', note: step ? focus.note : '', label: focus.note };
        if (step) return { source: 'focus', goalTitle: goal.title, horizon: goal.horizon, stepTitle: step.title, note: '', label: step.title };
      }
    } else if (focus.note) return { source: 'focus', goalTitle: '', horizon: null, stepTitle: '', note: '', label: focus.note };
    const ordered = [...active.filter(goal => goal.horizon === 'short'), ...active.filter(goal => goal.horizon === 'long')];
    for (const goal of ordered) { const step = goal.steps.find(item => !item.done); if (step) return { source: 'auto', goalTitle: goal.title, horizon: goal.horizon, stepTitle: step.title, note: '', label: step.title }; }
    if (ordered.length) return { source: 'auto', goalTitle: ordered[0].title, horizon: ordered[0].horizon, stepTitle: '', note: '', label: ordered[0].title };
    return null;
  }

  function hexToRgb(hex) { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  function rgbToHex(rgb) { return '#' + rgb.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join(''); }
  function mixColor(a, b, weightOfB) { const A = hexToRgb(a), B = hexToRgb(b); return rgbToHex(A.map((v, i) => v * (1 - weightOfB) + B[i] * weightOfB)); }
  function applyAccentPalette() {
    const root = document.documentElement;
    const names = ['--accent', '--accent-strong', '--accent-soft', '--accent-line', '--hero-bg'];
    if (!/^#[0-9a-fA-F]{6}$/.test(state.accent)) { for (const name of names) root.style.removeProperty(name); return; }
    const base = state.accent;
    const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    if (dark) {
      root.style.setProperty('--accent', mixColor(base, '#ffffff', 0.32));
      root.style.setProperty('--accent-strong', mixColor(base, '#ffffff', 0.48));
      root.style.setProperty('--accent-soft', mixColor(base, '#161c18', 0.72));
      root.style.setProperty('--accent-line', mixColor(base, '#161c18', 0.46));
      root.style.setProperty('--hero-bg', `linear-gradient(138deg, ${mixColor(base, '#101411', 0.35)} 0%, ${mixColor(base, '#0c100d', 0.6)} 100%)`);
    } else {
      root.style.setProperty('--accent', base);
      root.style.setProperty('--accent-strong', mixColor(base, '#000000', 0.22));
      root.style.setProperty('--accent-soft', mixColor(base, '#ffffff', 0.86));
      root.style.setProperty('--accent-line', mixColor(base, '#ffffff', 0.58));
      root.style.setProperty('--hero-bg', `linear-gradient(138deg, ${mixColor(base, '#000000', 0.04)} 0%, ${mixColor(base, '#000000', 0.3)} 100%)`);
    }
  }
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyAccentPalette);

  function showToast(message, isError = false) {
    state.toast = { message, isError };
    clearTimeout(showToast.timer);
    renderToast();
    showToast.timer = setTimeout(() => { state.toast = null; renderToast(); }, isError ? 4200 : 2400);
  }
  function renderToast() {
    if (!nodes.toast) return;
    nodes.toast.textContent = state.toast ? state.toast.message : '';
    nodes.toast.classList.toggle('is-show', Boolean(state.toast));
    nodes.toast.classList.toggle('is-error', Boolean(state.toast?.isError));
    nodes.toast.setAttribute('role', state.toast?.isError ? 'alert' : 'status');
  }

  function buildWarning(message) { return el('div', 'sync-warning', message); }
  function buildHero(plan, visibleGoals) {
    const next = deriveNext(plan);
    if (!next) {
      const hero = el('section', 'hero hero-calm');
      append(hero, el('div', 'hero-eyebrow', '现在'));
      append(hero, el('h1', 'hero-label', visibleGoals.length ? '先歇一歇，或者说说下一步' : '当前没有进行中的目标'));
      append(hero, el('p', 'hero-context', visibleGoals.length ? '进行中的目标暂未设置下一步，点下面的编辑可以补充。' : '点击「新建目标」，把最近想做的一件事放上桌面。'));
      return hero;
    }
    const hero = el('section', 'hero');
    const top = el('div', 'hero-top');
    append(top, el('div', 'hero-eyebrow', '现在该做'));
    if (next.horizon) append(top, el('span', 'hero-chip', horizonLabel(next.horizon)));
    append(hero, top, el('h1', 'hero-label', next.label));
    const parts = [next.source === 'focus' ? '当前重点' : '自动推荐'];
    if (next.goalTitle) parts.push(`属于「${next.goalTitle}」`);
    if (next.note && next.stepTitle) parts.push(`步骤：${next.stepTitle}`);
    const context = el('p', 'hero-context', parts.join(' · ')); context.title = parts.join(' · ');
    append(hero, context);
    const focused = Boolean(plan.focus && (plan.focus.goalId || plan.focus.note));
    if (focused) {
      const reset = button('hero-link', '恢复自动推荐', '取消手动指定的当前重点');
      reset.dataset.action = 'focus-auto';
      append(hero, reset);
    }
    return hero;
  }
  function buildConnectionBar() {
    const info = state.bridge;
    if (!info || !info.connected) return null;
    const ok = info.lastCheckOk !== false && info.lastNotifyOk !== false;
    const bar = el('div', `connection-bar${ok ? '' : ' is-warning'}`);
    bar.id = 'connectionBar';
    append(bar, el('span', 'connection-dot'));
    const text = el('span', 'connection-text');
    text.textContent = ok
      ? (info.lastCheckMessage || '已连接主对话，已完成启动检查')
      : (info.lastCheckOk === false ? (info.lastCheckMessage || '已连接，但启动检查发现问题') : (info.lastNotifyMessage || '已连接，但通知主对话失败'));
    text.title = [info.lastNotifyMessage, info.lastNotifyAt ? formatTime(info.lastNotifyAt) : ''].filter(Boolean).join(' · ');
    append(bar, text);
    return bar;
  }
  function refreshConnectionBar() {
    const old = document.getElementById('connectionBar');
    const fresh = buildConnectionBar();
    if (old) { if (fresh) old.replaceWith(fresh); else old.remove(); return; }
    if (fresh) {
      const hero = nodes.content.querySelector('.hero');
      if (hero) hero.after(fresh); else nodes.content.prepend(fresh);
    }
  }
  function buildToolbar() {
    const bar = el('div', 'board-toolbar');
    bar.dataset.toolbar = '';
    const add = button('tool-btn tool-primary', '＋ 新建目标'); add.dataset.action = 'new-goal'; add.dataset.tool = 'new-goal'; add.dataset.fixed = 'true'; add.title = '新建一个目标';
    append(bar, add);
    for (const key of normalizeToolbarOrder(state.toolbarOrder)) append(bar, buildToolbarButton(key));
    return bar;
  }
  function buildToolbarButton(key) {
    let node;
    const dragHint = TOOLBAR_REORDER_ENABLED ? ' · 长按拖动排序' : '';
    if (key === 'quotes') {
      node = button('tool-btn', '加油'); node.dataset.action = 'quotes-open';
      node.title = `打开鼓励语，挑一句或收藏喜欢的句子${dragHint}`;
    } else if (key === 'timer') {
      node = button('tool-btn', '计时'); node.dataset.action = 'timer-open';
      node.title = `${state.timer?.active ? '查看当前计时和计时记录' : '开始倒计时、正计时或番茄钟，也可以关联一个目标'}${dragHint}`;
    } else if (key === 'appearance') {
      node = button('tool-btn', '外观'); node.dataset.action = 'appearance'; node.title = `主题与系统颜色${dragHint}`;
    } else if (key === 'settings') {
      node = button('tool-btn', '设置'); node.dataset.action = 'settings'; node.title = `日行设置${dragHint}`;
    } else {
      node = button('tool-btn', state.undoCount ? `撤销 (${state.undoCount})` : '撤销'); node.dataset.action = 'undo';
      node.classList.toggle('is-disabled', !state.undoCount);
      node.setAttribute('aria-disabled', String(!state.undoCount));
      node.title = `${state.undoCount ? '撤销最近一次修改' : '还没有可撤销的修改'}${dragHint}`;
    }
    node.dataset.tool = key;
    return node;
  }
  function buildTimerBar() {
    const active = state.timer?.active;
    if (!active) return null;
    const goal = (state.plan?.goals || []).find(item => item.id === active.goalId);
    const step = goal?.steps?.find(item => item.id === active.stepId);
    const name = step?.title || timerGoalTitle(goal) || active.label || '专注计时';
    const bar = el('div', `timer-bar${active.status === 'paused' ? ' is-paused' : ''}`);
    bar.dataset.timerBar = '';
    const info = el('div', 'timer-bar-info');
    append(info, el('span', 'timer-bar-kicker', `${timerModeLabel(active.mode)}${active.status === 'paused' ? ' · 已暂停' : ''}`), el('span', 'timer-bar-name', name));
    const clock = el('strong', 'timer-clock', formatClock(timerDisplaySeconds(active)));
    clock.dataset.timerClock = '';
    const actions = el('div', 'timer-bar-actions');
    const toggle = button('text-btn', active.status === 'paused' ? '继续' : '暂停');
    toggle.dataset.action = active.status === 'paused' ? 'timer-resume' : 'timer-pause';
    const finish = button('text-btn', '结束'); finish.dataset.action = 'timer-finish'; finish.title = isCountdownMode(active.mode) ? '提前结束会记为「提前结束」；到点会自动记为完成' : '结束正计时并保存记录';
    const open = button('text-btn', '详情'); open.dataset.action = 'timer-open';
    append(actions, toggle, finish, open);
    append(bar, info, clock, actions);
    return bar;
  }
  function buildSummary(visibleGoals) {
    const active = visibleGoals.filter(goal => goal.status === 'active');
    const paused = visibleGoals.filter(goal => goal.status === 'paused').length;
    const row = el('div', 'summary-row');
    const counts = el('div', 'summary-counts');
    const a = el('span', 'summary-item'); append(a, '进行中 ', el('strong', '', active.length)); append(counts, a);
    if (paused > 0) { const p = el('span', 'summary-item'); append(p, '已暂停 ', el('strong', '', paused)); append(counts, p); }
    const encouragement = el('div', 'summary-encouragement');
    const quote = button('summary-quote', '');
    quote.type = 'button';
    quote.dataset.action = 'quote-next';
    quote.title = '点击换一句鼓励语';
    quote.setAttribute('aria-label', '换一句鼓励语');
    const track = el('span', 'summary-quote-track', currentQuoteText());
    append(quote, track);
    append(encouragement, quote);
    append(row, counts, encouragement);
    return row;
  }
  function quoteList() {
    return Array.isArray(state.quotes?.quotes) ? state.quotes.quotes : [];
  }
  function currentQuote() {
    return quoteList().find(item => item.id === state.quotes?.currentId) || quoteList()[0] || null;
  }
  function currentQuoteText() {
    return currentQuote()?.text || '慢慢来，比较快。';
  }
  function isFavoriteQuote(id) {
    return quoteList().some(item => item.id === id && item.favorite === true);
  }
  function applyQuoteSnapshot(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.quotes)) return;
    const refresh = snapshot.refresh && typeof snapshot.refresh === 'object' ? {
      status: String(snapshot.refresh.status || 'idle'),
      reason: snapshot.refresh.reason || null,
      startedAt: snapshot.refresh.startedAt || null,
      message: String(snapshot.refresh.message || ''),
    } : { status: 'idle', reason: null, startedAt: null, message: '' };
    state.quotes = {
      version: 2,
      autoUpdate: snapshot.autoUpdate !== false,
      currentId: String(snapshot.currentId || ''),
      meta: snapshot.meta && typeof snapshot.meta === 'object' ? { ...snapshot.meta } : null,
      refresh,
      quotes: snapshot.quotes.map(item => ({
        id: String(item.id || ''),
        lang: item.lang === 'en' ? 'en' : 'zh',
        text: String(item.text || ''),
        source: item.source === 'custom' ? 'custom' : item.source === 'generated' ? 'generated' : 'builtin',
        favorite: item.favorite === true,
      })).filter(item => item.id),
    };
  }
  function quoteGroups() {
    const list = quoteList();
    return {
      recommended: list.filter(item => item.source !== 'custom' && item.favorite !== true),
      favorite: list.filter(item => item.source !== 'custom' && item.favorite === true),
      mine: list.filter(item => item.source === 'custom'),
    };
  }
  function updateSummaryQuoteInPlace() {
    const track = nodes.content.querySelector('.summary-quote-track');
    if (!track) return;
    const nextText = currentQuoteText();
    if (track.textContent === nextText) return;
    track.textContent = nextText;
    startSummaryTicker();
  }
  async function advanceQuote(reason = 'manual', options = {}) {
    if (!bridge.quotes || state.quoteBusy) return false;
    state.quoteBusy = true;
    try {
      const result = await bridge.quotes.next(reason);
      if (!result?.ok) throw new Error(result?.error || '切换鼓励语失败。');
      applyQuoteSnapshot(result.snapshot);
      updateSummaryQuoteInPlace();
      return Boolean(result.changed);
    } catch (error) {
      if (!options.quiet) showToast(error && error.message ? error.message : '切换鼓励语失败。', true);
      return false;
    } finally {
      state.quoteBusy = false;
    }
  }
  async function refreshQuotes() {
    if (!bridge.quotes?.refresh || state.quoteBusy) return;
    if (state.quotes?.refresh?.status === 'pending') return;
    state.quoteBusy = true;
    syncQuotesModalInPlace();
    try {
      const result = await bridge.quotes.refresh();
      if (result?.snapshot) applyQuoteSnapshot(result.snapshot);
      updateSummaryQuoteInPlace();
      if (state.modal?.type === 'quotes') syncQuotesModalInPlace();
      if (!result?.ok) throw new Error(result?.error || '换一批失败，请稍后再试。');
      if (result.pending) showToast('正在请主对话生成新的 40 句鼓励语…');
      else showToast('已换了一批新鼓励语');
    } catch (error) {
      showToast(error?.message || '换一批失败，请稍后再试。', true);
    } finally {
      state.quoteBusy = false;
      if (state.modal?.type === 'quotes') syncQuotesModalInPlace();
    }
  }
  function startSummaryTicker() {
    if (state.summaryRestartTimer) { clearTimeout(state.summaryRestartTimer); state.summaryRestartTimer = null; }
    const view = nodes.content.querySelector('.summary-quote');
    const track = view?.querySelector('.summary-quote-track');
    const token = (state.summaryToken || 0) + 1;
    state.summaryToken = token;
    state.summaryAnimation = null;
    if (!view || !track) return;
    for (const old of track.getAnimations?.() || []) old.cancel();
    const run = () => {
      if (!track.isConnected || state.summaryToken !== token) return;
      const distance = Math.ceil(track.scrollWidth - view.clientWidth);
      if (distance <= 2) { track.style.transform = 'none'; return; }
      const duration = Math.max(4500, Math.round((distance / 34) * 1000));
      const animation = track.animate(
        [{ transform: 'translateX(0)' }, { transform: `translateX(-${distance}px)` }],
        { duration, easing: 'linear', fill: 'forwards' },
      );
      state.summaryAnimation = animation;
      animation.finished.then(() => {
        if (!track.isConnected || state.summaryToken !== token) return;
        state.summaryRestartTimer = setTimeout(() => {
          if (!track.isConnected || state.summaryToken !== token) return;
          state.summaryAnimation?.cancel();
          run();
        }, 1400);
      }).catch(() => {});
    };
    run();
  }
  function openCacheModal() {
    state.modal = {
      type: 'cache',
      cacheChoices: {
        timerHistory: false,
        undoStack: false,
        history: false,
        logs: false,
      },
    };
    renderModal();
  }
  function checkinFor(goal) {
    const raw = goal?.checkin && typeof goal.checkin === 'object' ? goal.checkin : {};
    const dates = [...new Set(Array.isArray(raw.dates) ? raw.dates : [])].sort();
    const toDay = key => Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10))) / 86400000;
    const days = dates.filter(key => /^\d{4}-\d{2}-\d{2}$/.test(key)).map(toDay);
    const present = new Set(days);
    let longest = days.length ? 1 : 0;
    let run = 0;
    let previous = null;
    for (const day of days) {
      run = previous !== null && day === previous + 1 ? run + 1 : 1;
      longest = Math.max(longest, run);
      previous = day;
    }
    const now = new Date();
    const todayNumber = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000;
    let cursor = present.has(todayNumber) ? todayNumber : todayNumber - 1;
    let current = 0;
    while (present.has(cursor)) { current += 1; cursor -= 1; }
    return {
      enabled: raw.enabled === true,
      dates,
      total: dates.length,
      currentStreak: current,
      longestStreak: longest,
      checkedToday: present.has(todayNumber),
    };
  }
  function buildGoalCard(goal, { completed = false, achievement = false } = {}) {
    const isDone = goal.status === 'done';
    const achieved = achievement || isAchievement(goal);
    const card = el('article', `goal-card${goal.status === 'paused' ? ' is-paused' : ''}${completed || isDone ? ' is-completed' : ''}${achieved ? ' is-achievement' : ''}`);
    card.dataset.goal = goal.id;
    const head = el('div', 'goal-head');
    const heading = el('div', 'goal-heading');
    const titleBtn = button('goal-title-btn', '', '查看目标详情、建议与备注');
    titleBtn.dataset.action = 'goal-detail'; titleBtn.dataset.goal = goal.id;
    append(titleBtn, el('h3', 'goal-title', goal.title));
    append(heading, titleBtn);
    const noteCount = Array.isArray(goal.notes) ? goal.notes.length : 0;
    if (noteCount > 0) {
      const notesLink = button('goal-notes-link', '', '查看建议与备注');
      notesLink.dataset.action = 'goal-detail'; notesLink.dataset.goal = goal.id;
      append(notesLink, `建议与备注 ${noteCount} 条`);
      append(heading, notesLink);
    }
    append(head, heading);
    const tags = el('div', 'goal-tags');
    if (achieved) { const tag = el('span', 'tag tag-achievement'); append(tag, icon('completed'), '成就'); append(tags, tag); }
    else if (completed || isDone) { const tag = el('span', 'tag tag-done'); append(tag, icon('completed'), '已完成'); append(tags, tag); }
    else if (goal.status === 'paused') append(tags, el('span', 'tag tag-paused', '已暂停'));
    else if (goal.status === 'dropped') append(tags, el('span', 'tag tag-paused', '已放弃'));
    const due = shortDate(goal.targetDate);
    if (due && !isDone) { const t = el('span', 'tag tag-date', `截止 ${due}`); t.title = `目标日期：${goal.targetDate}`; append(tags, t); }
    append(head, tags); append(card, head);
    if (goal.why && !isDone) append(card, el('p', 'goal-why', goal.why));

    const total = goal.steps.length; const done = goal.steps.filter(step => step.done).length;
    const progress = el('div', 'goal-progress'); const track = el('div', 'progress-track'); const fill = el('div', 'progress-fill');
    fill.style.width = total === 0 ? (isDone ? '100%' : '0%') : `${Math.round((done / total) * 100)}%`;
    append(track, fill, );
    if (isDone) append(progress, el('span', 'completed-label', '目标已收尾'), track, el('span', 'progress-number', `${done}/${total}`));
    else append(progress, track, el('span', 'progress-number', `${done}/${total}`));
    append(card, progress);
    if (goal.horizon === 'long' && !isDone && goal.status !== 'dropped') {
      const checkin = checkinFor(goal);
      if (checkin.enabled) append(tags, el('span', 'tag tag-checkin', `打卡 ${checkin.total} 天`));
    }

    if (!isDone && goal.status !== 'dropped') {
      if (total === 0) append(card, el('p', 'goal-empty', '还没拆步骤，可以先从目标本身开始。'));
      else {
        const expanded = Boolean(state.ui.steps[goal.id]); const limit = expanded ? total : Math.min(3, total);
        const list = el('ol', 'steps');
        for (const step of goal.steps.slice(0, limit)) {
          const item = el('li', `step${step.done ? ' is-done' : ''}`);
          const toggle = button('step-mark', ''); toggle.dataset.action = 'step-toggle'; toggle.dataset.goal = goal.id; toggle.dataset.step = step.id;
          toggle.setAttribute('aria-pressed', String(Boolean(step.done))); toggle.setAttribute('aria-label', `${step.done ? '恢复未完成' : '标记完成'}：${step.title}`); toggle.title = step.done ? '恢复为未完成' : '标记为已完成';
          const body = button('step-body', ''); body.dataset.action = 'step-edit'; body.dataset.goal = goal.id; body.dataset.step = step.id; body.title = '点击编辑这一步';
          append(body, el('span', 'step-title', step.title)); if (step.note) append(body, el('span', 'step-note', step.note));
          append(item, toggle, body); append(list, item);
        }
        append(card, list);
        if (total > 3) { const more = button('inline-more', expanded ? '收起步骤' : `展开其余 ${total - 3} 步`); more.dataset.action = 'steps-toggle'; more.dataset.goal = goal.id; append(card, more); }
      }
      const actions = el('div', 'goal-actions');
      const addStep = button('text-btn', '＋ 添加步骤'); addStep.dataset.action = 'step-add'; addStep.dataset.goal = goal.id;
      const edit = button('text-btn', '编辑目标'); edit.dataset.action = 'goal-edit'; edit.dataset.goal = goal.id;
      const focus = goal.status === 'active' ? button('text-btn', '设为现在该做') : null;
      if (focus) { focus.dataset.action = 'goal-focus'; focus.dataset.goal = goal.id; }
      const done = button('text-btn', '标记完成'); done.dataset.action = 'goal-done'; done.dataset.goal = goal.id;
      const remove = button('text-btn text-danger', '删除'); remove.dataset.action = 'goal-delete'; remove.dataset.goal = goal.id; remove.title = '删除这个目标（可以用撤销找回）';
      append(actions, done, addStep, edit, ...(focus ? [focus] : []), remove); append(card, actions);
    } else {
      const actions = el('div', 'goal-actions');
      const restore = button('text-btn', goal.status === 'dropped' ? '重新启用' : '恢复进行中'); restore.dataset.action = 'goal-restore'; restore.dataset.goal = goal.id;
      const edit = button('text-btn', '编辑目标'); edit.dataset.action = 'goal-edit'; edit.dataset.goal = goal.id;
      append(actions, restore);
      if (isDone) {
        const favorite = button('text-btn goal-favorite-btn', achieved ? '取消收藏' : '收藏为成就', achieved ? '取消成就收藏，回到普通已完成记录' : '收藏为成就，不会被自动清理');
        favorite.dataset.action = 'goal-favorite'; favorite.dataset.goal = goal.id;
        append(actions, favorite);
      }
      const remove = button('text-btn text-danger', '删除'); remove.dataset.action = 'goal-delete'; remove.dataset.goal = goal.id; remove.title = '删除这个目标（可以用撤销找回）';
      append(actions, edit, remove); append(card, actions);
    }
    return card;
  }

  function sectionDefaultCollapsed(key) { return key === 'done' || key === 'achievements' || key === 'dropped'; }
  function buildSection(key, title, goals, { completed = false, achievement = false } = {}) {
    if (!goals.length) return null;
    const collapsed = Boolean(state.ui.collapsed[key]);
    const section = el('section', 'section'); section.dataset.section = key;
    const head = button('section-head', ''); head.dataset.action = 'section-toggle'; head.dataset.section = key; head.setAttribute('aria-expanded', String(!collapsed));
    const chev = icon('chevron'); chev.classList.add('chevron'); append(head, chev, el('h2', 'section-title', title), el('span', 'section-count', goals.length));
    const hint = el('span', 'section-hint', collapsed ? '展开' : '收起'); append(head, hint); append(section, head);
    if (!collapsed) {
      const body = el('div', 'section-body');
      const limit = Number.isFinite(state.ui.limits[key]) ? Math.max(3, state.ui.limits[key]) : goals.length;
      for (const goal of goals.slice(0, limit)) append(body, buildGoalCard(goal, { completed, achievement }));
      if (goals.length > limit) { const more = button('more-btn', `展开其余 ${goals.length - limit} 项`); more.dataset.action = 'section-more'; more.dataset.section = key; append(body, more); }
      else if (goals.length > 3 && limit !== 3) { const less = button('more-btn', '收起多余项目'); less.dataset.action = 'section-less'; less.dataset.section = key; append(body, less); }
      append(section, body);
    }
    return section;
  }
  function buildEmpty(hasAnyData) {
    const wrap = el('section', 'empty');
    const art = el('div', 'empty-art'); art.setAttribute('aria-hidden', 'true'); art.innerHTML = ICONS.empty;
    append(wrap, art, el('h2', 'empty-title', hasAnyData ? '把下一步放上桌面' : '把想法，放上桌面'));
    append(wrap, el('p', 'empty-desc', hasAnyData ? '现在没有进行中或已完成的规划。可以直接在下面新建一个目标。' : '在 DSH 的规划对话里说说你最近想做什么、已经完成了什么，我会替你整理。也可以直接在这里新建目标。'));
    append(wrap, buildToolbar());
    if (!hasAnyData) {
      const tip = el('div', 'empty-tip'); append(tip, el('div', 'empty-tip-label', '可以从这些说起'));
      const list = el('ul', 'empty-tip-list');
      for (const text of ['最近想开始或正在推进的一件事', '已经做完的一步，或者卡在哪里', '接下来准备先做什么']) append(list, el('li', '', text));
      append(tip, list); append(wrap, tip);
    }
    append(wrap, el('p', 'empty-foot', '整理好后，这里会自动出现。关掉 DSH，我也会留在桌面上。'));
    return wrap;
  }

  function renderContent() {
    if (toolbarDrag) cancelToolbarDrag(false);
    nodes.content.replaceChildren();
    if (state.error) append(nodes.content, buildWarning(state.error));
    const plan = state.plan;
    if (!plan || typeof plan !== 'object') { append(nodes.content, buildEmpty(false)); return; }
    const allGoals = Array.isArray(plan.goals) ? plan.goals.filter(goal => goal && Array.isArray(goal.steps)) : [];
    const visible = allGoals.filter(goal => goal.status === 'active' || goal.status === 'paused').sort((a, b) => (a.status === 'paused' ? 1 : 0) - (b.status === 'paused' ? 1 : 0));
    const doneGoals = allGoals.filter(goal => goal.status === 'done');
    const achievements = doneGoals.filter(isAchievement).sort((a, b) => String(b.favoritedAt || b.completedAt || b.updatedAt || '').localeCompare(String(a.favoritedAt || a.completedAt || a.updatedAt || '')));
    const completed = doneGoals.filter(goal => !isAchievement(goal)).sort((a, b) => completedMs(b) - completedMs(a));
    const dropped = allGoals.filter(goal => goal.status === 'dropped');
    if (!visible.length && !completed.length && !achievements.length && !dropped.length) { append(nodes.content, buildEmpty(allGoals.length > 0)); return; }
    append(nodes.content, buildHero(plan, visible));
    const bar = buildConnectionBar(); if (bar) append(nodes.content, bar);
    append(nodes.content, buildToolbar());
    const timerBar = buildTimerBar(); if (timerBar) append(nodes.content, timerBar);
    if (visible.length) append(nodes.content, buildSummary(visible));
    append(nodes.content,
      buildSection('short', '短期', visible.filter(goal => goal.horizon === 'short')),
      buildSection('long', '长期', visible.filter(goal => goal.horizon === 'long')),
      buildSection('done', '已完成', completed, { completed: true }),
      buildSection('achievements', '成就', achievements, { completed: true, achievement: true }),
      buildSection('dropped', '已放弃', dropped),
    );
    if (completed.length || achievements.length) append(nodes.content, el('p', 'end-note', `已完成 ${completed.length} 个 · 成就 ${achievements.length} 个 · 展开对应分组查看全部`));
    startSummaryTicker();
  }

  function renderChrome() {
    const connected = Boolean(state.bridge && state.bridge.connected);
    if (state.error) {
      nodes.syncText.textContent = '读取异常，稍后自动重试';
      nodes.footerText.textContent = '读取异常，稍后重试';
      nodes.statusDot.classList.add('is-error');
    } else {
      nodes.syncText.textContent = connected ? 'DSH 已连接 · 自动同步' : (state.plan ? '独立运行 · 等待 DSH 连接' : '独立运行 · 等待第一次整理');
      nodes.footerText.textContent = connected ? '主对话已连接 · 启动时自动检查' : '独立运行中 · 关掉 DSH 也会显示';
      nodes.statusDot.classList.remove('is-error');
    }
    nodes.statusDot.classList.toggle('is-connected', connected);
    const updated = state.plan && formatTime(state.plan.updatedAt);
    nodes.updatedText.textContent = updated ? `更新于 ${updated}` : '尚无记录';
    nodes.pinBtn.classList.toggle('is-on', state.pinned);
    nodes.pinBtn.setAttribute('aria-pressed', String(state.pinned));
    nodes.pinBtn.setAttribute('aria-label', state.pinned ? '取消置顶' : '置顶窗口');
    nodes.pinBtn.title = state.pinned ? '置顶：已开启（点击取消）' : '置顶：已关闭（点击开启）';
    nodes.appearanceBtn.innerHTML = ICONS[state.theme] || ICONS.system;
    nodes.appearanceBtn.title = `主题：${THEME_LABELS[state.theme] || THEME_LABELS.system}（点击切换）`;
    nodes.appearanceBtn.setAttribute('aria-label', `切换系统主题，当前${THEME_LABELS[state.theme] || THEME_LABELS.system}`);
  }

  function applyWindowState(payload) {
    if (!payload) return;
    const next = {
      edgeDock: payload.edgeDock !== false,
      syncOnStartup: payload.syncOnStartup !== false,
      ballMode: payload.ballMode === true,
      ballExpanded: payload.ballExpanded === true,
      dockMode: payload.dockMode || 'normal',
    };
    state.windowState = next;
    state.syncOnStartup = next.syncOnStartup;
    document.body.classList.toggle('is-ball-mode', next.ballMode);
    document.body.classList.toggle('is-dock-hidden', !next.ballMode && next.dockMode === 'docked');
    document.body.classList.toggle('is-dock-peeking', !next.ballMode && next.dockMode === 'peeking');
    nodes.ballRoot.classList.toggle('is-expanded', next.ballMode && next.ballExpanded);
    nodes.ballRoot.setAttribute('aria-hidden', next.ballMode ? 'false' : 'true');
    refreshBall();
  }

  function refreshBall() {
    if (!nodes.ballRoot) return;
    const now = new Date();
    const clock = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
    const active = state.timer?.active || null;
    let progress = ((now.getHours() % 12) * 60 + now.getMinutes()) / 720;
    if (active) {
      if (isCountdownMode(active.mode) && active.durationSec) progress = 1 - timerActiveMs(active, now.getTime()) / (active.durationSec * 1000);
      else progress = (timerActiveMs(active, now.getTime()) % 3600000) / 3600000;
    }
    nodes.ballRing.style.setProperty('--ball-progress', String(Math.max(0, Math.min(1, progress))));
    nodes.ballTime.textContent = active ? formatClock(timerDisplaySeconds(active, now.getTime())) : clock;
    nodes.ballMini.textContent = active ? (active.status === 'paused' ? '已暂停' : '专注中') : '日行';
    nodes.ballSub.textContent = active ? timerModeLabel(active.mode) : `${pad2(now.getMonth() + 1)}/${pad2(now.getDate())} ${WEEKDAYS[now.getDay()]}`;
    nodes.ballExpTitle.textContent = active ? '专注计时' : '日行';
    nodes.ballExpTime.textContent = active ? formatClock(timerDisplaySeconds(active, now.getTime())) : `${clock}:${pad2(now.getSeconds())}`;
    nodes.ballExpSub.textContent = `${now.getMonth() + 1}月${now.getDate()}日 ${WEEKDAYS[now.getDay()]}${active ? ` · ${timerModeLabel(active.mode)}${active.status === 'paused' ? '已暂停' : ''}` : ''}`;
    const next = active ? null : deriveNext(state.plan || {});
    nodes.ballExpTask.textContent = active
      ? timerLabelFor(active, state.plan?.goals || [])
      : (next ? `${next.label}${next.goalTitle ? ` · ${next.goalTitle}` : ''}` : '把下一步放上桌面');
    if (nodes.ballMainBtn) nodes.ballMainBtn.textContent = active ? '查看计时' : '开始计时';
    if (nodes.ballPanelBtn) nodes.ballPanelBtn.textContent = '打开面板';
  }

  function refreshClockTexts() {
    const active = state.timer?.active || null;
    for (const node of document.querySelectorAll('[data-timer-clock]')) node.textContent = formatClock(timerDisplaySeconds(active));
    refreshBall();
  }

  function refreshTimerBar() {
    const old = nodes.content.querySelector('[data-timer-bar]');
    const fresh = buildTimerBar();
    if (old) { if (fresh) old.replaceWith(fresh); else old.remove(); return; }
    if (fresh) { const toolbar = nodes.content.querySelector('.board-toolbar'); if (toolbar) toolbar.after(fresh); }
  }

  function shouldPreserveDetailDraft() {
    if (state.modal?.type !== 'detail' || state.modal.editingNoteId) return true;
    const active = document.activeElement;
    return Boolean(active && nodes.modalRoot.contains(active) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName));
  }

  function applyTimer(snapshot) {
    state.timer = snapshot || null;
    refreshTimerBar();
    if (state.modal?.type === 'timer') renderModal();
    else if (state.modal?.type === 'detail' && !shouldPreserveDetailDraft()) renderModal();
    refreshClockTexts();
  }

  function captureTimerDraft() {
    if (state.modal?.type !== 'timer' || state.timer?.active) return;
    const minutes = document.getElementById('timerMinutes');
    if (minutes) state.modal.timerMinutes = minutes.value;
    const seconds = document.getElementById('timerSeconds');
    if (seconds) state.modal.timerSeconds = seconds.value;
    const goal = document.getElementById('timerGoal');
    if (goal) state.modal.timerGoalId = goal.value;
    const step = document.getElementById('timerStep');
    if (step) state.modal.timerStepId = step.value;
    const daily = document.getElementById('timerDailyCheckin');
    if (daily) state.modal.dailyCheckin = daily.checked;
    const label = document.getElementById('timerLabel');
    if (label) state.modal.timerLabel = label.value;
  }

  async function runTimerCommand(command) {
    try {
      const result = await bridge.timer[command]();
      if (!result?.ok) throw new Error(result?.error || '计时操作失败，请重试。');
      applyTimer(result.snapshot);
      if (command === 'pause') showToast('计时已暂停');
      else if (command === 'resume') showToast('计时已继续');
      else if (command === 'finish') showToast('这一段时间已保存');
      else if (command === 'cancel') showToast('已取消本次计时');
    } catch (error) { showToast(error?.message || '计时操作失败，请重试。', true); }
  }

  function applyPlan(payload) {
    if (!payload) return;
    const wasConnected = state.connected;
    if (payload.onlyBridge) {
      state.bridge = payload.bridge || null;
      state.connected = Boolean(state.bridge && state.bridge.connected);
      if (state.connected && !wasConnected) {
        showToast('已连接上 DSH，规划已自动同步');
        renderContent();
      }
      renderChrome();
      refreshConnectionBar();
      return;
    }
    const wasConnectedToPlan = state.hadPlanConnection;
    if (payload.error) state.error = payload.error;
    else { state.error = null; state.plan = payload.data || null; state.missing = Boolean(payload.missing); state.bridge = payload.bridge || null; state.undoCount = Number.isFinite(payload.undoCount) ? payload.undoCount : 0; }
    state.connected = Boolean(state.bridge && state.bridge.connected);
    const justConnected = state.connected && !wasConnected;
    state.hadPlanConnection = true;
    if (justConnected) {
      showToast('已连接上 DSH，规划已自动同步');
    }
    state.loaded = true;
    renderChrome(); renderContent();
    if (state.modal?.type === 'detail' && !shouldPreserveDetailDraft()) renderModal();
  }

  async function runAction(action, args) {
    if (!bridge || state.busy) throw new Error('正在保存，请稍后再试。');
    state.busy = true;
    try {
      const result = await bridge.action(action, args);
      if (result?.snapshot) applyPlan(result.snapshot);
      if (!result?.ok) throw new Error(result?.error || '保存失败，请重试。');
      return result;
    } finally { state.busy = false; }
  }
  async function runUndo() {
    if (!state.undoCount) { showToast('还没有可以撤销的修改'); return; }
    if (state.busy) return;
    state.busy = true;
    try {
      const result = await bridge.undo();
      if (result?.snapshot) applyPlan(result.snapshot);
      if (!result?.ok) throw new Error(result?.error || '没有可以撤销的操作。');
      showToast('已撤销上一步修改');
    } finally { state.busy = false; }
  }
  function askCompletionIfNeeded(goalId, becameDone = true) {
    if (!becameDone) return;
    if (state.promptOnAllSteps === false) return;
    const goal = (state.plan?.goals || []).find(item => item.id === goalId);
    if (!goal || goal.status !== 'active' || !allStepsDone(goal)) return;
    if ((goal.completionPromptDismissedFor || '') === stepsSignature(goal)) return;
    if (showToast.timer) clearTimeout(showToast.timer);
    state.toast = null; renderToast();
    state.modal = { type: 'completion', goalId };
    renderModal();
  }

  function field(labelText, control, hint) {
    const wrap = el('label', 'field'); append(wrap, el('span', 'field-label', labelText), control); if (hint) append(wrap, el('span', 'field-hint', hint)); return wrap;
  }
  function closeButton() { const b = button('icon-btn modal-close', '×', '关闭'); b.dataset.action = 'modal-close'; b.setAttribute('aria-label', '关闭'); return b; }
  function modalHeader(title, subtitle) {
    const head = el('div', 'modal-head'); const copy = el('div'); append(copy, el('h2', 'modal-title', title)); if (subtitle) append(copy, el('p', 'modal-sub', subtitle)); append(head, copy, closeButton()); return head;
  }
  function selectControl(name, options, value) {
    const select = el('select', 'input'); select.name = name;
    for (const [val, label] of options) { const opt = el('option', '', label); opt.value = val; if (String(val) === String(value)) opt.selected = true; append(select, opt); }
    return select;
  }
  function timerLinkedGoal(goals, goalId) { return (goals || []).find(goal => goal.id === goalId) || null; }
  function timerLabelFor(active, goals) {
    if (!active) return '';
    if (active.label) return active.label;
    const goal = timerLinkedGoal(goals, active.goalId);
    if (!goal) return '单纯计时';
    const step = (goal.steps || []).find(item => item.id === active.stepId);
    return step ? `${goal.title} · ${step.title}` : goal.title;
  }
  function timerHistoryText(record, goals) {
    if (record.label) return record.label;
    const goal = timerLinkedGoal(goals, record.goalId);
    if (!goal) return '单纯计时';
    const step = (goal.steps || []).find(item => item.id === record.stepId);
    return step ? `${goal.title} · ${step.title}` : goal.title;
  }
  function timerTimeRange(record) {
    const start = new Date(record.startedAt); const end = new Date(record.endedAt);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return '';
    const startText = `${pad2(start.getHours())}:${pad2(start.getMinutes())}`;
    const endText = `${pad2(end.getHours())}:${pad2(end.getMinutes())}`;
    const sameDay = start.getFullYear() === end.getFullYear() && start.getMonth() === end.getMonth() && start.getDate() === end.getDate();
    const dayText = sameDay ? `${pad2(end.getMonth() + 1)}/${pad2(end.getDate())}` : `${pad2(start.getMonth() + 1)}/${pad2(start.getDate())} ${startText} – ${pad2(end.getMonth() + 1)}/${pad2(end.getDate())} ${endText}`;
    return sameDay ? `${dayText} ${startText}–${endText}` : dayText;
  }
  function buildTimerHistory(history, goals) {
    const block = el('section', 'timer-history-block');
    const head = el('div', 'detail-section-head');
    append(head, el('h3', 'detail-section-title', '计时记录'), el('span', 'section-count', history.length));
    if (history.length) {
      const clear = button('text-btn timer-history-clear', '清空全部');
      clear.dataset.action = 'timer-history-clear';
      append(head, clear);
    }
    append(block, head);
    if (!history.length) { append(block, el('p', 'detail-empty', '还没有计时记录。开始一次专注后，这里会留着它的日期和用时。')); return block; }
    const list = el('div', 'timer-history');
    for (const record of history) {
      const item = el('article', `timer-history-item${record.completed ? '' : ' is-interrupted'}`);
      const top = el('div', 'timer-history-top');
      append(top, el('span', 'timer-history-mode', timerModeLabel(record.mode)), el('span', 'timer-history-duration', formatDurationText(record.durationSec)));
      const meta = el('div', 'timer-history-meta');
      const statusText = isCountdownMode(record.mode) ? (record.completed ? '已完成' : '提前结束') : '已记录';
      append(meta, el('span', 'timer-history-name', timerHistoryText(record, goals)), el('span', 'timer-history-time', `${timerTimeRange(record)} · ${statusText}`));
      const content = el('div', 'timer-history-content'); append(content, top, meta);
      const remove = button('text-btn timer-history-delete', '删除', '单独删除这条计时记录');
      remove.dataset.action = 'timer-history-delete'; remove.dataset.id = record.id;
      append(item, content, remove);
      append(list, item);
    }
    append(block, list);
    return block;
  }
  function focusStatsFor(goal) {
    const records = (Array.isArray(state.timer?.history) ? state.timer.history : []).filter(record => record && record.goalId === goal.id);
    const totalSec = records.reduce((sum, record) => sum + Math.max(0, Number(record.durationSec) || 0), 0);
    const dayTotals = new Map();
    for (const record of records) {
      const key = localDateKey(new Date(record.endedAt || record.startedAt || Date.now()));
      dayTotals.set(key, (dayTotals.get(key) || 0) + Math.max(0, Number(record.durationSec) || 0));
    }
    return { records, totalSec, dayTotals, activeDays: [...dayTotals.values()].filter(value => value > 0).length };
  }
  function buildFocusStats(goal) {
    const stats = focusStatsFor(goal);
    if (!stats.records.length) return null;
    const wrap = el('section', 'detail-focus'); wrap.dataset.focusStats = '';
    const head = el('div', 'detail-section-head');
    append(head, el('h3', 'detail-section-title', '专注统计'), el('span', 'section-count', `${stats.records.length} 次`));
    append(wrap, head, el('p', 'field-hint', '只统计选择了这个目标的计时；每次计时结束都会自动留在这里。'));
    const summary = el('div', 'checkin-stats focus-stats');
    for (const [value, label] of [[String(stats.records.length), '专注次数'], [formatDurationText(stats.totalSec), '累计时长'], [String(stats.activeDays), '专注天数']]) {
      const cell = el('div', 'checkin-stat'); append(cell, el('strong', '', value), el('span', '', label)); append(summary, cell);
    }
    append(wrap, summary);
    const chartBlock = el('div', 'focus-chart-block');
    append(chartBlock, el('div', 'field-label', '近 7 天'));
    const chart = el('div', 'focus-chart'); chart.dataset.focusChart = '';
    const today = localDateKey();
    const days = [];
    for (let offset = -6; offset <= 0; offset += 1) {
      const key = dateKeyOffset(today, offset);
      days.push([key, stats.dayTotals.get(key) || 0]);
    }
    const max = Math.max(1, ...days.map(day => day[1]));
    for (const [key, seconds] of days) {
      const col = el('div', `focus-day${key === today ? ' is-today' : ''}${seconds > 0 ? ' has-focus' : ''}`);
      col.dataset.date = key; col.title = `${key} · ${seconds > 0 ? formatDurationText(seconds) : '未记录'}`;
      const tick = seconds >= 60 ? `${Math.round(seconds / 60)}分` : seconds > 0 ? `${seconds}秒` : '';
      const value = el('span', 'focus-value', tick);
      const track = el('div', 'focus-bar-track');
      const fill = el('div', 'focus-bar-fill');
      fill.style.height = seconds > 0 ? `${Math.max(12, Math.round((seconds / max) * 100))}%` : '0%';
      append(track, fill);
      append(col, value, track, el('span', 'focus-day-label', key === today ? '今天' : key.slice(5).replace('-', '/')));
      append(chart, col);
    }
    append(chartBlock, chart); append(wrap, chartBlock);
    const recent = el('div', 'focus-recent');
    for (const record of stats.records.slice(0, 3)) {
      const item = el('div', 'focus-record');
      const top = el('div', 'focus-record-head');
      append(top, el('span', 'focus-record-mode', timerModeLabel(record.mode)), el('span', 'focus-record-duration', formatDurationText(record.durationSec)));
      append(item, top, el('div', 'focus-record-title', timerHistoryText(record, state.plan?.goals || [])), el('div', 'focus-record-meta', timerTimeRange(record)));
      append(recent, item);
    }
    append(wrap, el('div', 'field-label', '最近专注'), recent);
    return wrap;
  }
  function buildCheckinDetail(goal) {
    const checkin = checkinFor(goal);
    const wrap = el('section', 'detail-checkin'); wrap.dataset.checkinDetail = '';
    const head = el('div', 'detail-section-head');
    append(head, el('h3', 'detail-section-title', '每日打卡'), el('span', 'section-count', checkin.enabled ? `累计 ${checkin.total} 天` : `历史 ${checkin.total} 天`));
    append(wrap, head);
    if (!checkin.enabled) append(wrap, el('p', 'field-hint', '每日打卡已关闭，历史记录仍保留。在计时中选择这个目标并勾选“同时记入每日打卡”，即可重新开启并记录今天。'));
    const canEdit = checkin.enabled && (goal.status === 'active' || goal.status === 'paused');
    const stats = el('div', 'checkin-stats');
    for (const [value, label] of [[checkin.currentStreak, '连续天数'], [checkin.longestStreak, '最长连续'], [checkin.total, '累计打卡']]) {
      const cell = el('div', 'checkin-stat'); append(cell, el('strong', '', String(value)), el('span', '', label)); append(stats, cell);
    }
    append(wrap, stats);
    const today = localDateKey();
    const dateSet = new Set(checkin.dates);
    append(wrap, el('div', 'field-label', '最近 8 周'));
    const calendar = el('div', 'checkin-calendar');
    for (let offset = -55; offset <= 0; offset += 1) {
      const key = dateKeyOffset(today, offset);
      const on = dateSet.has(key);
      const title = canEdit ? `${key} · ${on ? '已打卡；点击取消' : '未打卡；点击补记'}` : `${key} · ${on ? '已打卡' : '未打卡'}`;
      let day;
      if (canEdit) {
        day = button(`checkin-day${on ? ' is-on' : ''}${key === today ? ' is-today' : ''}`, on ? '✓' : '', title);
        day.dataset.action = 'checkin-day-toggle'; day.dataset.goal = goal.id; day.dataset.date = key; day.setAttribute('aria-label', title);
      } else {
        day = el('span', `checkin-day${on ? ' is-on' : ''}${key === today ? ' is-today' : ''}`, on ? '✓' : '');
        day.title = title; day.setAttribute('aria-label', title);
      }
      append(calendar, day);
    }
    append(wrap, calendar, el('p', 'field-hint', canEdit ? '点击最近 8 周的日期可以补记或取消；未来日期不能提前打卡。' : (!checkin.enabled ? '重新在计时中勾选每日打卡后，可以继续打卡和补记。' : '目标恢复为进行中后，可以继续打卡和补记。')));
    const actions = el('div', 'modal-actions');
    if (canEdit) {
      const toggle = button(`btn btn-small ${checkin.checkedToday ? 'btn-ghost' : 'btn-primary'}`, checkin.checkedToday ? '取消今日打卡' : '今日打卡');
      toggle.dataset.action = 'checkin-toggle'; toggle.dataset.goal = goal.id;
      const disable = button('btn btn-ghost btn-small', '关闭打卡'); disable.dataset.action = 'checkin-disable'; disable.dataset.goal = goal.id;
      append(actions, toggle, disable);
    }
    if (actions.childNodes.length) append(wrap, actions);
    return wrap;
  }
  function buildTimerModal(goals) {
    const active = state.timer?.active || null;
    const body = el('div', 'modal-body timer-modal-body');
    if (active) {
      const card = el('section', 'timer-active-card'); card.dataset.timerActive = '';
      const top = el('div', 'timer-active-top');
      append(top, el('span', 'timer-active-mode', `${timerModeLabel(active.mode)}${active.status === 'paused' ? ' · 已暂停' : ''}`), el('span', 'timer-active-link', timerLabelFor(active, goals)));
      const clock = el('strong', 'timer-big-clock', formatClock(timerDisplaySeconds(active))); clock.dataset.timerClock = '';
      append(card, top, clock);
      const actions = el('div', 'modal-actions');
      const toggle = button('btn btn-primary', active.status === 'paused' ? '继续' : '暂停'); toggle.dataset.action = active.status === 'paused' ? 'timer-resume' : 'timer-pause';
      const finish = button('btn btn-ghost', '结束并保存'); finish.dataset.action = 'timer-finish';
      const cancel = button('btn btn-ghost btn-danger-text', '取消本次'); cancel.dataset.action = 'timer-cancel';
      append(actions, toggle, finish, cancel); append(card, actions, el('p', 'field-hint', isCountdownMode(active.mode) ? '到点会自动保存记录；提前结束会标记为「提前结束」。' : '正计时会在你点「结束并保存」时记入历史。'));
      append(body, card);
    } else {
      const modal = state.modal || {};
      const mode = ['countdown', 'stopwatch', 'pomodoro'].includes(modal.timerMode) ? modal.timerMode : 'countdown';
      const minutesValue = modal.timerMinutes !== undefined ? modal.timerMinutes : 25;
      const secondsValue = modal.timerSeconds !== undefined ? modal.timerSeconds : 0;
      const goalId = modal.timerGoalId || '';
      const selectedGoal = timerLinkedGoal(goals, goalId);
      const form = el('form', 'modal-form timer-form'); form.id = 'timerForm';
      const modeField = el('div', 'field');
      const seg = el('div', 'segmented');
      for (const [value, label] of TIMER_MODES) {
        const b = button(`segment${mode === value ? ' is-active' : ''}`, label);
        b.dataset.action = 'timer-mode'; b.dataset.value = value; b.setAttribute('aria-pressed', String(mode === value));
        append(seg, b);
      }
      append(modeField, el('span', 'field-label', '模式'), seg); append(form, modeField);
      if (isCountdownMode(mode)) {
        const presets = el('div', 'timer-presets');
        for (const value of [5, 15, 25, 45, 60]) {
          const b = button('timer-preset', `${value} 分钟`); b.dataset.action = 'timer-preset'; b.dataset.minutes = String(value);
          if (Number(minutesValue) === value && Number(secondsValue) === 0) b.classList.add('is-active');
          append(presets, b);
        }
        append(form, presets);
        const durationField = el('div', 'field');
        const durationRow = el('div', 'timer-duration-row');
        const minInput = el('input', 'input'); minInput.type = 'number'; minInput.id = 'timerMinutes'; minInput.name = 'minutes'; minInput.min = '0'; minInput.max = '1440'; minInput.step = '1'; minInput.value = String(minutesValue);
        const secInput = el('input', 'input'); secInput.type = 'number'; secInput.id = 'timerSeconds'; secInput.name = 'seconds'; secInput.min = '0'; secInput.max = '59'; secInput.step = '1'; secInput.value = String(secondsValue);
        append(durationRow, minInput, el('span', 'field-hint', '分'), secInput, el('span', 'field-hint', '秒'));
        append(durationField, el('span', 'field-label', mode === 'pomodoro' ? '番茄钟时长' : '倒计时时长'), durationRow); append(form, durationField);
      } else append(form, el('p', 'field-hint', '正计时会一直走下去，直到你点结束；离开或关掉面板也不会丢时间。'));
      const goalSelect = selectControl('goalId', [['', '单纯计时（不关联目标）'], ...goals.filter(goal => goal.status === 'active' || goal.status === 'paused').map(goal => [goal.id, goal.title])], selectedGoal ? selectedGoal.id : '');
      goalSelect.id = 'timerGoal';
      append(form, field('计时对象', goalSelect, '选「单纯计时」只记录时长；选一个目标，可以顺便记录它的专注时间和每日打卡。'));
      const stepOptions = [['', selectedGoal ? '不指定步骤' : '先选择目标']];
      if (selectedGoal) for (const step of selectedGoal.steps.filter(item => !item.done)) stepOptions.push([step.id, step.title]);
      const stepSelect = selectControl('stepId', stepOptions, modal.timerStepId || '');
      stepSelect.id = 'timerStep'; if (!selectedGoal) stepSelect.disabled = true;
      append(form, field('关联步骤（可选）', stepSelect));
      if (isCountdownMode(mode) && selectedGoal && selectedGoal.horizon === 'long' && ['active', 'paused'].includes(selectedGoal.status)) {
        const dailyChecked = modal.dailyCheckin !== undefined ? Boolean(modal.dailyCheckin) : Boolean(selectedGoal.checkin?.enabled);
        const dailyWrap = el('div', 'timer-checkin-field');
        const dailyLabel = el('label', 'check-field timer-checkin-option');
        const dailyInput = el('input'); dailyInput.type = 'checkbox'; dailyInput.id = 'timerDailyCheckin'; dailyInput.name = 'dailyCheckin'; dailyInput.checked = dailyChecked;
        append(dailyLabel, dailyInput, el('span', '', '本次计时结束后，同时记入这个目标的每日打卡'));
        append(dailyWrap, dailyLabel, el('p', 'field-hint', '第一次勾选会自动为这个长期目标开启每日打卡；到点或提前结束，都会记下结束当天的打卡。'));
        append(form, dailyWrap);
      }
      const labelInput = el('input', 'input'); labelInput.id = 'timerLabel'; labelInput.name = 'label'; labelInput.maxLength = 120; labelInput.placeholder = '例如：整理桌面、背单词（可留空）'; labelInput.value = modal.timerLabel || '';
      append(form, field('这一段时间在做什么', labelInput));
      const foot = el('div', 'modal-actions');
      const cancel = button('btn btn-ghost', '取消'); cancel.dataset.action = 'modal-close';
      const start = el('button', 'btn btn-primary', '开始计时'); start.type = 'submit';
      append(foot, cancel, start); append(form, foot); append(body, form);
    }
    append(body, buildTimerHistory(Array.isArray(state.timer?.history) ? state.timer.history : [], goals));
    return body;
  }

  const QUOTE_GROUPS = [['recommended', '推荐组'], ['favorite', '收藏'], ['mine', '我自己']];

  function quoteCounts() {
    const groups = quoteGroups();
    return {
      total: quoteList().length,
      recommended: groups.recommended.length,
      favorite: groups.favorite.length,
      mine: groups.mine.length,
    };
  }

  function buildQuoteRow(item) {
    const row = el('div', 'quote-item');
    row.dataset.quoteId = item.id;
    const text = button('quote-text', item.text);
    const action = button('quote-fav', '');
    const glyphName = item.source === 'custom' ? 'trash' : 'heart';
    const glyph = icon(glyphName); glyph.classList.add(glyphName === 'trash' ? 'quote-delete' : 'quote-heart');
    action.dataset.glyph = glyphName;
    append(action, glyph);
    append(row, text, action);
    return row;
  }

  function updateQuoteRow(row, item) {
    const favorite = item.favorite === true;
    row.dataset.quoteSource = item.source;
    row.classList.toggle('is-current', item.id === state.quotes.currentId);
    row.classList.toggle('is-favorite', favorite);
    const text = row.querySelector('.quote-text');
    if (text) {
      text.textContent = item.text;
      text.dataset.action = 'quote-pick';
      text.dataset.id = item.id;
      text.title = '点击设为当前鼓励语';
      if (item.lang === 'en') text.lang = 'en'; else text.removeAttribute('lang');
    }
    const action = row.querySelector('.quote-fav');
    const custom = item.source === 'custom';
    if (action) {
      action.dataset.id = item.id;
      action.classList.toggle('is-delete', custom);
      if (custom) {
        setQuoteActionGlyph(action, 'trash');
        action.dataset.action = 'quote-delete';
        action.classList.remove('is-favorite');
        action.removeAttribute('aria-pressed');
        action.title = '删除我自己的这句鼓励语';
        action.setAttribute('aria-label', '删除我添加的这句鼓励语');
      } else {
        setQuoteActionGlyph(action, 'heart');
        action.dataset.action = 'quote-favorite';
        action.classList.toggle('is-favorite', favorite);
        action.title = favorite ? '取消收藏' : '收藏这句';
        action.setAttribute('aria-label', favorite ? '取消收藏这句鼓励语' : '收藏这句鼓励语');
        action.setAttribute('aria-pressed', String(favorite));
      }
    }
  }

  function quoteRefreshStatusText() {
    const info = state.quotes?.refresh || {};
    if (info.status === 'pending') return info.message || '正在请 DSH 生成 40 句新的鼓励语…';
    if (info.message) return info.message;
    return state.connected
      ? '已连接 DSH：点「换一批」会让主对话生成 40 句全新的中英混合短句。'
      : '未连接 DSH：保留上次的鼓励语；连接后再点「换一批」更新。';
  }

  function syncQuotesModalInPlace(body = nodes.modalRoot.querySelector('.quotes-modal')) {
    if (!body) return;
    const groups = quoteGroups();
    const rowsById = new Map([...body.querySelectorAll('.quote-item')].map(row => [row.dataset.quoteId, row]));
    const keep = new Set();
    for (const [key, label] of QUOTE_GROUPS) {
      const section = body.querySelector(`[data-quote-group="${key}"]`);
      if (!section) continue;
      const listEl = section.querySelector(`[data-quote-list="${key}"]`);
      const items = groups[key];
      for (const item of items) {
        const row = rowsById.get(item.id) || buildQuoteRow(item);
        updateQuoteRow(row, item);
        listEl.append(row);
        keep.add(item.id);
      }
      section.hidden = items.length === 0;
      const heading = section.querySelector('.quotes-group-title');
      if (heading) heading.textContent = `${label} · ${items.length}`;
    }
    for (const [id, row] of rowsById) if (!keep.has(id)) row.remove();

    const current = currentQuote();
    const currentText = body.querySelector('.quotes-current-text');
    if (currentText) currentText.textContent = current ? current.text : '';
    const currentFav = body.querySelector('.quote-current-fav');
    if (currentFav) {
      const custom = Boolean(current && current.source === 'custom');
      const favorite = Boolean(current && current.favorite === true);
      currentFav.dataset.id = current ? current.id : '';
      const label = currentFav.querySelector('.quote-current-label');
      currentFav.classList.toggle('is-delete', custom);
      if (custom) {
        setQuoteActionGlyph(currentFav, 'trash');
        currentFav.dataset.action = 'quote-delete';
        currentFav.classList.remove('is-favorite');
        currentFav.removeAttribute('aria-pressed');
        currentFav.title = '删除我自己的这句鼓励语';
        currentFav.setAttribute('aria-label', '删除我添加的这句鼓励语');
        if (label) label.textContent = '删除';
      } else {
        setQuoteActionGlyph(currentFav, 'heart');
        currentFav.dataset.action = 'quote-favorite';
        currentFav.classList.toggle('is-favorite', favorite);
        currentFav.setAttribute('aria-pressed', String(favorite));
        currentFav.title = favorite ? '取消收藏' : '收藏这句';
        currentFav.setAttribute('aria-label', favorite ? '取消收藏这句鼓励语' : '收藏这句鼓励语');
        if (label) label.textContent = favorite ? '已收藏' : '收藏这句';
      }
    }
    const counts = quoteCounts();
    const countLine = body.querySelector('.quotes-count-line');
    if (countLine) countLine.textContent = `共 ${counts.total} 句 · 推荐组 ${counts.recommended} · 收藏 ${counts.favorite} · 我自己 ${counts.mine}`;
    const auto = body.querySelector('#quotesAutoUpdate');
    if (auto) auto.checked = state.quotes.autoUpdate !== false;
    const info = state.quotes?.refresh || {};
    const pending = info.status === 'pending';
    const refreshButton = body.querySelector('[data-action="quotes-refresh"]');
    if (refreshButton) {
      refreshButton.disabled = pending || state.quoteBusy;
      refreshButton.textContent = pending ? '正在更新…' : '换一批';
    }
    const statusLine = body.querySelector('.quotes-refresh-status');
    if (statusLine) {
      statusLine.textContent = quoteRefreshStatusText();
      statusLine.classList.toggle('is-error', info.status === 'error' || info.status === 'timeout');
    }
  }

  function buildQuotesModal() {
    const body = el('div', 'modal-body quotes-modal');
    const list = quoteList();
    if (!list.length) {
      append(body, buildWarning('还没有加载到鼓励语，请稍等片刻再打开。'));
      return body;
    }
    const currentCard = el('div', 'quotes-current');
    append(currentCard, el('div', 'field-label', '当前显示的句子'));
    const currentLine = el('div', 'quotes-current-line');
    append(currentLine, el('span', 'quotes-current-text', ''));
    const fav = button('quote-current-fav', '');
    fav.dataset.action = 'quote-favorite'; fav.dataset.id = '';
    const bigHeart = icon('heart'); bigHeart.classList.add('quote-heart');
    fav.dataset.glyph = 'heart';
    append(fav, bigHeart, el('span', 'quote-current-label', '收藏这句'));
    append(currentLine, fav);
    append(currentCard, currentLine);
    append(currentCard, el('p', 'quotes-count-line field-hint', ''));
    append(body, currentCard);

    const refreshRow = el('div', 'quotes-refresh-row');
    const refreshButton = el('button', 'btn btn-primary quotes-refresh-btn', '换一批');
    refreshButton.type = 'button'; refreshButton.dataset.action = 'quotes-refresh';
    append(refreshRow, refreshButton, el('p', 'quotes-refresh-status', ''));
    append(body, refreshRow);

    const autoWrap = el('div', 'quotes-auto-wrap');
    const autoLabel = el('label', 'check-field');
    const autoInput = el('input'); autoInput.type = 'checkbox'; autoInput.id = 'quotesAutoUpdate'; autoInput.name = 'autoUpdate'; autoInput.checked = state.quotes.autoUpdate !== false;
    append(autoLabel, autoInput, el('span', '', '连接 DSH 时自动换一批新的鼓励语'));
    append(autoWrap, autoLabel, el('p', 'field-hint', '仅在日行比 DSH 晚启动时生效；若日行先启动、DSH 后启动，只会检测连接状态，不会自动更换。关闭后，首次连接也不会自动更换；连接 DSH 后可手动点「换一批」更新。'));
    append(body, autoWrap);

    const customSection = el('div', 'quotes-custom');
    append(customSection, el('div', 'field-label', '添加自己的一句'));
    const customForm = el('form', 'quotes-custom-row'); customForm.id = 'quoteCustomForm';
    const customInput = el('input', 'input'); customInput.id = 'quoteCustomInput'; customInput.name = 'text'; customInput.type = 'text'; customInput.maxLength = 200; customInput.placeholder = '写一句给自己的话…'; customInput.autocomplete = 'off';
    const addButton = el('button', 'btn btn-ghost', '添加'); addButton.type = 'submit';
    append(customForm, customInput, addButton);
    append(customSection, customForm, el('p', 'field-hint', '新句子归入「我自己」，不占推荐组或收藏组的名额，可随时删除。'));
    append(body, customSection);

    for (const [key, title] of QUOTE_GROUPS) {
      const section = el('section', 'quotes-group');
      section.dataset.quoteGroup = key;
      const heading = el('div', 'quotes-group-title', title);
      const group = el('div', 'quotes-list');
      group.dataset.quoteList = key;
      append(section, heading, group);
      append(body, section);
    }
    syncQuotesModalInPlace(body);
    return body;
  }

  function renderModal() {
    nodes.modalRoot.replaceChildren();
    const modal = state.modal;
    if (!modal) { nodes.modalRoot.classList.remove('is-open'); return; }
    nodes.modalRoot.classList.add('is-open');
    const backdrop = el('div', 'modal-backdrop');
    const sheet = el('div', 'modal-sheet'); sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-modal', 'true');
    backdrop.append(sheet); nodes.modalRoot.append(backdrop);
    const plan = state.plan;
    const goals = plan && Array.isArray(plan.goals) ? plan.goals : [];
    if (modal.type === 'quotes') {
      append(sheet, modalHeader('鼓励语', '点亮爱心只是收藏，不会刷新整个面板；连接 DSH 后可点「换一批」更新。'));
      append(sheet, buildQuotesModal());
      return;
    }
    if (modal.type === 'appearance') {
      append(sheet, modalHeader('外观', '主题和系统强调色只保存在这台电脑，立即生效。'));
      const body = el('div', 'modal-body');
      const themeRow = el('div', 'appearance-row'); append(themeRow, el('div', 'field-label', '主题'));
      const seg = el('div', 'segmented');
      for (const value of ['system', 'light', 'dark']) { const b = button(`segment${state.theme === value ? ' is-active' : ''}`, THEME_LABELS[value]); b.dataset.action = 'appearance-theme'; b.dataset.value = value; b.setAttribute('aria-pressed', String(state.theme === value)); append(seg, b); }
      append(themeRow, seg, el('p', 'field-hint', '跟随系统会随 Windows 的浅色 / 深色设置自动切换。')); append(body, themeRow);
      const accentRow = el('div', 'appearance-row'); append(accentRow, el('div', 'field-label', '系统强调色'));
      const swatches = el('div', 'swatches');
      for (const preset of PRESET_ACCENTS) { const b = button(`swatch${state.accent === preset.value ? ' is-active' : ''}`, ''); b.style.setProperty('--swatch', preset.value || '#2e6e53'); b.dataset.action = 'appearance-accent'; b.dataset.value = preset.value; b.title = preset.name; b.setAttribute('aria-label', preset.name); append(swatches, b); }
      append(accentRow, swatches);
      const custom = el('label', 'custom-color'); append(custom, el('span', 'field-label', '自定义颜色'));
      const color = el('input'); color.type = 'color'; color.id = 'customAccent'; color.value = state.accent || '#2e6e53'; color.setAttribute('aria-label', '自定义系统强调色'); append(custom, color);
      const reset = button('text-btn', '恢复默认'); reset.dataset.action = 'appearance-accent'; reset.dataset.value = '';
      append(accentRow, custom, reset, el('p', 'field-hint', '会改变左上角图标、按钮、进度条、重点卡片与选中状态的颜色。')); append(body, accentRow);
      append(sheet, body);
      const preview = el('div', 'appearance-preview'); append(preview, el('div', 'preview-hero', '现在该做'), el('div', 'preview-bar'), el('p', 'field-hint', '小提示：取消置顶后，挂件会像普通窗口一样被其他窗口盖住。')); append(sheet, preview);
      return;
    }
    if (modal.type === 'settings') {
      append(sheet, modalHeader('设置', '日行的基本设置只保存在这台电脑，立即生效。'));
      const body = el('div', 'modal-body');

      const retentionValue = state.plan?.settings?.completedRetentionDays;
      const knownRetention = RETENTION_OPTIONS.some(([value]) => Number(value) === retentionValue);
      const customRetention = Boolean(modal.customRetention) || !knownRetention;
      const retentionSection = el('section', 'settings-section');
      append(retentionSection, el('h3', 'settings-section-title', '已完成保留'));
      const retention = selectControl('retentionDays', [...RETENTION_OPTIONS, ['custom', '自定义天数…']], customRetention ? 'custom' : String(retentionValue ?? DEFAULT_RETENTION_DAYS));
      retention.id = 'retentionDays';
      append(retentionSection, retention);
      if (customRetention) {
        const customForm = el('form', 'settings-inline'); customForm.id = 'retentionCustomForm';
        const customInput = el('input', 'input'); customInput.type = 'number'; customInput.id = 'customRetentionDays'; customInput.name = 'days';
        customInput.min = '7'; customInput.max = '3650'; customInput.step = '1'; customInput.inputMode = 'numeric'; customInput.placeholder = '7–3650';
        customInput.value = String(modal.customRetentionValue || (!knownRetention && Number.isFinite(retentionValue) ? retentionValue : ''));
        customInput.setAttribute('aria-label', '自定义保留天数');
        const applyCustom = el('button', 'btn btn-primary btn-small', '应用'); applyCustom.type = 'submit';
        append(customForm, customInput, el('span', 'field-hint', '天'), applyCustom);
        append(retentionSection, customForm);
      }
      append(retentionSection, el('p', 'field-hint', '超过保留期的普通已完成条目会自动清理；收藏为成就的条目永远保留。可选 7–3650 天，0 表示永不自动清理。'));
      append(body, retentionSection);

      const undoSection = el('section', 'settings-section');
      append(undoSection, el('h3', 'settings-section-title', '撤销步数'));
      const undoForm = el('form', 'settings-inline'); undoForm.id = 'undoLimitForm';
      const undoInput = el('input', 'input'); undoInput.type = 'number'; undoInput.id = 'undoLimit'; undoInput.name = 'undoLimit';
      undoInput.min = '1'; undoInput.max = '20'; undoInput.step = '1'; undoInput.inputMode = 'numeric';
      undoInput.value = String(state.plan?.settings?.undoLimit ?? 5); undoInput.setAttribute('aria-label', '可撤销的修改步数');
      const undoApply = el('button', 'btn btn-primary btn-small', '应用'); undoApply.type = 'submit';
      append(undoForm, undoInput, el('span', 'field-hint', '步'), undoApply);
      append(undoSection, undoForm, el('p', 'field-hint', '可选 1–20 步，默认 5 步。超过新上限的旧撤销记录会被裁剪。'));
      append(body, undoSection);

      const horizonSection = el('section', 'settings-section');
      append(horizonSection, el('h3', 'settings-section-title', '新目标默认分类'));
      const horizonSeg = el('div', 'segmented');
      for (const [value, label] of [['short', '短期'], ['long', '长期']]) {
        const b = button(`segment${state.defaultHorizon === value ? ' is-active' : ''}`, label);
        b.dataset.action = 'settings-default-horizon'; b.dataset.value = value;
        b.setAttribute('aria-pressed', String(state.defaultHorizon === value));
        append(horizonSeg, b);
      }
      append(horizonSection, horizonSeg, el('p', 'field-hint', '新建目标时会默认选中这个分类，创建时仍可随时修改。'));
      append(body, horizonSection);

      const promptSection = el('section', 'settings-section');
      append(promptSection, el('h3', 'settings-section-title', '完成确认'));
      const promptLabel = el('label', 'settings-check');
      const promptInput = el('input'); promptInput.type = 'checkbox'; promptInput.id = 'promptOnAllSteps'; promptInput.checked = state.promptOnAllSteps !== false;
      append(promptLabel, promptInput, el('span', '', '全部步骤勾选完成后，询问我是否完成目标'));
      append(promptSection, promptLabel, el('p', 'field-hint', '选择「还没」后，只要步骤没有增减就不会重复询问；手动「标记完成」始终可用。'));
      append(body, promptSection);

      const dataSection = el('section', 'settings-section');
      append(dataSection, el('h3', 'settings-section-title', '数据与关于'));
      const about = el('div', 'settings-about');
      const openFolder = button('btn btn-ghost btn-small', '打开数据文件夹'); openFolder.dataset.action = 'open-data-folder'; openFolder.title = '在资源管理器中查看本地规划数据与备份';
      const clearCache = button('btn btn-ghost btn-small', '清除缓存…'); clearCache.dataset.action = 'open-cache'; clearCache.title = '分别选择要清除的计时记录、撤销步骤、操作动态或运行日志';
      append(about, openFolder, clearCache, el('span', 'settings-version', `日行 v${state.version || '—'} · 本地保存`));
      append(dataSection, about, el('p', 'field-hint', '规划、设置和备份保存在本机；清除缓存不会动目标、步骤、备注和打卡记录。'));
      append(body, dataSection);

      const windowSection = el('section', 'settings-section');
      append(windowSection, el('h3', 'settings-section-title', '窗口与收纳'));
      const edgeLabel = el('label', 'settings-check');
      const edgeInput = el('input'); edgeInput.type = 'checkbox'; edgeInput.id = 'edgeDock'; edgeInput.checked = state.windowState.edgeDock !== false;
      append(edgeLabel, edgeInput, el('span', '', '把窗口拖到屏幕顶部时自动收起隐藏'));
      append(windowSection, edgeLabel, el('p', 'field-hint', '收起后整个窗口藏到屏幕外，桌面不会留下边缘提示；鼠标移到屏幕顶部原位置就会滑出，移开片刻自动隐藏。'));
      const syncLabel = el('label', 'settings-check');
      const syncInput = el('input'); syncInput.type = 'checkbox'; syncInput.id = 'syncOnStartup'; syncInput.checked = state.syncOnStartup !== false;
      append(syncLabel, syncInput, el('span', '', 'DSH 启动时自动检查规划并通知主对话'));
      append(windowSection, syncLabel, el('p', 'field-hint', '关闭后，DSH 启动时仍会在本地检查并清理过期已完成条目，但不会向主对话发送同步消息；手动打开检查不受影响。'));
      append(body, windowSection);

      append(sheet, body);
      return;
    }
    if (modal.type === 'cache') {
      append(sheet, modalHeader('清除缓存', '只清除勾选的内容；目标、步骤、备注、打卡记录和设置都不会被删除。'));
      const body = el('div', 'modal-body');
      const form = el('form', 'modal-form'); form.id = 'cacheForm';
      const choices = modal.cacheChoices || {};
      const options = [
        ['timerHistory', '计时记录', '所有已经结束的倒计时、正计时和番茄钟记录。', `${Array.isArray(state.timer?.history) ? state.timer.history.length : 0} 条`],
        ['undoStack', '撤销步骤', '还能回退的修改历史；清除后当前内容保持不变，只是不能再撤销。', `${state.undoCount || 0} 步`],
        ['history', '操作动态', '目标操作留下的动态记录，不影响目标本身。', `${Array.isArray(state.plan?.history) ? state.plan.history.length : 0} 条`],
        ['logs', '运行日志', '挂件排错用的 widget.log；不影响任何规划数据。', 'widget.log'],
      ];
      const list = el('div', 'cache-options');
      let selected = 0;
      for (const [key, title, hint, count] of options) {
        const row = el('label', 'cache-option');
        const input = el('input'); input.type = 'checkbox'; input.name = key; input.dataset.cacheChoice = key; input.checked = choices[key] === true;
        if (input.checked) selected += 1;
        const copy = el('span', 'cache-option-text');
        append(copy, el('span', 'cache-option-title', title), el('span', 'cache-option-hint', hint));
        append(row, input, copy, el('span', 'cache-option-count', count));
        append(list, row);
      }
      append(form, list, el('p', 'field-hint', '清除后不可撤销；每一项都可以单独勾选。'));
      const foot = el('div', 'modal-actions');
      const cancel = button('btn btn-ghost', '取消'); cancel.dataset.action = 'modal-close';
      const confirm = el('button', 'btn btn-primary', '清除所选'); confirm.type = 'submit'; confirm.id = 'cacheClearBtn'; confirm.disabled = selected === 0;
      append(foot, cancel, confirm); append(form, foot); append(body, form); append(sheet, body);
      return;
    }
    if (modal.type === 'timer') {
      append(sheet, modalHeader('计时', '专注一段时间，结束后会自动留一条记录。'));
      append(sheet, buildTimerModal(goals));
      return;
    }
    if (modal.type === 'completion') {
      const goal = goals.find(item => item.id === modal.goalId);
      if (!goal || goal.status !== 'active' || !allStepsDone(goal)) { state.modal = null; renderModal(); return; }
      sheet.classList.add('completion-sheet');
      append(sheet, closeButton());
      const head = el('div', 'completion-head');
      append(head, el('h2', 'completion-title', '这些步骤都完成了'), el('p', 'completion-note', `「${goal.title}」的全部 ${goal.steps.length} 个步骤都已勾选。`));
      const body = el('div', 'completion-body');
      append(body, el('p', 'completion-title', '要把这个目标移入「已完成」吗？'), el('p', 'completion-note', '选「还没」后，不改步骤就不再询问；也可以随时手动标记完成。'));
      const foot = el('div', 'modal-actions completion-actions');
      const later = button('btn btn-ghost', '还没'); later.dataset.action = 'completion-not-yet'; later.dataset.goal = goal.id;
      const confirmDone = button('btn btn-primary', '已完成'); confirmDone.dataset.action = 'completion-confirm'; confirmDone.dataset.goal = goal.id;
      append(foot, later, confirmDone); append(sheet, head, body, foot);
      return;
    }
    if (modal.type === 'detail') {
      const goal = goals.find(g => g.id === modal.goalId);
      if (!goal) { state.modal = null; renderModal(); return; }
      const doneSteps = goal.steps.filter(step => step.done).length;
      append(sheet, modalHeader(goal.title, `${horizonLabel(goal.horizon)} · ${isAchievement(goal) ? '成就' : statusLabel(goal.status)} · 已完成 ${doneSteps}/${goal.steps.length} 步`));
      const body = el('div', 'modal-body detail-body');
      if (goal.why) append(body, el('p', 'detail-why', goal.why));
      const dateEditor = el('form', 'date-editor'); dateEditor.id = 'targetDateForm'; dateEditor.dataset.goal = goal.id; dateEditor.dataset.version = String(goal.version);
      const dateHead = el('div', 'settings-row-between');
      const dateLabel = el('label', 'field-label', '目标日期'); dateLabel.htmlFor = 'detailTargetDate';
      append(dateHead, dateLabel, el('span', 'field-hint', goal.targetDate ? '改完点保存' : '还没有设置日期'));
      const dateRow = el('div', 'date-editor-row');
      const dateInput = el('input', 'input'); dateInput.type = 'date'; dateInput.id = 'detailTargetDate'; dateInput.name = 'targetDate'; dateInput.value = goal.targetDate || '';
      const saveDate = el('button', 'btn btn-primary btn-small', '保存日期'); saveDate.type = 'submit';
      const clearDate = button('btn btn-ghost btn-small', '清除日期'); clearDate.dataset.action = 'detail-date-clear'; clearDate.dataset.goal = goal.id; clearDate.disabled = !goal.targetDate;
      append(dateRow, dateInput, saveDate, clearDate);
      append(dateEditor, dateHead, dateRow);
      append(body, dateEditor);
      if (goal.completedAt) append(body, el('p', 'detail-meta', `完成时间：${formatTime(goal.completedAt)}`));
      const focusBlock = buildFocusStats(goal);
      if (focusBlock) append(body, focusBlock);
      const checkin = checkinFor(goal);
      if (goal.horizon === 'long' && (checkin.enabled || checkin.dates.length)) append(body, buildCheckinDetail(goal));
      if (goal.steps.length) {
        const steps = el('ol', 'detail-steps');
        for (const step of goal.steps) {
          const item = el('li', `detail-step${step.done ? ' is-done' : ''}`);
          if (step.note) append(item, el('span', 'detail-step-title', step.title), el('span', 'detail-step-note', step.note));
          else append(item, el('span', 'detail-step-title', step.title));
          append(steps, item);
        }
        append(body, el('div', 'field-label', '步骤'), steps);
      }
      const notes = Array.isArray(goal.notes) ? goal.notes : [];
      const notesBlock = el('section', 'detail-notes');
      const notesHead = el('div', 'detail-section-head');
      append(notesHead, el('h3', 'detail-section-title', '建议与备注'), el('span', 'section-count', notes.length));
      append(notesBlock, notesHead);
      if (!notes.length) append(notesBlock, el('p', 'detail-empty', '还没有建议或备注。你可以自己补充，或让 DSH 主对话把建议记到这里。'));
      for (const note of notes) {
        const item = el('article', `note-item note-${note.kind}`);
        const noteHead = el('div', 'note-head');
        append(noteHead, el('span', `note-badge note-badge-${note.kind}`, NOTE_LABELS[note.kind] || '备注'), el('span', 'note-time', formatTime(note.updatedAt || note.createdAt)));
        if (modal.editingNoteId === note.id) {
          append(item, noteHead);
        const form = el('form', 'modal-form note-form'); form.id = 'noteEditForm'; form.dataset.goal = goal.id; form.dataset.note = note.id; form.dataset.version = String(goal.version);
          append(form, field('类型', selectControl('kind', NOTE_KIND_OPTIONS, note.kind)));
          const textArea = el('textarea', 'input textarea'); textArea.name = 'text'; textArea.required = true; textArea.maxLength = 2000; textArea.rows = 4; textArea.value = note.text;
          append(form, field('内容', textArea));
          const foot = el('div', 'modal-actions');
          const cancel = button('btn btn-ghost', '取消'); cancel.dataset.action = 'note-cancel';
          const save = el('button', 'btn btn-primary', '保存'); save.type = 'submit';
          append(foot, cancel, save); append(form, foot); append(item, form); append(notesBlock, item);
          setTimeout(() => textArea.focus(), 0);
        } else {
          const tools = el('span', 'note-tools');
          const edit = button('text-btn note-edit-btn', '编辑', '修改这条建议或备注'); edit.dataset.action = 'note-edit'; edit.dataset.goal = goal.id; edit.dataset.note = note.id;
          const remove = button('text-btn note-remove-btn', '删除', '删除这条建议或备注'); remove.dataset.action = 'note-remove'; remove.dataset.goal = goal.id; remove.dataset.note = note.id;
          append(tools, edit, remove); append(noteHead, tools);
          append(item, noteHead, el('p', 'note-text', note.text)); append(notesBlock, item);
        }
      }
      append(body, notesBlock);
    const addForm = el('form', 'modal-form note-add-form'); addForm.id = 'noteAddForm'; addForm.dataset.goal = goal.id; addForm.dataset.version = String(goal.version);
      append(addForm, el('h3', 'detail-section-title', '添加建议或备注'));
      append(addForm, field('类型', selectControl('kind', NOTE_KIND_OPTIONS, 'advice')));
      const newText = el('textarea', 'input textarea'); newText.name = 'text'; newText.required = true; newText.maxLength = 2000; newText.rows = 3; newText.placeholder = '写下一条建议、备注或已经确认的决定…';
      append(addForm, field('内容', newText));
      const addFoot = el('div', 'modal-actions');
      const add = el('button', 'btn btn-primary', '添加到目标卡'); add.type = 'submit';
      append(addFoot, add); append(addForm, addFoot); append(body, addForm);
      const foot = el('div', 'modal-actions modal-actions-wrap');
      const editGoal = button('btn btn-ghost', '编辑目标'); editGoal.dataset.action = 'detail-edit-goal'; editGoal.dataset.goal = goal.id;
      const toggleFavorite = goal.status === 'done'
        ? button(`btn ${goal.favorite ? 'btn-ghost' : 'btn-primary'}`, goal.favorite ? '取消收藏' : '收藏为成就')
        : null;
      if (toggleFavorite) { toggleFavorite.dataset.action = 'detail-favorite'; toggleFavorite.dataset.goal = goal.id; }
      const finish = button('btn btn-primary', '完成'); finish.dataset.action = 'modal-close';
      const deleteGoal = button('btn btn-danger btn-small', '删除目标'); deleteGoal.dataset.action = 'detail-delete-goal'; deleteGoal.dataset.goal = goal.id;
      append(foot, editGoal, ...(toggleFavorite ? [toggleFavorite] : []), deleteGoal, finish); append(body, foot);
      append(sheet, body);
      return;
    }
    if (modal.type === 'goal') {
      const goal = modal.goalId ? goals.find(g => g.id === modal.goalId) : null;
      if (modal.goalId && !goal) { state.modal = null; renderModal(); return; }
      append(sheet, modalHeader(goal ? '编辑目标' : '新建目标', goal ? '修改目标本身；步骤在卡片里单独编辑。' : '写下一件最近想做的事，之后可以随时拆步骤。'));
      const form = el('form', 'modal-form'); form.id = 'goalForm';
      if (goal) form.dataset.version = String(goal.version);
      const title = el('input', 'input'); title.name = 'title'; title.required = true; title.maxLength = 120; title.value = goal ? goal.title : ''; title.placeholder = '例如：把个人网站重新整理一遍';
      append(form, field('标题', title));
      const horizon = selectControl('horizon', [['short', '短期'], ['long', '长期']], goal ? goal.horizon : (state.defaultHorizon === 'long' ? 'long' : 'short'));
      if (goal) {
        const row = el('div', 'field-row');
        const status = selectControl('status', [['active', '进行中'], ['paused', '已暂停'], ['done', '已完成'], ['dropped', '已放弃']], goal.status);
        append(row, field('分类', horizon), field('状态', status)); append(form, row);
      } else {
        append(form, field('分类', horizon));
      }
      const date = el('input', 'input'); date.type = 'date'; date.name = 'targetDate'; date.value = goal && goal.targetDate ? goal.targetDate : ''; append(form, field('目标日期（可留空）', date));
      const why = el('textarea', 'input textarea'); why.name = 'why'; why.maxLength = 600; why.rows = 3; why.value = goal ? (goal.why || '') : ''; why.placeholder = '为什么想做这件事？可选'; append(form, field('原因 / 背景', why));
      const foot = el('div', 'modal-actions'); const cancel = button('btn btn-ghost', '取消'); cancel.dataset.action = 'modal-close'; const save = el('button', 'btn btn-primary', goal ? '保存修改' : '创建目标'); save.type = 'submit'; append(foot, cancel, save); append(form, foot); append(sheet, form);
      setTimeout(() => { title.focus(); title.select(); }, 0);
      return;
    }
    if (modal.type === 'step') {
      const goal = goals.find(g => g.id === modal.goalId); const step = goal?.steps.find(s => s.id === modal.stepId);
      if (!goal || !step) { state.modal = null; renderModal(); return; }
      append(sheet, modalHeader('编辑步骤', `属于「${goal.title}」`));
      const form = el('form', 'modal-form'); form.id = 'stepForm'; form.dataset.version = String(goal.version);
      const title = el('input', 'input'); title.name = 'title'; title.required = true; title.maxLength = 200; title.value = step.title; append(form, field('步骤内容', title));
      const note = el('textarea', 'input textarea'); note.name = 'note'; note.maxLength = 500; note.rows = 3; note.value = step.note || ''; note.placeholder = '补充备注，可选'; append(form, field('备注', note));
      const doneLabel = el('label', 'check-field'); const done = el('input'); done.type = 'checkbox'; done.name = 'done'; done.checked = Boolean(step.done); append(doneLabel, done, el('span', '', '这一步已完成')); append(form, doneLabel);
      const foot = el('div', 'modal-actions modal-actions-wrap');
      const remove = button('btn btn-danger', '删除步骤'); remove.dataset.action = 'step-remove'; remove.dataset.goal = goal.id; remove.dataset.step = step.id;
      const cancel = button('btn btn-ghost', '取消'); cancel.dataset.action = 'modal-close';
      const save = el('button', 'btn btn-primary', '保存步骤'); save.type = 'submit';
      append(foot, remove, cancel, save); append(form, foot); append(sheet, form);
      setTimeout(() => { title.focus(); title.select(); }, 0);
    }
  }

  async function saveGoalForm(form) {
    const data = new FormData(form);
    const title = String(data.get('title') || '').trim(); if (!title) throw new Error('请填写目标标题。');
    const payload = { title, horizon: String(data.get('horizon')), targetDate: String(data.get('targetDate') || '') || null, why: String(data.get('why') || '').trim() };
    const goal = state.modal?.goalId ? (state.plan?.goals || []).find(g => g.id === state.modal.goalId) : null;
    if (goal) {
      payload.status = String(data.get('status') || goal.status);
      const expectedVersion = Number(form.dataset.version);
      await runAction('goal.update', { goalId: goal.id, expectedVersion: Number.isFinite(expectedVersion) && expectedVersion > 0 ? expectedVersion : goal.version, ...payload });
      showToast('目标已保存');
    } else {
      const result = await runAction('goal.add', payload); showToast('目标已创建');
      if (result?.snapshot?.data?.goals) {
        const newest = [...result.snapshot.data.goals].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0];
        if (newest) {
          state.ui.collapsed[newest.horizon] = false;
          // New goals are appended at the end, so open that section far enough to reveal it.
          state.ui.limits[newest.horizon] = Number.MAX_SAFE_INTEGER;
          persistUi();
        }
      }
    }
    state.modal = null; renderModal();
  }
  async function saveStepForm(form) {
    const data = new FormData(form);
    const title = String(data.get('title') || '').trim(); if (!title) throw new Error('请填写步骤内容。');
    const goal = (state.plan?.goals || []).find(g => g.id === state.modal?.goalId); const step = goal?.steps.find(s => s.id === state.modal?.stepId); if (!goal || !step) throw new Error('这一步已经不存在，请重新打开。');
    const wasDone = step.done;
    const done = data.get('done') === 'on';
    const expectedVersion = Number(form.dataset.version);
    await runAction('step.update', { goalId: goal.id, stepId: step.id, expectedVersion: Number.isFinite(expectedVersion) && expectedVersion > 0 ? expectedVersion : goal.version, title, note: String(data.get('note') || '').trim(), done });
    state.modal = null; renderModal(); showToast('步骤已保存');
    if (!wasDone && done) askCompletionIfNeeded(goal.id, true);
  }
  async function applyAppearance(patch) {
    try { const result = await bridge.window.appearance(patch); state.theme = result.theme || state.theme; state.accent = result.accent || ''; applyWindowState(result); applyAccentPalette(); renderChrome(); if (state.modal?.type === 'appearance') renderModal(); }
    catch (error) { showToast(error?.message || '外观保存失败', true); }
  }
  function syncWindowPreferences(payload) {
    if (!payload) return;
    state.pinned = Boolean(payload.pinned);
    state.theme = payload.theme || 'system';
    state.accent = payload.accent || '';
    state.defaultHorizon = payload.defaultHorizon === 'long' ? 'long' : 'short';
    state.promptOnAllSteps = payload.promptOnAllSteps !== false;
    state.syncOnStartup = payload.syncOnStartup !== false;
    if (Array.isArray(payload.toolbarOrder)) state.toolbarOrder = normalizeToolbarOrder(payload.toolbarOrder);
    if (payload.version) state.version = String(payload.version);
  }
  async function applyPreferences(patch) {
    const result = await bridge.window.preferences(patch);
    syncWindowPreferences(result);
    applyWindowState(result);
    applyAccentPalette();
    renderChrome();
    return result;
  }
  async function saveRetention(days) {
    if (!Number.isInteger(days) || !(days === 0 || (days >= 7 && days <= 3650))) throw new Error('请输入 0（永不清理）或 7–3650 的整数天数。');
    await runAction('settings.update', { retentionDays: days });
    if (state.modal?.type === 'settings') { state.modal.customRetention = false; state.modal.customRetentionValue = ''; renderModal(); }
    showToast(days === 0 ? '已设为永不自动清理，收藏的成就始终保留' : `普通已完成条目将保留 ${days} 天`);
  }

  nodes.content.addEventListener('click', async (event) => {
    if (Date.now() < toolbarClickBlockedUntil && event.target.closest('.board-toolbar')) { event.preventDefault(); event.stopPropagation(); return; }
    const btn = event.target.closest('button[data-action]'); if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'section-toggle') { const key = btn.dataset.section; state.ui.collapsed[key] = !state.ui.collapsed[key]; persistUi(); renderContent(); return; }
    if (action === 'section-more') { const key = btn.dataset.section; state.ui.limits[key] = Number.MAX_SAFE_INTEGER; persistUi(); renderContent(); return; }
    if (action === 'section-less') { state.ui.limits[btn.dataset.section] = 3; persistUi(); renderContent(); return; }
    if (action === 'steps-toggle') { const id = btn.dataset.goal; state.ui.steps[id] = !state.ui.steps[id]; persistUi(); renderContent(); return; }
    if (action === 'quote-next') {
      await advanceQuote('manual');
      return;
    }
    if (action === 'quotes-open') {
      if (!quoteList().length) { showToast('鼓励语还没有加载好，请稍后再试。', true); return; }
      state.modal = { type: 'quotes' };
      renderModal();
      return;
    }
    if (action === 'new-goal') { state.modal = { type: 'goal', goalId: null }; renderModal(); return; }
    if (action === 'appearance') { state.modal = { type: 'appearance' }; renderModal(); return; }
    if (action === 'settings') { state.modal = { type: 'settings' }; renderModal(); return; }
    if (action === 'timer-open') { state.modal = { type: 'timer', timerMode: 'countdown', timerMinutes: 25, timerSeconds: 0, timerGoalId: '', timerStepId: '', timerLabel: '', dailyCheckin: false }; renderModal(); return; }
    if (action === 'timer-pause') { await runTimerCommand('pause'); return; }
    if (action === 'timer-resume') { await runTimerCommand('resume'); return; }
    if (action === 'timer-finish') { await runTimerCommand('finish'); return; }
    if (action === 'timer-cancel') { await runTimerCommand('cancel'); return; }
    if (action === 'undo') { try { await runUndo(); } catch (error) { showToast(error.message, true); } return; }
    if (action === 'focus-auto') { try { await runAction('focus.set', { goalId: null, stepId: null, note: '' }); showToast('已恢复自动推荐下一步'); } catch (error) { showToast(error.message, true); } return; }
    const goal = (state.plan?.goals || []).find(g => g.id === btn.dataset.goal); if (!goal) return;
    try {
      if (action === 'goal-detail') { state.modal = { type: 'detail', goalId: goal.id, editingNoteId: null }; renderModal(); }
      else if (action === 'goal-edit') { state.modal = { type: 'goal', goalId: goal.id }; renderModal(); }
      else if (action === 'goal-delete') {
        await runAction('goal.delete', { goalId: goal.id, expectedVersion: goal.version });
        state.ui.steps[goal.id] = false; persistUi(); renderContent();
        showToast('目标已删除，可用撤销找回');
      }
      else if (action === 'checkin-toggle') {
        const checkin = checkinFor(goal);
        await runAction('checkin.set', { goalId: goal.id, expectedVersion: goal.version, date: localDateKey(), checked: !checkin.checkedToday });
        showToast(checkin.checkedToday ? '已取消今日打卡' : '今日打卡已记下');
      }
      else if (action === 'goal-done') { await runAction('goal.update', { goalId: goal.id, expectedVersion: goal.version, status: 'done' }); showToast('目标已完成，已收进「已完成」'); }
      else if (action === 'goal-restore') { await runAction('goal.update', { goalId: goal.id, expectedVersion: goal.version, status: 'active' }); showToast('目标已恢复为进行中'); }
      else if (action === 'goal-favorite') {
        const favorite = !isAchievement(goal);
        await runAction('goal.update', { goalId: goal.id, expectedVersion: goal.version, favorite });
        showToast(favorite ? '已收藏为成就，不会被自动清理' : '已取消成就收藏，回到普通已完成记录');
      }
      else if (action === 'goal-focus') { const step = goal.steps.find(s => !s.done) || null; await runAction('focus.set', { goalId: goal.id, stepId: step ? step.id : null, note: '' }); showToast('已设为现在该做'); }
      else if (action === 'step-add') { const fresh = (state.plan?.goals || []).find(g => g.id === goal.id); state.modal = { type: 'new-step', goalId: goal.id, version: fresh.version }; renderNewStepModal(state.modal); }
      else if (action === 'step-toggle') {
        const step = goal.steps.find(s => s.id === btn.dataset.step); if (!step) return;
        const wasDone = step.done;
        await runAction('step.update', { goalId: goal.id, stepId: step.id, expectedVersion: goal.version, done: !wasDone });
        showToast(wasDone ? '已恢复为未完成' : '步骤已完成');
        if (!wasDone) askCompletionIfNeeded(goal.id, true);
      }
      else if (action === 'step-edit') { state.modal = { type: 'step', goalId: goal.id, stepId: btn.dataset.step }; renderModal(); }
    } catch (error) { showToast(error.message || '保存失败，请重试', true); }
  });

  function renderNewStepModal(modal) {
    nodes.modalRoot.replaceChildren(); nodes.modalRoot.classList.add('is-open');
    const backdrop = el('div', 'modal-backdrop'); const sheet = el('div', 'modal-sheet'); sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-modal', 'true'); backdrop.append(sheet); nodes.modalRoot.append(backdrop);
    const goal = (state.plan?.goals || []).find(g => g.id === modal.goalId);
    append(sheet, modalHeader('添加步骤', goal ? `属于「${goal.title}」` : ''));
    const form = el('form', 'modal-form'); form.id = 'newStepForm'; form.dataset.version = String(modal.version ?? '');
    const input = el('input', 'input'); input.name = 'title'; input.required = true; input.maxLength = 200; input.placeholder = '例如：列出要保留的页面'; append(form, field('下一步要做什么', input));
    const foot = el('div', 'modal-actions'); const cancel = button('btn btn-ghost', '取消'); cancel.dataset.action = 'modal-close'; const save = el('button', 'btn btn-primary', '添加步骤'); save.type = 'submit'; append(foot, cancel, save); append(form, foot); append(sheet, form);
    setTimeout(() => input.focus(), 0);
  }
  nodes.modalRoot.addEventListener('click', async (event) => {
    // The backdrop is a modal ancestor: never use closest('[data-action]') here,
    // otherwise a click on any select, date picker or text field would resolve
    // to the backdrop and close the dialog before its control can open.
    const clickedBackdrop = Boolean(event.target.classList?.contains('modal-backdrop'));
    const btn = clickedBackdrop ? null : event.target.closest('button[data-action]');
    const targetAction = clickedBackdrop ? 'modal-close' : (btn ? btn.dataset.action : null);
    if (!targetAction) return;
    if (targetAction === 'modal-close' || targetAction === 'modal-backdrop') { state.modal = null; renderModal(); return; }
    if (targetAction === 'appearance-theme') { await applyAppearance({ theme: btn.dataset.value }); return; }
    if (targetAction === 'appearance-accent') { await applyAppearance({ accent: btn.dataset.value }); return; }
    if (targetAction === 'quotes-refresh') { await refreshQuotes(); return; }
    if (targetAction === 'quote-pick' || targetAction === 'quote-favorite' || targetAction === 'quote-delete') {
      const id = String(btn.dataset.id || '');
      if (!id || !bridge.quotes || (targetAction === 'quote-delete' && !bridge.quotes.removeCustom)) return;
      try {
        const result = targetAction === 'quote-pick' ? await bridge.quotes.pick(id)
          : targetAction === 'quote-delete' ? await bridge.quotes.removeCustom(id)
            : await bridge.quotes.favorite(id);
        if (!result?.ok) throw new Error(result?.error || (targetAction === 'quote-delete' ? '删除鼓励语失败，请重试。' : '鼓励语保存失败，请重试。'));
        applyQuoteSnapshot(result.snapshot);
        updateSummaryQuoteInPlace();
        // Update classes, labels and row placement in place so favouriting a
        // sentence never rebuilds (and visually flashes) the whole dialog.
        if (state.modal?.type === 'quotes') syncQuotesModalInPlace();
        if (targetAction === 'quote-pick') showToast('已换成这一句');
        else if (targetAction === 'quote-delete') showToast('已删除这句鼓励语');
      } catch (error) { showToast(error?.message || '鼓励语保存失败，请重试。', true); }
      return;
    }
    if (targetAction === 'open-cache') { openCacheModal(); return; }
    if (targetAction === 'timer-history-clear') {
      try {
        const result = await bridge.timer.historyClear();
        if (!result?.ok) throw new Error(result?.error || '清空计时记录失败，请重试。');
        applyTimer(result.snapshot);
        showToast(result.removedCount ? '计时记录已清空' : '计时记录本来就是空的');
      } catch (error) { showToast(error?.message || '清空计时记录失败，请重试。', true); }
      return;
    }
    if (targetAction === 'timer-history-delete') {
      const id = btn.dataset.id;
      if (!id) return;
      try {
        const result = await bridge.timer.historyDelete(id);
        if (!result?.ok) throw new Error(result?.error || '删除计时记录失败，请重试。');
        applyTimer(result.snapshot);
        showToast('已删除这条计时记录');
      } catch (error) { showToast(error?.message || '删除计时记录失败，请重试。', true); }
      return;
    }
    if (targetAction === 'timer-mode') {
      const previousMode = state.modal.timerMode;
      captureTimerDraft();
      const nextMode = ['stopwatch', 'pomodoro'].includes(btn.dataset.value) ? btn.dataset.value : 'countdown';
      state.modal.timerMode = nextMode; state.modal.timerStepId = '';
      if (nextMode === 'pomodoro' && previousMode !== 'pomodoro') { state.modal.timerMinutes = 25; state.modal.timerSeconds = 0; }
      renderModal(); return;
    }
    if (targetAction === 'timer-preset') {
      const activeMode = state.modal.timerMode === 'pomodoro' ? 'pomodoro' : 'countdown';
      captureTimerDraft(); state.modal.timerMode = activeMode; state.modal.timerMinutes = Number(btn.dataset.minutes); state.modal.timerSeconds = 0; renderModal(); return;
    }
    if (targetAction === 'timer-pause') { await runTimerCommand('pause'); return; }
    if (targetAction === 'timer-resume') { await runTimerCommand('resume'); return; }
    if (targetAction === 'timer-finish') { await runTimerCommand('finish'); return; }
    if (targetAction === 'timer-cancel') { await runTimerCommand('cancel'); return; }
    if (targetAction === 'settings-default-horizon') {
      const horizon = btn.dataset.value === 'long' ? 'long' : 'short';
      try {
        await applyPreferences({ defaultHorizon: horizon });
        if (state.modal?.type === 'settings') renderModal();
        showToast(`新目标默认分类已设为${horizonLabel(horizon)}`);
      } catch (error) { showToast(error?.message || '设置保存失败', true); }
      return;
    }
    if (targetAction === 'open-data-folder') {
      try {
        const result = await bridge.window.openDataFolder();
        if (result && result.ok === false) throw new Error(result.error || '无法打开数据文件夹');
        showToast('已打开数据文件夹');
      } catch (error) { showToast(error?.message || '无法打开数据文件夹', true); }
      return;
    }
    if (targetAction === 'completion-confirm' || targetAction === 'completion-not-yet') {
      const goal = (state.plan?.goals || []).find(item => item.id === btn.dataset.goal);
      if (!goal) { state.modal = null; renderModal(); return; }
      try {
        if (targetAction === 'completion-confirm') {
          await runAction('goal.update', { goalId: goal.id, expectedVersion: goal.version, status: 'done' });
          state.modal = null; renderModal(); showToast('目标已完成，已收进「已完成」');
        } else {
          await runAction('completion.dismiss', { goalId: goal.id, expectedVersion: goal.version });
          state.modal = null; renderModal(); showToast('好的，之后可以手动标记完成');
        }
      } catch (error) { state.modal = null; renderModal(); showToast(error?.message || '保存失败，请重试', true); }
      return;
    }
    if (targetAction === 'detail-date-clear') {
      const goal = (state.plan?.goals || []).find(g => g.id === btn.dataset.goal); if (!goal) return;
      try {
        await runAction('goal.update', { goalId: goal.id, expectedVersion: goal.version, targetDate: null });
        state.modal = { type: 'detail', goalId: goal.id, editingNoteId: null };
        renderModal(); showToast('已清除目标日期');
      } catch (error) { showToast(error?.message || '日期保存失败', true); }
      return;
    }
    if (targetAction === 'detail-delete-goal') {
      const goal = (state.plan?.goals || []).find(item => item.id === btn.dataset.goal); if (!goal) { state.modal = null; renderModal(); return; }
      try {
        await runAction('goal.delete', { goalId: goal.id, expectedVersion: goal.version });
        state.modal = null; renderModal(); showToast('目标已删除，可用撤销找回');
      } catch (error) { showToast(error?.message || '删除失败，请重试。', true); }
      return;
    }
    if (targetAction === 'checkin-disable' || targetAction === 'checkin-toggle' || targetAction === 'checkin-day-toggle') {
      const goal = (state.plan?.goals || []).find(item => item.id === btn.dataset.goal); if (!goal) { state.modal = null; renderModal(); return; }
      try {
        const checkin = checkinFor(goal);
        if (targetAction === 'checkin-disable') {
          await runAction('checkin.disable', { goalId: goal.id, expectedVersion: goal.version });
          showToast('已关闭每日打卡，历史记录仍保留');
        } else if (targetAction === 'checkin-toggle') {
          await runAction('checkin.set', { goalId: goal.id, expectedVersion: goal.version, date: localDateKey(), checked: !checkin.checkedToday });
          showToast(checkin.checkedToday ? '已取消今日打卡' : '今日打卡已记下');
        } else {
          const date = String(btn.dataset.date || '');
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
          const checked = !checkin.dates.includes(date);
          await runAction('checkin.set', { goalId: goal.id, expectedVersion: goal.version, date, checked });
          showToast(checked ? `已补记 ${date} 的打卡` : `已取消 ${date} 的打卡`);
        }
        if (state.modal?.type === 'detail' && state.modal.goalId === goal.id) { state.modal.editingNoteId = null; renderModal(); }
      } catch (error) { showToast(error?.message || '打卡记录保存失败', true); }
      return;
    }
    if (targetAction === 'detail-edit-goal') { state.modal = { type: 'goal', goalId: btn.dataset.goal }; renderModal(); return; }
    if (targetAction === 'detail-favorite') {
      const goal = (state.plan?.goals || []).find(g => g.id === btn.dataset.goal); if (!goal) return;
      try {
        const favorite = !isAchievement(goal);
        await runAction('goal.update', { goalId: goal.id, expectedVersion: goal.version, favorite });
        state.modal = { type: 'detail', goalId: goal.id, editingNoteId: null };
        renderModal();
        showToast(favorite ? '已收藏为成就，不会被自动清理' : '已取消成就收藏，回到普通已完成记录');
      } catch (error) { showToast(error.message, true); }
      return;
    }
    if (targetAction === 'note-edit') { state.modal = { type: 'detail', goalId: btn.dataset.goal, editingNoteId: btn.dataset.note }; renderModal(); return; }
    if (targetAction === 'note-cancel') { state.modal.editingNoteId = null; renderModal(); return; }
    if (targetAction === 'note-remove') {
      const goal = (state.plan?.goals || []).find(g => g.id === btn.dataset.goal); const note = goal?.notes?.find(n => n.id === btn.dataset.note); if (!goal || !note) return;
      if (!window.confirm(`删除这条${NOTE_LABELS[note.kind] || '备注'}？可以用“撤销”找回。`)) return;
      try { await runAction('note.remove', { goalId: goal.id, noteId: note.id, expectedVersion: goal.version }); state.modal = { type: 'detail', goalId: goal.id, editingNoteId: null }; renderModal(); showToast('建议/备注已删除'); } catch (error) { showToast(error.message, true); }
      return;
    }
    if (targetAction === 'step-remove') {
      const goal = (state.plan?.goals || []).find(g => g.id === btn.dataset.goal); const step = goal?.steps.find(s => s.id === btn.dataset.step); if (!goal || !step) return;
      if (!window.confirm(`删除步骤「${step.title}」？可以用“撤销”找回。`)) return;
      try { await runAction('step.remove', { goalId: goal.id, stepId: step.id, expectedVersion: goal.version }); state.modal = null; renderModal(); showToast('步骤已删除'); } catch (error) { showToast(error.message, true); }
    }
  });
  nodes.modalRoot.addEventListener('change', async (event) => {
    if (event.target.id === 'customAccent') await applyAppearance({ accent: event.target.value });
    if (event.target.id === 'quotesAutoUpdate') {
      const enabled = event.target.checked;
      if (!bridge.quotes) return;
      try {
        const result = await bridge.quotes.setAutoUpdate(enabled);
        if (!result?.ok) throw new Error(result?.error || '鼓励语设置保存失败，请重试。');
        applyQuoteSnapshot(result.snapshot);
        updateSummaryQuoteInPlace();
        if (state.modal?.type === 'quotes') syncQuotesModalInPlace();
        showToast(enabled ? '已开启：日行后启动时会自动换一批鼓励语' : '已关闭：连接 DSH 时不会自动换批');
      } catch (error) {
        showToast(error?.message || '鼓励语设置保存失败，请重试。', true);
        if (state.modal?.type === 'quotes') syncQuotesModalInPlace();
      }
      return;
    }
    if (event.target.dataset?.cacheChoice) {
      if (state.modal?.type !== 'cache') return;
      state.modal.cacheChoices = state.modal.cacheChoices || {};
      state.modal.cacheChoices[event.target.dataset.cacheChoice] = Boolean(event.target.checked);
      const confirm = document.getElementById('cacheClearBtn');
      if (confirm) confirm.disabled = !Object.values(state.modal.cacheChoices).some(Boolean);
      return;
    }
    if (event.target.id === 'timerDailyCheckin') {
      if (state.modal?.type === 'timer' && !state.timer?.active) state.modal.dailyCheckin = Boolean(event.target.checked);
      return;
    }
    if (event.target.id === 'timerGoal' || event.target.id === 'timerStep') {
      if (state.modal?.type !== 'timer' || state.timer?.active) return;
      if (event.target.id === 'timerGoal') {
        captureTimerDraft(); state.modal.timerGoalId = String(event.target.value || ''); state.modal.timerStepId = '';
        const nextGoal = (state.plan?.goals || []).find(goal => goal.id === state.modal.timerGoalId);
        state.modal.dailyCheckin = Boolean(nextGoal?.checkin?.enabled);
        renderModal();
      } else {
        captureTimerDraft();
      }
      return;
    }
    if (event.target.id === 'edgeDock') {
      const enabled = event.target.checked;
      try {
        await applyPreferences({ edgeDock: enabled });
        if (state.modal?.type === 'settings') renderModal();
        showToast(enabled ? '已开启顶部贴边收纳' : '已关闭顶部贴边收纳');
      } catch (error) {
        showToast(error?.message || '设置保存失败', true);
        if (state.modal?.type === 'settings') renderModal();
      }
      return;
    }
    if (event.target.id === 'syncOnStartup') {
      const enabled = event.target.checked;
      try {
        await applyPreferences({ syncOnStartup: enabled });
        if (state.modal?.type === 'settings') renderModal();
        showToast(enabled ? '已开启：DSH 启动时会通知主对话同步' : '已关闭启动通知；仍会本地检查和清理，手动检查仍可使用');
      } catch (error) {
        showToast(error?.message || '设置保存失败', true);
        if (state.modal?.type === 'settings') renderModal();
      }
      return;
    }
    if (event.target.id === 'retentionDays') {
      const value = event.target.value;
      if (value === 'custom') { state.modal.customRetention = true; state.modal.customRetentionValue = ''; renderModal(); return; }
      try {
        await saveRetention(Number(value));
      } catch (error) {
        showToast(error?.message || '保留期限保存失败', true);
        if (state.modal?.type === 'settings') renderModal();
      }
      return;
    }
    if (event.target.id === 'promptOnAllSteps') {
      const enabled = event.target.checked;
      try {
        await applyPreferences({ promptOnAllSteps: enabled });
        if (state.modal?.type === 'settings') renderModal();
        showToast(enabled ? '已开启：全部步骤勾完后会询问是否完成' : '已关闭自动询问，仍可手动标记完成');
      } catch (error) {
        showToast(error?.message || '设置保存失败', true);
        if (state.modal?.type === 'settings') renderModal();
      }
    }
  });
  nodes.modalRoot.addEventListener('input', (event) => {
    if (event.target.id === 'timerMinutes' || event.target.id === 'timerSeconds' || event.target.id === 'timerLabel') captureTimerDraft();
  });
  nodes.modalRoot.addEventListener('submit', async (event) => {
    event.preventDefault(); const form = event.target;
    try {
      if (form.id === 'goalForm') await saveGoalForm(form);
      else if (form.id === 'stepForm') await saveStepForm(form);
      else if (form.id === 'targetDateForm') {
        const goal = (state.plan?.goals || []).find(g => g.id === form.dataset.goal); if (!goal) throw new Error('目标已经不存在。');
        const value = String(new FormData(form).get('targetDate') || '').trim() || null;
        if (value === (goal.targetDate || null)) { showToast(value ? '目标日期没有变化' : '还没有设置目标日期'); return; }
        const expectedVersion = Number(form.dataset.version);
        await runAction('goal.update', { goalId: goal.id, expectedVersion: Number.isFinite(expectedVersion) && expectedVersion > 0 ? expectedVersion : goal.version, targetDate: value });
        if (state.modal?.type === 'detail' && state.modal.goalId === goal.id) { state.modal.editingNoteId = null; renderModal(); }
        showToast(value ? `目标日期已改为 ${value}` : '已清除目标日期');
      }
      else if (form.id === 'retentionCustomForm') {
        const raw = String(new FormData(form).get('days') || '').trim();
        const days = Number(raw);
        if (!raw || !Number.isInteger(days) || !(days === 0 || (days >= 7 && days <= 3650))) throw new Error('请输入 0（永不清理）或 7–3650 的整数天数。');
        if (state.modal?.type === 'settings') state.modal.customRetentionValue = raw;
        await saveRetention(days);
      }
      else if (form.id === 'noteAddForm' || form.id === 'noteEditForm') {
        const data = new FormData(form); const kind = String(data.get('kind') || 'note'); const text = String(data.get('text') || '').trim(); if (!text) throw new Error('请填写建议或备注内容。');
        const goal = (state.plan?.goals || []).find(g => g.id === form.dataset.goal); if (!goal) throw new Error('目标已经不存在。');
        const expectedVersion = Number(form.dataset.version);
        const version = Number.isFinite(expectedVersion) && expectedVersion > 0 ? expectedVersion : goal.version;
        if (form.id === 'noteAddForm') await runAction('note.add', { goalId: goal.id, expectedVersion: version, kind, text });
        else await runAction('note.update', { goalId: goal.id, noteId: form.dataset.note, expectedVersion: version, kind, text });
        state.modal = { type: 'detail', goalId: goal.id, editingNoteId: null }; renderModal(); showToast(form.id === 'noteAddForm' ? '建议/备注已添加' : '建议/备注已更新');
      }
      else if (form.id === 'newStepForm') {
        const data = new FormData(form); const title = String(data.get('title') || '').trim(); if (!title) throw new Error('请填写步骤内容。');
        const modal = state.modal; const goal = (state.plan?.goals || []).find(g => g.id === modal?.goalId); if (!goal) throw new Error('目标已不存在。');
        const expectedVersion = Number(form.dataset.version);
        await runAction('step.add', { goalId: goal.id, expectedVersion: Number.isFinite(expectedVersion) && expectedVersion > 0 ? expectedVersion : goal.version, title }); state.modal = null; renderModal(); showToast('步骤已添加');
      }
      else if (form.id === 'quoteCustomForm') {
        const text = String(new FormData(form).get('text') || '').trim();
        if (!text) throw new Error('请先写下想收藏的一句话。');
        if (!bridge.quotes?.addCustom) throw new Error('当前版本暂不支持自定义鼓励语。');
        const result = await bridge.quotes.addCustom(text);
        if (!result?.ok) throw new Error(result?.error || '保存自己的鼓励语失败。');
        applyQuoteSnapshot(result.snapshot);
        updateSummaryQuoteInPlace();
        if (state.modal?.type === 'quotes') {
          syncQuotesModalInPlace();
          const input = document.getElementById('quoteCustomInput');
          if (input) { input.value = ''; input.focus(); }
        }
        showToast('已添加到「我自己」，默认已收藏');
      }
      else if (form.id === 'undoLimitForm') {
        const raw = String(new FormData(form).get('undoLimit') || '').trim();
        const limit = Number(raw);
        if (!raw || !Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('撤销步数请输入 1–20 的整数。');
        await runAction('settings.update', { undoLimit: limit });
        if (state.modal?.type === 'settings') renderModal();
        showToast(`撤销步数已设为 ${limit} 步`);
      }
      else if (form.id === 'cacheForm') {
        const data = new FormData(form);
        const options = {
          timerHistory: data.get('timerHistory') === 'on',
          undoStack: data.get('undoStack') === 'on',
          history: data.get('history') === 'on',
          logs: data.get('logs') === 'on',
        };
        if (!Object.values(options).some(Boolean)) throw new Error('请先勾选要清除的缓存。');
        const confirm = document.getElementById('cacheClearBtn');
        if (confirm) { confirm.disabled = true; confirm.textContent = '正在清除…'; }
        try {
          const result = await bridge.cache.clear(options);
          if (!result?.ok) throw new Error((result?.errors || []).join('；') || '清除失败，请重试。');
          if (result.snapshot) applyPlan(result.snapshot);
          if (result.timer) applyTimer(result.timer);
          state.modal = null; renderModal();
          const removed = result.removed || {};
          const parts = [];
          if (options.timerHistory) parts.push(`${removed.timerHistory || 0} 条计时记录`);
          if (options.undoStack) parts.push(`${removed.undoStack || 0} 步撤销`);
          if (options.history) parts.push(`${removed.history || 0} 条操作动态`);
          if (options.logs) parts.push('运行日志');
          showToast(parts.length ? `已清除：${parts.join('、')}` : '所选缓存已是空的');
        } catch (error) {
          if (confirm) { confirm.disabled = false; confirm.textContent = '清除所选'; }
          throw error;
        }
      }
      else if (form.id === 'timerForm') {
        const data = new FormData(form);
        const mode = ['stopwatch', 'pomodoro'].includes(state.modal?.timerMode) ? state.modal.timerMode : 'countdown';
        let durationSec = null;
        if (isCountdownMode(mode)) {
          const minutes = Number(data.get('minutes'));
          const seconds = Number(data.get('seconds'));
          if (!Number.isInteger(minutes) || !Number.isInteger(seconds) || minutes < 0 || minutes > 1440 || seconds < 0 || seconds > 59 || minutes * 60 + seconds < 1 || minutes * 60 + seconds > 86400) {
            throw new Error('计时时长需在 1 秒到 24 小时之间（分钟 0–1440，秒 0–59）。');
          }
          durationSec = minutes * 60 + seconds;
        }
        let goalId = String(data.get('goalId') || '') || null;
        let stepId = String(data.get('stepId') || '') || null;
        const linked = (state.plan?.goals || []).find(goal => goal.id === goalId);
        if (!linked || !['active', 'paused'].includes(linked.status)) { goalId = null; stepId = null; }
        else if (!linked.steps.some(step => step.id === stepId && !step.done)) stepId = null;
        const dailyCheckin = Boolean(goalId && linked?.horizon === 'long' && data.get('dailyCheckin') === 'on');
        const label = String(data.get('label') || '').trim();
        const result = await bridge.timer.start({ mode, durationSec, goalId, stepId, label, dailyCheckin });
        if (!result?.ok) throw new Error(result?.error || '开始计时失败。');
        applyTimer(result.snapshot);
        showToast(mode === 'countdown' ? `倒计时开始 · ${formatDurationText(durationSec)}` : mode === 'pomodoro' ? `番茄钟开始 · ${formatDurationText(durationSec)}` : '正计时开始');
      }
    } catch (error) { showToast(error?.message || '保存失败，请重试', true); }
  });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && state.modal) { state.modal = null; renderModal(); } });

  nodes.appearanceBtn.addEventListener('click', async () => {
    const next = THEME_NEXT[state.theme] || 'light';
    try {
      const result = await bridge.window.appearance({ theme: next });
      state.theme = result.theme || next;
      applyWindowState(result); applyAccentPalette(); renderChrome();
      showToast(`主题已切换为「${THEME_LABELS[state.theme] || THEME_LABELS.system}」`);
    } catch (error) { showToast(error?.message || '主题切换失败', true); }
  });
  if (nodes.ballModeBtn) nodes.ballModeBtn.addEventListener('click', async () => {
    try {
      state.modal = null; renderModal();
      const result = await bridge.window.setBall(true);
      applyWindowState(result);
    } catch (error) { showToast(error?.message || '无法收成悬浮球', true); }
  });
  nodes.pinBtn.addEventListener('click', async () => { try { const result = await bridge.window.pin(); syncWindowPreferences(result); applyWindowState(result); renderChrome(); } catch { /* keep prior state */ } });
  nodes.minBtn.addEventListener('click', () => { bridge.window.minimize(); });
  nodes.closeBtn.addEventListener('click', () => { bridge.window.close(); });

  const TOOLBAR_HOLD_MS = 320;
  const TOOLBAR_MOVE_CLICK_TOLERANCE = 6;
  const TOOLBAR_CLICK_LOCK_MS = 420;

  function resetToolbarButtonStyle(button) {
    button.classList.remove('is-dragging');
    button.removeAttribute('aria-grabbed');
    for (const prop of ['position', 'left', 'top', 'width', 'height', 'margin', 'zIndex', 'pointerEvents', 'willChange', 'transform']) button.style[prop] = '';
  }

  function cleanupToolbarDrag(drag) {
    clearTimeout(drag.holdTimer);
    drag.holdTimer = null;
    window.removeEventListener('pointermove', onToolbarPointerMove, true);
    window.removeEventListener('pointerup', onToolbarPointerUp, true);
    window.removeEventListener('pointercancel', onToolbarPointerCancel, true);
    window.removeEventListener('blur', onToolbarWindowBlur);
    try { if (drag.button.hasPointerCapture && drag.button.hasPointerCapture(drag.pointerId)) drag.button.releasePointerCapture(drag.pointerId); } catch { /* capture is best-effort */ }
    if (drag.animations) drag.animations.forEach(animation => { try { animation.cancel(); } catch { /* already finished */ } });
    drag.animations = [];
  }

  function cancelToolbarDrag(restore = true) {
    const drag = toolbarDrag;
    if (!drag) return;
    toolbarDrag = null;
    cleanupToolbarDrag(drag);
    resetToolbarButtonStyle(drag.button);
    if (restore) {
      if (drag.placeholder?.isConnected) drag.placeholder.replaceWith(drag.button);
      else if (drag.active && drag.bar?.isConnected) drag.bar.append(drag.button);
    } else if (drag.button.isConnected) {
      drag.button.remove();
    }
    if (drag.placeholder?.isConnected) drag.placeholder.remove();
    drag.bar?.classList.remove('is-reordering');
  }

  function activateToolbarDrag(drag) {
    if (toolbarDrag !== drag) return;
    drag.holdTimer = null;
    if (!drag.button.isConnected || !drag.bar.isConnected) { cancelToolbarDrag(true); return; }
    const rect = drag.button.getBoundingClientRect();
    drag.originLeft = rect.left;
    drag.originTop = rect.top;
    drag.originWidth = rect.width;
    drag.originHeight = rect.height;
    drag.active = true;
    drag.placeholder = el('div', 'tool-drag-placeholder');
    drag.placeholder.style.width = `${rect.width}px`;
    drag.placeholder.style.height = `${rect.height}px`;
    drag.bar.insertBefore(drag.placeholder, drag.button);
    drag.bar.classList.add('is-reordering');
    drag.button.classList.add('is-dragging');
    drag.button.setAttribute('aria-grabbed', 'true');
    Object.assign(drag.button.style, {
      position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`,
      margin: '0', zIndex: '90', pointerEvents: 'none', willChange: 'left, top, transform',
    });
    document.body.append(drag.button);
    drag.ghostX = rect.left;
    drag.ghostY = rect.top;
    // A real hand rarely stays perfectly still while holding. Keep tracking the
    // pointer during the hold and start the lift at wherever it currently is.
    if (drag.moved) {
      positionToolbarGhost(drag, drag.lastX, drag.lastY);
      moveToolbarPlaceholder(drag, drag.lastX, drag.lastY);
    }
  }

  function moveToolbarPlaceholder(drag, x, y) {
    const placeholder = drag.placeholder;
    if (!placeholder?.isConnected) return;
    const draggables = [...drag.bar.children].filter(child => child.classList?.contains('tool-btn') && child !== drag.button);
    if (draggables.length < 2) return;
    let nearest = null;
    let bestDistance = Infinity;
    for (const item of draggables) {
      const rect = item.getBoundingClientRect();
      const dx = x - (rect.left + rect.width / 2);
      const dy = y - (rect.top + rect.height / 2);
      const distance = dx * dx + dy * dy;
      if (distance < bestDistance) { bestDistance = distance; nearest = item; }
    }
    if (!nearest) return;
    let before;
    if (nearest.dataset.tool === 'new-goal') before = nearest.nextElementSibling;
    else {
      const rect = nearest.getBoundingClientRect();
      const sameRow = y >= rect.top - rect.height * 0.35 && y <= rect.bottom + rect.height * 0.35;
      const placeAfter = sameRow ? x > rect.left + rect.width / 2 : y > rect.top + rect.height / 2;
      before = placeAfter ? nearest.nextElementSibling : nearest;
    }
    if (before === placeholder) return;
    if (before === null && placeholder.nextElementSibling === null) return;
    if (before?.dataset?.tool === 'new-goal') before = before.nextElementSibling;
    if (before === placeholder) return;
    const moving = [...drag.bar.children].filter(child => child !== placeholder && child.classList?.contains('tool-btn') && child !== drag.button);
    const oldRects = new Map(moving.map(child => [child, child.getBoundingClientRect()]));
    const oldPlaceholder = placeholder.getBoundingClientRect();
    if (drag.animations) drag.animations.forEach(animation => { try { animation.cancel(); } catch { /* already finished */ } });
    drag.bar.insertBefore(placeholder, before);
    drag.animations = [];
    for (const child of moving) {
      const previous = oldRects.get(child);
      const next = child.getBoundingClientRect();
      const dx = previous.left - next.left;
      const dy = previous.top - next.top;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
        drag.animations.push(child.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }], { duration: 170, easing: 'cubic-bezier(.2, .75, .25, 1)' }));
      }
    }
    const nextPlaceholder = placeholder.getBoundingClientRect();
    const pdx = oldPlaceholder.left - nextPlaceholder.left;
    const pdy = oldPlaceholder.top - nextPlaceholder.top;
    if (Math.abs(pdx) > 0.5 || Math.abs(pdy) > 0.5) {
      drag.animations.push(placeholder.animate([{ transform: `translate(${pdx}px, ${pdy}px)` }, { transform: 'translate(0, 0)' }], { duration: 170, easing: 'cubic-bezier(.2, .75, .25, 1)' }));
    }
  }

  function onToolbarPointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const button = event.target.closest?.('.board-toolbar .tool-btn[data-tool]');
    if (!button || button.dataset.tool === 'new-goal' || button.disabled) return;
    const bar = button.closest('.board-toolbar');
    if (!bar) return;
    if (toolbarDrag) cancelToolbarDrag(true);
    const drag = { pointerId: event.pointerId, pointerType: event.pointerType, button, bar, startX: event.clientX, startY: event.clientY, lastX: event.clientX, lastY: event.clientY, moved: false, active: false, placeholder: null, holdTimer: null, animations: [] };
    toolbarDrag = drag;
    drag.holdTimer = setTimeout(() => activateToolbarDrag(drag), TOOLBAR_HOLD_MS);
    window.addEventListener('pointermove', onToolbarPointerMove, true);
    window.addEventListener('pointerup', onToolbarPointerUp, true);
    window.addEventListener('pointercancel', onToolbarPointerCancel, true);
    window.addEventListener('blur', onToolbarWindowBlur);
    try { button.setPointerCapture(event.pointerId); } catch { /* capture is best-effort */ }
  }

  function onToolbarPointerMove(event) {
    const drag = toolbarDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.active) {
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > TOOLBAR_MOVE_CLICK_TOLERANCE) drag.moved = true;
      return;
    }
    event.preventDefault();
    positionToolbarGhost(drag, event.clientX, event.clientY);
    moveToolbarPlaceholder(drag, event.clientX, event.clientY);
  }

  function positionToolbarGhost(drag, pointerX, pointerY) {
    const left = Math.max(6, Math.min(window.innerWidth - drag.originWidth - 6, drag.originLeft + (pointerX - drag.startX)));
    const top = Math.max(6, Math.min(window.innerHeight - drag.originHeight - 6, drag.originTop + (pointerY - drag.startY)));
    drag.ghostX = left;
    drag.ghostY = top;
    drag.button.style.left = `${left}px`;
    drag.button.style.top = `${top}px`;
    drag.button.style.transform = `rotate(${Math.max(-2.2, Math.min(2.2, (left - drag.originLeft) / 40))}deg) scale(1.055)`;
  }

  function onToolbarPointerUp(event) {
    const drag = toolbarDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.active) {
      if (drag.moved) toolbarClickBlockedUntil = Date.now() + TOOLBAR_CLICK_LOCK_MS;
      cancelToolbarDrag(true);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    toolbarClickBlockedUntil = Date.now() + TOOLBAR_CLICK_LOCK_MS;
    // The release position is authoritative: move the lifted button there and
    // recompute the preview slot one last time, even if no move event arrived.
    positionToolbarGhost(drag, event.clientX, event.clientY);
    moveToolbarPlaceholder(drag, event.clientX, event.clientY);
    const oldOrder = normalizeToolbarOrder(state.toolbarOrder);
    const newOrder = [];
    if (drag.placeholder?.isConnected) {
      for (const child of [...drag.bar.children]) {
        if (child === drag.placeholder) newOrder.push(drag.button.dataset.tool);
        else if (child.dataset?.tool && child.dataset.tool !== 'new-goal') newOrder.push(child.dataset.tool);
      }
    }
    const { button, bar, placeholder } = drag;
    toolbarDrag = null;
    cleanupToolbarDrag(drag);
    resetToolbarButtonStyle(button);
    if (placeholder?.isConnected) placeholder.replaceWith(button);
    else if (bar?.isConnected) bar.append(button);
    if (placeholder?.isConnected) placeholder.remove();
    bar?.classList.remove('is-reordering');
    const normalized = normalizeToolbarOrder(newOrder);
    if (!normalized.some((key, index) => key !== oldOrder[index])) return;
    state.toolbarOrder = normalized;
    renderContent();
    (async () => {
      try {
        const result = await bridge.window.preferences({ toolbarOrder: normalized });
        syncWindowPreferences(result);
        renderChrome();
        renderContent();
        showToast('工具栏顺序已保存');
      } catch (error) {
        state.toolbarOrder = oldOrder;
        renderChrome();
        renderContent();
        showToast(error?.message || '工具栏顺序保存失败，请重试', true);
      }
    })();
  }

  function onToolbarPointerCancel(event) {
    const drag = toolbarDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    cancelToolbarDrag(true);
    toolbarClickBlockedUntil = Date.now() + 280;
  }

  function onToolbarWindowBlur() {
    if (toolbarDrag) cancelToolbarDrag(true);
  }

  if (TOOLBAR_REORDER_ENABLED) nodes.content.addEventListener('pointerdown', onToolbarPointerDown);
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && toolbarDrag) {
      event.preventDefault();
      event.stopPropagation();
      cancelToolbarDrag(true);
      toolbarClickBlockedUntil = Date.now() + 280;
    }
  }, true);

  if (!bridge) { state.error = '挂件桥接不可用，请重新打开日行。'; renderChrome(); renderContent(); return; }
  bridge.onPlan(applyPlan);
  bridge.window.onChanged(payload => { if (!payload) return; syncWindowPreferences(payload); applyWindowState(payload); applyAccentPalette(); renderChrome(); });
  bridge.timer.onChanged(snapshot => applyTimer(snapshot));
  bridge.timer.onCompleted(() => { showToast('计时完成，已保存记录'); });
  if (nodes.ballMainBtn) nodes.ballMainBtn.addEventListener('click', async () => {
    try {
      const result = await bridge.window.setBall(false);
      applyWindowState(result);
      state.modal = { type: 'timer', timerMode: 'countdown', timerMinutes: 25, timerSeconds: 0, timerGoalId: '', timerStepId: '', timerLabel: '', dailyCheckin: false };
      renderModal();
    } catch (error) { showToast(error?.message || '无法打开计时', true); }
  });
  if (nodes.ballPanelBtn) nodes.ballPanelBtn.addEventListener('click', async () => {
    try { const result = await bridge.window.setBall(false); applyWindowState(result); }
    catch (error) { showToast(error?.message || '无法打开面板', true); }
  });
  let ballPointer = null;
  let ballDragQueue = Promise.resolve();
  let ballLastDragAt = 0;
  function queueBallDrag(phase) {
    ballDragQueue = ballDragQueue.then(() => bridge.window.ballDrag(phase)).catch(() => {});
    return ballDragQueue;
  }
  if (nodes.ballCompact) {
    nodes.ballCompact.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      if (state.windowState.ballExpanded) return;
      ballPointer = { id: event.pointerId, x: event.screenX, y: event.screenY, dragging: false };
      try { nodes.ballCompact.setPointerCapture(event.pointerId); } catch { /* capture is best-effort */ }
    });
    nodes.ballCompact.addEventListener('pointermove', (event) => {
      if (!ballPointer || event.pointerId !== ballPointer.id) return;
      if (!ballPointer.dragging) {
        if (Math.hypot(event.screenX - ballPointer.x, event.screenY - ballPointer.y) < 5) return;
        ballPointer.dragging = true;
        ballLastDragAt = Date.now();
        queueBallDrag('start');
      }
      queueBallDrag('move');
    });
    const finishBallDrag = (event) => {
      if (!ballPointer || event.pointerId !== ballPointer.id) return;
      const dragged = ballPointer.dragging;
      ballPointer = null;
      try { if (nodes.ballCompact.hasPointerCapture(event.pointerId)) nodes.ballCompact.releasePointerCapture(event.pointerId); } catch { /* already released */ }
      if (dragged) { ballLastDragAt = Date.now(); queueBallDrag('end'); }
    };
    nodes.ballCompact.addEventListener('pointerup', finishBallDrag);
    nodes.ballCompact.addEventListener('pointercancel', finishBallDrag);
  }
  if (nodes.ballCompact) nodes.ballCompact.addEventListener('click', async (event) => {
    event.stopPropagation();
    if (Date.now() - ballLastDragAt < 350) return;
    try {
      const result = await bridge.window.ballToggle();
      if (result) applyWindowState(result);
    } catch (error) { showToast(error?.message || '无法展开悬浮球', true); }
  });
  setInterval(refreshClockTexts, 1000);
  if (bridge.quotes?.onChanged) {
    bridge.quotes.onChanged(snapshot => {
      if (!snapshot || !Array.isArray(snapshot.quotes)) return;
      applyQuoteSnapshot(snapshot);
      updateSummaryQuoteInPlace();
      if (state.modal?.type === 'quotes') syncQuotesModalInPlace();
    });
  }
  Promise.all([bridge.readPlan(), bridge.window.state(), bridge.timer.get(), bridge.quotes ? bridge.quotes.get() : Promise.resolve(null)]).then(([payload, win, timerSnapshot, quoteResult]) => {
    syncWindowPreferences(win); state.timer = timerSnapshot || null;
    if (quoteResult && Array.isArray(quoteResult.quotes)) applyQuoteSnapshot(quoteResult);
    else if (quoteResult?.ok) applyQuoteSnapshot(quoteResult.snapshot);
    applyWindowState(win); applyAccentPalette(); applyPlan(payload); applyTimer(timerSnapshot);
  }).catch(error => { state.error = `读取规划数据失败：${error && error.message ? error.message : '未知错误'}`; renderChrome(); renderContent(); });
})();
