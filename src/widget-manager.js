import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { copyFile, link, mkdir, readFile, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fail } from './store.js';
import { appDirectory, defaultDataRoot } from './paths.js';

const pluginVersion = () => JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const WIDGET_SOURCE = fileURLToPath(new URL('../widget/', import.meta.url));
const STORE_SOURCE = fileURLToPath(new URL('./store.js', import.meta.url));
const VIEW_SOURCE = fileURLToPath(new URL('./view.js', import.meta.url));
const LAUNCH_VBS = fileURLToPath(new URL('../assets/launch-widget.vbs', import.meta.url));
const SHORTCUT_VBS = fileURLToPath(new URL('../assets/create-shortcut.vbs', import.meta.url));
const WIDGET_FILES = ['main.cjs', 'preload.cjs', 'index.html', 'renderer.js', 'styles.css', 'timer-model.cjs', 'dock-policy.cjs', 'quote-model.cjs'];
const DEFAULT_SETTINGS = { autoWithDSH: true, autostart: true };
const windowless = { windowsHide: true };

const exists = path => existsSync(path);

async function linkOrCopy(source, target) {
  if (exists(target)) return;
  await mkdir(dirname(target), { recursive: true });
  try { await link(source, target); } catch { await copyFile(source, target); }
}

function quoted(value) { return `"${String(value).replace(/"/g, '""')}"`; }

/** A .vbs in the Startup folder runs under wscript.exe, so login opens the board without a console. */
function writeStartupScript(file, executable, root) {
  const command = `${quoted(executable)} --data-root=${quoted(root)}`;
  const literal = `"${command.replace(/"/g, '""')}"`;
  const script = [
    'Dim shell',
    'Set shell = CreateObject("WScript.Shell")',
    `shell.Run ${literal}, 0, False`,
    '',
  ].join('\r\n');
  writeFileSync(file, script, 'utf8');
}

export class WidgetManager {
  constructor(root = defaultDataRoot()) {
    this.root = root;
    // Smoke/tests can isolate the installed app directory; normal use always
    // installs one stable executable at %LOCALAPPDATA%\DSH Rising\app.
    this.appDir = process.env.DSH_PLAN_BOARD_APP_DIR || appDirectory();
    this.settingsFile = join(root, 'settings.json');
    this.pidFile = join(root, 'widget.pid');
    this.logFile = join(root, 'widget.log');
    this.lastError = null;
    this._disposed = false;
  }

  dataDirectory() { return this.root; }

  executablePath() { return join(this.appDir, 'PlanBoard.exe'); }

  readSettings() {
    try {
      const parsed = JSON.parse(readFileSync(this.settingsFile, 'utf8'));
      return {
        autoWithDSH: typeof parsed.autoWithDSH === 'boolean' ? parsed.autoWithDSH : DEFAULT_SETTINGS.autoWithDSH,
        autostart: typeof parsed.autostart === 'boolean' ? parsed.autostart : DEFAULT_SETTINGS.autostart,
      };
    } catch { return { ...DEFAULT_SETTINGS }; }
  }

  async writeSettings(settings) {
    await mkdir(this.root, { recursive: true });
    await writeFile(this.settingsFile, JSON.stringify({ ...DEFAULT_SETTINGS, ...settings }, null, 2) + '\n', 'utf8');
  }

  resolveElectron() {
    const bin = process.platform === 'win32' ? 'electron.exe' : 'electron';
    const candidates = [
      process.env.DSH_PLAN_BOARD_ELECTRON,
      process.env.DSH_PET_ELECTRON_PATH,
      join(homedir(), '.dsh', 'electron', bin),
    ].filter(Boolean);
    for (const candidate of candidates) {
      // A stock Electron distribution is needed; DSH's branded executable
      // starts its own main process and cannot host this widget.
      const standalone = exists(join(dirname(candidate), 'resources', 'default_app.asar'));
      if (exists(candidate) && standalone) return candidate;
    }
    if (process.versions.electron && exists(process.execPath) &&
        exists(join(dirname(process.execPath), 'resources', 'default_app.asar'))) return process.execPath;
    return null;
  }

  /**
   * Install one stable, app-owned Electron runtime + app code. The path never
   * changes between DSH upgrades or plugin reinstalls, so desktop/startup
   * shortcuts and the foreground app itself remain valid while DSH is closed.
   */
  async prepareRuntime(explicitExecutable) {
    const sourceExe = explicitExecutable || this.resolveElectron();
    if (!sourceExe || !exists(sourceExe)) {
      throw fail('没有找到独立 Electron 运行环境。请确认 ~/.dsh/electron/electron.exe 存在（安装过桌面宠物插件的机器通常已有），或用 DSH_PLAN_BOARD_ELECTRON 指定一个 stock electron.exe。', 503);
    }
    const electronDir = dirname(sourceExe);
    const targetExe = this.executablePath();
    const appDir = join(this.appDir, 'resources', 'app');
    await mkdir(appDir, { recursive: true });
    const version = pluginVersion();

    const hash = createHash('sha256');
    hash.update([version, sourceExe, statSync(sourceExe).size, statSync(sourceExe).mtimeMs].join('|'));
    for (const file of WIDGET_FILES) {
      const source = join(WIDGET_SOURCE, file);
      hash.update(file).update(readFileSync(source));
      await copyFile(source, join(appDir, file));
    }
    hash.update('store.js').update(readFileSync(STORE_SOURCE));
    await copyFile(STORE_SOURCE, join(appDir, 'store.js'));
    hash.update('view.js').update(readFileSync(VIEW_SOURCE));
    await copyFile(VIEW_SOURCE, join(appDir, 'view.js'));
    await writeFile(join(appDir, 'package.json'), JSON.stringify({
      name: 'dsh-rising-widget', productName: 'DSH Rising', version, private: true, type: 'module', main: 'main.cjs',
    }, null, 2) + '\n', 'utf8');
    await writeFile(join(this.appDir, 'app-runtime.json'), JSON.stringify({ pluginVersion: version, appHash: hash.digest('hex').slice(0, 16), dataRoot: this.root, updatedAt: new Date().toISOString() }, null, 2) + '\n', 'utf8');

    // Reuse the stock Electron files without modifying the source install.
    for (const entry of readdirSync(electronDir, { withFileTypes: true })) {
      if (entry.isFile() && !entry.name.toLowerCase().endsWith('.exe')) {
        await linkOrCopy(join(electronDir, entry.name), join(this.appDir, entry.name));
      }
    }
    const localesSource = join(electronDir, 'locales'); const localesTarget = join(this.appDir, 'locales');
    if (exists(localesSource) && !exists(localesTarget)) {
      try { await symlink(localesSource, localesTarget, 'junction'); } catch { /* optional locales */ }
    }
    await linkOrCopy(sourceExe, targetExe);

    // Keep shortcuts pointing to the stable executable. Tests use an isolated
    // app directory and must not touch the user's real desktop/startup entries.
    if (!process.env.DSH_PLAN_BOARD_APP_DIR) {
      await this.syncAutostart(targetExe);
      await this.createDesktopShortcut(targetExe);
    }
    return { executable: targetExe, runtimeDir: this.appDir };
  }

  startupFile() {
    const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
    return join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'DSH-Rising.vbs');
  }

  legacyStartupFiles() {
    const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
    return [join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'DSH-PlanBoard.vbs')]
      .filter(file => file !== this.startupFile());
  }

  async removeLegacyStartupScripts() {
    for (const file of this.legacyStartupFiles()) {
      if (!exists(file)) continue;
      try { await unlink(file); }
      catch (error) { this.lastError = `清理旧开机启动项失败：${error.message}`; }
    }
  }

  desktopShortcutFile() {
    const desktop = join(process.env.USERPROFILE || homedir(), 'Desktop');
    return join(desktop, 'DSH 日行.lnk');
  }

  legacyDesktopShortcutFile() {
    const desktop = join(process.env.USERPROFILE || homedir(), 'Desktop');
    return join(desktop, 'DSH 规划台.lnk');
  }

  async runWscript(script, args, timeoutMs = 15000) {
    const wscript = join(process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows', 'System32', 'wscript.exe');
    if (!exists(wscript)) throw new Error('没有找到 wscript.exe。');
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(wscript, ['//B', '//Nologo', script, ...args], { ...windowless, stdio: ['ignore', 'pipe', 'pipe'], env });
    let stderr = ''; child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-500); });
    const code = await new Promise(resolve => {
      const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } resolve('timeout'); }, timeoutMs);
      child.once('exit', value => { clearTimeout(timer); resolve(value); });
    });
    if (code !== 0) throw new Error(`wscript 退出码 ${code}${stderr.trim() ? `：${stderr.trim()}` : ''}`);
  }

  async syncAutostart(targetExe) {
    const settings = this.readSettings();
    try {
      if (settings.autostart) {
        if (!targetExe) targetExe = (await this.prepareRuntime()).executable;
        const startup = this.startupFile();
        await mkdir(dirname(startup), { recursive: true });
        writeStartupScript(startup, targetExe, this.root);
      } else {
        const startup = this.startupFile();
        if (exists(startup)) await unlink(startup);
      }
      await this.removeLegacyStartupScripts();
    } catch (error) { this.lastError = `更新开机启动失败：${error.message}`; }
  }

  async createDesktopShortcut(targetExe) {
    try {
      if (!exists(SHORTCUT_VBS)) return;
      await this.runWscript(SHORTCUT_VBS, [targetExe, this.root, this.appDir, 'DSH 日行']);
      const legacy = this.legacyDesktopShortcutFile();
      if (legacy !== this.desktopShortcutFile() && exists(legacy)) {
        try { await unlink(legacy); } catch (error) { this.lastError = `清理旧桌面快捷方式失败：${error.message}`; }
      }
    } catch (error) { this.lastError = `创建桌面快捷方式失败：${error.message}`; }
  }

  async waitRunning(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await this.isRunning()) return true;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    return this.isRunning();
  }

  async launch() {
    if (this._disposed) return { opened: false, error: '插件已卸载。' };
    this.lastError = null;
    try {
      if (await this.isRunning()) return { opened: true, reused: true, alreadyRunning: true };
      const { executable } = await this.prepareRuntime();
      if (!exists(LAUNCH_VBS)) throw fail('桌面挂件的独立启动器缺失（assets/launch-widget.vbs），请重新安装插件。', 503);
      // Only runs after isRunning() returned false. It also removes a widget
      // started from the old runtime path before this upgrade.
      await this.clearStaleHelpers();

      const launchAttempt = async extraArgs => {
        const args = [`/exe:${executable}`, `/root:${this.root}`];
        if (extraArgs.includes('--no-sandbox')) args.push('/nosandbox');
        if (process.env.DSH_PLAN_BOARD_SMOKE_DIR) args.push(`/smoke:${process.env.DSH_PLAN_BOARD_SMOKE_DIR}`);
        // wscript.exe is a GUI-subsystem binary. Its one WMI call starts the
        // stock Electron exe directly; no PowerShell and no console are involved.
        await this.runWscript(LAUNCH_VBS, args);
        return { args: extraArgs, running: await this.waitRunning(9000) };
      };
      let attempt = await launchAttempt([]);
      if (!attempt.running) { await this.clearStaleHelpers(); attempt = await launchAttempt(['--no-sandbox']); }
      if (!attempt.running) throw fail(`桌面挂件未能独立启动，请查看 ${this.logFile}。`, 503);
      return { opened: true, executable, reused: false, sandboxDisabled: attempt.args.includes('--no-sandbox'), independentProcess: true, launchMethod: 'wmi-vbs' };
    } catch (error) { this.lastError = error.message; throw error; }
  }

  async clearStaleHelpers() {
    if (process.platform !== 'win32') return;
    // Only stop our own runtime executables, including the pre-rename install.
    const oldExe = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'DSH PlanBoard', 'app', 'PlanBoard.exe');
    const targets = Array.from(new Set([this.executablePath().toLowerCase(), oldExe.toLowerCase()]));
    const listed = targets.map(item => `'${item.replace(/'/g, "''")}'`).join(',');
    const script = `Get-CimInstance Win32_Process -Filter "Name='PlanBoard.exe'" | Where-Object { $_.ExecutablePath -and @(${listed}) -contains $_.ExecutablePath.ToLower() } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 3000);
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], windowless, () => { clearTimeout(timer); resolve(); });
    });
  }

  async isRunning() {
    try {
      const pid = Number(await readFile(this.pidFile, 'utf8'));
      if (!Number.isSafeInteger(pid) || pid <= 0) return false;
      try { process.kill(pid, 0); return true; } catch { return false; }
    } catch { return false; }
  }

  async status() {
    return {
      platform: process.platform,
      supported: process.platform === 'win32',
      running: await this.isRunning(),
      settings: this.readSettings(),
      autostartFile: this.startupFile(),
      desktopShortcutFile: this.desktopShortcutFile(),
      executable: this.executablePath(),
      dataDirectory: this.root,
      lastError: this.lastError,
      logFile: this.logFile,
    };
  }

  async setSetting(key, value) {
    if (!(key in DEFAULT_SETTINGS) || typeof value !== 'boolean') throw fail('挂件设置参数无效。');
    const settings = this.readSettings();
    settings[key] = value;
    await this.writeSettings(settings);
    if (key === 'autostart') await this.syncAutostart(value ? null : undefined);
    return this.status();
  }

  async handleAction(action, value) {
    if (action === 'open') return this.launch();
    if (action === 'setAutoWithDSH') return this.setSetting('autoWithDSH', Boolean(value));
    if (action === 'setAutostart') return this.setSetting('autostart', Boolean(value));
    if (action === 'status') return this.status();
    throw fail('不支持的挂件操作。');
  }

  dispose() { this._disposed = true; }
}
