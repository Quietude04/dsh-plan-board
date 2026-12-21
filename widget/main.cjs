const { app, BrowserWindow, Menu, ipcMain, nativeTheme, screen, shell } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

function argument(name, fallback = '') {
  const prefix = `${name}=`;
  const hit = process.argv.slice(1).find(value => value.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

// Desktop shortcuts pass --data-root. Running PlanBoard.exe directly uses the
// app-owned default as well, so the board never depends on DSH being installed.
const DEFAULT_ROOT = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'DSH PlanBoard', 'data');
const DATA_ROOT = argument('--data-root', process.env.DSH_PLAN_BOARD_DATA_ROOT || DEFAULT_ROOT);
const SMOKE_DIR = argument('--smoke-dir', process.env.DSH_PLAN_BOARD_SMOKE_DIR || '');
const PLAN_FILE = path.join(DATA_ROOT, 'plan.json');
const STATE_FILE = path.join(DATA_ROOT, 'widget-state.json');
const BRIDGE_FILE = path.join(DATA_ROOT, 'bridge.json');
const PID_FILE = path.join(DATA_ROOT, 'widget.pid');
const LOG_FILE = path.join(DATA_ROOT, 'widget.log');
const SCRIPT_DIR = __dirname;
const WINDOW_TITLE = '规划台';

app.disableHardwareAcceleration();
app.setName('DSH PlanBoard');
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
  let settings = null;
  let saveTimer = null;
  let pollTimer = null;
  let lastRaw = null;
  let lastError = null;
  let lastBridgeSignature = null;
  let themeTimer = null;
  let cleanupTimer = null;
  let quitting = false;
  let storePromise = null;

  function defaults() {
    return { pinned: true, theme: 'system', accent: '', width: 392, height: 620, x: null, y: null, defaultHorizon: 'short', promptOnAllSteps: true };
  }

  function loadSettings() {
    const base = defaults();
    try {
      const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      if (typeof raw.pinned === 'boolean') base.pinned = raw.pinned;
      if (['system', 'light', 'dark'].includes(raw.theme)) base.theme = raw.theme;
      if (typeof raw.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.accent)) base.accent = raw.accent;
      if (Number.isFinite(raw.width)) base.width = Math.min(700, Math.max(340, Math.round(raw.width)));
      if (Number.isFinite(raw.height)) base.height = Math.min(1000, Math.max(360, Math.round(raw.height)));
      if (Number.isFinite(raw.x)) base.x = Math.round(raw.x);
      if (Number.isFinite(raw.y)) base.y = Math.round(raw.y);
      if (raw.defaultHorizon === 'short' || raw.defaultHorizon === 'long') base.defaultHorizon = raw.defaultHorizon;
      if (typeof raw.promptOnAllSteps === 'boolean') base.promptOnAllSteps = raw.promptOnAllSteps;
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
    if (!win || win.isDestroyed()) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      if (!win || win.isDestroyed()) return;
      const bounds = win.getBounds();
      Object.assign(settings, bounds);
    }, 250);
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
    // Keep the window inside the primary work area when restoring from a different layout.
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
    const payload = readPlanForRenderer();
    // The bridge heartbeat changes every five seconds, but only meaningful
    // connection/check fields should repaint the window.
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
    win.webContents.send('plan:update', payload);
  }

  function startPolling() {
    pollPlan(true);
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(() => pollPlan(false), 500);
  }

  function keepOnTop(active) {
    if (!win || win.isDestroyed()) return;
    try { win.setAlwaysOnTop(Boolean(active), 'floating'); } catch (error) { log(`setAlwaysOnTop failed: ${error.message}`); }
  }

  function applyThemeSource() {
    nativeTheme.themeSource = settings.theme === 'system' ? 'system' : settings.theme;
  }

  function sendWindowState() {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('window:changed', settingsSnapshot());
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

  function settingsSnapshot() {
    return {
      pinned: settings.pinned,
      theme: settings.theme,
      accent: settings.accent || '',
      defaultHorizon: settings.defaultHorizon,
      promptOnAllSteps: settings.promptOnAllSteps !== false,
      version: app.getVersion(),
    };
  }

  function createWindow() {
    const bounds = initialBounds();
    win = new BrowserWindow({
      ...bounds,
      minWidth: 340,
      minHeight: 360,
      maxWidth: 700,
      maxHeight: 1000,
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
      win.show();
      startPolling();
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
    win.on('move', () => { scheduleSave(); if (win && !win.isDestroyed()) Object.assign(settings, win.getBounds()); });
    win.on('resize', () => { scheduleSave(); if (win && !win.isDestroyed()) Object.assign(settings, win.getBounds()); });
    win.on('close', () => {
      if (win && !win.isDestroyed()) Object.assign(settings, win.getBounds());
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
        if (!win || win.isDestroyed() || !settings.pinned) return;
        keepOnTop(true);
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

  function cleanup() {
    if (quitting) return;
    quitting = true;
    if (saveTimer) clearTimeout(saveTimer);
    if (pollTimer) clearInterval(pollTimer);
    if (themeTimer) clearInterval(themeTimer);
    if (cleanupTimer) clearInterval(cleanupTimer);
    if (settings) persistSettings();
    try {
      if (Number(fs.readFileSync(PID_FILE, 'utf8')) === process.pid) fs.unlinkSync(PID_FILE);
    } catch { /* nothing to clean */ }
  }

  app.on('second-instance', () => {
    if (!win || win.isDestroyed()) return;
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
      const snapshot = readPlanForRenderer();
      if (win && !win.isDestroyed()) win.webContents.send('plan:update', snapshot);
      return { ok: true, snapshot };
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : '保存失败，请重试。', snapshot: readPlanForRenderer() };
    }
  });
  ipcMain.handle('plan:undo', async () => {
    try {
      const store = await planStore();
      await store.undo('ui');
      const snapshot = readPlanForRenderer();
      if (win && !win.isDestroyed()) win.webContents.send('plan:update', snapshot);
      return { ok: true, snapshot };
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : '没有可以撤销的操作。', snapshot: readPlanForRenderer() };
    }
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
  ipcMain.handle('window:minimize', () => { if (win && !win.isDestroyed()) win.minimize(); });
  ipcMain.handle('window:close', () => { if (win && !win.isDestroyed()) win.close(); });

  app.whenReady().then(() => {
    ensureDir();
    settings = loadSettings();
    Menu.setApplicationMenu(null);
    createWindow();
    writePid();
    log(`widget started pid=${process.pid} root=${DATA_ROOT}`);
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
