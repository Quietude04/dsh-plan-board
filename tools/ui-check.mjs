// End-to-end check of the standalone widget, driven through Electron's
// DevTools protocol. Run `tools/smoke-widget.mjs` first so `.smoke-data` has a
// fresh fixture, stop PlanBoard, then run this file and inspect `.smoke-data/capture`.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { PlanStore } from '../src/store.js';

const project = dirname(dirname(fileURLToPath(import.meta.url)));
const packageVersion = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')).version;
const root = join(project, '.smoke-data');
const exe = join(root, 'app', 'PlanBoard.exe');
const captureDir = join(root, 'capture');
const planFile = join(root, 'plan.json');
const stateFile = join(root, 'widget-state.json');
const bridgeFile = join(root, 'bridge.json');
const port = 9333;

function assert(condition, message) {
  if (!condition) throw new Error(message);
  console.log(`ok - ${message}`);
}
function readJson(file) { return JSON.parse(readFileSync(file, 'utf8')); }

if (!existsSync(exe)) throw new Error('Run tools/smoke-widget.mjs first to prepare .smoke-data/app.');
mkdirSync(captureDir, { recursive: true });

// Add three completed goals to the three existing fixture goals, so the
// "show all completed" behaviour has more rows than the default limit of three.
const store = new PlanStore(planFile);
for (let index = 1; index <= 3; index += 1) {
  const title = `历史归档测试 ${index}`;
  const existing = (await store.load()).goals.find(goal => goal.title === title);
  if (existing) continue;
  await store.mutateUi('goal.add', { title, horizon: 'long', why: '验证全部已完成目标可以展开查看。', status: 'active' });
  const goal = (await store.load()).goals.find(item => item.title === title);
  await store.mutateUi('goal.update', { goalId: goal.id, expectedVersion: goal.version, status: 'done' });
}

const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;
const child = spawn(exe, ['--no-sandbox', `--data-root=${root}`, `--remote-debugging-port=${port}`], {
  env: childEnv,
  stdio: 'ignore',
  windowsHide: true,
});

let socket = null;
let nextId = 0;
const pending = new Map();
const wait = ms => delay(ms);

async function main() {
  let target = null;
  let lastTargets = [];
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      lastTargets = list.map(item => ({ type: item.type, url: item.url, title: item.title }));
      target = list.find(item => item.type === 'page' && item.url.includes('widget/index.html')) || list.find(item => item.type === 'page');
      if (target) break;
    } catch { /* Electron is still starting. */ }
    await wait(250);
  }
  if (!target) throw new Error(`DevTools target did not appear: ${JSON.stringify(lastTargets)}`);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    } else if (message.method === 'Page.javascriptDialogOpening') {
      send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId += 1;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  await send('Runtime.enable');
  await send('Page.enable');

  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'evaluate failed');
    return result.result?.value;
  };
  const waitFor = async (expression, label, timeout = 8000) => {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (await evaluate(expression)) return;
      await wait(100);
    }
    throw new Error(`Timed out waiting for: ${label}`);
  };
  const click = async selector => {
    const clicked = await evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) return false; node.click(); return true; })()`);
    if (!clicked) throw new Error(`Missing click target: ${selector}`);
  };
  const submit = async (formId, values) => {
    const submitted = await evaluate(`(() => {
      const form = document.getElementById(${JSON.stringify(formId)});
      if (!form) return 'missing form';
      for (const [name, value] of Object.entries(${JSON.stringify(values)})) {
        const control = form.elements.namedItem(name);
        if (!control) return 'missing field ' + name;
        if (control.type === 'checkbox') control.checked = Boolean(value);
        else control.value = value;
      }
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      return true;
    })()`);
    if (submitted !== true) throw new Error(String(submitted));
  };
  const screenshot = async name => {
    const result = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(captureDir, name), Buffer.from(result.data, 'base64'));
    console.log(`capture - ${name}`);
  };
  const currentPlan = () => readJson(planFile);
  const currentState = () => readJson(stateFile);

  await waitFor(`!!document.querySelector('.board-toolbar') && document.querySelectorAll('.goal-card').length >= 2`, 'initial board');
  assert((await evaluate(`document.querySelectorAll('button[data-action="section-toggle"]').length`)) >= 3, 'short, long and completed sections render collapse controls');
  assert(await evaluate(`!document.querySelector('section[data-section="done"] .section-body')`), 'completed section starts collapsed');
  const sectionTitles = await evaluate(`[...document.querySelectorAll('.section-title')].map(node => node.textContent)`);
  assert(sectionTitles.includes('短期') && sectionTitles.includes('长期') && sectionTitles.includes('已完成'), 'sections use the shorter labels: 短期 / 长期 / 已完成');
  assert(!sectionTitles.some(title => /短期目标|长期目标|已完成目标/.test(title)), 'old verbose section labels are gone');

  // 0. The DSH host can connect or disconnect while the widget is already open.
  const now = new Date().toISOString();
  writeFileSync(bridgeFile, JSON.stringify({
    version: 1, pid: 424242, startedAt: now, heartbeatAt: now, sessionId: 'smoke-plan-chat',
    lastCheckAt: now, lastCheckOk: true, lastCheckMessage: '已连接主对话 · 规划数据检查正常',
    lastNotifyAt: now, lastNotifyOk: true, lastNotifyMessage: '已通知主规划对话执行启动同步检查。',
  }, null, 2) + '\n', 'utf8');
  await waitFor(`document.getElementById('syncText')?.textContent.includes('DSH 已连接') && document.getElementById('connectionBar')?.textContent.includes('规划数据检查正常')`, 'live connection reflected');
  assert(true, 'DSH connection appears without restarting the widget');
  await screenshot('ui-01-connected.png');
  unlinkSync(bridgeFile);
  await waitFor(`document.getElementById('syncText')?.textContent.includes('独立运行') && !document.getElementById('connectionBar')`, 'live disconnect reflected');
  assert(true, 'DSH disconnect is reflected without restarting the widget');

  // 1. Create a goal through the widget itself.
  await click('[data-action="new-goal"]');
  await waitFor(`!!document.getElementById('goalForm')`, 'new goal dialog');
  for (const [selector, label] of [
    ['select[name="horizon"]', 'horizon select'],
    ['select[name="status"]', 'status select'],
    ['input[name="targetDate"]', 'target date field'],
  ]) {
    await click(selector);
    await wait(180);
    assert(await evaluate(`!!document.getElementById('goalForm') && !!document.querySelector('.modal-sheet')`), `clicking the ${label} keeps the new-goal dialog open`);
  }
  await wait(220);
  await screenshot('ui-02-new-goal.png');
  await submit('goalForm', { title: '周末整理书桌', horizon: 'short', status: 'active', targetDate: '2026-12-28', why: '给下周腾出清爽的工作区' });
  await waitFor(`[...document.querySelectorAll('.goal-title')].some(node => node.textContent === '周末整理书桌')`, 'created goal');
  let goal = currentPlan().goals.find(item => item.title === '周末整理书桌');
  assert(goal && goal.steps.length === 0, 'new goal is saved to plan.json');

  // 2. Add two steps, edit one, and mark the first complete.
  await click(`article[data-goal="${goal.id}"] [data-action="step-add"]`);
  await waitFor(`!!document.getElementById('newStepForm')`, 'new step dialog');
  await submit('newStepForm', { title: '清空桌面上的旧纸' });
  await waitFor(`[...document.querySelectorAll('.step-title')].some(node => node.textContent === '清空桌面上的旧纸')`, 'first step');
  await click(`article[data-goal="${goal.id}"] [data-action="step-add"]`);
  await waitFor(`!!document.getElementById('newStepForm')`, 'second new step dialog');
  await submit('newStepForm', { title: '把常用笔记本放回抽屉' });
  await waitFor(`[...document.querySelectorAll('.step-title')].some(node => node.textContent === '把常用笔记本放回抽屉')`, 'second step');
  goal = currentPlan().goals.find(item => item.id === goal.id);
  const firstStep = goal.steps[0];
  const secondStep = goal.steps[1];

  await click(`button[data-action="step-toggle"][data-goal="${goal.id}"][data-step="${firstStep.id}"]`);
  await waitFor(`document.querySelector('article[data-goal="${goal.id}"] .step.is-done .step-title')?.textContent === '清空桌面上的旧纸'`, 'step marked done');
  await click(`button[data-action="step-edit"][data-goal="${goal.id}"][data-step="${firstStep.id}"]`);
  await waitFor(`!!document.getElementById('stepForm')`, 'edit step dialog');
  await submit('stepForm', { title: '清空桌面上的旧纸（已完成）', note: '顺手擦一下桌面', done: true });
  await waitFor(`[...document.querySelectorAll('.step-title')].some(node => node.textContent === '清空桌面上的旧纸（已完成）')`, 'edited step');
  goal = currentPlan().goals.find(item => item.id === goal.id);
  assert(goal.steps[0].done === true && goal.steps[0].note === '顺手擦一下桌面', 'step edit and completion persist');

  // 3. Edit the goal, make it the focus, and undo that focus change.
  await click(`article[data-goal="${goal.id}"] [data-action="goal-edit"]`);
  await waitFor(`!!document.getElementById('goalForm')`, 'edit goal dialog');
  await click('select[name="status"]');
  await wait(180);
  assert(await evaluate(`!!document.getElementById('goalForm') && !!document.querySelector('.modal-sheet')`), 'clicking a select keeps the edit-goal dialog open');
  await submit('goalForm', { title: '周末整理书桌和抽屉', horizon: 'long', status: 'active', targetDate: '2027-01-03', why: '给下周腾出清爽的工作区，顺便整理常用物品。' });
  await waitFor(`document.querySelector('article[data-goal="${goal.id}"] .goal-title')?.textContent === '周末整理书桌和抽屉'`, 'edited goal');
  assert(currentPlan().goals.find(item => item.id === goal.id).horizon === 'long', 'goal edit persists (including horizon)');

  await click(`article[data-goal="${goal.id}"] [data-action="goal-focus"]`);
  await waitFor(`document.querySelector('.hero-label')?.textContent === '把常用笔记本放回抽屉'`, 'focus set');
  assert(currentPlan().focus.goalId === goal.id && currentPlan().focus.stepId === secondStep.id, 'focus points at the next open step');
  await screenshot('ui-03-focused.png');
  await click('.board-toolbar [data-action="undo"]');
  await waitFor(`document.querySelector('.hero-label')?.textContent !== '把常用笔记本放回抽屉'`, 'focus undo');
  assert(currentPlan().focus.goalId === null, 'undo from the toolbar restores the previous focus');

  // 3b. Open a goal card, record advice/decisions, edit and delete them.
  await click(`.goal-title-btn[data-goal="${goal.id}"]`);
  await waitFor(`!!document.querySelector('.detail-body') && !!document.getElementById('noteAddForm')`, 'goal detail dialog');
  assert((await evaluate(`document.querySelector('.detail-empty')?.textContent || ''`)).includes('还没有建议或备注'), 'detail opens with an empty advice state');
  await wait(320);
  await screenshot('ui-03b-detail-empty.png');
  await submit('targetDateForm', { targetDate: '2027-02-14' });
  for (let attempt = 0; attempt < 40 && currentPlan().goals.find(item => item.id === goal.id).targetDate !== '2027-02-14'; attempt += 1) await wait(100);
  assert(currentPlan().goals.find(item => item.id === goal.id).targetDate === '2027-02-14' && await evaluate(`!!document.getElementById('noteAddForm')`), 'the target date can be edited from the detail dialog');
  await wait(220);
  await screenshot('ui-03b2-date-edited.png');
  await click(`.detail-body [data-action="detail-date-clear"][data-goal="${goal.id}"]`);
  for (let attempt = 0; attempt < 40 && currentPlan().goals.find(item => item.id === goal.id).targetDate !== null; attempt += 1) await wait(100);
  assert(currentPlan().goals.find(item => item.id === goal.id).targetDate === null, 'the target date can be cleared from the detail dialog');
  await submit('targetDateForm', { targetDate: '2027-01-03' });
  for (let attempt = 0; attempt < 40 && currentPlan().goals.find(item => item.id === goal.id).targetDate !== '2027-01-03'; attempt += 1) await wait(100);
  assert(currentPlan().goals.find(item => item.id === goal.id).targetDate === '2027-01-03', 'the target date can be restored from the detail dialog');
  await submit('noteAddForm', { kind: 'advice', text: '先做最小版本，别一开始就把所有功能挤进来。' });
  await waitFor(`document.querySelectorAll('.detail-notes .note-item').length === 1`, 'first advice rendered');
  goal = currentPlan().goals.find(item => item.id === goal.id);
  assert(goal.notes.length === 1 && goal.notes[0].kind === 'advice', 'advice from the widget is saved on the goal');
  await submit('noteAddForm', { kind: 'decision', text: '用户已确认：周末先完成第一版。' });
  await waitFor(`document.querySelectorAll('.detail-notes .note-item').length === 2`, 'second note rendered');
  goal = currentPlan().goals.find(item => item.id === goal.id);
  assert(goal.notes.length === 2 && goal.notes[1].kind === 'decision', 'a confirmed decision is saved separately from advice');
  const adviceId = goal.notes[0].id;
  const decisionId = goal.notes[1].id;
  await wait(320);
  await screenshot('ui-03c-detail-notes.png');
  await click('.modal-sheet [data-action="modal-close"]');
  await waitFor(`!document.querySelector('.detail-body') && document.querySelector('.goal-notes-link')?.textContent.includes('2 条')`, 'notes link on the goal card');
  assert(true, 'goal card shows its advice/notes count');

  await click(`.goal-notes-link[data-goal="${goal.id}"]`);
  await waitFor(`!!document.querySelector('.detail-body')`, 'detail reopened from notes link');
  await click(`.note-edit-btn[data-goal="${goal.id}"][data-note="${adviceId}"]`);
  await waitFor(`!!document.getElementById('noteEditForm')`, 'note edit form');
  await submit('noteEditForm', { kind: 'advice', text: '先做最小版本，并约一位朋友试用。' });
  await waitFor(`document.querySelector('.detail-notes')?.textContent.includes('并约一位朋友试用')`, 'edited advice rendered');
  goal = currentPlan().goals.find(item => item.id === goal.id);
  assert(goal.notes.find(note => note.id === adviceId).text.includes('约一位朋友试用'), 'editing a note persists');
  await click(`.note-remove-btn[data-goal="${goal.id}"][data-note="${decisionId}"]`);
  await waitFor(`document.querySelectorAll('.detail-notes .note-item').length === 1`, 'note removed from detail');
  assert(currentPlan().goals.find(item => item.id === goal.id).notes.length === 1, 'deleting a note persists');
  await click('.modal-sheet [data-action="modal-close"]');
  await waitFor(`!document.querySelector('.detail-body')`, 'detail closed after deleting');
  await click('.board-toolbar [data-action="undo"]');
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (currentPlan().goals.find(item => item.id === goal.id).notes.length === 2) break;
    await wait(100);
  }
  assert(currentPlan().goals.find(item => item.id === goal.id).notes.length === 2, 'undo restores the deleted note');

  // 4. Theme, preset accent, and custom colour; the brand icon follows the accent.
  const brandBase = await evaluate(`getComputedStyle(document.querySelector('.brand-mark')).backgroundImage`);
  await click('#themeBtn');
  await waitFor(`!!document.querySelector('.modal-sheet')`, 'appearance dialog');
  await wait(320);
  await screenshot('ui-04-appearance.png');
  assert(await evaluate(`!document.getElementById('retentionDays')`), 'completed-retention options now live in settings, not appearance');
  await click('[data-action="appearance-theme"][data-value="dark"]');
  await waitFor(`window.matchMedia('(prefers-color-scheme: dark)').matches`, 'dark theme');
  assert(currentState().theme === 'dark', 'dark theme is saved in widget-state.json');
  await wait(180);
  const brandDark = await evaluate(`getComputedStyle(document.querySelector('.brand-mark')).backgroundImage`);
  await click('[data-action="appearance-accent"][data-value="#6653a3"]');
  await waitFor(`getComputedStyle(document.documentElement).getPropertyValue('--accent').trim().length > 0`, 'preset accent');
  assert(currentState().accent === '#6653a3', 'preset accent is saved');
  await evaluate(`(() => { const input = document.getElementById('customAccent'); input.value = '#aa3366'; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  for (let attempt = 0; attempt < 40 && currentState().accent !== '#aa3366'; attempt += 1) await wait(100);
  assert(currentState().accent === '#aa3366', 'custom system colour is saved');
  await wait(180);
  const brandAccent = await evaluate(`getComputedStyle(document.querySelector('.brand-mark')).backgroundImage`);
  const heroAccent = await evaluate(`getComputedStyle(document.querySelector('.hero')).backgroundImage`);
  assert(brandAccent !== brandBase && brandAccent !== brandDark && brandAccent === heroAccent, 'the brand icon colour follows the chosen accent');
  await screenshot('ui-05-appearance-dark.png');
  await click('[data-action="appearance-theme"][data-value="system"]');
  for (let attempt = 0; attempt < 40 && currentState().theme !== 'system'; attempt += 1) await wait(100);
  await click('[data-action="appearance-accent"][data-value=""]');
  for (let attempt = 0; attempt < 40 && currentState().accent !== ''; attempt += 1) await wait(100);
  await click('[data-action="modal-close"]');
  await waitFor(`!document.querySelector('.modal-sheet')`, 'appearance dialog closed');
  await wait(180);
  assert(await evaluate(`getComputedStyle(document.querySelector('.brand-mark')).backgroundImage === ${JSON.stringify(brandBase)}`), 'clearing the accent restores the default brand icon colour');
  await screenshot('ui-06-board-after-appearance.png');

  // 4b. Settings: shorter/custom retention, default horizon, completion prompt, version.
  await click('.board-toolbar [data-action="settings"]');
  await waitFor(`!!document.getElementById('retentionDays') && !!document.getElementById('promptOnAllSteps')`, 'settings dialog');
  await wait(2500);
  assert(await evaluate(`document.querySelector('.modal-sheet').textContent.includes(${JSON.stringify(`v${packageVersion}`)})`), 'settings shows the running widget version');
  assert(await evaluate(`typeof window.planBoard?.window?.openDataFolder === 'function'`), 'settings exposes the native open-data-folder action');
  const retentionValues = await evaluate(`[...document.getElementById('retentionDays').options].map(option => option.value)`);
  assert(retentionValues.includes('7') && retentionValues.includes('15') && retentionValues.includes('custom'), 'retention select includes shorter options and a custom option');
  await screenshot('ui-06b-settings.png');
  const originalRetention = currentPlan().settings.completedRetentionDays;
  await click('#retentionDays');
  await wait(160);
  assert(await evaluate(`!!document.getElementById('retentionDays') && !!document.querySelector('.modal-sheet')`), 'clicking the retention select keeps the settings dialog open');
  await evaluate(`(() => { const select = document.getElementById('retentionDays'); select.value = '15'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  for (let attempt = 0; attempt < 40 && currentPlan().settings.completedRetentionDays !== 15; attempt += 1) await wait(100);
  assert(currentPlan().settings.completedRetentionDays === 15, 'a shorter completed-retention option is saved from the widget');
  await wait(200);
  await screenshot('ui-05b-retention.png');
  await evaluate(`(() => { const select = document.getElementById('retentionDays'); select.value = 'custom'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitFor(`!!document.getElementById('retentionCustomForm') && !!document.getElementById('customRetentionDays')`, 'custom retention input');
  await submit('retentionCustomForm', { days: '5' });
  await wait(260);
  assert(currentPlan().settings.completedRetentionDays === 15 && await evaluate(`!!document.getElementById('retentionCustomForm')`), 'an invalid custom retention is rejected without closing the settings dialog');
  await submit('retentionCustomForm', { days: '21' });
  for (let attempt = 0; attempt < 40 && currentPlan().settings.completedRetentionDays !== 21; attempt += 1) await wait(100);
  assert(currentPlan().settings.completedRetentionDays === 21, 'a custom completed-retention value is saved from the widget');
  await wait(220);
  await screenshot('ui-05c-retention-custom.png');
  await evaluate(`(() => { const select = document.getElementById('retentionDays'); select.value = ${JSON.stringify(String(originalRetention))}; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  for (let attempt = 0; attempt < 40 && currentPlan().settings.completedRetentionDays !== originalRetention; attempt += 1) await wait(100);
  assert(currentPlan().settings.completedRetentionDays === originalRetention, 'the completed-retention setting can be restored');
  await wait(160);
  await click('[data-action="settings-default-horizon"][data-value="long"]');
  for (let attempt = 0; attempt < 40 && currentState().defaultHorizon !== 'long'; attempt += 1) await wait(100);
  assert(currentState().defaultHorizon === 'long', 'the default goal horizon is saved from settings');
  await evaluate(`(() => { const input = document.getElementById('promptOnAllSteps'); input.checked = false; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  for (let attempt = 0; attempt < 40 && currentState().promptOnAllSteps !== false; attempt += 1) await wait(100);
  assert(currentState().promptOnAllSteps === false, 'the completion prompt can be turned off in settings');
  await evaluate(`(() => { const input = document.getElementById('promptOnAllSteps'); input.checked = true; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  for (let attempt = 0; attempt < 40 && currentState().promptOnAllSteps !== true; attempt += 1) await wait(100);
  assert(currentState().promptOnAllSteps === true, 'the completion prompt can be turned back on');
  await click('[data-action="modal-close"]');
  await waitFor(`!document.querySelector('.modal-sheet')`, 'settings dialog closed');
  await click('.board-toolbar [data-action="new-goal"]');
  await waitFor(`!!document.getElementById('goalForm')`, 'new goal dialog after default horizon change');
  assert(await evaluate(`document.querySelector('#goalForm select[name="horizon"]').value === 'long'`), 'a new goal starts with the saved default horizon');
  await click('[data-action="modal-close"]');
  await waitFor(`!document.getElementById('goalForm')`, 'new goal dialog closed without creating');
  await click('.board-toolbar [data-action="settings"]');
  await waitFor(`!!document.getElementById('retentionDays')`, 'settings reopened');
  await click('[data-action="settings-default-horizon"][data-value="short"]');
  for (let attempt = 0; attempt < 40 && currentState().defaultHorizon !== 'short'; attempt += 1) await wait(100);
  assert(currentState().defaultHorizon === 'short', 'the default horizon can be restored');
  await click('[data-action="modal-close"]');
  await waitFor(`!document.querySelector('.modal-sheet')`, 'settings closed after restoring defaults');

  // 5. Ticking the last step asks whether the goal is complete. "Not yet"
  //    keeps it active and snoozes the question until the step set changes.
  await click(`button[data-action="step-toggle"][data-goal="${goal.id}"][data-step="${secondStep.id}"]`);
  await waitFor(`!!document.querySelector('.completion-copy') && !!document.querySelector('[data-action="completion-not-yet"]')`, 'completion question after checking the last step');
  await wait(320);
  await screenshot('ui-07-completion-ask.png');
  assert(currentPlan().goals.find(item => item.id === goal.id).status === 'active', 'checking all steps does not silently complete the goal');
  await click('[data-action="completion-not-yet"]');
  await waitFor(`!document.querySelector('.modal-sheet')`, 'completion question dismissed with not yet');
  let current = currentPlan().goals.find(item => item.id === goal.id);
  assert(current.status === 'active' && current.steps.every(step => step.done), 'not yet keeps the goal active with every step ticked');
  assert(current.completionPromptDismissedFor === current.steps.map(step => step.id).sort().join('|'), 'not yet remembers the current step set');
  await screenshot('ui-07b-snoozed.png');

  await click(`button[data-action="step-toggle"][data-goal="${goal.id}"][data-step="${secondStep.id}"]`);
  for (let attempt = 0; attempt < 40 && currentPlan().goals.find(item => item.id === goal.id).steps.find(step => step.id === secondStep.id).done; attempt += 1) await wait(100);
  assert(currentPlan().goals.find(item => item.id === goal.id).steps.find(step => step.id === secondStep.id).done === false, 'the last step can be unchecked again');
  await click(`button[data-action="step-toggle"][data-goal="${goal.id}"][data-step="${secondStep.id}"]`);
  for (let attempt = 0; attempt < 40 && !currentPlan().goals.find(item => item.id === goal.id).steps.find(step => step.id === secondStep.id).done; attempt += 1) await wait(100);
  await wait(450);
  assert(await evaluate(`!document.querySelector('.completion-copy')`), 'ticking the same steps again does not ask twice');
  assert(currentPlan().goals.find(item => item.id === goal.id).status === 'active', 'the snoozed goal remains active until the user marks it complete');

  // 5b. The manual completion button still works; expand history, try an achievement, restore.
  await click(`article[data-goal="${goal.id}"] [data-action="goal-done"]`);
  for (let attempt = 0; attempt < 50 && currentPlan().goals.find(item => item.id === goal.id).status !== 'done'; attempt += 1) await wait(100);
  assert(currentPlan().goals.find(item => item.id === goal.id).status === 'done', 'marking a goal complete is saved');
  await click('button[data-action="section-toggle"][data-section="done"]');
  await waitFor(`document.querySelectorAll('section[data-section="done"] .goal-card').length === 3 && !!document.querySelector('[data-action="section-more"][data-section="done"]')`, 'completed section limited to three');
  await screenshot('ui-07-completed-preview.png');
  await click('[data-action="section-more"][data-section="done"]');
  await waitFor(`document.querySelectorAll('section[data-section="done"] .goal-card').length === 5`, 'all completed goals expanded');
  await evaluate(`document.querySelector('section[data-section="done"]').scrollIntoView({ block: 'start' })`);
  await wait(300);
  await screenshot('ui-08-all-completed.png');
  await click(`article[data-goal="${goal.id}"] [data-action="goal-favorite"]`);
  for (let attempt = 0; attempt < 40 && !currentPlan().goals.find(item => item.id === goal.id).favorite; attempt += 1) await wait(100);
  assert(currentPlan().goals.find(item => item.id === goal.id).favorite === true, 'a completed goal can be kept as an achievement');
  await waitFor(`!!document.querySelector('section[data-section="achievements"]')`, 'achievements section appears');
  assert(await evaluate(`!document.querySelector('section[data-section="achievements"] .section-body')`), 'achievements section starts collapsed');
  await click('button[data-action="section-toggle"][data-section="achievements"]');
  await waitFor(`!!document.querySelector('section[data-section="achievements"] article[data-goal="${goal.id}"]')`, 'achievement card after expanding');
  await evaluate(`document.querySelector('section[data-section="achievements"]').scrollIntoView({ block: 'start' })`);
  await wait(300);
  await screenshot('ui-08-achievements.png');
  await click(`section[data-section="achievements"] article[data-goal="${goal.id}"] [data-action="goal-favorite"]`);
  for (let attempt = 0; attempt < 40 && currentPlan().goals.find(item => item.id === goal.id).favorite; attempt += 1) await wait(100);
  assert(currentPlan().goals.find(item => item.id === goal.id).favorite === false, 'an achievement can return to normal completed records');
  await waitFor(`!document.querySelector('section[data-section="achievements"]') && document.querySelectorAll('section[data-section="done"] .goal-card').length === 5`, 'unfavorited goal returns to completed list');
  await click(`article[data-goal="${goal.id}"] [data-action="goal-restore"]`);
  await waitFor(`!!document.querySelector('article[data-goal="${goal.id}"] [data-action="goal-done"]')`, 'restored goal');
  assert(currentPlan().goals.find(item => item.id === goal.id).status === 'active', 'a completed goal can be restored');

  // 6. Collapse and re-expand the active sections.
  for (const key of ['short', 'long']) {
    await click(`button[data-action="section-toggle"][data-section="${key}"]`);
    await waitFor(`!document.querySelector('section[data-section="${key}"] .section-body')`, `${key} section collapsed`);
    await click(`button[data-action="section-toggle"][data-section="${key}"]`);
    await waitFor(`!!document.querySelector('section[data-section="${key}"] .section-body')`, `${key} section expanded`);
  }

  // 7. Delete a step via the edit dialog (confirm is auto-accepted), then undo.
  await click(`button[data-action="step-edit"][data-goal="${goal.id}"][data-step="${secondStep.id}"]`);
  await waitFor(`!!document.getElementById('stepForm')`, 'edit step before delete');
  await click('[data-action="step-remove"]');
  await waitFor(`!document.getElementById('stepForm')`, 'step deleted dialog closed');
  await waitFor(`!document.querySelector('button[data-action="step-edit"][data-step="${secondStep.id}"]')`, 'deleted step removed');
  assert(currentPlan().goals.find(item => item.id === goal.id).steps.length === 1, 'step deletion is saved');
  await click('.board-toolbar [data-action="undo"]');
  await waitFor(`!!document.querySelector('button[data-action="step-edit"][data-step="${secondStep.id}"]')`, 'deleted step restored by undo');
  assert(currentPlan().goals.find(item => item.id === goal.id).steps.length === 2, 'undo restores a deleted step');

  // 8. With the restored, active goal, ticking the last step again and choosing
  //    "completed" moves it into the completed list.
  await click(`button[data-action="step-toggle"][data-goal="${goal.id}"][data-step="${secondStep.id}"]`);
  for (let attempt = 0; attempt < 40 && currentPlan().goals.find(item => item.id === goal.id).steps.find(step => step.id === secondStep.id).done; attempt += 1) await wait(100);
  await click(`button[data-action="step-toggle"][data-goal="${goal.id}"][data-step="${secondStep.id}"]`);
  for (let attempt = 0; attempt < 40 && !currentPlan().goals.find(item => item.id === goal.id).steps.find(step => step.id === secondStep.id).done; attempt += 1) await wait(100);
  await waitFor(`!!document.querySelector('.completion-copy')`, 'completion question after restoring the goal and checking all steps again');
  await wait(320);
  await screenshot('ui-09-completion-confirm.png');
  await click('[data-action="completion-confirm"]');
  await waitFor(`!document.querySelector('.completion-copy')`, 'completion question closed after confirming');
  for (let attempt = 0; attempt < 40 && currentPlan().goals.find(item => item.id === goal.id).status !== 'done'; attempt += 1) await wait(100);
  assert(currentPlan().goals.find(item => item.id === goal.id).status === 'done', 'choosing completed moves the goal into completed');

  console.log('ALL UI CHECKS PASSED');
}

try { await main(); }
finally {
  try { socket?.close(); } catch { /* already closed */ }
  try { child.kill(); } catch { /* already gone */ }
  await wait(500);
}
