import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { rm } from 'node:fs/promises';
import { PlanStore } from '../src/store.js';
import { WidgetManager } from '../src/widget-manager.js';

const projectRoot = resolve(import.meta.dirname, '..');
const smokeRoot = join(projectRoot, '.smoke-data');
const electron = process.env.DSH_PLAN_BOARD_ELECTRON || join(homedir(), '.dsh', 'electron', 'electron.exe');

await rm(smokeRoot, { recursive: true, force: true });
process.env.DSH_PLAN_BOARD_DATA_ROOT = smokeRoot;
process.env.DSH_PLAN_BOARD_SMOKE_DIR = join(smokeRoot, 'capture');
process.env.DSH_PLAN_BOARD_APP_DIR = join(smokeRoot, 'app');
process.env.DSH_PLAN_BOARD_ELECTRON = electron;

const store = new PlanStore(join(smokeRoot, 'plan.json'));
await store.mutateTool('smoke-session', 'goal.add', {
  horizon: 'short',
  title: '把「规划台」真正用起来',
  why: '想把最近想做的事和已完成的事放在一个随时能看到的地方。',
  targetDate: '2026-12-31',
  steps: ['新开一个专门聊规划的对话', '和 DSH 说说最近想做的事', '在桌面挂件上确认下一步'],
});
await store.mutateTool('smoke-session', 'step.update', { goalId: 'g1', stepId: 's1', expectedVersion: 1, done: true });
await store.mutateTool('smoke-session', 'goal.add', {
  horizon: 'long',
  title: '把个人网站重新整理一遍',
  why: '让作品和文章更容易被找到。',
  steps: ['列出要保留的页面', '重写首页介绍', '整理三篇旧文章'],
});
const done = await store.mutateTool('smoke-session', 'goal.add', {
  horizon: 'short',
  title: '整理这周的书桌',
  steps: ['清掉不用的纸张', '把常用书放回手边'],
});
await store.mutateTool('smoke-session', 'step.update', { goalId: done.result.created.goalId, stepId: done.result.created.stepIds[0], expectedVersion: 1, done: true });
await store.mutateTool('smoke-session', 'step.update', { goalId: done.result.created.goalId, stepId: done.result.created.stepIds[1], expectedVersion: 2, done: true });
await store.mutateTool('smoke-session', 'goal.update', { goalId: done.result.created.goalId, expectedVersion: 3, status: 'done' });

const manager = new WidgetManager(smokeRoot);
process.env.DSH_PLAN_BOARD_ELECTRON = electron;
const runtime = await manager.prepareRuntime(electron);
const launched = await manager.launch();
console.log(JSON.stringify({ smokeRoot, runtime, launched, logFile: join(smokeRoot, 'widget.log') }, null, 2));
if (!existsSync(join(smokeRoot, 'widget.log'))) process.exitCode = 1;
