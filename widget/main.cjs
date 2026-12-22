const { app, BrowserWindow, Menu, ipcMain, nativeTheme, screen, shell, Notification } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const timerModel = require('./timer-model.cjs');
const quoteModel = require('./quote-model.cjs');
const { shouldStayOnTop } = require('./dock-policy.cjs');

function argument(name, fallback = '') {
  const prefix = `${name}=`;
  const hit = process.argv.slice(1).find(value => value.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

// Desktop shortcuts pass --data-root. Running PlanBoard.exe directly uses the
// app-owned default as well, so the board never depends on DSH being installed.
const DEFAULT_ROOT = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'DSH Rising', 'data');
const DATA_ROOT = argument('--data-root', process.env.DSH_PLAN_BOARD_DATA_ROOT || DEFAULT_ROOT);
const SMOKE_DIR = argument('--smoke-dir', process.env.DSH_PLAN_BOARD_SMOKE_DIR || '');
const PLAN_FILE = path.join(DATA_ROOT, 'plan.json');
const STATE_FILE = path.join(DATA_ROOT, 'widget-state.json');
const BRIDGE_FILE = path.join(DATA_ROOT, 'bridge.json');
const TIMER_FILE = path.join(DATA_ROOT, 'timer.json');
const QUOTES_FILE = path.join(DATA_ROOT, 'quotes.json');
const BOOT_FILE = path.join(DATA_ROOT, 'widget-boot.json');
const QUOTE_REQUEST_FILE = path.join(DATA_ROOT, 'quote-request.json');
const QUOTE_RESPONSE_FILE = path.join(DATA_ROOT, 'quote-response.json');
const QUOTE_REFRESH_TIMEOUT_MS = 120000;
const PID_FILE = path.join(DATA_ROOT, 'widget.pid');
const LOG_FILE = path.join(DATA_ROOT, 'widget.log');
const SCRIPT_DIR = __dirname;
const WINDOW_TITLE = '日行';
const MIN_W = 340;
const MIN_H = 360;
const MAX_W = 700;
const MAX_H = 1000;
const DOCK_ANIM_MS = 150;
const DOCK_REVEAL_EDGE = 3;
const DOCK_HIDE_DELAY = 140;
const DOCK_SETTLE_MS = 140;
const BALL_SIZE = 96;
const BALL_W = 300;
const BALL_H = 132;
const TOOLBAR_KEYS = ['quotes', 'timer', 'appearance', 'settings', 'undo'];

function normalizeToolbarOrder(value) {
  const order = [];
  if (Array.isArray(value)) {
    for (const key of value) {
      if (TOOLBAR_KEYS.includes(key) && !order.includes(key)) order.push(key);
    }
  }
  for (const key of TOOLBAR_KEYS) if (!order.includes(key)) order.push(key);
  return order;
}

app.setName('日行');
app.setAppUserModelId('local.dsh.planboard');
app.setPath('userData', path.join(DATA_ROOT, 'widget-profile'));

function ensureDir() {
  try { fs.mkdirSync(DATA_ROOT, { recursive: true }); } catch { /* reported on first read/write */ }
}

function log(message) {
  try {
    ensureDir();
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${message}\n`);
  } catch { /* logging must never break the widget */ }
}

process.on('uncaughtException', error => {
  log(`uncaughtException: ${error && error.stack || error}`);
  try { app.exit(1); } catch { process.exit(1); }
});
process.on('unhandledRejection', error => {
  log(`unhandledRejection: ${error && error.stack || error}`);
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  let win = null;
  let ballWin = null;
  let ballWinReady = false;
  let settings = null;
  let saveTimer = null;
  let pollTimer = null;
  let geometryTimer = null;
  let timerTicker = null;
  let timerData = timerModel.emptyTimerData();
  let quoteData = quoteModel.emptyQuoteState();
  let widgetBoot = null;
  let quoteJob = null;
  let autoQuoteChecked = false;
  let missedTimerRecord = null;
  let lastRaw = null;
  let lastError = null;
  let lastBridgeSignature = null;
  let themeTimer = null;
  let cleanupTimer = null;
  let quitting = false;
  let storePromise = null;
  let dockMode = 'normal';
  let dockDockedBounds = null;
  let dockExpandedBounds = null;
  let dockLeaveSince = 0;
  let dockAnim = null;
  let ignoreGeometryUntil = 0;
  let dockLastMoveAt = 0;
  let ballExpanded = false;
  let ballCompactBounds = null;
  let ballLeaveSince = 0;
  let ballEngaged = false;
  let ballIgnoreMoveUntil = 0;
  let ballDrag = null;

  function clamp(value, minimum, maximum) {
    return Math.min(Math.max(value, minimum), Math.max(minimum, maximum));
  }

  function pointInRect(point, bounds, margin = 0) {
    return point.x >= bounds.x - margin && point.x <= bounds.x + bounds.width + margin
      && point.y >= bounds.y - margin && point.y <= bounds.y + bounds.height + margin;
  }

  function defaults() {
    return {
      pinned: true, theme: 'system', accent: '', width: 392, height: 620, x: null, y: null,
      defaultHorizon: 'short', promptOnAllSteps: true, edgeDock: true,
      syncOnStartup: true,
      ballMode: false, ballX: null, ballY: null,
      toolbarOrder: [...TOOLBAR_KEYS],
    };
  }

  function loadSettings() {
    const base = defaults();
    try {
      const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      if (typeof raw.pinned === 'boolean') base.pinned = raw.pinned;
      if (['system', 'light', 'dark'].includes(raw.theme)) base.theme = raw.theme;
      if (typeof raw.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.accent)) base.accent = raw.accent;
      if (Number.isFinite(raw.width)) base.width = Math.min(MAX_W, Math.max(MIN_W, Math.round(raw.width)));
      if (Number.isFinite(raw.height)) base.height = Math.min(MAX_H, Math.max(MIN_H, Math.round(raw.height)));
      if (Number.isFinite(raw.x)) base.x = Math.round(raw.x);
      if (Number.isFinite(raw.y)) base.y = Math.round(raw.y);
      if (raw.defaultHorizon === 'short' || raw.defaultHorizon === 'long') base.defaultHorizon = raw.defaultHorizon;
      if (typeof raw.promptOnAllSteps === 'boolean') base.promptOnAllSteps = raw.promptOnAllSteps;
      if (typeof raw.edgeDock === 'boolean') base.edgeDock = raw.edgeDock;
      if (typeof raw.syncOnStartup === 'boolean') base.syncOnStartup = raw.syncOnStartup;
      if (typeof raw.ballMode === 'boolean') base.ballMode = raw.ballMode;
      if (Number.isFinite(raw.ballX)) base.ballX = Math.round(raw.ballX);
      if (Number.isFinite(raw.ballY)) base.ballY = Math.round(raw.ballY);
      base.toolbarOrder = normalizeToolbarOrder(raw.toolbarOrder);
    } catch { /* first run */ }
    return base;
  }

  function persistSettings() {
    try {
      ensureDir();
      const tmp = `${STATE_FILE}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, STATE_FILE);
    } catch (error) {
      log(`save widget state failed: ${error.message}`);
    }
  }

  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      persistSettings();
    }, 300);
  }

  function saveQuoteFile() {
    try {
      ensureDir();
      const tmp = `${QUOTES_FILE}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(quoteData, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, QUOTES_FILE);
    } catch (error) {
      log(`save quotes failed: ${error.message}`);
    }
  }

  function loadQuoteFile() {
    let raw = null;
    try {
      raw = JSON.parse(fs.readFileSync(QUOTES_FILE, 'utf8'));
    } catch { /* first run or unreadable file: start with a fresh pick */ }
    const previous = raw && typeof raw === 'object' ? raw.currentId : null;
    quoteData = quoteModel.normalizeQuoteState(raw);
    const hadCurrent = Boolean(quoteModel.quoteById(quoteData, quoteData.currentId));
    quoteModel.ensureCurrentQuote(quoteData);
    if (!raw || !hadCurrent || quoteData.currentId !== previous) saveQuoteFile();
  }

  function readJsonSafe(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch { return null; }
  }

  function writeJsonAtomic(file, value) {
    ensureDir();
    const tmp = `${file}.${process.pid}.tmp`;
    const text = JSON.stringify(value, null, 2) + '\n';
    fs.writeFileSync(tmp, text, 'utf8');
    try { fs.renameSync(tmp, file); }
    catch {
      try { fs.writeFileSync(file, text, 'utf8'); }
      finally { try { fs.unlinkSync(tmp); } catch { /* already moved or absent */ } }
    }
  }

  function unlinkMatching(file, field, id) {
    try {
      const current = readJsonSafe(file);
      if (current && current[field] === id) fs.unlinkSync(file);
    } catch { /* already gone */ }
  }

  function beginWidgetBoot() {
    const startedAtMs = Date.now();
    widgetBoot = {
      version: 1,
      bootId: randomUUID(),
      pid: process.pid,
      startedAtMs,
      startedAt: new Date(startedAtMs).toISOString(),
    };
    writeJsonAtomic(BOOT_FILE, widgetBoot);
    // Requests from a previous process are stale; each boot gets a new id.
    for (const file of [QUOTE_REQUEST_FILE, QUOTE_RESPONSE_FILE]) {
      try { fs.unlinkSync(file); } catch { /* absent */ }
    }
    log(`widget boot id=${widgetBoot.bootId} startedAt=${widgetBoot.startedAt}`);
  }

  function removeBootFile() {
    try {
      const current = readJsonSafe(BOOT_FILE);
      if (current && widgetBoot && current.bootId === widgetBoot.bootId) fs.unlinkSync(BOOT_FILE);
    } catch { /* already gone */ }
  }

  function quoteRefreshInfo() {
    if (!quoteJob) return { status: 'idle', reason: null, startedAt: null, message: '' };
    return {
      status: quoteJob.status,
      reason: quoteJob.reason || null,
      startedAt: quoteJob.startedAt || null,
      message: quoteJob.message || '',
    };
  }

  function quoteView() {
    const snapshot = quoteModel.quoteSnapshot(quoteData);
    snapshot.meta = quoteModel.refreshMeta(quoteData);
    snapshot.refresh = quoteRefreshInfo();
    return snapshot;
  }

  function broadcastQuotes() {
    sendToAll('quotes:changed', quoteView());
  }

  function applyOfflineQuoteBatch(reason = 'startup', message = '已换了一批新的鼓励语。') {
    const preserved = quoteData.quotes.filter(quote => quote.source === 'custom' || quote.favorite === true);
    const texts = quoteModel.generateDefaultQuotes({ preserved, random: Math.random });
    const seed = `offline-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const result = quoteModel.applyGeneratedQuotes(quoteData, texts, { idSeed: seed });
    saveQuoteFile();
    quoteJob = {
      status: 'done',
      reason,
      requestId: null,
      startedAt: new Date().toISOString(),
      startedAtMs: Date.now(),
      message,
    };
    log(`quotes offline batch current=${quoteData.currentId} generated=${result.generatedCount} preserved=${result.preservedCount} reason=${reason}`);
    return result;
  }

  function startQuoteRequest(reason = 'manual') {
    if (!widgetBoot || (quoteJob && quoteJob.status === 'pending')) return false;
    const id = randomUUID();
    const request = {
      version: 1,
      id,
      reason: reason === 'startup' ? 'startup' : 'manual',
      requestedAt: new Date().toISOString(),
      requesterPid: process.pid,
      requesterBootId: widgetBoot.bootId,
    };
    try { fs.unlinkSync(QUOTE_RESPONSE_FILE); } catch { /* absent */ }
    writeJsonAtomic(QUOTE_REQUEST_FILE, request);
    quoteJob = {
      status: 'pending',
      reason: request.reason,
      requestId: id,
      startedAt: request.requestedAt,
      startedAtMs: Date.now(),
      message: '正在请 DSH 生成 40 句新的鼓励语…',
    };
    log(`quote refresh requested id=${id} reason=${request.reason}`);
    broadcastQuotes();
    return true;
  }

  function checkQuoteJob() {
    if (!quoteJob || quoteJob.status !== 'pending') return false;
    const job = quoteJob;
    const response = readJsonSafe(QUOTE_RESPONSE_FILE);
    if (response && response.requestId === job.requestId && (response.status === 'done' || response.status === 'error')) {
      if (response.status === 'done') {
        try {
          const result = quoteModel.applyGeneratedQuotes(quoteData, response.quotes, { idSeed: `dsh-${Date.now().toString(36)}` });
          saveQuoteFile();
          quoteJob = { ...job, status: 'done', message: '已更新 40 句新的鼓励语。' };
          log(`quote refresh applied id=${job.requestId} current=${quoteData.currentId} generated=${result.generatedCount} preserved=${result.preservedCount}`);
        } catch (error) {
          quoteJob = { ...job, status: 'error', message: '主对话送来的鼓励语没有通过校验，请再点一次换一批。' };
          log(`quote refresh rejected id=${job.requestId}: ${error.message}`);
        }
      } else {
        quoteJob = { ...job, status: 'error', message: response.message || '主对话没能生成新鼓励语，请稍后再试。' };
        log(`quote refresh error id=${job.requestId}: ${response.message || 'unknown'}`);
      }
      unlinkMatching(QUOTE_REQUEST_FILE, 'id', job.requestId);
      unlinkMatching(QUOTE_RESPONSE_FILE, 'requestId', job.requestId);
      broadcastQuotes();
      return true;
    }
    if (Date.now() - job.startedAtMs > QUOTE_REFRESH_TIMEOUT_MS) {
      quoteJob = { ...job, status: 'timeout', message: '等了一会儿没有收到新鼓励语，已保留原来的句子。' };
      unlinkMatching(QUOTE_REQUEST_FILE, 'id', job.requestId);
      log(`quote refresh timeout id=${job.requestId}`);
      broadcastQuotes();
      return true;
    }
    return false;
  }

  function maybeAutoRefreshQuotes(payload) {
    if (autoQuoteChecked || !widgetBoot) return;
    const bridgeState = payload && payload.bridge;
    if (!bridgeState || !bridgeState.connected) return;
    if (quoteData.autoUpdate === false) {
      autoQuoteChecked = true;
      log('quote auto refresh skipped: disabled by preference');
      return;
    }
    const dshStarted = Date.parse(bridgeState.startedAt || '');
    if (!Number.isFinite(dshStarted)) return;
    autoQuoteChecked = true;
    if (dshStarted < widgetBoot.startedAtMs) {
      log(`quote auto refresh: DSH started before widget boot=${widgetBoot.bootId}`);
      startQuoteRequest('startup');
    } else {
      log('quote auto refresh skipped: widget started before DSH; manual refresh only');
    }
  }

  function initialBounds() {
    const primary = screen.getPrimaryDisplay().workArea;
    const width = settings.width;
    const height = settings.height;
    let x = Number.isFinite(settings.x) ? settings.x : primary.x + primary.width - width - 18;
    let y = Number.isFinite(settings.y) ? settings.y : primary.y + 54;
    const displays = screen.getAllDisplays().map(display => display.workArea);
    const visible = displays.some(area =>
      x + width > area.x + 40 && x < area.x + area.width - 40 && y + 32 > area.y && y < area.y + area.height - 32);
    if (!visible) {
      x = primary.x + primary.width - width - 18;
      y = primary.y + 54;
    }
    x = Math.min(Math.max(x, primary.x - width + 100), primary.x + primary.width - 100);
    y = Math.min(Math.max(y, primary.y), primary.y + primary.height - 80);
    if (!Number.isFinite(settings.x) || !visible) {
      x = Math.max(primary.x, Math.min(x, primary.x + primary.width - width));
      y = Math.max(primary.y, Math.min(y, primary.y + primary.height - height));
    }
    return { x, y, width, height };
  }

  function readPlan() {
    let raw;
    try {
      raw = fs.readFileSync(PLAN_FILE, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return { missing: true, data: null, error: null, raw: null };
      return { missing: false, data: null, error: `读取规划数据失败：${error.message}`, raw: null };
    }
    try {
      return { missing: false, data: JSON.parse(raw), error: null, raw };
    } catch {
      return { missing: false, data: null, error: '规划数据暂时无法解析，稍后会自动重试。', raw: null };
    }
  }

  function readPlanForRenderer() {
    const snapshot = readPlan();
    let bridge = null;
    try {
      const raw = JSON.parse(fs.readFileSync(BRIDGE_FILE, 'utf8'));
      const heartbeatMs = Date.parse(raw.heartbeatAt || '');
      bridge = {
        connected: Number.isFinite(heartbeatMs) && Date.now() - heartbeatMs < 45000,
        startedAt: raw.startedAt || null,
        sessionId: raw.sessionId || null,
        heartbeatAt: raw.heartbeatAt || null,
        lastCheckAt: raw.lastCheckAt || null,
        lastCheckOk: raw.lastCheckOk !== false,
        lastCheckMessage: raw.lastCheckMessage || '',
        lastNotifyAt: raw.lastNotifyAt || null,
        lastNotifyOk: raw.lastNotifyOk !== false,
        lastNotifyMessage: raw.lastNotifyMessage || '',
        pid: Number.isSafeInteger(raw.pid) ? raw.pid : null,
      };
    } catch { /* DSH is not running, or has not written a heartbeat yet */ }
    return {
      data: snapshot.data,
      missing: snapshot.missing,
      error: snapshot.error,
      undoCount: Array.isArray(snapshot.data?.undoStack) ? snapshot.data.undoStack.length : 0,
      bridge,
    };
  }

  function pollPlan(force = false) {
    if (!win || win.isDestroyed()) return;
    checkQuoteJob();
    const payload = readPlanForRenderer();
    maybeAutoRefreshQuotes(payload);
    const snapshot = readPlan();
    const bridge = payload.bridge;
    const signature = JSON.stringify(bridge ? [
      bridge.connected, bridge.lastCheckAt, bridge.lastCheckOk, bridge.lastCheckMessage,
      bridge.lastNotifyAt, bridge.lastNotifyOk, bridge.lastNotifyMessage,
    ] : null);
    const rawChanged = force || snapshot.raw !== lastRaw || snapshot.error !== lastError;
    if (!rawChanged && signature === lastBridgeSignature) return;
    lastRaw = snapshot.raw;
    lastError = snapshot.error;
    lastBridgeSignature = signature;
    payload.onlyBridge = !rawChanged;
    sendToAll('plan:update', payload);
  }

  function startPolling() {
    pollPlan(true);
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(() => pollPlan(false), 500);
  }

  function keepOnTop(active) {
    for (const target of [win, ballWin]) {
      if (!target || target.isDestroyed()) continue;
      const top = shouldStayOnTop({ pinned: Boolean(active), dockMode, target: target === win ? 'main' : 'ball' });
      try { target.setAlwaysOnTop(top, 'floating'); } catch (error) { log(`setAlwaysOnTop failed: ${error.message}`); }
    }
  }

  function applyThemeSource() {
    nativeTheme.themeSource = settings.theme === 'system' ? 'system' : settings.theme;
  }

  function settingsSnapshot() {
    return {
      pinned: settings.pinned,
      theme: settings.theme,
      accent: settings.accent || '',
      defaultHorizon: settings.defaultHorizon,
      promptOnAllSteps: settings.promptOnAllSteps !== false,
      version: app.getVersion(),
      edgeDock: settings.edgeDock !== false,
      syncOnStartup: settings.syncOnStartup !== false,
      ballMode: settings.ballMode === true,
      ballExpanded,
      dockMode,
      toolbarOrder: [...settings.toolbarOrder],
    };
  }

  function sendWindowState() {
    sendToAll('window:changed', settingsSnapshot());
  }

  function sendToAll(channel, payload) {
    for (const target of [win, ballWin]) {
      if (target && !target.isDestroyed() && target.webContents && !target.webContents.isDestroyed()) {
        target.webContents.send(channel, payload);
      }
    }
  }

  function setBoundsProgrammatic(bounds) {
    if (!win || win.isDestroyed()) return;
    ignoreGeometryUntil = Date.now() + 350;
    dockLastMoveAt = Date.now();
    win.setBounds(bounds);
  }

  function visibleOnAnyDisplay(bounds) {
    return screen.getAllDisplays().some(display => {
      const area = display.workArea;
      return bounds.x + bounds.width > area.x + 16 && bounds.x < area.x + area.width - 16
        && bounds.y + bounds.height > area.y + 16 && bounds.y < area.y + area.height - 16;
    });
  }

  function rememberNormalBounds(bounds) {
    if (settings.ballMode || dockMode !== 'normal') return;
    settings.x = bounds.x;
    settings.y = bounds.y;
    settings.width = clamp(Math.round(bounds.width), MIN_W, MAX_W);
    settings.height = clamp(Math.round(bounds.height), MIN_H, MAX_H);
  }

  function onGeometryChanged() {
    if (!win || win.isDestroyed()) return;
    if (Date.now() < ignoreGeometryUntil || dockAnim) return;
    dockLastMoveAt = Date.now();
    const bounds = win.getBounds();
    if (settings.ballMode) {
      if (!ballExpanded) {
        settings.ballX = bounds.x;
        settings.ballY = bounds.y;
        ballCompactBounds = { x: bounds.x, y: bounds.y, width: BALL_SIZE, height: BALL_SIZE };
        scheduleSave();
      }
      return;
    }
    if (dockMode === 'peeking') {
      const area = screen.getDisplayMatching(bounds).workArea;
      if (bounds.y > area.y + 12) {
        dockMode = 'normal';
        dockExpandedBounds = null;
        dockDockedBounds = null;
        dockLeaveSince = 0;
        rememberNormalBounds(bounds);
        persistSettings();
        keepOnTop(settings.pinned);
        sendWindowState();
        return;
      }
      dockExpandedBounds = { ...bounds };
      settings.x = bounds.x;
      settings.y = area.y;
      settings.width = bounds.width;
      settings.height = bounds.height;
      scheduleSave();
      return;
    }
    if (dockMode === 'normal') {
      const area = screen.getDisplayMatching(bounds).workArea;
      if (bounds.y > area.y + DOCK_REVEAL_EDGE) rememberNormalBounds(bounds);
      scheduleSave();
    }
  }

  function stopDockAnimation() {
    if (!dockAnim) return;
    clearInterval(dockAnim.timer);
    dockAnim = null;
  }

  /** Slide the full-size window between its on-screen and hidden positions. */
  function animateDockTo(target, mode) {
    if (!win || win.isDestroyed() || !target) return;
    stopDockAnimation();
    const from = win.getBounds();
    const same = ['x', 'y', 'width', 'height'].every(key => from[key] === target[key]);
    if (same) {
      win.setBounds(target);
      ignoreGeometryUntil = Date.now() + 260;
      sendWindowState();
      return;
    }
    const started = Date.now();
    ignoreGeometryUntil = started + DOCK_ANIM_MS + 380;
    const animation = { mode, timer: null };
    dockAnim = animation;
    animation.timer = setInterval(() => {
      if (!win || win.isDestroyed()) { stopDockAnimation(); return; }
      const t = Math.min(1, (Date.now() - started) / DOCK_ANIM_MS);
      const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      const at = key => Math.round(from[key] + (target[key] - from[key]) * eased);
      win.setBounds({ x: at('x'), y: at('y'), width: at('width'), height: at('height') });
      if (t >= 1) {
        stopDockAnimation();
        ignoreGeometryUntil = Date.now() + 280;
        sendWindowState();
      }
    }, 16);
    animation.timer.unref?.();
  }

  function dockWindow() {
    if (!win || win.isDestroyed() || settings.ballMode || dockMode !== 'normal' || dockAnim) return;
    const bounds = win.getBounds();
    const area = screen.getDisplayMatching(bounds).workArea;
    const width = clamp(bounds.width, MIN_W, Math.min(MAX_W, area.width));
    const expanded = {
      x: clamp(bounds.x, area.x, area.x + area.width - width),
      y: area.y,
      width,
      height: clamp(bounds.height, MIN_H, Math.min(MAX_H, area.height)),
    };
    dockExpandedBounds = expanded;
    dockDockedBounds = { ...expanded, y: area.y - expanded.height };
    dockMode = 'docked';
    dockLeaveSince = 0;
    // Docked/peeking windows are always topmost, even when the user had not
    // pinned the board. Otherwise another window would cover the reveal edge.
    keepOnTop(settings.pinned);
    settings.x = expanded.x;
    settings.y = expanded.y;
    settings.width = expanded.width;
    settings.height = expanded.height;
    persistSettings();
    animateDockTo(dockDockedBounds, 'docked');
    log(`dock hidden (offscreen) bounds=${JSON.stringify(dockDockedBounds)}`);
  }

  function peekDock() {
    if (!win || win.isDestroyed() || dockMode !== 'docked' || settings.ballMode || dockAnim) return;
    const area = dockDockedBounds ? screen.getDisplayMatching(dockDockedBounds).workArea : screen.getPrimaryDisplay().workArea;
    const width = clamp((dockExpandedBounds || settings).width || 392, MIN_W, Math.min(MAX_W, area.width));
    const height = clamp((dockExpandedBounds || settings).height || 620, MIN_H, Math.min(MAX_H, area.height));
    const restored = dockExpandedBounds
      ? { ...dockExpandedBounds }
      : { x: clamp(area.x + area.width - width - 18, area.x, area.x + area.width - width), y: area.y, width, height };
    restored.y = area.y;
    restored.x = clamp(restored.x, area.x, area.x + area.width - width);
    restored.width = width;
    restored.height = height;
    dockMode = 'peeking';
    dockLeaveSince = 0;
    animateDockTo(restored, 'peeking');
    log(`dock peek bounds=${JSON.stringify(win.getBounds())}`);
  }

  function dockFromPeek() {
    if (!win || win.isDestroyed() || dockMode !== 'peeking' || dockAnim) return;
    const bounds = win.getBounds();
    const area = screen.getDisplayMatching(bounds).workArea;
    if (bounds.y > area.y + 12) {
      dockMode = 'normal';
      dockDockedBounds = null;
      dockExpandedBounds = null;
      dockLeaveSince = 0;
      rememberNormalBounds(bounds);
      persistSettings();
      keepOnTop(settings.pinned);
      sendWindowState();
      return;
    }
    const expanded = {
      x: clamp(bounds.x, area.x, area.x + area.width - Math.min(bounds.width, area.width)),
      y: area.y,
      width: clamp(bounds.width, MIN_W, Math.min(MAX_W, area.width)),
      height: clamp(bounds.height, MIN_H, Math.min(MAX_H, area.height)),
    };
    dockExpandedBounds = expanded;
    dockDockedBounds = { ...expanded, y: area.y - expanded.height };
    dockMode = 'docked';
    dockLeaveSince = 0;
    keepOnTop(settings.pinned);
    settings.x = expanded.x;
    settings.y = area.y;
    settings.width = expanded.width;
    settings.height = expanded.height;
    persistSettings();
    animateDockTo(dockDockedBounds, 'docked');
    log(`dock hidden again (offscreen) bounds=${JSON.stringify(dockDockedBounds)}`);
  }

  function leaveDocked() {
    if (dockMode === 'normal' || !win || win.isDestroyed()) return;
    stopDockAnimation();
    const from = win.getBounds();
    const area = screen.getDisplayMatching(from).workArea;
    const saved = dockExpandedBounds || {
      x: clamp(settings.x ?? area.x + area.width - 410, area.x, area.x + area.width - MIN_W),
      y: area.y, width: clamp(settings.width || 392, MIN_W, MAX_W), height: clamp(settings.height || 620, MIN_H, MAX_H),
    };
    const restored = { ...saved, y: Math.max(area.y, Math.min(saved.y, area.y + area.height - saved.height)) };
    dockMode = 'normal';
    dockDockedBounds = null;
    dockExpandedBounds = null;
    dockLeaveSince = 0;
    ignoreGeometryUntil = Date.now() + 300;
    keepOnTop(settings.pinned);
    win.setBounds(restored);
    if (!settings.ballMode) {
      rememberNormalBounds(restored);
      persistSettings();
      sendWindowState();
    }
  }

  function initialBallBounds() {
    const area = screen.getDisplayMatching(win ? win.getBounds() : screen.getPrimaryDisplay().workArea).workArea;
    let x = Number.isFinite(settings.ballX) ? settings.ballX : area.x + area.width - BALL_SIZE - 16;
    let y = Number.isFinite(settings.ballY) ? settings.ballY : area.y + 48;
    if (!visibleOnAnyDisplay({ x, y, width: BALL_SIZE, height: BALL_SIZE })) {
      x = area.x + area.width - BALL_SIZE - 16;
      y = area.y + 48;
    }
    x = clamp(x, area.x + 4, area.x + area.width - BALL_SIZE - 4);
    y = clamp(y, area.y + 4, area.y + area.height - BALL_SIZE - 4);
    return { x, y, width: BALL_SIZE, height: BALL_SIZE };
  }

  function showBallWindow() {
    if (!ballWin || ballWin.isDestroyed() || ballWinReady) return;
    ballWinReady = true;
    ballWin.show();
    ballWin.webContents.send('timer:changed', timerView());
    sendWindowState();
    log(`ball window shown pid=${process.pid} bounds=${JSON.stringify(ballWin.getBounds())} version=${app.getVersion()}`);
    if (SMOKE_DIR) {
      const smokeDir = SMOKE_DIR;
      setTimeout(async () => {
        try {
          if (!ballWin || ballWin.isDestroyed()) return;
          fs.mkdirSync(smokeDir, { recursive: true });
          const image = await ballWin.webContents.capturePage();
          fs.writeFileSync(path.join(smokeDir, 'ball.png'), image.toPNG());
          fs.writeFileSync(path.join(smokeDir, 'ball-info.json'), JSON.stringify({
            bounds: ballWin.getBounds(), alwaysOnTop: ballWin.isAlwaysOnTop(), visible: ballWin.isVisible(),
            title: ballWin.getTitle(), dataRoot: DATA_ROOT, version: app.getVersion(), capturedAt: new Date().toISOString(),
          }, null, 2) + '\n');
          log(`smoke ball capture written to ${smokeDir}`);
        } catch (error) { log(`smoke ball capture failed: ${error.message}`); }
      }, 1500).unref?.();
    }
  }

  function createBallWindow() {
    if (ballWin && !ballWin.isDestroyed()) return ballWin;
    const compact = initialBallBounds();
    ballExpanded = false;
    ballEngaged = false;
    ballLeaveSince = 0;
    ballIgnoreMoveUntil = 0;
    ballDrag = null;
    ballWinReady = false;
    ballCompactBounds = { ...compact };
    settings.ballX = compact.x;
    settings.ballY = compact.y;
    ballWin = new BrowserWindow({
      ...compact,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      roundedCorners: false,
      alwaysOnTop: settings.pinned,
      title: '日行 · 悬浮球',
      webPreferences: {
        preload: path.join(SCRIPT_DIR, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    ballWin.setMenuBarVisibility(false);
    keepOnTop(settings.pinned);
    ballWin.loadFile(path.join(SCRIPT_DIR, 'index.html')).catch(error => log(`ball loadFile failed: ${error.message}`));
    ballWin.once('ready-to-show', showBallWindow);
    ballWin.webContents.once('did-finish-load', () => setTimeout(showBallWindow, 120).unref?.());
    ballWin.webContents.on('did-fail-load', (_event, code, description) => log(`ball did-fail-load code=${code} ${description}`));
    ballWin.webContents.on('console-message', (_event, level, message) => { if (level >= 2) log(`ball console level=${level}: ${message}`); });
    ballWin.on('close', event => {
      if (settings.ballMode && !quitting) {
        event.preventDefault();
        exitBallMode();
      }
    });
    ballWin.on('move', () => {
      if (!settings.ballMode || !ballWin || ballWin.isDestroyed()) return;
      if (Date.now() < ballIgnoreMoveUntil) return;
      const bounds = ballWin.getBounds();
      if (ballExpanded) {
        const area = screen.getDisplayMatching(bounds).workArea;
        const anchor = {
          x: clamp(Math.round(bounds.x + (bounds.width - BALL_SIZE) / 2), area.x + 4, area.x + area.width - BALL_SIZE - 4),
          y: clamp(Math.round(bounds.y + (bounds.height - BALL_SIZE) / 2), area.y + 4, area.y + area.height - BALL_SIZE - 4),
          width: BALL_SIZE, height: BALL_SIZE,
        };
        ballCompactBounds = anchor;
        settings.ballX = anchor.x;
        settings.ballY = anchor.y;
      } else {
        ballCompactBounds = { x: bounds.x, y: bounds.y, width: BALL_SIZE, height: BALL_SIZE };
        settings.ballX = bounds.x;
        settings.ballY = bounds.y;
      }
      scheduleSave();
    });
    ballWin.on('closed', () => {
      ballWin = null;
      ballWinReady = false;
      ballExpanded = false;
      ballEngaged = false;
      ballCompactBounds = null;
      ballDrag = null;
    });
    ballWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    ballWin.webContents.on('will-navigate', event => { event.preventDefault(); });
    return ballWin;
  }

  function enterBallMode() {
    if (!win || win.isDestroyed() || settings.ballMode) return;
    if (dockMode !== 'normal') leaveDocked();
    rememberNormalBounds(win.getBounds());
    if (!Number.isFinite(settings.ballX) || !Number.isFinite(settings.ballY)) {
      const compact = initialBallBounds();
      settings.ballX = compact.x;
      settings.ballY = compact.y;
    }
    settings.ballMode = true;
    ballExpanded = false;
    ballEngaged = false;
    ballDrag = null;
    ballIgnoreMoveUntil = 0;
    persistSettings();
    win.hide();
    createBallWindow();
    sendWindowState();
    log(`ball mode on compact=${JSON.stringify(ballCompactBounds)}`);
  }

  function setBallExpanded(expanded) {
    if (!ballWin || ballWin.isDestroyed() || !settings.ballMode || ballExpanded === expanded) return;
    if (expanded) {
      const compact = ballCompactBounds || { x: settings.ballX, y: settings.ballY, width: BALL_SIZE, height: BALL_SIZE };
      ballCompactBounds = compact;
      const area = screen.getDisplayMatching(compact).workArea;
      const width = Math.min(BALL_W, area.width - 8);
      const height = Math.min(BALL_H, area.height - 8);
      let x = compact.x + BALL_SIZE / 2 <= area.x + area.width / 2 ? compact.x : compact.x + BALL_SIZE - width;
      x = clamp(x, area.x + 4, area.x + area.width - width - 4);
      const y = clamp(compact.y + BALL_SIZE / 2 - height / 2, area.y + 4, area.y + area.height - height - 4);
      ballExpanded = true;
      ballEngaged = false;
      ballLeaveSince = 0;
      ballIgnoreMoveUntil = Date.now() + 280;
      ballWin.setBounds({ x, y, width, height });
      sendWindowState();
      log(`ball expand bounds=${JSON.stringify(ballWin.getBounds())}`);
    } else {
      const compact = ballCompactBounds || { x: settings.ballX, y: settings.ballY, width: BALL_SIZE, height: BALL_SIZE };
      const area = screen.getDisplayMatching({ x: compact.x, y: compact.y, width: BALL_SIZE, height: BALL_SIZE }).workArea;
      const landed = {
        x: clamp(Math.round(compact.x), area.x + 4, area.x + area.width - BALL_SIZE - 4),
        y: clamp(Math.round(compact.y), area.y + 4, area.y + area.height - BALL_SIZE - 4),
        width: BALL_SIZE, height: BALL_SIZE,
      };
      ballCompactBounds = landed;
      ballExpanded = false;
      ballEngaged = false;
      ballLeaveSince = 0;
      ballIgnoreMoveUntil = Date.now() + 280;
      ballWin.setBounds(landed);
      settings.ballX = landed.x;
      settings.ballY = landed.y;
      persistSettings();
      sendWindowState();
      log(`ball collapse bounds=${JSON.stringify(ballWin.getBounds())}`);
    }
  }

  function exitBallMode() {
    if (!win || win.isDestroyed() || !settings.ballMode) return;
    settings.ballMode = false;
    ballExpanded = false;
    ballCompactBounds = null;
    ballEngaged = false;
    ballLeaveSince = 0;
    ballDrag = null;
    ballIgnoreMoveUntil = 0;
    const closing = ballWin;
    ballWin = null;
    if (closing && !closing.isDestroyed()) closing.close();
    let width = clamp(settings.width || 392, MIN_W, MAX_W);
    let height = clamp(settings.height || 620, MIN_H, MAX_H);
    let x = Number.isFinite(settings.x) ? settings.x : null;
    let y = Number.isFinite(settings.y) ? settings.y : null;
    if (x === null || y === null || !visibleOnAnyDisplay({ x, y, width, height })) {
      const area = screen.getPrimaryDisplay().workArea;
      width = Math.min(width, area.width);
      height = Math.min(height, area.height);
      x = area.x + area.width - width - 18;
      y = area.y + 48;
    }
    win.setResizable(true);
    win.setMinimumSize(MIN_W, MIN_H);
    win.setMaximumSize(MAX_W, MAX_H);
    setBoundsProgrammatic({ x, y, width, height });
    win.show();
    win.focus();
    keepOnTop(settings.pinned);
    persistSettings();
    sendWindowState();
    log(`ball mode off bounds=${JSON.stringify(win.getBounds())}`);
  }

  function geometryLoop() {
    const point = screen.getCursorScreenPoint();
    if (settings.ballMode) {
      if (!ballWin || ballWin.isDestroyed() || !ballWin.isVisible()) return;
      if (ballDrag) return;
      const bounds = ballWin.getBounds();
      if (!ballExpanded) {
        ballEngaged = false;
        ballLeaveSince = 0;
        return;
      }
      if (pointInRect(point, bounds, 2)) {
        ballEngaged = true;
        ballLeaveSince = 0;
      } else if (ballEngaged && !ballLeaveSince) {
        ballLeaveSince = Date.now();
      } else if (ballEngaged && Date.now() - ballLeaveSince > 380) {
        setBallExpanded(false);
      }
      return;
    }
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    if (!settings.edgeDock) return;
    if (dockAnim) return;
    if (dockMode === 'normal') {
      const bounds = win.getBounds();
      const area = screen.getDisplayMatching(bounds).workArea;
      const settled = Date.now() - dockLastMoveAt >= DOCK_SETTLE_MS;
      const pointerOutside = !pointInRect(point, bounds, 2);
      if (bounds.y <= area.y + DOCK_REVEAL_EDGE && Date.now() >= ignoreGeometryUntil && settled && pointerOutside) {
        dockWindow();
      }
    } else if (dockMode === 'docked' && dockExpandedBounds) {
      const area = screen.getDisplayMatching(dockExpandedBounds).workArea;
      const hot = {
        x: dockExpandedBounds.x,
        y: area.y,
        width: dockExpandedBounds.width,
        height: DOCK_REVEAL_EDGE,
      };
      if (pointInRect(point, hot, 0)) peekDock();
    } else if (dockMode === 'peeking') {
      const bounds = win.getBounds();
      if (pointInRect(point, bounds, 4)) {
        dockLeaveSince = 0;
      } else if (!dockLeaveSince) {
        dockLeaveSince = Date.now();
      } else if (Date.now() - dockLeaveSince > DOCK_HIDE_DELAY && Date.now() >= ignoreGeometryUntil) {
        dockFromPeek();
      }
    }
  }

  function planStore() {
    if (!storePromise) {
      storePromise = import(pathToFileURL(path.join(SCRIPT_DIR, 'store.js')).href).then(({ PlanStore }) => new PlanStore(PLAN_FILE));
      storePromise.catch(() => { storePromise = null; });
    }
    return storePromise;
  }

  async function runCleanup(trigger) {
    try {
      const store = await planStore();
      const result = await store.pruneCompleted({ trigger });
      if (result.removedCount) {
        log(`cleanup removed=${result.removedCount} trigger=${trigger} titles=${result.removed.map(item => item.title).join(' | ')}`);
        pollPlan(true);
      }
      return result;
    } catch (error) {
      log(`cleanup failed: ${error && error.message || error}`);
      return null;
    }
  }

  function createWindow() {
    const bounds = initialBounds();
    win = new BrowserWindow({
      ...bounds,
      minWidth: MIN_W,
      minHeight: MIN_H,
      maxWidth: MAX_W,
      maxHeight: MAX_H,
      show: false,
      frame: false,
      backgroundColor: '#F6F2E9',
      title: WINDOW_TITLE,
      roundedCorners: true,
      maximizable: false,
      fullscreenable: false,
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(SCRIPT_DIR, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    win.setMenuBarVisibility(false);
    applyThemeSource();
    keepOnTop(settings.pinned);
    let revealed = false;
    const reveal = () => {
      if (revealed || !win || win.isDestroyed()) return;
      revealed = true;
      if (!settings.ballMode) win.show();
      startPolling();
      sendToAll('timer:changed', timerView());
      if (missedTimerRecord) {
        const record = missedTimerRecord;
        missedTimerRecord = null;
        setTimeout(() => {
          sendToAll('timer:completed', record);
          notifyTimerFinished(record);
          void recordTimerDailyCheckin(record);
        }, 800).unref?.();
      }
      log(`window shown pid=${process.pid} bounds=${JSON.stringify(win.getBounds())}`);
      if (SMOKE_DIR) {
        // Opt-in diagnostic capture used only by local packaging smoke tests.
        const smokeDir = SMOKE_DIR;
        setTimeout(async () => {
          try {
            if (!win || win.isDestroyed()) return;
            fs.mkdirSync(smokeDir, { recursive: true });
            const image = await win.webContents.capturePage();
            fs.writeFileSync(path.join(smokeDir, 'widget.png'), image.toPNG());
            fs.writeFileSync(path.join(smokeDir, 'widget-info.json'), JSON.stringify({
              bounds: win.getBounds(),
              alwaysOnTop: win.isAlwaysOnTop(),
              visible: win.isVisible(),
              title: win.getTitle(),
              url: win.webContents.getURL(),
              dataRoot: DATA_ROOT,
              capturedAt: new Date().toISOString(),
            }, null, 2) + '\n');
            log(`smoke capture written to ${smokeDir}`);
          } catch (error) {
            log(`smoke capture failed: ${error.message}`);
          }
        }, 1500).unref?.();
      }
    };
    win.loadFile(path.join(SCRIPT_DIR, 'index.html')).catch(error => log(`loadFile failed: ${error.message}`));
    win.once('ready-to-show', reveal);
    // Some Windows sessions do not emit ready-to-show for hidden frameless windows.
    win.webContents.once('did-finish-load', () => setTimeout(reveal, 120).unref?.());
    win.webContents.on('did-fail-load', (_event, code, description) => log(`did-fail-load code=${code} ${description}`));
    win.webContents.on('console-message', (_event, level, message) => {
      if (level >= 2) log(`renderer console level=${level}: ${message}`);
    });
    win.on('move', onGeometryChanged);
    win.on('resize', onGeometryChanged);
    win.on('close', () => {
      if (win && !win.isDestroyed() && settings) {
        if (settings.ballMode) {
          const compact = ballCompactBounds || win.getBounds();
          settings.ballX = compact.x;
          settings.ballY = compact.y;
        } else if (dockMode === 'normal') {
          rememberNormalBounds(win.getBounds());
        }
      }
      persistSettings();
    });
    win.on('closed', () => { win = null; });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => { event.preventDefault(); });
    win.webContents.on('render-process-gone', (_event, details) => {
      log(`renderer gone: ${details.reason} (${details.exitCode})`);
    });
    try {
      // Reassert topmost so other topmost windows cannot silently cover the board.
      themeTimer = setInterval(() => {
        if (!win || win.isDestroyed()) return;
        if (!settings.pinned && dockMode === 'normal') return;
        keepOnTop(settings.pinned);
      }, 3000);
    } catch { /* periodic reassertion is best-effort */ }
  }

  function writePid() {
    try {
      ensureDir();
      fs.writeFileSync(PID_FILE, String(process.pid), 'utf8');
    } catch (error) {
      log(`write pid failed: ${error.message}`);
    }
  }

  function loadTimerFile() {
    let raw = null;
    try {
      const contents = fs.readFileSync(TIMER_FILE, 'utf8');
      raw = JSON.parse(contents);
    } catch (error) {
      if (error.code !== 'ENOENT') log(`timer file reset: ${error.message}`);
    }
    timerData = timerModel.normalizeTimerData(raw);
    try {
      const finished = timerModel.tickTimer(timerData, Date.now());
      if (finished) {
        missedTimerRecord = finished.record;
        saveTimerFile();
        log(`timer auto completed on load id=${finished.record.id}`);
      }
    } catch (error) {
      log(`timer load tick failed: ${error.message}`);
    }
  }

  function saveTimerFile() {
    try {
      ensureDir();
      const tmp = `${TIMER_FILE}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(timerData, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, TIMER_FILE);
    } catch (error) {
      log(`save timer failed: ${error.message}`);
    }
  }

  function timerView() {
    return timerModel.timerSnapshot(timerData, Date.now());
  }

  function broadcastTimer() {
    sendToAll('timer:changed', timerView());
  }

  function timerLabel(record) {
    return record.label || '专注计时';
  }

  function localDateKey(ms) {
    const date = new Date(ms);
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${date.getFullYear()}-${month}-${day}`;
  }

  // A linked pomodoro/countdown can also count as the day's check-in. Keep this
  // best-effort: timer history must still be saved if the plan changed meanwhile.
  async function recordTimerDailyCheckin(record) {
    if (!record || !record.dailyCheckin || !record.goalId) return false;
    try {
      const store = await planStore();
      const data = await store.load();
      const goal = data.goals.find(item => item.id === record.goalId);
      if (!goal || goal.horizon !== 'long' || !['active', 'paused'].includes(goal.status)) return false;
      let version = goal.version;
      let enabled = false;
      if (!goal.checkin || !goal.checkin.enabled) {
        const result = await store.mutateUi('checkin.enable', { goalId: goal.id, expectedVersion: version });
        version = result.checkin.version;
        enabled = true;
      }
      const date = localDateKey(record.endedAt);
      await store.mutateUi('checkin.set', { goalId: goal.id, expectedVersion: version, checked: true, date });
      log(`timer daily checkin recorded goal=${goal.id} date=${date} id=${record.id} enabled=${enabled}`);
      pollPlan(true);
      return true;
    } catch (error) {
      log(`timer daily checkin failed goal=${record.goalId}: ${error && error.message || error}`);
      return false;
    }
  }

  function notifyTimerFinished(record) {
    if (SMOKE_DIR) return;
    try {
      if (typeof Notification === 'function' && Notification.isSupported()) {
        const minutes = Math.max(1, Math.round(record.durationSec / 60));
        new Notification({ title: '计时完成', body: `${timerLabel(record)} · ${minutes} 分钟` }).show();
      }
    } catch (error) {
      log(`timer notification failed: ${error.message}`);
    }
  }

  function tickTimers() {
    if (!win || win.isDestroyed()) return;
    const finished = timerModel.tickTimer(timerData, Date.now());
    if (!finished) return;
    saveTimerFile();
    broadcastTimer();
    sendToAll('timer:completed', finished.record);
    notifyTimerFinished(finished.record);
    void recordTimerDailyCheckin(finished.record);
    log(`timer auto completed id=${finished.record.id} duration=${finished.record.durationSec}s`);
  }

  function startTimerTicker() {
    if (timerTicker) clearInterval(timerTicker);
    timerTicker = setInterval(tickTimers, 250);
    timerTicker.unref?.();
  }

  function timerFailure(error) {
    return { ok: false, error: error && error.message ? error.message : '计时操作失败。', snapshot: timerView() };
  }

  function cleanup() {
    if (quitting) return;
    quitting = true;
    if (saveTimer) clearTimeout(saveTimer);
    if (pollTimer) clearInterval(pollTimer);
    if (geometryTimer) clearInterval(geometryTimer);
    if (timerTicker) clearInterval(timerTicker);
    if (dockAnim) clearInterval(dockAnim.timer);
    if (themeTimer) clearInterval(themeTimer);
    if (cleanupTimer) clearInterval(cleanupTimer);
    if (settings) persistSettings();
    if (quoteJob && quoteJob.status === 'pending') unlinkMatching(QUOTE_REQUEST_FILE, 'id', quoteJob.requestId);
    removeBootFile();
    try {
      if (Number(fs.readFileSync(PID_FILE, 'utf8')) === process.pid) fs.unlinkSync(PID_FILE);
    } catch { /* nothing to clean */ }
  }

  app.on('second-instance', () => {
    if (!win || win.isDestroyed()) return;
    if (settings.ballMode) exitBallMode();
    if (dockMode !== 'normal') leaveDocked();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    pollPlan(true);
  });
  app.on('before-quit', cleanup);
  app.on('window-all-closed', () => app.quit());
  process.on('exit', cleanup);

  ipcMain.handle('plan:read', () => readPlanForRenderer());
  ipcMain.handle('plan:action', async (_event, action, args) => {
    try {
      const store = await planStore();
      await store.mutateUi(String(action || ''), args && typeof args === 'object' ? args : {});
      // Push this write immediately and update the poll cache in the same step.
      // Without that, the next 500 ms poll sees the new file as an unseen change
      // and re-renders the whole board a second time, which can swallow clicks
      // or interrupt a toolbar press that is still being held.
      pollPlan(true);
      return { ok: true, snapshot: readPlanForRenderer() };
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : '保存失败，请重试。', snapshot: readPlanForRenderer() };
    }
  });
  ipcMain.handle('plan:undo', async () => {
    try {
      const store = await planStore();
      await store.undo('ui');
      pollPlan(true);
      return { ok: true, snapshot: readPlanForRenderer() };
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : '没有可以撤销的操作。', snapshot: readPlanForRenderer() };
    }
  });
  ipcMain.handle('timer:get', () => timerView());
  ipcMain.handle('timer:start', (_event, options) => {
    try {
      const snapshot = timerModel.startTimer(timerData, options && typeof options === 'object' ? options : {}, Date.now());
      saveTimerFile();
      broadcastTimer();
      return { ok: true, snapshot };
    } catch (error) { return timerFailure(error); }
  });
  ipcMain.handle('timer:pause', () => {
    try {
      const snapshot = timerModel.pauseTimer(timerData, Date.now());
      saveTimerFile();
      broadcastTimer();
      return { ok: true, snapshot };
    } catch (error) { return timerFailure(error); }
  });
  ipcMain.handle('timer:resume', () => {
    try {
      const snapshot = timerModel.resumeTimer(timerData, Date.now());
      saveTimerFile();
      broadcastTimer();
      return { ok: true, snapshot };
    } catch (error) { return timerFailure(error); }
  });
  ipcMain.handle('timer:finish', async () => {
    try {
      const result = timerModel.finishTimer(timerData, Date.now());
      saveTimerFile();
      broadcastTimer();
      await recordTimerDailyCheckin(result.record);
      return { ok: true, snapshot: timerView(), record: result.record };
    } catch (error) { return timerFailure(error); }
  });
  ipcMain.handle('timer:cancel', () => {
    try {
      const result = timerModel.cancelTimer(timerData, Date.now());
      saveTimerFile();
      broadcastTimer();
      return { ok: true, snapshot: result.snapshot, cancelled: result.cancelled };
    } catch (error) { return timerFailure(error); }
  });
  ipcMain.handle('timer:history-delete', (_event, id) => {
    try {
      const result = timerModel.deleteHistory(timerData, String(id || ''));
      saveTimerFile();
      broadcastTimer();
      return { ok: true, snapshot: timerView(), deleted: result.record };
    } catch (error) { return timerFailure(error); }
  });
  ipcMain.handle('timer:history-clear', () => {
    try {
      const result = timerModel.clearHistory(timerData);
      saveTimerFile();
      broadcastTimer();
      return { ok: true, removedCount: result.removedCount, snapshot: timerView() };
    } catch (error) { return timerFailure(error); }
  });
  ipcMain.handle('quotes:get', () => quoteView());
  ipcMain.handle('quotes:next', (_event, reason) => {
    try {
      const result = quoteModel.nextQuote(quoteData, reason === 'reconnect' ? 'reconnect' : 'manual');
      if (result.changed) saveQuoteFile();
      broadcastQuotes();
      return { ok: true, changed: result.changed, snapshot: quoteView() };
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : '切换鼓励语失败。' };
    }
  });
  ipcMain.handle('quotes:pick', (_event, id) => {
    try {
      const result = quoteModel.pickQuote(quoteData, String(id || ''));
      if (result.changed) saveQuoteFile();
      broadcastQuotes();
      return { ok: true, changed: result.changed, snapshot: quoteView() };
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : '选择鼓励语失败。' };
    }
  });
  ipcMain.handle('quotes:favorite', (_event, id) => {
    try {
      const result = quoteModel.toggleFavorite(quoteData, String(id || ''));
      saveQuoteFile();
      broadcastQuotes();
      return { ok: true, favorite: result.favorite, quote: result.quote, snapshot: quoteView() };
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : '收藏鼓励语失败。' };
    }
  });
  ipcMain.handle('quotes:auto-update', (_event, enabled) => {
    const snapshot = quoteModel.setAutoUpdate(quoteData, enabled === true);
    saveQuoteFile();
    broadcastQuotes();
    return { ok: true, snapshot: quoteView() };
  });
  ipcMain.handle('quotes:custom-add', (_event, text) => {
    try {
      const result = quoteModel.addCustomQuote(quoteData, String(text || ''));
      saveQuoteFile();
      broadcastQuotes();
      return { ok: true, quote: result.quote, snapshot: quoteView() };
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : '保存自己的鼓励语失败。' };
    }
  });
  ipcMain.handle('quotes:refresh', () => {
    try {
      if (quoteJob && quoteJob.status === 'pending') {
        return { ok: false, error: quoteJob.message || '正在换一批，请稍等。', snapshot: quoteView() };
      }
      const payload = readPlanForRenderer();
      if (payload.bridge && payload.bridge.connected) {
        if (!startQuoteRequest('manual')) {
          return { ok: false, error: '正在换一批，请稍等。', snapshot: quoteView() };
        }
        return { ok: true, pending: true, snapshot: quoteView() };
      }
      const result = applyOfflineQuoteBatch('manual', '未连接 DSH：已在本机离线生成 40 句新的鼓励语。');
      broadcastQuotes();
      return { ok: true, offline: true, snapshot: quoteView(), generatedCount: result.generatedCount, preservedCount: result.preservedCount };
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : '换一批失败，请稍后再试。', snapshot: quoteView() };
    }
  });
  ipcMain.handle('cache:clear', async (_event, options) => {
    const choice = options && typeof options === 'object' ? options : {};
    const removed = { timerHistory: 0, undoStack: 0, history: 0, logs: false };
    const errors = [];
    if (choice.timerHistory === true) {
      try {
        removed.timerHistory = timerModel.clearHistory(timerData).removedCount;
        saveTimerFile();
        broadcastTimer();
      } catch (error) { errors.push(`计时记录：${error && error.message || '清除失败。'}`); }
    }
    let snapshot = readPlanForRenderer();
    if (choice.undoStack === true || choice.history === true) {
      try {
        const store = await planStore();
        const result = await store.clearCache({ undoStack: choice.undoStack === true, history: choice.history === true });
        removed.undoStack = result.removed.undoStack;
        removed.history = result.removed.history;
        pollPlan(true);
        snapshot = readPlanForRenderer();
      } catch (error) { errors.push(`规划缓存：${error && error.message || '清除失败。'}`); }
    }
    if (choice.logs === true) {
      try {
        fs.writeFileSync(LOG_FILE, '');
        removed.logs = true;
      } catch (error) { errors.push(`运行日志：${error && error.message || '清除失败。'}`); }
    }
    return { ok: errors.length === 0, removed, errors, snapshot, timer: timerView() };
  });
  ipcMain.handle('window:state', () => settingsSnapshot());
  ipcMain.handle('window:appearance', (_event, patch) => {
    if (patch && ['system', 'light', 'dark'].includes(patch.theme)) {
      settings.theme = patch.theme;
      applyThemeSource();
    }
    if (patch && typeof patch.accent === 'string') {
      settings.accent = /^#[0-9a-fA-F]{6}$/.test(patch.accent) ? patch.accent : '';
    }
    persistSettings();
    sendWindowState();
    return settingsSnapshot();
  });
  ipcMain.handle('window:preferences', (_event, patch) => {
    if (patch && (patch.defaultHorizon === 'short' || patch.defaultHorizon === 'long')) {
      settings.defaultHorizon = patch.defaultHorizon;
    }
    if (patch && typeof patch.promptOnAllSteps === 'boolean') {
      settings.promptOnAllSteps = patch.promptOnAllSteps;
    }
    if (patch && typeof patch.edgeDock === 'boolean') {
      settings.edgeDock = patch.edgeDock;
      if (!patch.edgeDock && dockMode !== 'normal') leaveDocked();
    }
    if (patch && typeof patch.syncOnStartup === 'boolean') settings.syncOnStartup = patch.syncOnStartup;
    if (patch && Array.isArray(patch.toolbarOrder)) settings.toolbarOrder = normalizeToolbarOrder(patch.toolbarOrder);
    persistSettings();
    sendWindowState();
    return settingsSnapshot();
  });
  ipcMain.handle('window:open-data-folder', async () => {
    ensureDir();
    try {
      const error = await shell.openPath(DATA_ROOT);
      return { ok: !error, error: error || '' };
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : '无法打开数据文件夹。' };
    }
  });
  ipcMain.handle('window:pin', () => {
    settings.pinned = !settings.pinned;
    keepOnTop(settings.pinned);
    persistSettings();
    sendWindowState();
    return settingsSnapshot();
  });
  ipcMain.handle('window:cycle-theme', () => {
    const order = ['system', 'light', 'dark'];
    settings.theme = order[(order.indexOf(settings.theme) + 1) % order.length];
    applyThemeSource();
    persistSettings();
    sendWindowState();
    return settingsSnapshot();
  });
  ipcMain.handle('window:set-ball', (_event, payload) => {
    const enabled = payload && typeof payload === 'object' ? Boolean(payload.enabled) : Boolean(payload);
    if (enabled) enterBallMode(); else exitBallMode();
    return settingsSnapshot();
  });
  ipcMain.handle('window:ball-toggle', () => {
    if (settings.ballMode) setBallExpanded(!ballExpanded);
    return settingsSnapshot();
  });
  ipcMain.handle('window:ball-drag', (_event, phase) => {
    if (!ballWin || ballWin.isDestroyed() || !settings.ballMode) return { ok: false };
    if (phase === 'start') {
      if (ballExpanded) return { ok: false };
      const bounds = ballWin.getBounds();
      const cursor = screen.getCursorScreenPoint();
      ballDrag = { cursorX: cursor.x, cursorY: cursor.y, x: bounds.x, y: bounds.y };
      ballEngaged = false;
      ballLeaveSince = 0;
      return { ok: true };
    }
    if (phase === 'move') {
      if (!ballDrag) return { ok: false };
      const cursor = screen.getCursorScreenPoint();
      const area = screen.getDisplayMatching({ x: ballDrag.x, y: ballDrag.y, width: BALL_SIZE, height: BALL_SIZE }).workArea;
      const x = clamp(ballDrag.x + cursor.x - ballDrag.cursorX, area.x + 4, area.x + area.width - BALL_SIZE - 4);
      const y = clamp(ballDrag.y + cursor.y - ballDrag.cursorY, area.y + 4, area.y + area.height - BALL_SIZE - 4);
      ballWin.setBounds({ x, y, width: BALL_SIZE, height: BALL_SIZE });
      ballCompactBounds = { x, y, width: BALL_SIZE, height: BALL_SIZE };
      settings.ballX = x;
      settings.ballY = y;
      ballEngaged = false;
      ballLeaveSince = 0;
      return { ok: true, x, y };
    }
    if (phase === 'end') {
      if (ballDrag) {
        ballDrag = null;
        persistSettings();
      }
      return { ok: true };
    }
    return { ok: false };
  });
  ipcMain.handle('window:minimize', () => { if (win && !win.isDestroyed()) win.minimize(); });
  ipcMain.handle('window:close', () => { if (win && !win.isDestroyed()) win.close(); });

  app.whenReady().then(() => {
    ensureDir();
    beginWidgetBoot();
    settings = loadSettings();
    loadTimerFile();
    loadQuoteFile();
    const startupBridge = readPlanForRenderer().bridge;
    const dshStarted = Date.parse(startupBridge?.startedAt || '');
    if (startupBridge?.connected && Number.isFinite(dshStarted) && dshStarted < widgetBoot.startedAtMs) {
      // DSH is already up: let its startup check request the DSH batch instead
      // of replacing the list twice in quick succession.
      log('quote startup refresh deferred to running DSH');
    } else {
      applyOfflineQuoteBatch('startup', '未连接 DSH：已在本机离线生成 40 句新的鼓励语。');
    }
    Menu.setApplicationMenu(null);
    const startInBall = settings.ballMode === true;
    settings.ballMode = false;
    createWindow();
    if (startInBall) enterBallMode();
    writePid();
    startTimerTicker();
    geometryTimer = setInterval(geometryLoop, 60);
    geometryTimer.unref?.();
    log(`widget started pid=${process.pid} root=${DATA_ROOT} version=${app.getVersion()} ball=${settings.ballMode} edgeDock=${settings.edgeDock}`);
    // A standalone board must stay tidy even if DSH is never opened.
    runCleanup('widget-startup');
    cleanupTimer = setInterval(() => { runCleanup('widget-timer'); }, 6 * 60 * 60 * 1000);
    cleanupTimer.unref?.();
  }).catch(error => {
    log(`startup failed: ${error && error.stack || error}`);
    app.exit(1);
  });
}

process.on('SIGTERM', () => { try { app.quit(); } catch { process.exit(0); } });
