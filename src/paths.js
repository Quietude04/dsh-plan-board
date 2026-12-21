import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** The desktop app owns its data, so uninstalling or resetting DSH cannot remove it. */
export function defaultDataRoot(env = process.env, home = homedir()) {
  const appData = env.APPDATA || join(home, 'AppData', 'Roaming');
  return join(appData, 'DSH PlanBoard', 'data');
}

export function legacyDataRoot(home = homedir()) {
  return join(home, '.dsh', 'storages', 'dsh-plan-board');
}

export function appDirectory(env = process.env, home = homedir()) {
  const local = env.LOCALAPPDATA || join(home, 'AppData', 'Local');
  return join(local, 'DSH PlanBoard', 'app');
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
    for (const name of PORTABLE_FILES) {
      const target = join(to, name);
      const source = join(from, name);
      if (existsSync(target) || !existsSync(source)) continue;
      copyFileSync(source, target);
      copied += 1;
    }
    // The user explicitly asked for the board to open at Windows login.
    const settingsFile = join(to, 'settings.json');
    if (existsSync(settingsFile)) {
      try {
        const settings = JSON.parse(readFileSync(settingsFile, 'utf8'));
        if (settings.autostart !== true) {
          settings.autostart = true;
          writeFileSync(settingsFile, JSON.stringify(settings, null, 2) + '\n', 'utf8');
        }
      } catch { /* leave an unreadable old settings file untouched */ }
    }
    if (copied > 0) writeFileSync(join(to, 'migration.json'), JSON.stringify({ from, at: new Date().toISOString() }, null, 2) + '\n', 'utf8');
  } catch {
    // Migration must never prevent the plate from loading; the old root is intact.
  }
  return { migrated: copied > 0, root: to };
}
