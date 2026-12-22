import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** The desktop app owns its data, so uninstalling or resetting DSH cannot remove it. */
export function defaultDataRoot(env = process.env, home = homedir()) {
  const appData = env.APPDATA || join(home, 'AppData', 'Roaming');
  return join(appData, 'DSH Rising', 'data');
}

/** Folder used by releases before the public rename to dsh-rising. */
export function previousDataRoot(env = process.env, home = homedir()) {
  const appData = env.APPDATA || join(home, 'AppData', 'Roaming');
  return join(appData, 'DSH PlanBoard', 'data');
}

export function legacyDataRoot(home = homedir()) {
  return join(home, '.dsh', 'storages', 'dsh-plan-board');
}

export function appDirectory(env = process.env, home = homedir()) {
  const local = env.LOCALAPPDATA || join(home, 'AppData', 'Local');
  return join(local, 'DSH Rising', 'app');
}

const PORTABLE_FILES = ['plan.json', 'settings.json', 'widget-state.json'];

/**
 * One-time copy from the old plugin-storage directory. The old files stay in
 * place as a read-only-style backup; an existing new file is never overwritten.
 */
export function migrateLegacyData(root, legacy = legacyDataRoot()) {
  const from = resolve(legacy);
  const to = resolve(root);
  if (from === to) return { migrated: false, root: to };
  let copied = 0;
  try {
    mkdirSync(to, { recursive: true });
    // Migration is a one-time data rescue. Later launches must never rewrite
    // the user's desktop preferences (for example, force autostart back on).
    if (existsSync(join(to, 'migration.json'))) return { migrated: false, root: to };
    for (const name of PORTABLE_FILES) {
      const target = join(to, name);
      const source = join(from, name);
      if (existsSync(target) || !existsSync(source)) continue;
      copyFileSync(source, target);
      copied += 1;
    }
    if (copied > 0) writeFileSync(join(to, 'migration.json'), JSON.stringify({ from, at: new Date().toISOString() }, null, 2) + '\n', 'utf8');
  } catch {
    // Migration must never prevent the plate from loading; the old root is intact.
  }
  return { migrated: copied > 0, root: to };
}

const TRANSIENT_FILES = new Set([
  'bridge.json', 'startup-check.json', 'widget-boot.json', 'quote-request.json',
  'quote-response.json', 'widget.pid', 'plugin.log', 'widget.log', 'widget-launch.log',
]);

/**
 * One-time copy from the pre-rename DSH PlanBoard data folder. Every durable
 * file is copied (plan, timer, quotes, settings, widget preferences, undo
 * history, migration and future data files), never overwritten. The old folder
 * stays intact as a backup. Transient IPC/log files are deliberately skipped.
 */
export function migratePreviousData(root, previous = previousDataRoot()) {
  const from = resolve(previous);
  const to = resolve(root);
  if (from === to || !existsSync(from)) return { migrated: false, root: to };
  const marker = join(to, 'migration-rising.json');
  if (existsSync(marker)) return { migrated: false, root: to };
  let copied = 0;
  try {
    mkdirSync(to, { recursive: true });
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      if (!entry.isFile() || TRANSIENT_FILES.has(entry.name)) continue;
      const target = join(to, entry.name);
      if (existsSync(target)) continue;
      copyFileSync(join(from, entry.name), target);
      copied += 1;
    }
    if (copied > 0) {
      writeFileSync(marker, JSON.stringify({ from, at: new Date().toISOString(), copied }, null, 2) + '\n', 'utf8');
    }
  } catch {
    // A failed migration must not prevent the board from loading; the old root is intact.
  }
  return { migrated: copied > 0, root: to };
}
