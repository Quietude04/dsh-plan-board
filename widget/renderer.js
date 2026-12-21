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
  const NOTE_LABELS = { advice: '建议', note: '备注', decision: '已确认' };
  const NOTE_KIND_OPTIONS = [['advice', '建议'], ['note', '备注'], ['decision', '已确认的决定']];
  const RETENTION_OPTIONS = [['7', '7 天'], ['15', '15 天'], ['30', '30 天'], ['60', '60 天'], ['90', '90 天'], ['180', '180 天'], ['365', '365 天'], ['0', '永不自动清理']];
  const DEFAULT_RETENTION_DAYS = 90;

  function isAchievement(goal) { return goal && goal.status === 'done' && goal.favorite === true; }
  function completedMs(goal) { return Date.parse(goal.completedAt || goal.updatedAt || goal.createdAt || '') || 0; }
  function stepsSignature(goal) { return (goal?.steps || []).map(step => step.id).sort().join('|'); }
  function allStepsDone(goal) { return Boolean(goal?.steps?.length) && goal.steps.every(step => step.done); }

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
    version: '',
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
    appearanceBtn: document.getElementById('themeBtn'),
    minBtn: document.getElementById('minBtn'),
    closeBtn: document.getElementById('closeBtn'),
  };
  const ICONS = {
    system: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.3"/><path d="M12 3.7a8.3 8.3 0 0 1 0 16.6z" fill="currentColor" stroke="none"/></svg>',
    light: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.9"/><path d="M12 2.6v2.1M12 19.3v2.1M2.6 12h2.1M19.3 12h2.1M5.4 5.4l1.5 1.5M17.1 17.1l1.5 1.5M18.6 5.4l-1.5 1.5M6.9 17.1l-1.5 1.5"/></svg>',
    dark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.6A8.6 8.6 0 0 1 9.4 4a8.8 8.8 0 1 0 10.6 10.6z"/></svg>',
    empty: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4.5h10a1.5 1.5 0 0 1 1.5 1.5v12a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 18V6A1.5 1.5 0 0 1 7 4.5z"/><path d="M8.5 9h7M8.5 12.3h5M8.5 15.6h3"/><path d="M14.5 15.7l1.4 1.4 2.5-3"/></svg>',
    completed: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 12.5l4 4 9-9.5"/></svg>',
    chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 9.5l5 5 5-5"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 19.5l3.7-.8L19 7.9l-2.9-2.9L5.3 15.8l-.8 3.7z"/><path d="M14.8 6.3l2.9 2.9"/></svg>',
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
    const add = button('tool-btn tool-primary', '＋ 新建目标'); add.dataset.action = 'new-goal'; add.title = '新建一个目标';
    const look = button('tool-btn', '外观'); look.dataset.action = 'appearance'; look.title = '主题与系统颜色';
    const prefs = button('tool-btn', '设置'); prefs.dataset.action = 'settings'; prefs.title = '规划台设置';
    const undo = button('tool-btn', state.undoCount ? `撤销 (${state.undoCount})` : '撤销'); undo.dataset.action = 'undo'; undo.disabled = !state.undoCount; undo.title = state.undoCount ? '撤销最近一次修改' : '还没有可撤销的修改';
    append(bar, add, look, prefs, undo);
    return bar;
  }
  function buildSummary(visibleGoals) {
    const active = visibleGoals.filter(goal => goal.status === 'active');
    const paused = visibleGoals.filter(goal => goal.status === 'paused').length;
    const allSteps = visibleGoals.flatMap(goal => goal.steps); const doneSteps = allSteps.filter(step => step.done).length;
    const row = el('div', 'summary-row');
    const counts = el('div', 'summary-counts');
    const a = el('span', 'summary-item'); append(a, '进行中 ', el('strong', '', active.length)); append(counts, a);
    if (paused > 0) { const p = el('span', 'summary-item'); append(p, '已暂停 ', el('strong', '', paused)); append(counts, p); }
    append(row, counts, el('span', 'summary-progress', `已完成步骤 ${doneSteps}/${allSteps.length}`));
    return row;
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
      const focus = button('text-btn', '设为现在该做'); focus.dataset.action = 'goal-focus'; focus.dataset.goal = goal.id;
      const done = button('text-btn', '标记完成'); done.dataset.action = 'goal-done'; done.dataset.goal = goal.id;
      append(actions, done, addStep, edit, focus); append(card, actions);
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
      append(actions, edit); append(card, actions);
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
    if (visible.length) append(nodes.content, buildSummary(visible));
    append(nodes.content,
      buildSection('short', '短期', visible.filter(goal => goal.horizon === 'short')),
      buildSection('long', '长期', visible.filter(goal => goal.horizon === 'long')),
      buildSection('done', '已完成', completed, { completed: true }),
      buildSection('achievements', '成就', achievements, { completed: true, achievement: true }),
      buildSection('dropped', '已放弃', dropped),
    );
    if (completed.length || achievements.length) append(nodes.content, el('p', 'end-note', `已完成 ${completed.length} 个 · 成就 ${achievements.length} 个 · 展开对应分组查看全部`));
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
    nodes.appearanceBtn.title = `外观：${THEME_LABELS[state.theme] || THEME_LABELS.system}（点击设置）`;
    nodes.appearanceBtn.setAttribute('aria-label', `打开外观设置，当前${THEME_LABELS[state.theme] || THEME_LABELS.system}`);
  }

  function applyPlan(payload) {
    if (!payload) return;
    if (payload.onlyBridge) {
      state.bridge = payload.bridge || null;
      renderChrome();
      refreshConnectionBar();
      return;
    }
    if (payload.error) state.error = payload.error;
    else { state.error = null; state.plan = payload.data || null; state.missing = Boolean(payload.missing); state.bridge = payload.bridge || null; state.undoCount = Number.isFinite(payload.undoCount) ? payload.undoCount : 0; }
    state.loaded = true;
    renderChrome(); renderContent();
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
      append(sheet, modalHeader('设置', '规划台的基本设置只保存在这台电脑，立即生效。'));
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
      append(about, openFolder, el('span', 'settings-version', `规划台 v${state.version || '—'} · 本地保存`));
      append(dataSection, about, el('p', 'field-hint', '规划、设置和备份都保存在这台电脑上；关闭 DSH 后挂件仍可独立使用。'));
      append(body, dataSection);

      append(sheet, body);
      return;
    }
    if (modal.type === 'completion') {
      const goal = goals.find(item => item.id === modal.goalId);
      if (!goal || goal.status !== 'active' || !allStepsDone(goal)) { state.modal = null; renderModal(); return; }
      append(sheet, modalHeader('这些步骤都完成了', `「${goal.title}」的全部 ${goal.steps.length} 个步骤都已勾选。`));
      const body = el('div', 'modal-body');
      append(body, el('p', 'completion-copy', '要把这个目标移入「已完成」吗？'));
      append(body, el('p', 'field-hint', '选「还没」后，只要步骤没有增减，就不会再自动询问；你之后仍可手动点「标记完成」。如果添加了新步骤，全部勾完时会再次提醒。'));
      const foot = el('div', 'modal-actions');
      const later = button('btn btn-ghost', '还没'); later.dataset.action = 'completion-not-yet'; later.dataset.goal = goal.id;
      const confirmDone = button('btn btn-primary', '已完成'); confirmDone.dataset.action = 'completion-confirm'; confirmDone.dataset.goal = goal.id;
      append(foot, later, confirmDone); append(body, foot); append(sheet, body);
      return;
    }
    if (modal.type === 'detail') {
      const goal = goals.find(g => g.id === modal.goalId);
      if (!goal) { state.modal = null; renderModal(); return; }
      const doneSteps = goal.steps.filter(step => step.done).length;
      append(sheet, modalHeader(goal.title, `${horizonLabel(goal.horizon)} · ${isAchievement(goal) ? '成就' : statusLabel(goal.status)} · 已完成 ${doneSteps}/${goal.steps.length} 步`));
      const body = el('div', 'modal-body detail-body');
      if (goal.why) append(body, el('p', 'detail-why', goal.why));
      const dateEditor = el('form', 'date-editor'); dateEditor.id = 'targetDateForm'; dateEditor.dataset.goal = goal.id;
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
          const form = el('form', 'modal-form note-form'); form.id = 'noteEditForm'; form.dataset.goal = goal.id; form.dataset.note = note.id;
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
      const addForm = el('form', 'modal-form note-add-form'); addForm.id = 'noteAddForm'; addForm.dataset.goal = goal.id;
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
      append(foot, editGoal, ...(toggleFavorite ? [toggleFavorite] : []), finish); append(body, foot);
      append(sheet, body);
      return;
    }
    if (modal.type === 'goal') {
      const goal = modal.goalId ? goals.find(g => g.id === modal.goalId) : null;
      if (modal.goalId && !goal) { state.modal = null; renderModal(); return; }
      append(sheet, modalHeader(goal ? '编辑目标' : '新建目标', goal ? '修改目标本身；步骤在卡片里单独编辑。' : '写下一件最近想做的事，之后可以随时拆步骤。'));
      const form = el('form', 'modal-form'); form.id = 'goalForm';
      const title = el('input', 'input'); title.name = 'title'; title.required = true; title.maxLength = 120; title.value = goal ? goal.title : ''; title.placeholder = '例如：把个人网站重新整理一遍';
      append(form, field('标题', title));
      const row = el('div', 'field-row');
      const horizon = selectControl('horizon', [['short', '短期'], ['long', '长期']], goal ? goal.horizon : (state.defaultHorizon === 'long' ? 'long' : 'short'));
      const status = selectControl('status', [['active', '进行中'], ['paused', '已暂停'], ['done', '已完成'], ['dropped', '已放弃']], goal ? goal.status : 'active');
      append(row, field('分类', horizon), field('状态', status)); append(form, row);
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
      const form = el('form', 'modal-form'); form.id = 'stepForm';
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
    const payload = { title, horizon: String(data.get('horizon')), status: String(data.get('status')), targetDate: String(data.get('targetDate') || '') || null, why: String(data.get('why') || '').trim() };
    const goal = state.modal?.goalId ? (state.plan?.goals || []).find(g => g.id === state.modal.goalId) : null;
    if (goal) {
      await runAction('goal.update', { goalId: goal.id, expectedVersion: goal.version, ...payload });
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
    await runAction('step.update', { goalId: goal.id, stepId: step.id, expectedVersion: goal.version, title, note: String(data.get('note') || '').trim(), done });
    state.modal = null; renderModal(); showToast('步骤已保存');
    if (!wasDone && done) askCompletionIfNeeded(goal.id, true);
  }
  async function applyAppearance(patch) {
    try { const result = await bridge.window.appearance(patch); state.theme = result.theme || state.theme; state.accent = result.accent || ''; applyAccentPalette(); renderChrome(); if (state.modal?.type === 'appearance') renderModal(); }
    catch (error) { showToast(error?.message || '外观保存失败', true); }
  }
  function syncWindowPreferences(payload) {
    if (!payload) return;
    state.pinned = Boolean(payload.pinned);
    state.theme = payload.theme || 'system';
    state.accent = payload.accent || '';
    state.defaultHorizon = payload.defaultHorizon === 'long' ? 'long' : 'short';
    state.promptOnAllSteps = payload.promptOnAllSteps !== false;
    if (payload.version) state.version = String(payload.version);
  }
  async function applyPreferences(patch) {
    const result = await bridge.window.preferences(patch);
    syncWindowPreferences(result);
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
    const btn = event.target.closest('button[data-action]'); if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'section-toggle') { const key = btn.dataset.section; state.ui.collapsed[key] = !state.ui.collapsed[key]; persistUi(); renderContent(); return; }
    if (action === 'section-more') { const key = btn.dataset.section; state.ui.limits[key] = Number.MAX_SAFE_INTEGER; persistUi(); renderContent(); return; }
    if (action === 'section-less') { state.ui.limits[btn.dataset.section] = 3; persistUi(); renderContent(); return; }
    if (action === 'steps-toggle') { const id = btn.dataset.goal; state.ui.steps[id] = !state.ui.steps[id]; persistUi(); renderContent(); return; }
    if (action === 'new-goal') { state.modal = { type: 'goal', goalId: null }; renderModal(); return; }
    if (action === 'appearance') { state.modal = { type: 'appearance' }; renderModal(); return; }
    if (action === 'settings') { state.modal = { type: 'settings' }; renderModal(); return; }
    if (action === 'undo') { try { await runUndo(); } catch (error) { showToast(error.message, true); } return; }
    if (action === 'focus-auto') { try { await runAction('focus.set', { goalId: null, stepId: null, note: '' }); showToast('已恢复自动推荐下一步'); } catch (error) { showToast(error.message, true); } return; }
    const goal = (state.plan?.goals || []).find(g => g.id === btn.dataset.goal); if (!goal) return;
    try {
      if (action === 'goal-detail') { state.modal = { type: 'detail', goalId: goal.id, editingNoteId: null }; renderModal(); }
      else if (action === 'goal-edit') { state.modal = { type: 'goal', goalId: goal.id }; renderModal(); }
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
    const form = el('form', 'modal-form'); form.id = 'newStepForm';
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
  nodes.modalRoot.addEventListener('submit', async (event) => {
    event.preventDefault(); const form = event.target;
    try {
      if (form.id === 'goalForm') await saveGoalForm(form);
      else if (form.id === 'stepForm') await saveStepForm(form);
      else if (form.id === 'targetDateForm') {
        const goal = (state.plan?.goals || []).find(g => g.id === form.dataset.goal); if (!goal) throw new Error('目标已经不存在。');
        const value = String(new FormData(form).get('targetDate') || '').trim() || null;
        if (value === (goal.targetDate || null)) { showToast(value ? '目标日期没有变化' : '还没有设置目标日期'); return; }
        await runAction('goal.update', { goalId: goal.id, expectedVersion: goal.version, targetDate: value });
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
        if (form.id === 'noteAddForm') await runAction('note.add', { goalId: goal.id, expectedVersion: goal.version, kind, text });
        else await runAction('note.update', { goalId: goal.id, noteId: form.dataset.note, expectedVersion: goal.version, kind, text });
        state.modal = { type: 'detail', goalId: goal.id, editingNoteId: null }; renderModal(); showToast(form.id === 'noteAddForm' ? '建议/备注已添加' : '建议/备注已更新');
      }
      else if (form.id === 'newStepForm') {
        const data = new FormData(form); const title = String(data.get('title') || '').trim(); if (!title) throw new Error('请填写步骤内容。');
        const modal = state.modal; const goal = (state.plan?.goals || []).find(g => g.id === modal?.goalId); if (!goal) throw new Error('目标已不存在。');
        await runAction('step.add', { goalId: goal.id, expectedVersion: goal.version, title }); state.modal = null; renderModal(); showToast('步骤已添加');
      }
    } catch (error) { showToast(error?.message || '保存失败，请重试', true); }
  });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && state.modal) { state.modal = null; renderModal(); } });

  nodes.appearanceBtn.addEventListener('click', () => { state.modal = { type: 'appearance' }; renderModal(); });
  nodes.pinBtn.addEventListener('click', async () => { try { const result = await bridge.window.pin(); state.pinned = Boolean(result.pinned); renderChrome(); } catch { /* keep prior state */ } });
  nodes.minBtn.addEventListener('click', () => { bridge.window.minimize(); });
  nodes.closeBtn.addEventListener('click', () => { bridge.window.close(); });

  if (!bridge) { state.error = '挂件桥接不可用，请重新打开规划台。'; renderChrome(); renderContent(); return; }
  bridge.onPlan(applyPlan);
  bridge.window.onChanged(payload => { if (!payload) return; syncWindowPreferences(payload); applyAccentPalette(); renderChrome(); });
  Promise.all([bridge.readPlan(), bridge.window.state()]).then(([payload, win]) => {
    syncWindowPreferences(win); applyAccentPalette(); applyPlan(payload);
  }).catch(error => { state.error = `读取规划数据失败：${error && error.message ? error.message : '未知错误'}`; renderChrome(); renderContent(); });
})();
