// End-to-end check of the standalone widget, driven through Electron's
// DevTools protocol. Run `tools/smoke-widget.mjs` first so `.smoke-data` has a
// fresh fixture, stop PlanBoard, then run this file and inspect `.smoke-data/capture`.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { PlanStore } from '../src/store.js';

const project = dirname(dirname(fileURLToPath(import.meta.url)));
const packageVersion = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')).version;
const root = join(project, '.smoke-data');
const exe = join(root, 'app', 'PlanBoard.exe');
const captureDir = join(root, 'capture');
const planFile = join(root, 'plan.json');
const stateFile = join(root, 'widget-state.json');
const bridgeFile = join(root, 'bridge.json');
const timerFile = join(root, 'timer.json');
const quotesFile = join(root, 'quotes.json');
const quoteRequestFile = join(root, 'quote-request.json');
const quoteResponseFile = join(root, 'quote-response.json');
const widgetBootFile = join(root, 'widget-boot.json');
const logFile = join(root, 'widget.log');
const port = 9333;

function assert(condition, message) {
  if (!condition) throw new Error(message);
  console.log(`ok - ${message}`);
}
function readJson(file) { return JSON.parse(readFileSync(file, 'utf8')); }
function paeth(left, up, upLeft) {
  const p = left + up - upLeft;
  const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft);
  return pa <= pb && pa <= pc ? left : (pb <= pc ? up : upLeft);
}
function alphaStats(png) {
  let pos = 8, width = 0, height = 0, colorType = 0, bitDepth = 0;
  const idat = [];
  while (pos + 8 <= png.length) {
    const len = png.readUInt32BE(pos);
    const type = png.toString('ascii', pos + 4, pos + 8);
    const data = png.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); bitDepth = data[8]; colorType = data[9]; }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (bitDepth !== 8 || colorType !== 6) throw new Error(`alphaStats expects an 8-bit RGBA PNG (got ${bitDepth}/${colorType})`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const full = Buffer.alloc(stride);
  let prev = Buffer.alloc(stride);
  let offset = 0, transparent = 0, min = 255, max = 0, borderMax = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[offset++];
    for (let x = 0; x < stride; x += 1) {
      const left = x >= 4 ? full[x - 4] : 0;
      const up = prev[x];
      const upLeft = x >= 4 ? prev[x - 4] : 0;
      let value = raw[offset + x];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += Math.floor((left + up) / 2);
      else if (filter === 4) value += paeth(left, up, upLeft);
      full[x] = value & 255;
    }
    offset += stride;
    for (let x = 0; x < width; x += 1) {
      const alpha = full[x * 4 + 3];
      if (alpha === 0) transparent += 1;
      if (alpha < min) min = alpha;
      if (alpha > max) max = alpha;
      if ((x === 0 || x === width - 1 || y === 0 || y === height - 1) && alpha > borderMax) borderMax = alpha;
    }
    prev = Buffer.from(full);
  }
  return { width, height, minAlpha: min, maxAlpha: max, borderMax, transparentRatio: transparent / (width * height) };
}

if (!existsSync(exe)) throw new Error('Run tools/smoke-widget.mjs first to prepare .smoke-data/app.');
mkdirSync(captureDir, { recursive: true });
// The timer file is independent of plan.json. A new run must not inherit an
// interrupted stopwatch from a previous (possibly failed) UI check.
if (existsSync(timerFile)) unlinkSync(timerFile);
if (existsSync(quotesFile)) unlinkSync(quotesFile);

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
let jsDialogCount = 0;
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
      jsDialogCount += 1;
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
  const screenshot = async (name, { waitForToast = true } = {}) => {
    // Captures are documentation too: let modal transitions and toasts finish first.
    for (let i = 0; i < (waitForToast ? 24 : 0); i += 1) {
      if (!(await evaluate(`!!document.querySelector('#toast.is-show')`))) break;
      await wait(250);
    }
    await wait(350);
    const result = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(captureDir, name), Buffer.from(result.data, 'base64'));
    console.log(`capture - ${name}`);
  };
  const currentPlan = () => readJson(planFile);
  const currentState = () => readJson(stateFile);
  const currentTimer = () => existsSync(timerFile) ? readJson(timerFile) : { active: null, history: [], nextId: 1 };
  const currentQuotes = () => existsSync(quotesFile) ? readJson(quotesFile) : { version: 2, autoUpdate: true, currentId: null, quotes: [] };
  const waitNode = async (predicate, label, timeout = 9000) => {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (predicate()) return;
      await wait(100);
    }
    throw new Error(`Timed out waiting for: ${label}`);
  };

  await waitFor(`!!document.querySelector('.board-toolbar') && document.querySelectorAll('.goal-card').length >= 2`, 'initial board');
  assert(await evaluate(`document.title === '日行' && document.querySelector('.brand-title')?.textContent === '日行'`), 'the widget brand is 日行');
  assert(await evaluate(`!!document.querySelector('.topbar #ballModeBtn')`), 'the floating-ball entry is exposed in the top bar');
  assert((await evaluate(`document.querySelectorAll('button[data-action="section-toggle"]').length`)) >= 3, 'short, long and completed sections render collapse controls');
  assert(await evaluate(`!document.querySelector('section[data-section="done"] .section-body')`), 'completed section starts collapsed');
  const sectionTitles = await evaluate(`[...document.querySelectorAll('.section-title')].map(node => node.textContent)`);
  assert(sectionTitles.includes('短期') && sectionTitles.includes('长期') && sectionTitles.includes('已完成'), 'sections use the shorter labels: 短期 / 长期 / 已完成');
  assert(!sectionTitles.some(title => /短期目标|长期目标|已完成目标/.test(title)), 'old verbose section labels are gone');
  const summaryLook = await evaluate(`(() => {
    const row = document.querySelector('.summary-row');
    const quote = document.querySelector('.summary-quote');
    const track = document.querySelector('.summary-quote-track');
    return {
      text: track?.textContent || '',
      counts: document.querySelector('.summary-counts')?.textContent || '',
      rowText: row?.textContent || '',
      overflow: quote ? getComputedStyle(quote).overflowX : '',
      nowrap: track ? getComputedStyle(track).whiteSpace : '',
      align: quote ? getComputedStyle(quote).textAlign : '',
      cursor: quote ? getComputedStyle(quote).cursor : '',
      tag: quote?.tagName || '',
    };
  })()`);
  assert(summaryLook.text.length > 0 && !summaryLook.rowText.includes('已完成步骤'), 'the summary row replaces completed-step counts with an encouraging line');
  assert(summaryLook.overflow === 'hidden' && summaryLook.nowrap === 'nowrap', 'the encouraging line lives in a horizontal single-line scroller');
  assert(summaryLook.align === 'right' && summaryLook.cursor === 'pointer' && summaryLook.tag === 'BUTTON', 'the encouraging line is right-aligned and clickable');
  const firstSummaryText = summaryLook.text;
  await click('.summary-quote');
  await waitFor(`!document.querySelector('.quotes-modal') && document.querySelector('.summary-quote-track')?.textContent !== ${JSON.stringify(firstSummaryText)}`, 'clicking the summary encouragement cycles to the next sentence without opening the picker');
  const cycledQuote = currentQuotes();
  summaryLook.text = await evaluate(`document.querySelector('.summary-quote-track')?.textContent || ''`);
  assert(cycledQuote.quotes.find(item => item.id === cycledQuote.currentId)?.text === summaryLook.text, 'the cycled summary sentence is persisted as the current quote');
  await click('.board-toolbar [data-tool="quotes"]');
  await waitFor(`!!document.querySelector('.quotes-modal')`, 'the toolbar 加油 button opens the encouragement picker');
  const library = await evaluate(`(() => ({
    total: document.querySelectorAll('.quote-item').length,
    zh: document.querySelectorAll('.quote-item .quote-text:not([lang="en"])').length,
    en: document.querySelectorAll('.quote-item .quote-text[lang="en"]').length,
    current: document.querySelector('.quotes-current-text')?.textContent || '',
    active: document.querySelector('.quote-item.is-current .quote-text')?.textContent || '',
    recommended: document.querySelectorAll('[data-quote-group="recommended"] .quote-item').length,
    favoriteHidden: document.querySelector('[data-quote-group="favorite"]')?.hidden === true,
    mineHidden: document.querySelector('[data-quote-group="mine"]')?.hidden === true,
    refreshText: document.querySelector('[data-action="quotes-refresh"]')?.textContent.trim() || '',
    status: document.querySelector('.quotes-refresh-status')?.textContent || '',
    auto: document.getElementById('quotesAutoUpdate')?.checked,
    autoLabel: document.querySelector('.quotes-auto-wrap label')?.textContent || '',
    customMax: document.getElementById('quoteCustomInput')?.maxLength,
    customButton: document.querySelector('#quoteCustomForm button[type="submit"]')?.textContent || '',
    countLine: document.querySelector('.quotes-count-line')?.textContent || '',
  }))()`);
  assert(library.total === 40 && library.recommended === 40 && library.zh > 0 && library.en > 0, 'the picker opens with forty bundled recommendations mixing Chinese and English');
  assert(library.current === summaryLook.text && library.active === summaryLook.text, 'the picker marks the sentence shown on the summary row');
  assert(library.recommended === 40 && library.favoriteHidden && library.mineHidden, 'the fresh library has 40 recommendations and empty favourite/mine groups');
  assert(library.refreshText === '换一批' && library.status.includes('未连接 DSH') && library.status.includes('保留上次的鼓励语'), 'the refresh controls explain that offline no new batch is made while DSH is disconnected');
  assert(library.auto === true && library.autoLabel.includes('自动换一批新的鼓励语'), 'the auto-refresh option is on and describes a batch refresh');
  assert(library.customMax === 200 && library.customButton === '添加', 'the add-your-own sentence form is available');
  assert(library.countLine.includes('共 40 句') && library.countLine.includes('推荐组 40') && library.countLine.includes('收藏 0') && library.countLine.includes('我自己 0'), 'the picker totals count custom and favourite sentences separately');
  await wait(350);
  await screenshot('ui-02-quotes.png');
  const picked = await evaluate(`(() => {
    const current = document.querySelector('.quote-item.is-current .quote-text');
    const candidates = [...document.querySelectorAll('[data-quote-group="recommended"] .quote-text[lang="en"]')];
    const pick = candidates.find(node => node !== current) || candidates[0];
    const result = { id: pick.dataset.id, text: pick.textContent };
    pick.click();
    return result;
  })()`);
  await waitFor(`document.querySelector('.summary-quote-track')?.textContent === ${JSON.stringify(picked.text)} && document.querySelector('.quotes-current-text')?.textContent === ${JSON.stringify(picked.text)}`, 'picked English sentence becomes current');
  assert(currentQuotes().currentId === picked.id, 'the picked sentence is persisted');
  assert(await evaluate(`document.querySelector('.quotes-current .quote-current-fav')?.classList.contains('is-favorite') === false`), 'the current sentence starts unfavorited');
  assert(currentQuotes().quotes.find(item => item.id === picked.id)?.favorite === false, 'the picked sentence is not a favourite yet');
  await evaluate(`(() => {
    const id = ${JSON.stringify(picked.id)};
    const row = document.querySelector('.quote-item[data-quote-id="' + id + '"]');
    window.__quoteStable = {
      modal: document.querySelector('.quotes-modal'), sheet: document.querySelector('.modal-sheet'),
      currentCard: document.querySelector('.quotes-current'), list: document.querySelector('[data-quote-list="recommended"]'),
      row, heart: row.querySelector('.quote-heart'), auto: document.getElementById('quotesAutoUpdate'),
      refresh: document.querySelector('[data-action="quotes-refresh"]'),
      customForm: document.getElementById('quoteCustomForm'), scroll: document.querySelector('.modal-sheet').scrollTop,
    };
    return true;
  })()`);
  await click('.quotes-current .quote-current-fav');
  await waitNode(() => currentQuotes().quotes.find(item => item.id === picked.id)?.favorite === true, 'encouragement favourite persisted in quote v2');
  await waitFor(`!!document.querySelector('[data-quote-group="favorite"] .quote-item.is-current.is-favorite')`, 'favourited sentence is marked with the heart and joined the favourite group');
  assert(await evaluate(`document.querySelector('.summary-quote-track')?.textContent === ${JSON.stringify(picked.text)}`), 'favoriting does not replace the sentence');
  const stable = await evaluate(`(() => {
    const m = window.__quoteStable;
    const row = document.querySelector('.quote-item[data-quote-id="' + ${JSON.stringify(picked.id)} + '"]');
    const svg = row?.querySelector('.quote-heart');
    return {
      modalSame: m.modal === document.querySelector('.quotes-modal'), sheetSame: m.sheet === document.querySelector('.modal-sheet'),
      currentCardSame: m.currentCard === document.querySelector('.quotes-current'), autoSame: m.auto === document.getElementById('quotesAutoUpdate'),
      refreshSame: m.refresh === document.querySelector('[data-action="quotes-refresh"]'), customFormSame: m.customForm === document.getElementById('quoteCustomForm'),
      rowSame: m.row === row, heartSame: m.heart === svg,
      rowGroup: row?.closest('[data-quote-group]')?.dataset.quoteGroup || '',
      fill: svg ? getComputedStyle(svg).fill : '', stroke: svg ? getComputedStyle(svg).stroke : '',
      scrollSame: m.scroll === document.querySelector('.modal-sheet').scrollTop,
      recommended: document.querySelectorAll('[data-quote-group="recommended"] .quote-item').length,
      favorites: document.querySelectorAll('[data-quote-group="favorite"] .quote-item').length,
      mineHidden: document.querySelector('[data-quote-group="mine"]')?.hidden === true,
      countLine: document.querySelector('.quotes-count-line')?.textContent || '',
      currentLabel: document.querySelector('.quote-current-label')?.textContent || '',
    };
  })()`);
  assert(stable.modalSame && stable.sheetSame && stable.currentCardSame && stable.autoSame && stable.refreshSame && stable.customFormSame, 'favouriting keeps the dialog, current card and controls mounted in place');
  assert(stable.rowSame && stable.heartSame && stable.rowGroup === 'favorite', 'the same sentence row simply moves to the favourite group without being rebuilt');
  assert(stable.fill !== 'none' && stable.fill !== 'transparent' && stable.fill === stable.stroke && stable.fill === 'rgb(199, 81, 113)', 'the favourited heart is filled solid pink rather than remaining an outline');
  assert(stable.scrollSame && stable.recommended === 39 && stable.favorites === 1 && stable.mineHidden, 'favouriting updates counts and group membership in place');
  assert(stable.countLine.includes('共 40 句') && stable.countLine.includes('推荐组 39') && stable.countLine.includes('收藏 1') && stable.currentLabel === '已收藏', 'favourite totals update without losing the original forty slots');

  const customText = '这是我自己写给未来的话。';
  await evaluate(`(() => { const input = document.getElementById('quoteCustomInput'); input.value = ${JSON.stringify(customText)}; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await click('#quoteCustomForm button[type="submit"]');
  await waitFor(`document.querySelector('.summary-quote-track')?.textContent === ${JSON.stringify(customText)} && document.querySelector('.quotes-current-text')?.textContent === ${JSON.stringify(customText)}`, 'a newly written sentence becomes current immediately');
  await waitNode(() => {
    const s = currentQuotes();
    const item = s.quotes.find(q => q.text === '这是我自己写给未来的话。');
    return Boolean(item && item.source === 'custom' && item.favorite === false && s.currentId === item.id);
  }, 'custom sentence saved in 我自己 without a favourite flag and shown as current');
  const customState = await evaluate(`(() => {
    const m = window.__quoteStable;
    const customRow = document.querySelector('[data-quote-list="mine"] .quote-item');
    if (customRow) window.__quoteStable.customRow = customRow;
    const groups = Object.fromEntries([...document.querySelectorAll('.quotes-group')].map(group => [group.dataset.quoteGroup, { hidden: group.hidden, count: group.querySelectorAll('.quote-item').length }]));
    const action = customRow?.querySelector('.quote-fav');
    const currentAction = document.querySelector('.quotes-current .quote-current-fav');
    return {
      modalSame: m.modal === document.querySelector('.quotes-modal'), sheetSame: m.sheet === document.querySelector('.modal-sheet'),
      autoSame: m.auto === document.getElementById('quotesAutoUpdate'), refreshSame: m.refresh === document.querySelector('[data-action="quotes-refresh"]'),
      favoriteRowSame: m.row === document.querySelector('.quote-item[data-quote-id="' + ${JSON.stringify(picked.id)} + '"]'),
      customRowSource: customRow?.dataset.quoteSource || '', customCurrent: customRow?.classList.contains('is-current') === true, customFavourite: customRow?.classList.contains('is-favorite') === true,
      customAction: action?.dataset.action || '', customHeart: Boolean(customRow?.querySelector('.quote-heart')), customTrash: Boolean(customRow?.querySelector('.quote-delete')),
      customButtonLabel: action?.getAttribute('aria-label') || '', currentAction: currentAction?.dataset.action || '',
      currentLabel: document.querySelector('.quote-current-label')?.textContent || '', currentHeart: Boolean(currentAction?.querySelector('.quote-heart')),
      inputCleared: document.getElementById('quoteCustomInput')?.value === '', inputFocused: document.activeElement?.id === 'quoteCustomInput',
      groups, countLine: document.querySelector('.quotes-count-line')?.textContent || '',
    };
  })()`);
  assert(customState.modalSame && customState.sheetSame && customState.autoSame && customState.refreshSame && customState.favoriteRowSame, 'adding a custom sentence updates the open dialog in place');
  assert(customState.customRowSource === 'custom' && customState.customCurrent && customState.customFavourite === false, 'the custom row is current and does not enter the favourite state');
  assert(customState.customAction === 'quote-delete' && customState.customTrash && !customState.customHeart && customState.customButtonLabel.includes('删除'), 'the custom row uses a delete button instead of a favourite heart');
  assert(customState.currentAction === 'quote-delete' && customState.currentLabel === '删除' && !customState.currentHeart, 'the current-sentence card also offers delete rather than favourite for a custom sentence');
  assert(customState.inputCleared && customState.inputFocused, 'the custom input clears and regains focus for another sentence');
  assert(customState.groups.recommended.count === 39 && customState.groups.favorite.count === 1 && !customState.groups.mine.hidden && customState.groups.mine.count === 1, 'a custom sentence appears only in 我自己 and does not consume a favourite slot');
  assert(customState.countLine.includes('共 41 句') && customState.countLine.includes('推荐组 39') && customState.countLine.includes('收藏 1') && customState.countLine.includes('我自己 1'), 'the totals count the custom sentence in 我自己 with the preserved favourite in 收藏');
  await screenshot('ui-02-quotes-groups.png');

  const offlinePick = await evaluate(`(() => {
    const current = document.querySelector('.quote-item.is-current .quote-text');
    const pick = [...document.querySelectorAll('[data-quote-group="recommended"] .quote-text')].find(node => node !== current);
    const result = { id: pick.dataset.id, text: pick.textContent };
    pick.click();
    return result;
  })()`);
  await waitFor(`document.querySelector('.summary-quote-track')?.textContent === ${JSON.stringify(offlinePick.text)} && document.querySelector('.quotes-current-text')?.textContent === ${JSON.stringify(offlinePick.text)}`, 'a recommended sentence is selected before trying 换一批 without DSH');
  const beforeOffline = currentQuotes();
  const preservedTexts = beforeOffline.quotes.filter(item => item.source === 'custom' || item.favorite === true).map(item => item.text);
  assert(beforeOffline.quotes.filter(item => item.source !== 'custom' && item.favorite !== true).length === 39 && preservedTexts.length === 2, 'before the offline click there are 39 unfavourited slots and two protected ones');
  await click('[data-action="quotes-refresh"]');
  await waitFor(`document.getElementById('toast')?.textContent.includes('未连接 DSH，已保留当前鼓励语；连接后再换一批。')`, '换一批 without DSH explains that it kept the current library');
  await wait(400);
  const afterOffline = currentQuotes();
  assert(JSON.stringify(afterOffline) === JSON.stringify(beforeOffline), 'pressing 换一批 without DSH leaves quotes.json completely unchanged');
  assert(await evaluate(`document.querySelector('.summary-quote-track')?.textContent === ${JSON.stringify(offlinePick.text)} && document.querySelector('.quotes-current-text')?.textContent === ${JSON.stringify(offlinePick.text)}`), 'pressing 换一批 without DSH leaves the current sentence visible and unchanged');
  const afterOfflineUi = await evaluate(`(() => {
    const m = window.__quoteStable;
    return {
      modalSame: m.modal === document.querySelector('.quotes-modal'), sheetSame: m.sheet === document.querySelector('.modal-sheet'),
      autoSame: m.auto === document.getElementById('quotesAutoUpdate'), refreshSame: m.refresh === document.querySelector('[data-action="quotes-refresh"]'),
      favoriteRowSame: m.row === document.querySelector('.quote-item[data-quote-id="' + ${JSON.stringify(picked.id)} + '"]'),
      customRowSame: m.customRow === document.querySelector('[data-quote-list="mine"] .quote-item'),
      customAction: document.querySelector('[data-quote-list="mine"] .quote-item .quote-fav')?.dataset.action || '',
      customHeart: Boolean(document.querySelector('[data-quote-list="mine"] .quote-item .quote-heart')),
      customTrash: Boolean(document.querySelector('[data-quote-list="mine"] .quote-item .quote-delete')),
      refreshEnabled: document.querySelector('[data-action="quotes-refresh"]')?.disabled === false,
      status: document.querySelector('.quotes-refresh-status')?.textContent || '',
      summary: document.querySelector('.summary-quote-track')?.textContent || '',
    };
  })()`);
  assert(afterOfflineUi.modalSame && afterOfflineUi.sheetSame && afterOfflineUi.autoSame && afterOfflineUi.refreshSame, 'the offline click keeps the dialog and its controls mounted');
  assert(afterOfflineUi.favoriteRowSame && afterOfflineUi.customRowSame && afterOfflineUi.customAction === 'quote-delete' && afterOfflineUi.customTrash && !afterOfflineUi.customHeart && afterOfflineUi.refreshEnabled, 'the offline click preserves rows and leaves delete and 换一批 available');
  assert(afterOfflineUi.summary === offlinePick.text && afterOfflineUi.status.includes('保留上次的鼓励语'), 'the offline status explains that the last saved library stays');
  assert(afterOffline.quotes.filter(item => item.favorite === true).length === 1 && afterOffline.quotes.length === 41, 'the saved library, its favourite, and the custom sentence are untouched');
  await wait(4200);
  await screenshot('ui-02-quotes-offline-kept.png');

  // A DSH instance that was already running before the widget boots triggers one startup auto-refresh.
  const now = new Date().toISOString();
  writeFileSync(bridgeFile, JSON.stringify({
    version: 1, pid: 424242, startedAt: '2026-01-01T00:00:00.000Z', heartbeatAt: now, sessionId: 'smoke-plan-chat',
    lastCheckAt: now, lastCheckOk: true, lastCheckMessage: '已连接主对话 · 前方道路拥堵，但您仍在最优路线上',
    lastNotifyAt: now, lastNotifyOk: true, lastNotifyMessage: '已通知主规划对话执行启动同步检查。',
  }, null, 2) + '\n', 'utf8');
  await waitFor(`document.getElementById('syncText')?.textContent.includes('DSH 已连接') && document.getElementById('connectionBar')?.textContent.includes('前方道路拥堵，但您仍在最优路线上')`, 'live connection reflected');
  await waitNode(() => existsSync(quoteRequestFile) && readJson(quoteRequestFile).reason === 'startup' && readJson(quoteRequestFile).requesterBootId === readJson(widgetBootFile).bootId, 'widget asks an already-running DSH for a fresh startup batch');
  const refreshRequest = readJson(quoteRequestFile);
  await waitFor(`document.querySelector('[data-action="quotes-refresh"]')?.disabled === true && document.querySelector('[data-action="quotes-refresh"]')?.textContent === '正在更新…' && document.querySelector('.quotes-refresh-status')?.textContent.includes('正在请 DSH')`, 'the open dialog shows that DSH generation is pending');
  assert(Boolean(refreshRequest.id) && refreshRequest.reason === 'startup' && refreshRequest.requesterBootId === readJson(widgetBootFile).bootId && refreshRequest.requesterPid === readJson(widgetBootFile).pid, 'startup request carries a fresh id, the startup reason and the live widget boot identity');
  const dshReply = Array.from({ length: 40 }, (_, index) => index % 2 === 0 ? `DSH 新短句，第 ${index + 1} 句。` : `A fresh DSH sentence number ${index + 1}.`);
  const beforeDsh = currentQuotes();
  const beforeDshCurrent = beforeDsh.currentId;
  writeFileSync(quoteResponseFile, JSON.stringify({ version: 1, requestId: refreshRequest.id, status: 'done', at: new Date().toISOString(), quotes: dshReply }, null, 2) + '\n', 'utf8');
  await waitNode(() => {
    const s = currentQuotes();
    const generated = s.quotes.filter(item => item.source === 'generated' && item.favorite !== true);
    const kept = s.quotes.filter(item => item.source === 'custom' || item.favorite === true);
    return generated.length === 40 && generated.every(item => item.id.startsWith('gen-dsh-'))
      && dshReply.every(text => generated.some(item => item.text === text))
      && preservedTexts.every(text => kept.some(item => item.text === text))
      && s.currentId !== beforeDshCurrent;
  }, 'DSH-generated startup batch is validated, applied and keeps both protected sentences', 12000);
  const afterDsh = currentQuotes();
  const dshCurrentText = afterDsh.quotes.find(item => item.id === afterDsh.currentId)?.text || '';
  await waitFor(`document.querySelector('.summary-quote-track')?.textContent === ${JSON.stringify(dshCurrentText)} && document.querySelector('.quotes-current-text')?.textContent === ${JSON.stringify(dshCurrentText)}`, 'the DSH-generated startup sentence becomes current');
  await waitFor(`document.querySelector('.quotes-refresh-status')?.textContent.includes('已更新 40 句新的鼓励语') && document.querySelector('[data-action="quotes-refresh"]')?.disabled === false`, 'the dialog reports the finished DSH batch and re-enables refresh');
  await waitNode(() => !existsSync(quoteRequestFile) && !existsSync(quoteResponseFile), 'finished quote request and response files are cleaned up');
  const afterDshUi = await evaluate(`(() => {
    const m = window.__quoteStable;
    return {
      modalSame: m.modal === document.querySelector('.quotes-modal'), sheetSame: m.sheet === document.querySelector('.modal-sheet'),
      favoriteRowSame: m.row === document.querySelector('.quote-item[data-quote-id="' + ${JSON.stringify(picked.id)} + '"]'),
      customRowSame: m.customRow === document.querySelector('[data-quote-list="mine"] .quote-item'),
      status: document.querySelector('.quotes-refresh-status')?.textContent || '',
      buttonText: document.querySelector('[data-action="quotes-refresh"]')?.textContent || '',
    };
  })()`);
  assert(afterDshUi.modalSame && afterDshUi.sheetSame && afterDshUi.favoriteRowSame && afterDshUi.customRowSame, 'a DSH-generated batch updates the same open dialog without rebuilding it');
  assert(afterDshUi.buttonText === '换一批' && afterDshUi.status.includes('已更新 40 句新的鼓励语'), 'the finished DSH batch is reported in place');
  assert(afterDsh.quotes.filter(item => item.favorite === true).length === 1 && afterDsh.quotes.filter(item => item.source === 'custom').length === 1, 'the favourite and the custom sentence remain after the DSH-generated startup batch');
  await screenshot('ui-02-quotes-dsh-refresh.png');

  // A user-written sentence can be removed directly; the rest of the library
  // stays, the dialog is not rebuilt, and the current card returns to favourite.
  const removeText = '这句话写完就删掉。';
  await evaluate(`(() => { const input = document.getElementById('quoteCustomInput'); input.value = ${JSON.stringify(removeText)}; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await click('#quoteCustomForm button[type="submit"]');
  await waitFor(`document.querySelector('.summary-quote-track')?.textContent === ${JSON.stringify(removeText)} && document.querySelector('.quotes-current-text')?.textContent === ${JSON.stringify(removeText)}`, 'a second custom sentence becomes current before deletion');
  await waitNode(() => {
    const s = currentQuotes();
    const item = s.quotes.find(q => q.text === '这句话写完就删掉。');
    return Boolean(item && item.source === 'custom' && item.favorite === false && s.currentId === item.id);
  }, 'a second custom sentence is stored without a favourite flag');
  const beforeDelete = currentQuotes();
  const deleteLook = await evaluate(`(() => {
    const row = document.querySelector('[data-quote-list="mine"] .quote-item.is-current');
    const action = row?.querySelector('.quote-fav');
    const currentAction = document.querySelector('.quotes-current .quote-current-fav');
    return { rowAction: action?.dataset.action || '', rowTrash: Boolean(row?.querySelector('.quote-delete')), rowHeart: Boolean(row?.querySelector('.quote-heart')),
      currentAction: currentAction?.dataset.action || '', currentLabel: document.querySelector('.quote-current-label')?.textContent || '', currentTrash: Boolean(currentAction?.querySelector('.quote-delete')),
      modalSame: window.__quoteStable.modal === document.querySelector('.quotes-modal'), sheetSame: window.__quoteStable.sheet === document.querySelector('.modal-sheet') };
  })()`);
  assert(deleteLook.rowAction === 'quote-delete' && deleteLook.rowTrash && !deleteLook.rowHeart && deleteLook.currentAction === 'quote-delete' && deleteLook.currentTrash && deleteLook.currentLabel === '删除', 'custom rows and the current card both show the delete control');
  await click('[data-quote-list="mine"] .quote-item.is-current [data-action="quote-delete"]');
  await waitNode(() => {
    const s = currentQuotes();
    return !s.quotes.some(q => q.text === '这句话写完就删掉。') && s.quotes.length === beforeDelete.quotes.length - 1
      && s.quotes.filter(q => q.source === 'custom').length === 1 && s.quotes.some(q => q.text === '这是我自己写给未来的话。');
  }, 'deleting a custom sentence removes only that sentence and keeps the other custom sentence');
  await waitFor(`document.getElementById('toast')?.textContent.includes('已删除这句鼓励语')`, 'deleting a custom sentence shows a confirmation toast');
  const afterDelete = await evaluate(`(() => {
    const currentAction = document.querySelector('.quotes-current .quote-current-fav');
    return { modalSame: window.__quoteStable.modal === document.querySelector('.quotes-modal'), sheetSame: window.__quoteStable.sheet === document.querySelector('.modal-sheet'),
      currentAction: currentAction?.dataset.action || '', currentLabel: document.querySelector('.quote-current-label')?.textContent || '', currentHeart: Boolean(currentAction?.querySelector('.quote-heart')),
      currentTrash: Boolean(currentAction?.querySelector('.quote-delete')), mine: document.querySelectorAll('[data-quote-list="mine"] .quote-item').length,
      countLine: document.querySelector('.quotes-count-line')?.textContent || '' };
  })()`);
  assert(afterDelete.modalSame && afterDelete.sheetSame && afterDelete.mine === 1, 'deleting a custom sentence keeps the dialog mounted and updates the 我自己 group in place');
  assert(afterDelete.currentAction === 'quote-favorite' && afterDelete.currentLabel !== '删除' && afterDelete.currentHeart && !afterDelete.currentTrash, 'after deletion the current card returns to the normal favourite control');
  assert(afterDelete.countLine.includes('共 42 句') && afterDelete.countLine.includes('推荐组 40') && afterDelete.countLine.includes('收藏 1') && afterDelete.countLine.includes('我自己 1'), 'deleting a custom sentence updates the counts without changing favourites or slots');
  await screenshot('ui-02-quotes-custom-deleted.png');

  await evaluate(`(() => { const input = document.getElementById('quotesAutoUpdate'); input.checked = false; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitNode(() => currentQuotes().autoUpdate === false, 'auto-update setting saved off');
  await evaluate(`(() => { const input = document.getElementById('quotesAutoUpdate'); input.checked = true; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitNode(() => currentQuotes().autoUpdate === true, 'auto-update setting saved on again');
  assert(await evaluate(`window.__quoteStable.modal === document.querySelector('.quotes-modal') && window.__quoteStable.sheet === document.querySelector('.modal-sheet')`), 'toggling auto-update also keeps the dialog mounted');
  await click('.modal-sheet [data-action="modal-close"]');
  await waitFor(`!document.querySelector('.quotes-modal')`, 'encouragement picker closed');
  await wait(300);
  await screenshot('ui-01-connected.png');
  unlinkSync(bridgeFile);
  await waitFor(`document.getElementById('syncText')?.textContent.includes('独立运行') && !document.getElementById('connectionBar')`, 'live disconnect reflected after reconnect cycle');

  // 1. Create a goal through the widget itself.
  await click('[data-action="new-goal"]');
  await waitFor(`!!document.getElementById('goalForm')`, 'new goal dialog');
  assert(await evaluate(`!document.querySelector('#goalForm [name="status"]')`), 'a new goal no longer asks for a lifecycle status');
  for (const [selector, label] of [
    ['select[name="horizon"]', 'horizon select'],
    ['input[name="targetDate"]', 'target date field'],
  ]) {
    await click(selector);
    await wait(180);
    assert(await evaluate(`!!document.getElementById('goalForm') && !!document.querySelector('.modal-sheet')`), `clicking the ${label} keeps the new-goal dialog open`);
  }
  await wait(220);
  await screenshot('ui-02-new-goal.png');
  await submit('goalForm', { title: '周末整理书桌', horizon: 'short', targetDate: '2026-12-28', why: '给下周腾出清爽的工作区' });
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
  assert((await evaluate(`document.querySelector('.detail-notes .detail-empty')?.textContent || ''`)).includes('还没有建议或备注'), 'detail opens with an empty advice state');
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
  await click('.board-toolbar [data-action="appearance"]');
  await waitFor(`!!document.querySelector('.modal-sheet')`, 'appearance dialog');
  await wait(320);
  await screenshot('ui-04-appearance.png');
  assert(await evaluate(`!document.getElementById('retentionDays')`), 'completed-retention options now live in settings, not appearance');
  assert(await evaluate(`document.querySelectorAll('[data-action="appearance-ball-style"]').length === 0`), 'appearance no longer offers alternate floating-ball skins');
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
  const themeCycle = [];
  let expectedTheme = currentState().theme;
  for (const expected of ['light', 'dark', 'system']) {
    await click('#themeBtn');
    for (let attempt = 0; attempt < 40 && currentState().theme !== expected; attempt += 1) await wait(100);
    expectedTheme = currentState().theme;
    themeCycle.push(expectedTheme);
    assert(await evaluate(`!document.querySelector('.modal-sheet')`), 'the top-bar theme button switches the theme directly without opening Appearance');
  }
  assert(themeCycle.join(',') === 'light,dark,system', 'the top-bar theme button cycles light, dark, and follow-system');

  // 4b. Settings: shorter/custom retention, default horizon, completion prompt, version.
  await click('.board-toolbar [data-action="settings"]');
  await waitFor(`!!document.getElementById('retentionDays') && !!document.getElementById('promptOnAllSteps')`, 'settings dialog');
  await wait(2500);
  assert(await evaluate(`document.querySelector('.modal-sheet').textContent.includes(${JSON.stringify(`v${packageVersion}`)})`), 'settings shows the running widget version');
  assert(await evaluate(`typeof window.planBoard?.window?.openDataFolder === 'function'`), 'settings exposes the native open-data-folder action');
  assert(await evaluate(`!document.getElementById('ballModeToggle') && !document.querySelector('[data-action="settings-ball-mode"]')`), 'the floating-ball switch is not duplicated inside Settings');
  assert(await evaluate(`!!document.getElementById('ballModeBtn')`), 'the floating-ball switch lives in the top bar');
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
  const originalUndoLimit = currentPlan().settings.undoLimit ?? 5;
  await submit('undoLimitForm', { undoLimit: '3' });
  for (let attempt = 0; attempt < 40 && currentPlan().settings.undoLimit !== 3; attempt += 1) await wait(100);
  assert(currentPlan().settings.undoLimit === 3, 'the undo-history limit can be changed from settings');
  await submit('undoLimitForm', { undoLimit: '0' });
  await wait(260);
  assert(currentPlan().settings.undoLimit === 3 && await evaluate(`!!document.getElementById('undoLimitForm')`), 'an invalid undo limit is rejected without closing settings');
  await submit('undoLimitForm', { undoLimit: String(originalUndoLimit) });
  for (let attempt = 0; attempt < 40 && currentPlan().settings.undoLimit !== originalUndoLimit; attempt += 1) await wait(100);
  assert(currentPlan().settings.undoLimit === originalUndoLimit, 'the undo-history limit can be restored');
  await click('[data-action="settings-default-horizon"][data-value="long"]');
  for (let attempt = 0; attempt < 40 && currentState().defaultHorizon !== 'long'; attempt += 1) await wait(100);
  assert(currentState().defaultHorizon === 'long', 'the default goal horizon is saved from settings');
  await evaluate(`(() => { const input = document.getElementById('promptOnAllSteps'); input.checked = false; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  for (let attempt = 0; attempt < 40 && currentState().promptOnAllSteps !== false; attempt += 1) await wait(100);
  assert(currentState().promptOnAllSteps === false, 'the completion prompt can be turned off in settings');
  await evaluate(`(() => { const input = document.getElementById('promptOnAllSteps'); input.checked = true; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  for (let attempt = 0; attempt < 40 && currentState().promptOnAllSteps !== true; attempt += 1) await wait(100);
  assert(currentState().promptOnAllSteps === true, 'the completion prompt can be turned back on');
  assert(await evaluate(`document.getElementById('syncOnStartup')?.checked === true`), 'startup sync notification is enabled by default');
  await evaluate(`(() => { const input = document.getElementById('syncOnStartup'); input.checked = false; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  for (let attempt = 0; attempt < 40 && currentState().syncOnStartup !== false; attempt += 1) await wait(100);
  assert(currentState().syncOnStartup === false, 'startup sync notification can be turned off from settings');
  await evaluate(`(() => { const input = document.getElementById('syncOnStartup'); input.checked = true; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  for (let attempt = 0; attempt < 40 && currentState().syncOnStartup !== true; attempt += 1) await wait(100);
  assert(currentState().syncOnStartup === true, 'startup sync notification can be turned back on');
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
  await waitFor(`!!document.querySelector('.completion-sheet') && !!document.querySelector('[data-action="completion-not-yet"]')`, 'completion question after checking the last step');
  await wait(320);
  await screenshot('ui-07-completion-ask.png');
  const completionText = await evaluate(`document.querySelector('.modal-sheet')?.textContent || ''`);
  assert(completionText.includes('不改步骤就不再询问') && !completionText.includes('只要步骤没有增减'), 'the completion prompt uses the shorter explanation');
  const completionLayout = await evaluate(`(() => {
    const sheet = document.querySelector('.completion-sheet');
    if (!sheet) return null;
    const titles = [...sheet.querySelectorAll('.completion-title')];
    const notes = [...sheet.querySelectorAll('.completion-note')];
    const close = sheet.querySelector('.modal-close');
    if (titles.length !== 2 || notes.length !== 2 || !close) return { titles: titles.length, notes: notes.length };
    const tr = titles.map(node => node.getBoundingClientRect());
    const nr = notes.map(node => node.getBoundingClientRect());
    const cr = close.getBoundingClientRect();
    const sr = sheet.getBoundingClientRect();
    const actions = sheet.querySelector('.completion-actions')?.getBoundingClientRect();
    const style = nodes => nodes.map(node => getComputedStyle(node));
    const ts = style(titles), ns = style(notes);
    const spread = values => Math.max(...values) - Math.min(...values);
    const titleRange = document.createRange();
    titleRange.selectNodeContents(titles[0]);
    const titleText = titleRange.getBoundingClientRect();
    return {
      titles: titles.length,
      notes: notes.length,
      sheetHeight: sr.height,
      textLeftSpread: spread([...tr, ...nr].map(rect => rect.left)),
      pairGaps: nr.map((rect, index) => rect.top - tr[index].bottom),
      titleHeights: tr.map(rect => rect.height),
      noteHeights: nr.map(rect => rect.height),
      titleSizes: ts.map(item => item.fontSize),
      noteSizes: ns.map(item => item.fontSize),
      titleWeights: ts.map(item => Number(item.fontWeight)),
      noteWeights: ns.map(item => Number(item.fontWeight)),
      titleLineHeights: ts.map(item => parseFloat(item.lineHeight)),
      noteLineHeights: ns.map(item => parseFloat(item.lineHeight)),
      actionsGap: actions ? actions.top - nr[1].bottom : -1,
      closeInside: Boolean(cr.top >= sr.top && cr.right <= sr.right),
      closeBeforeTitle: cr.left >= titleText.right,
    };
  })()`);
  assert(completionLayout?.titles === 2 && completionLayout?.notes === 2, 'completion prompt has two bold lines and two small explanatory lines');
  assert(completionLayout.sheetHeight <= 160, 'completion prompt is compact (<= 160px tall)');
  assert(completionLayout.textLeftSpread <= 0.5, 'completion headings and explanations share the same left edge');
  assert(completionLayout.pairGaps.every(gap => gap >= 1.5 && gap <= 2.5) && Math.abs(completionLayout.pairGaps[0] - completionLayout.pairGaps[1]) <= 0.1, 'both completion pairs use the same tight bold-to-note gap');
  assert(new Set(completionLayout.titleSizes).size === 1 && new Set(completionLayout.noteSizes).size === 1, 'completion titles and notes each use one consistent font size');
  assert(completionLayout.titleWeights.every(weight => weight >= 650) && completionLayout.noteWeights.every(weight => weight <= 500), 'completion titles stay bold and notes stay regular');
  assert(completionLayout.pairGaps[0] <= 2.5 && completionLayout.titleLineHeights.every((height, index) => height <= 20) && completionLayout.noteLineHeights.every((height, index) => height <= 16), 'completion line heights are compact');
  assert(completionLayout.actionsGap >= 7 && completionLayout.actionsGap <= 11, 'completion buttons sit close below the second explanation');
  assert(completionLayout.closeInside && completionLayout.closeBeforeTitle, 'completion close button sits inside the sheet without overlapping the title');
  assert(completionLayout.titleHeights.every((height, index) => height <= completionLayout.titleLineHeights[index] * 1.5) && completionLayout.noteHeights.every((height, index) => height <= completionLayout.noteLineHeights[index] * 1.5), 'each completion pair stays on one bold line and one small line in this case');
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
  assert(await evaluate(`!document.querySelector('.completion-sheet')`), 'ticking the same steps again does not ask twice');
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
  await waitFor(`!!document.querySelector('.completion-sheet')`, 'completion question after restoring the goal and checking all steps again');
  await wait(320);
  await screenshot('ui-09-completion-confirm.png');
  await click('[data-action="completion-confirm"]');
  await waitFor(`!document.querySelector('.completion-sheet')`, 'completion question closed after confirming');
  for (let attempt = 0; attempt < 40 && currentPlan().goals.find(item => item.id === goal.id).status !== 'done'; attempt += 1) await wait(100);
  assert(currentPlan().goals.find(item => item.id === goal.id).status === 'done', 'choosing completed moves the goal into completed');

  // 9. Window preferences live in Settings and survive a re-render.
  await click('.board-toolbar [data-action="settings"]');
  await waitFor(`!!document.getElementById('edgeDock')`, 'window section in settings');
  assert(await evaluate(`document.getElementById('edgeDock').checked === true`), 'edge docking is enabled by default');
  await evaluate(`(() => { const input = document.getElementById('edgeDock'); input.checked = false; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  for (let attempt = 0; attempt < 40 && currentState().edgeDock !== false; attempt += 1) await wait(100);
  assert(currentState().edgeDock === false, 'edge docking can be turned off from settings');
  await evaluate(`(() => { const input = document.getElementById('edgeDock'); input.checked = true; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  for (let attempt = 0; attempt < 40 && currentState().edgeDock !== true; attempt += 1) await wait(100);
  assert(currentState().edgeDock === true, 'edge docking can be turned back on from settings');
  await wait(300);
  await screenshot('ui-10-settings-window.png');
  await click('[data-action="modal-close"]');
  await waitFor(`!document.querySelector('.modal-sheet')`, 'settings closed before check-in test');

  // 10. A normal long goal starts without check-in controls; a linked timer can opt it in.
  await click('.board-toolbar [data-action="new-goal"]');
  await waitFor(`!!document.getElementById('goalForm')`, 'new long goal dialog');
  await submit('goalForm', {
    title: '每日打卡与计时测试', horizon: 'long',
    targetDate: '2027-01-31', why: '验证每日打卡、计时与撤销',
  });
  await waitFor(`[...document.querySelectorAll('.goal-title')].some(node => node.textContent === '每日打卡与计时测试')`, 'long goal created');
  let v6Goal = currentPlan().goals.find(item => item.title === '每日打卡与计时测试');
  assert(v6Goal?.horizon === 'long', 'a long goal can be created from the widget');
  await click(`article[data-goal="${v6Goal.id}"] [data-action="step-add"]`);
  await waitFor(`!!document.getElementById('newStepForm')`, 'dialog for the check-in step');
  await submit('newStepForm', { title: '每天读一章并记下要点' });
  await waitFor(`!!document.querySelector('article[data-goal="${v6Goal.id}"] [data-action="step-toggle"]')`, 'step on the long goal');
  v6Goal = currentPlan().goals.find(item => item.id === v6Goal.id);
  const v6Step = v6Goal.steps[0];
  const goalV6 = () => currentPlan().goals.find(item => item.id === v6Goal.id);
  const dateKey = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const todayKey = dateKey(new Date());
  const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayKey = dateKey(yesterday);
  assert(goalV6().checkin.enabled === false, 'daily check-in starts disabled');
  assert(await evaluate(`!document.querySelector('article[data-goal="${v6Goal.id}"] .checkin-block') && !document.querySelector('article[data-goal="${v6Goal.id}"] [data-action="checkin-enable"]')`), 'no daily check-in controls are forced onto a normal long goal card');
  await click(`article[data-goal="${v6Goal.id}"] .goal-title-btn`);
  await waitFor(`!!document.querySelector('.detail-body')`, 'detail dialog before any timer');
  assert(await evaluate(`!document.querySelector('.detail-checkin') && !document.querySelector('.detail-focus') && !document.querySelector('[data-action="checkin-enable"]')`), 'a normal long goal shows no check-in or focus block before it is linked to a timer');
  await click('.modal-sheet [data-action="modal-close"]');
  await waitFor(`!document.querySelector('.detail-body')`, 'detail closed before timer test');

  // 11. Timer: plain timing is always available; check-in is opt-in through a
  // linked countdown/pomodoro, and targeted timers become focus stats.
  const setTimerGoal = async goalId => evaluate(`(() => {
    const select = document.getElementById('timerGoal');
    if (!select) return false;
    select.value = ${JSON.stringify(goalId)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await click('.board-toolbar [data-action="timer-open"]');
  await waitFor(`!!document.getElementById('timerForm')`, 'timer dialog');
  const timerChoices = await evaluate(`[...document.getElementById('timerGoal').options].map(option => [option.value, option.textContent])`);
  assert(timerChoices[0]?.[0] === '' && timerChoices[0]?.[1].includes('单纯计时'), 'the timer dialog offers plain timing as the default choice');
  assert(timerChoices.some(choice => choice[0] === v6Goal.id), 'timer dialog can link an active goal');
  assert((await evaluate(`[...document.querySelectorAll('[data-action="timer-mode"]')].map(node => node.dataset.value).join(',')`)) === 'countdown,stopwatch,pomodoro', 'timer dialog offers countdown, stopwatch and pomodoro');
  await setTimerGoal(v6Goal.id);
  await waitFor(`!!document.getElementById('timerDailyCheckin')`, 'daily check-in option appears for a linked long goal');
  assert(await evaluate(`document.getElementById('timerDailyCheckin').checked === false`), 'daily check-in is not preselected for a goal that has not enabled it');
  await waitFor(`[...document.getElementById('timerStep')?.options || []].some(option => option.value === ${JSON.stringify(v6Step.id)})`, 'timer step link available');
  await click('[data-action="timer-mode"][data-value="countdown"]');
  await waitFor(`!!document.getElementById('timerMinutes')`, 'countdown inputs');
  await submit('timerForm', { minutes: '0', seconds: '2', goalId: v6Goal.id, stepId: v6Step.id, label: '倒计时界面测试', dailyCheckin: true });
  await waitNode(() => currentTimer().active?.mode === 'countdown' && currentTimer().active?.status === 'running', 'countdown active');
  await waitFor(`!!document.querySelector('[data-timer-active]')`, 'active timer card');
  assert(currentTimer().active.goalId === v6Goal.id && currentTimer().active.stepId === v6Step.id && currentTimer().active.dailyCheckin === true, 'countdown stores its linked goal, step and daily check-in choice');
  await wait(220);
  await screenshot('ui-12-timer-countdown.png', { waitForToast: false });
  await waitNode(() => currentTimer().active === null && currentTimer().history[0]?.mode === 'countdown', 'countdown auto-finished', 7000);
  await waitNode(() => goalV6()?.checkin.enabled === true && goalV6().checkin.dates.includes(todayKey), 'daily check-in recorded after linked countdown');
  assert(currentTimer().history[0].completed === true && currentTimer().history[0].durationSec === 2 && currentTimer().history[0].dailyCheckin === true, 'a two-second countdown finishes itself and remembers the check-in choice');
  assert(goalV6().status === 'active' && goalV6().steps[0].done === false, 'finishing a linked timer does not silently tick the step or finish the goal');
  assert(goalV6().checkin.dates.length === 1, 'finishing a linked countdown automatically checks in today without a separate check-in form');
  await waitFor(`document.querySelector('article[data-goal="${v6Goal.id}"] .tag-checkin')?.textContent.includes('打卡 1 天')`, 'check-in badge appears on the goal card after the linked countdown');
  await waitFor(`document.querySelector('.timer-history')?.textContent.includes('倒计时界面测试')`, 'timer history rendered');
  await evaluate(`(() => { const sheet = document.querySelector('.modal-sheet'); if (sheet) sheet.scrollTop = sheet.scrollHeight; return true; })()`);
  await wait(260);
  await screenshot('ui-13-timer-history.png');
  await click('.modal-sheet [data-action="modal-close"]');
  await waitFor(`!document.querySelector('.timer-form')`, 'timer dialog closed after countdown');

  await click(`article[data-goal="${v6Goal.id}"] .goal-title-btn`);
  await waitFor(`!!document.querySelector('.detail-body') && !!document.querySelector('.detail-focus') && !!document.querySelector('.detail-checkin')`, 'detail dialog shows focus stats and daily check-in after a linked countdown');
  await waitFor(`document.querySelectorAll('.checkin-calendar .checkin-day').length === 56`, 'eight-week check-in grid appears only after check-in was enabled by a linked timer');
  assert(await evaluate(`document.querySelector('.checkin-calendar .checkin-day.is-on')?.dataset.date === ${JSON.stringify(todayKey)}`), 'the calendar marks today as checked in after the linked countdown');
  const firstFocus = await evaluate(`({
    stats: [...document.querySelectorAll('.detail-focus .focus-stats strong')].map(node => node.textContent),
    todayBar: !!document.querySelector('.detail-focus .focus-chart .focus-day.is-today.has-focus'),
    recent: [...document.querySelectorAll('.detail-focus .focus-record-title')].map(node => node.textContent),
    checkin: [...document.querySelectorAll('.detail-checkin .checkin-stats strong')].map(node => node.textContent)
  })`);
  assert(firstFocus.stats.join('|') === '1|2 秒|1', 'focus stats aggregate count, total time and active days for this goal');
  assert(firstFocus.todayBar, 'focus stats chart marks today as an active day');
  assert(firstFocus.recent.some(text => text.includes('倒计时界面测试')), 'focus stats list the linked timer as a recent session');
  assert(firstFocus.checkin.join('|') === '1|1|1', 'check-in detail shows the automatically recorded day');
  await click(`button[data-action="checkin-day-toggle"][data-goal="${v6Goal.id}"][data-date="${yesterdayKey}"]`);
  await waitNode(() => goalV6()?.checkin.dates.includes(yesterdayKey), 'yesterday backfilled');
  await waitFor(`document.querySelectorAll('.detail-checkin .checkin-stats strong')[0]?.textContent === '2' && document.querySelector('article[data-goal="${v6Goal.id}"] .tag-checkin')?.textContent.includes('打卡 2 天')`, 'backfilled check-in updates both detail and card badge');
  assert(goalV6().checkin.dates.includes(todayKey) && goalV6().checkin.dates.includes(yesterdayKey), 'backfilling yesterday keeps today and saves a second check-in date');
  await wait(300);
  await screenshot('ui-11-checkin-detail.png');
  await evaluate(`(() => { const block = document.querySelector('.detail-checkin'); if (block) block.scrollIntoView({ block: 'start' }); return true; })()`);
  await wait(260);
  await screenshot('ui-11b-checkin-calendar.png');
  await click('.modal-sheet [data-action="modal-close"]');
  await waitFor(`!document.querySelector('.detail-body')`, 'detail closed after check-in and focus stats');

  // A linked stopwatch still records focused time, but it never ticks the daily check-in.
  await click('.board-toolbar [data-action="timer-open"]');
  await waitFor(`!!document.getElementById('timerForm')`, 'timer dialog reopened');
  await click('[data-action="timer-mode"][data-value="stopwatch"]');
  await waitFor(`!document.getElementById('timerMinutes')`, 'stopwatch mode selected');
  await setTimerGoal(v6Goal.id);
  await waitFor(`[...document.getElementById('timerStep')?.options || []].some(option => option.value === ${JSON.stringify(v6Step.id)})`, 'stopwatch step link available');
  assert(await evaluate(`!document.getElementById('timerDailyCheckin')`), 'a stopwatch does not offer daily check-in');
  await submit('timerForm', { goalId: v6Goal.id, stepId: v6Step.id, label: '正计时界面测试' });
  await waitNode(() => currentTimer().active?.mode === 'stopwatch' && currentTimer().active?.status === 'running', 'stopwatch active');
  assert(currentTimer().active.dailyCheckin === false && currentTimer().active.goalId === v6Goal.id, 'a linked stopwatch keeps its focus target without a check-in flag');
  await waitFor(`!!document.querySelector('[data-timer-active]')`, 'active stopwatch card');
  await wait(400);
  await click('[data-timer-active] [data-action="timer-pause"]');
  await waitNode(() => currentTimer().active?.status === 'paused', 'stopwatch paused');
  await waitFor(`document.querySelector('[data-timer-active]')?.textContent.includes('已暂停')`, 'paused state rendered');
  const frozenElapsed = currentTimer().active.accumulatedMs;
  await wait(750);
  assert(currentTimer().active.accumulatedMs === frozenElapsed, 'pausing a stopwatch freezes elapsed time');
  await screenshot('ui-14-timer-paused.png');
  await click('[data-timer-active] [data-action="timer-resume"]');
  await waitNode(() => currentTimer().active?.status === 'running', 'stopwatch resumed');
  await waitFor(`!document.querySelector('[data-timer-active]')?.textContent.includes('已暂停')`, 'running state rendered');
  await wait(900);
  await click('[data-timer-active] [data-action="timer-finish"]');
  await waitNode(() => currentTimer().active === null && currentTimer().history[0]?.mode === 'stopwatch', 'stopwatch finished');
  assert(currentTimer().history[0].label === '正计时界面测试' && currentTimer().history[0].durationSec >= 1 && currentTimer().history[0].dailyCheckin === false, 'finished stopwatch records label and accumulated duration without a check-in');
  assert(goalV6().checkin.dates.length === 2, 'a linked stopwatch does not add another check-in date');
  await waitFor(`!!document.getElementById('timerForm')`, 'timer form returns after finishing');
  await click('.modal-sheet [data-action="modal-close"]');
  await waitFor(`!document.querySelector('.timer-form')`, 'timer dialog closed after stopwatch');

  // Pomodoro is a countdown with a tomato label; plain pomodoro never writes a goal's check-in.
  await click('.board-toolbar [data-action="timer-open"]');
  await waitFor(`!!document.getElementById('timerForm')`, 'timer dialog opened for pomodoro');
  await click('[data-action="timer-mode"][data-value="pomodoro"]');
  await waitFor(`document.getElementById('timerMinutes')?.value === '25' && document.getElementById('timerSeconds')?.value === '0'`, 'pomodoro defaults to 25 minutes');
  assert(await evaluate(`!document.getElementById('timerDailyCheckin')`), 'plain pomodoro shows no daily check-in option');
  await setTimerGoal(v6Goal.id);
  await waitFor(`!!document.getElementById('timerDailyCheckin') && document.getElementById('timerDailyCheckin').checked === true`, 'check-in option defaults on for a goal that already uses daily check-in');
  await waitFor(`[...document.getElementById('timerStep')?.options || []].some(option => option.value === ${JSON.stringify(v6Step.id)})`, 'pomodoro step link available');
  await wait(250);
  await screenshot('ui-12b-timer-pomodoro.png');
  await setTimerGoal('');
  await waitFor(`!document.getElementById('timerDailyCheckin')`, 'check-in option disappears for plain pomodoro');
  await submit('timerForm', { minutes: '0', seconds: '2', label: '番茄钟界面测试' });
  await waitNode(() => currentTimer().active?.mode === 'pomodoro' && currentTimer().active?.status === 'running', 'plain pomodoro active');
  assert(currentTimer().active.goalId === null && currentTimer().active.dailyCheckin === false, 'plain pomodoro has no goal and no check-in choice');
  await waitNode(() => currentTimer().active === null && currentTimer().history[0]?.mode === 'pomodoro', 'pomodoro auto-finished', 7000);
  assert(currentTimer().history[0].completed === true && currentTimer().history[0].durationSec === 2 && currentTimer().history[0].dailyCheckin === false, 'pomodoro auto-finished and stayed a plain timer');
  assert(goalV6().checkin.dates.length === 2, 'plain pomodoro leaves the linked goal check-in history untouched');
  await waitFor(`!!document.getElementById('timerForm') && document.querySelector('.timer-history')?.textContent.includes('番茄钟界面测试')`, 'pomodoro history rendered');
  await click('.modal-sheet [data-action="modal-close"]');
  await waitFor(`!document.querySelector('.timer-form')`, 'timer dialog closed after pomodoro');

  await click('.board-toolbar [data-action="timer-open"]');
  await waitFor(`!!document.getElementById('timerForm')`, 'timer dialog opened for cancel');
  await click('[data-action="timer-mode"][data-value="stopwatch"]');
  await waitFor(`!document.getElementById('timerMinutes')`, 'stopwatch selected for cancel');
  await submit('timerForm', { label: '取消界面测试' });
  await waitNode(() => currentTimer().active?.mode === 'stopwatch', 'cancel test stopwatch active');
  await waitFor(`!!document.querySelector('[data-timer-active]')`, 'cancel test timer card');
  const historyBeforeCancel = currentTimer().history.length;
  await click('[data-timer-active] [data-action="timer-cancel"]');
  await waitNode(() => currentTimer().active === null, 'timer cancelled');
  assert(currentTimer().history.length === historyBeforeCancel, 'cancelling a timer discards it without adding history');
  await waitFor(`!!document.getElementById('timerForm')`, 'timer form returns after cancel');
  await click('.modal-sheet [data-action="modal-close"]');
  await waitFor(`!document.querySelector('.timer-form')`, 'timer dialog closed after cancel');

  // 12. Deleting a goal never opens a native confirmation dialog. Both the
  //     detail button and the board card's delete button remove it directly,
  //     and the normal undo control still restores it with its check-ins.
  const dialogsBeforeGoalDelete = jsDialogCount;
  await click(`article[data-goal="${v6Goal.id}"] .goal-title-btn`);
  await waitFor(`!!document.querySelector('.detail-body [data-action="detail-delete-goal"]')`, 'detail dialog with delete button');
  await click('[data-action="detail-delete-goal"]');
  await waitNode(() => !currentPlan().goals.some(item => item.id === v6Goal.id), 'goal deleted from detail dialog without confirmation');
  await waitFor(`!document.querySelector('article[data-goal="${v6Goal.id}"]')`, 'deleted goal removed from board');
  assert(jsDialogCount === dialogsBeforeGoalDelete, 'deleting a goal from its detail dialog does not open a native dialog');
  await waitFor(`!document.querySelector('.modal-sheet')`, 'detail dialog closes after direct deletion');
  await click('.board-toolbar [data-action="undo"]');
  await waitNode(() => currentPlan().goals.some(item => item.id === v6Goal.id), 'deleted goal restored by undo');
  await waitFor(`!!document.querySelector('article[data-goal="${v6Goal.id}"]')`, 'restored goal rendered on board');
  await click(`article[data-goal="${v6Goal.id}"] [data-action="goal-delete"]`);
  await waitNode(() => !currentPlan().goals.some(item => item.id === v6Goal.id), 'goal deleted from its card without confirmation');
  await waitFor(`!document.querySelector('article[data-goal="${v6Goal.id}"]')`, 'deleted goal card removed from board');
  assert(jsDialogCount === dialogsBeforeGoalDelete, 'deleting a goal from its card does not open a native dialog either');
  await click('.board-toolbar [data-action="undo"]');
  await waitNode(() => currentPlan().goals.some(item => item.id === v6Goal.id), 'card-deleted goal restored by undo');
  await waitFor(`!!document.querySelector('article[data-goal="${v6Goal.id}"]')`, 'restored goal rendered on board after card undo');
  assert(currentPlan().goals.find(item => item.id === v6Goal.id).checkin.enabled === true, 'undo restores the deleted goal together with its check-in history');

  // 12b. Timer history: delete one record, then clear the whole timer cache
  //      from the selective cache dialog without touching goal check-ins.
  await click('.board-toolbar [data-action="timer-open"]');
  await waitFor(`!!document.getElementById('timerForm')`, 'timer dialog opened for history cleanup');
  assert(currentTimer().history.length === 3, 'three timer sessions are available for history cleanup');
  const checkinsBeforeCleanup = JSON.stringify(goalV6().checkin);
  const removedSingle = await evaluate(`(() => {
    const row = [...document.querySelectorAll('.timer-history-item')].find(node => node.textContent.includes('倒计时界面测试'));
    const remove = row?.querySelector('[data-action="timer-history-delete"]');
    if (!remove) return false;
    remove.click();
    return true;
  })()`);
  assert(removedSingle, 'a timer history row exposes a single-record delete control');
  await waitNode(() => currentTimer().history.length === 2 && !currentTimer().history.some(item => item.label === '倒计时界面测试'), 'single timer record deleted');
  await waitFor(`document.querySelectorAll('.timer-history-item').length === 2`, 'timer history list refreshed after deleting one record');
  assert(JSON.stringify(goalV6().checkin) === checkinsBeforeCleanup, 'deleting one timer record leaves goal check-in data untouched');
  await wait(350);
  await screenshot('ui-13-timer-history.png');
  await click('[data-action="timer-history-clear"]');
  await waitNode(() => currentTimer().history.length === 0, 'all timer history cleared directly');
  assert(await evaluate(`!!document.getElementById('timerForm') && !document.getElementById('cacheForm')`), 'clear-all keeps the timer dialog open and does not open the cache dialog');
  assert(JSON.stringify(goalV6().checkin) === checkinsBeforeCleanup, 'clearing timer history keeps goal check-in history intact');
  await waitFor(`document.querySelector('.timer-history-block')?.textContent.includes('还没有计时记录')`, 'timer history shows its empty state after clear-all');
  await wait(350);
  await screenshot('ui-13b-timer-history-empty.png');
  await click('.modal-sheet [data-action="modal-close"]');
  await waitFor(`!document.querySelector('.modal-sheet')`, 'timer dialog closed after clear-all');

  // 12c. The Settings cache dialog is selective: undo / activity / logs are
  //      cleared independently while goals, notes and timer history stay.
  await click('.board-toolbar [data-action="settings"]');
  await waitFor(`!!document.getElementById('retentionDays') && !!document.querySelector('[data-action="open-cache"]')`, 'settings exposes clear cache');
  await click('[data-action="open-cache"]');
  await waitFor(`!!document.getElementById('cacheForm')`, 'selective cache dialog opened from settings');
  const cacheSummary = await evaluate(`(() => ({
    choices: [...document.querySelectorAll('[data-cache-choice]')].map(node => node.dataset.cacheChoice + ':' + node.checked),
    disabled: document.getElementById('cacheClearBtn').disabled,
  }))()`);
  assert(cacheSummary.choices.join(',') === 'timerHistory:false,undoStack:false,history:false,logs:false' && cacheSummary.disabled, 'cache categories start unchecked and the clear button starts disabled');
  const undoBeforeCleanup = currentPlan().undoStack.length;
  const historyBeforeCleanup = currentPlan().history.length;
  const logsBeforeCleanup = statSync(logFile).size;
  assert(undoBeforeCleanup > 0 && historyBeforeCleanup > 0 && logsBeforeCleanup > 0, 'undo stack, activity trail and runtime log have data to clear');
  await evaluate(`(() => { for (const key of ['undoStack', 'history', 'logs']) { const input = document.querySelector('[data-cache-choice="' + key + '"]'); input.checked = true; input.dispatchEvent(new Event('change', { bubbles: true })); } return true; })()`);
  assert(await evaluate(`!document.getElementById('cacheClearBtn').disabled`), 'selecting any cache category enables the clear button');
  await submit('cacheForm', { undoStack: true, history: true, logs: true });
  await waitNode(() => currentPlan().undoStack.length === 0 && currentPlan().history.length === 0, 'undo stack and activity trail cleared', 9000);
  await waitFor(`!document.querySelector('.modal-sheet')`, 'cache dialog closed after clearing');
  assert(goalV6() && JSON.stringify(goalV6().checkin) === checkinsBeforeCleanup, 'clearing caches keeps goal check-in history intact');
  assert(currentPlan().goals.some(item => item.id === goal.id), 'clearing caches keeps other goals and their notes intact');
  await waitFor(`(() => { const undo = document.querySelector('.board-toolbar [data-action="undo"]'); return undo?.getAttribute('aria-disabled') === 'true' && undo?.classList.contains('is-disabled'); })()`, 'undo button disables after clearing its stack');
  for (let attempt = 0; attempt < 30 && statSync(logFile).size >= logsBeforeCleanup; attempt += 1) await wait(100);
  assert(statSync(logFile).size < logsBeforeCleanup, 'runtime log is truncated by the cache cleanup');
  // A write already pushed by plan:action must also prime the 500 ms poll cache.
  // Otherwise a second render arrives shortly after the action and can swallow
  // the very next toolbar click or interrupt a held button.
  await evaluate(`window.__toolbarAfterCacheClear = document.querySelector('.board-toolbar'); true`);
  await wait(700);
  assert(await evaluate(`window.__toolbarAfterCacheClear?.isConnected && window.__toolbarAfterCacheClear === document.querySelector('.board-toolbar')`), 'cache cleanup is not followed by a duplicate plan-poll render');

  // 12d. The plain 加油 control is a movable toolbar button next to 新建目标.
  //      The toolbar buttons can be long-pressed and dropped to reorder them.
  await evaluate(`document.querySelector('.board-toolbar').scrollIntoView({ block: 'start' })`);
  await wait(250);
  assert(await evaluate(`(() => { const cheer = document.querySelector('.board-toolbar > .tool-btn[data-tool="quotes"]'); return cheer?.textContent.trim() === '加油' && !cheer.querySelector('svg') && !!document.querySelector('.summary-encouragement .summary-quote') && !document.querySelector('.summary-cheer'); })()`), 'the plain 加油 button sits in the toolbar beside 新建目标, not in the summary row');
  const toolbarOrder = () => evaluate(`[...document.querySelectorAll('.board-toolbar > .tool-btn')].map(node => node.dataset.tool)`);
  const toolbarBox = tool => evaluate(`(() => { const node = document.querySelector('.board-toolbar > .tool-btn[data-tool="${tool}"]'); if (!node) return null; const box = node.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2, left: box.left, right: box.right, top: box.top, bottom: box.bottom }; })()`);
  const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, buttons: type === 'mousePressed' ? 1 : 0, ...extra });
  const defaultOrder = ['new-goal', 'quotes', 'timer', 'appearance', 'settings', 'undo'];
  assert(JSON.stringify(await toolbarOrder()) === JSON.stringify(defaultOrder), 'the toolbar starts in its default order');
  const toolbarCursors = await evaluate(`Object.fromEntries([...document.querySelectorAll('.board-toolbar > .tool-btn')].map(node => [node.dataset.tool, getComputedStyle(node).cursor]))`);
  assert(Object.values(toolbarCursors).every(cursor => cursor === 'pointer'), 'every toolbar button uses the same pointer cursor as 新建目标');

  // A short mouse click must still act as a click, not a drag.
  const timerBox = await toolbarBox('timer');
  await mouse('mouseMoved', timerBox.x, timerBox.y);
  await mouse('mousePressed', timerBox.x, timerBox.y);
  await wait(80);
  await mouse('mouseReleased', timerBox.x, timerBox.y);
  await waitFor(`!!document.getElementById('timerForm')`, 'a quick click on 计时 still opens the timer');
  await click('.modal-sheet [data-action="modal-close"]');
  await waitFor(`!document.querySelector('.modal-sheet')`, 'timer dialog closed after quick-click check');

  // A real hand can drift a little while holding. Such a drag must still lift
  // instead of being mistaken for a cancelled click.
  const settingsBox = await toolbarBox('settings');
  await mouse('mouseMoved', settingsBox.x, settingsBox.y);
  await mouse('mousePressed', settingsBox.x, settingsBox.y);
  await wait(90);
  await mouse('mouseMoved', settingsBox.x + 10, settingsBox.y, { buttons: 1 });
  await wait(340);
  await waitFor(`document.querySelector('.tool-btn.is-dragging')?.dataset.tool === 'settings' && !!document.querySelector('.tool-drag-placeholder')`, 'holding and drifting a little still lifts Settings');
  assert(await evaluate(`getComputedStyle(document.querySelector('.tool-btn.is-dragging')).cursor === 'pointer'`), 'the lifted toolbar button keeps the pointer cursor while dragging');
  const dropX = timerBox.left + 3;
  const dropY = timerBox.y;
  for (const fraction of [0.25, 0.5, 0.75, 1]) {
    await mouse('mouseMoved', (settingsBox.x + 10) + (dropX - settingsBox.x - 10) * fraction, dropY, { buttons: 1 });
    await wait(70);
  }
  await wait(180);
  assert(await evaluate(`(() => { const ghost = document.querySelector('.tool-btn.is-dragging'); if (ghost?.dataset.tool !== 'settings') return false; const box = ghost.getBoundingClientRect(); const placeholder = document.querySelector('.tool-drag-placeholder')?.getBoundingClientRect(); return Math.abs(box.left + box.width / 2 - ${dropX}) < 3 && Math.abs(box.top + box.height / 2 - ${dropY}) < 3 && !!placeholder && placeholder.left < box.right + 8 && placeholder.right > box.left - 8; })()`), 'the lifted button follows the pointer over the target slot');
  await screenshot('ui-12-toolbar-drag.png');
  await mouse('mouseReleased', dropX, dropY);
  const leftOrder = ['new-goal', 'quotes', 'settings', 'timer', 'appearance', 'undo'];
  await waitFor(`JSON.stringify([...document.querySelectorAll('.board-toolbar > .tool-btn')].map(node => node.dataset.tool)) === ${JSON.stringify(JSON.stringify(leftOrder))}`, 'dropping before 计时 moves Settings there');
  await waitNode(() => JSON.stringify(currentState().toolbarOrder) === JSON.stringify(['quotes', 'settings', 'timer', 'appearance', 'undo']), 'the left-side drop order is saved', 9000);
  await screenshot('ui-12-toolbar-order.png');

  // Drop on empty space past the right end: the button lands at the pointer's
  // nearest slot, i.e. after the last movable button (and never before 新建目标).
  const appearanceBox = await toolbarBox('appearance');
  const undoBox = await toolbarBox('undo');
  const farRightX = Math.min(380, undoBox.right + 22);
  await mouse('mouseMoved', appearanceBox.x, appearanceBox.y);
  await mouse('mousePressed', appearanceBox.x, appearanceBox.y);
  await wait(420);
  await waitFor(`document.querySelector('.tool-btn.is-dragging')?.dataset.tool === 'appearance'`, 'holding Appearance lifts it');
  for (const fraction of [0.3, 0.6, 1]) {
    await mouse('mouseMoved', appearanceBox.x + (farRightX - appearanceBox.x) * fraction, appearanceBox.y, { buttons: 1 });
    await wait(70);
  }
  await mouse('mouseReleased', farRightX, appearanceBox.y);
  const rightOrder = ['new-goal', 'quotes', 'settings', 'timer', 'undo', 'appearance'];
  await waitFor(`JSON.stringify([...document.querySelectorAll('.board-toolbar > .tool-btn')].map(node => node.dataset.tool)) === ${JSON.stringify(JSON.stringify(rightOrder))}`, 'dropping past the right end puts Appearance last');
  await waitNode(() => JSON.stringify(currentState().toolbarOrder) === JSON.stringify(['quotes', 'settings', 'timer', 'undo', 'appearance']), 'the right-side drop order is saved', 9000);

  // Dropping on top of 新建目标 must still leave the fixed primary button first.
  const timerBox2 = await toolbarBox('timer');
  const primaryBox = await toolbarBox('new-goal');
  await mouse('mouseMoved', timerBox2.x, timerBox2.y);
  await mouse('mousePressed', timerBox2.x, timerBox2.y);
  await wait(420);
  await waitFor(`document.querySelector('.tool-btn.is-dragging')?.dataset.tool === 'timer'`, 'holding Timer lifts it');
  await mouse('mouseMoved', primaryBox.x, primaryBox.y, { buttons: 1 });
  await wait(180);
  await mouse('mouseReleased', primaryBox.x, primaryBox.y);
  const snappedOrder = ['new-goal', 'timer', 'quotes', 'settings', 'undo', 'appearance'];
  await waitFor(`JSON.stringify([...document.querySelectorAll('.board-toolbar > .tool-btn')].map(node => node.dataset.tool)) === ${JSON.stringify(JSON.stringify(snappedOrder))}`, 'dropping on 新建目标 parks the dragged button right after it');
  assert((await toolbarOrder())[0] === 'new-goal', 'nothing can be dropped before the permanent 新建目标 button');

  // The 加油 button is a first-class movable toolbar item too.
  const quotesBox = await toolbarBox('quotes');
  const settingsBox2 = await toolbarBox('settings');
  await mouse('mouseMoved', quotesBox.x, quotesBox.y);
  await mouse('mousePressed', quotesBox.x, quotesBox.y);
  await wait(420);
  await waitFor(`document.querySelector('.tool-btn.is-dragging')?.dataset.tool === 'quotes'`, 'holding 加油 lifts it');
  const quotesDropX = settingsBox2.left + settingsBox2.right - settingsBox2.left; // right edge of Settings
  for (const fraction of [0.3, 0.6, 1]) {
    await mouse('mouseMoved', quotesBox.x + (quotesDropX - quotesBox.x) * fraction, settingsBox2.y, { buttons: 1 });
    await wait(70);
  }
  await mouse('mouseReleased', quotesDropX, settingsBox2.y);
  const quotesMovedOrder = ['new-goal', 'timer', 'settings', 'quotes', 'undo', 'appearance'];
  await waitFor(`JSON.stringify([...document.querySelectorAll('.board-toolbar > .tool-btn')].map(node => node.dataset.tool)) === ${JSON.stringify(JSON.stringify(quotesMovedOrder))}`, 'dropping 加油 after Settings moves it there');
  await waitNode(() => JSON.stringify(currentState().toolbarOrder) === JSON.stringify(['timer', 'settings', 'quotes', 'undo', 'appearance']), 'the moved 加油 position is saved', 9000);

  // 13. The top-bar entry opens the separate transparent floating ball. Its
  //     skin can be switched live, clicking expands it, and the panel button restores the board.
  await click('#ballModeBtn');
  await waitNode(() => currentState().ballMode === true, 'floating-ball mode persisted');
  let ballTarget = null;
  for (let attempt = 0; attempt < 50 && !ballTarget; attempt += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      ballTarget = list.find(item => item.type === 'page' && item.webSocketDebuggerUrl !== target.webSocketDebuggerUrl);
    } catch { /* window is switching */ }
    if (!ballTarget) await wait(150);
  }
  assert(Boolean(ballTarget), 'floating-ball mode opens a separate renderer window');
  const ballSocket = new WebSocket(ballTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ballSocket.addEventListener('open', resolve, { once: true });
    ballSocket.addEventListener('error', reject, { once: true });
  });
  let ballNextId = 0;
  const ballPending = new Map();
  ballSocket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id && ballPending.has(message.id)) {
      const handlers = ballPending.get(message.id);
      ballPending.delete(message.id);
      if (message.error) handlers.reject(new Error(message.error.message));
      else handlers.resolve(message.result);
    }
  });
  const ballSend = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ballNextId += 1;
    ballPending.set(id, { resolve, reject });
    ballSocket.send(JSON.stringify({ id, method, params }));
  });
  await ballSend('Runtime.enable');
  await ballSend('Page.enable');
  const ballEvaluate = async expression => {
    const result = await ballSend('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'ball evaluate failed');
    return result.result?.value;
  };
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const state = await ballSend('Runtime.evaluate', {
      expression: `({ ball: document.getElementById('ballRoot')?.getAttribute('aria-hidden'), body: document.body.classList.contains('is-ball-mode'), time: /^\\d{2}:\\d{2}$/.test(document.getElementById('ballTime')?.textContent || '') })`,
      returnByValue: true,
    });
    if (state.result?.value?.ball === 'false' && state.result.value.body && state.result.value.time) break;
    await wait(150);
  }
  const ballState = await ballSend('Runtime.evaluate', {
    expression: `({ ball: document.getElementById('ballRoot')?.getAttribute('aria-hidden'), body: document.body.classList.contains('is-ball-mode'), time: /^\\d{2}:\\d{2}$/.test(document.getElementById('ballTime')?.textContent || '') })`,
    returnByValue: true,
  });
  assert(ballState.result.value.ball === 'false' && ballState.result.value.body && ballState.result.value.time, 'ball renderer shows the compact clock ball');
  const ballLook = async () => ballEvaluate(`(() => {
    const compact = document.getElementById('ballCompact');
    const layers = ['html', 'body', 'ballRoot', 'ballCompact'].map(id => {
      const node = id === 'html' ? document.documentElement : (id === 'body' ? document.body : document.getElementById(id));
      const style = getComputedStyle(node);
      return { id, background: style.backgroundColor, image: style.backgroundImage };
    });
    return {
      skin: compact.dataset.skin,
      artNodes: document.querySelectorAll('.ball-art, .dfy-whale, .ball-art-bubble, .ball-hug-hands').length,
      layers,
      width: compact.getBoundingClientRect().width,
      ringShadow: getComputedStyle(document.getElementById('ballRing')).boxShadow,
    };
  })()`);
  let look = await ballLook();
  assert(look.skin === 'orb', 'the floating ball uses the single minimal orb style');
  assert(look.artNodes === 0, 'the old Dafeiyu and bubble-planet artwork is no longer rendered');
  assert(look.layers.every(layer => layer.background === 'rgba(0, 0, 0, 0)' && layer.image === 'none'), 'the floating-ball window and its outer layers are transparent');
  assert(look.ringShadow === 'none', 'the compact floating ball paints no rectangular shadow behind its ring');
  await wait(700);
  const ballShot = await ballSend('Page.captureScreenshot', { format: 'png' });
  const compactAlpha = alphaStats(Buffer.from(ballShot.data, 'base64'));
  assert(compactAlpha.borderMax === 0 && compactAlpha.transparentRatio > 0.3, `the compact orb has fully transparent edges and transparent corners (border alpha ${compactAlpha.borderMax}, ${Math.round(compactAlpha.transparentRatio * 100)}% fully transparent)`);
  writeFileSync(join(captureDir, 'ui-15-ball.png'), Buffer.from(ballShot.data, 'base64'));
  console.log('capture - ui-15-ball.png');
  await ballEvaluate(`window.planBoard.window.preferences({ ballStyle: 'fish' })`);
  await wait(160);
  look = await ballLook();
  assert(look.skin === 'orb' && !Object.prototype.hasOwnProperty.call(currentState(), 'ballStyle'), 'the retired skin preference is ignored and the single orb stays');
  const ballHit = await ballSend('Runtime.evaluate', {
    expression: `(() => { const r = document.querySelector('.ball-face').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
    returnByValue: true,
  });
  const bx = ballHit.result.value.x;
  const by = ballHit.result.value.y;
  await ballSend('Input.dispatchMouseEvent', { type: 'mouseMoved', x: bx, y: by });
  await ballSend('Input.dispatchMouseEvent', { type: 'mousePressed', x: bx, y: by, button: 'left', clickCount: 1 });
  await ballSend('Input.dispatchMouseEvent', { type: 'mouseReleased', x: bx, y: by, button: 'left', clickCount: 1 });
  let expandedBall = null;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const state = await ballSend('Runtime.evaluate', {
      expression: `({ expanded: document.getElementById('ballRoot').classList.contains('is-expanded'), width: window.innerWidth, panel: document.getElementById('ballExpanded').getBoundingClientRect().height })`,
      returnByValue: true,
    });
    expandedBall = state.result?.value || null;
    if (expandedBall?.expanded && expandedBall.width >= 280 && expandedBall.panel > 50) break;
    await wait(30);
  }
  assert(expandedBall?.expanded && expandedBall.width >= 280 && expandedBall.panel > 50, 'clicking the compact ball expands it into an interactive panel');
  const expandedShadow = await ballEvaluate(`getComputedStyle(document.getElementById('ballExpanded')).boxShadow`);
  assert(expandedShadow === 'none', 'the expanded floating card paints no rectangular shadow outside its rounded panel');
  const expandedShot = await ballSend('Page.captureScreenshot', { format: 'png' });
  const expandedAlpha = alphaStats(Buffer.from(expandedShot.data, 'base64'));
  assert(expandedAlpha.borderMax === 0 && expandedAlpha.transparentRatio > 0.05, `the expanded floating panel keeps every window edge fully transparent (border alpha ${expandedAlpha.borderMax}, ${Math.round(expandedAlpha.transparentRatio * 100)}% fully transparent)`);
  writeFileSync(join(captureDir, 'ui-15b-ball-expanded.png'), Buffer.from(expandedShot.data, 'base64'));
  console.log('capture - ui-15b-ball-expanded.png');
  await ballSend('Runtime.evaluate', { expression: `setTimeout(() => document.getElementById('ballPanelBtn').click(), 60); true` });
  await waitNode(() => currentState().ballMode === false, 'ball panel button exits ball mode');
  try { ballSocket.close(); } catch { /* ball window already closed */ }
  await waitFor(`!document.body.classList.contains('is-ball-mode') && !!document.querySelector('.board-toolbar')`, 'board restored after ball mode');
  await wait(300);
  await screenshot('ui-16-board-after-ball.png');
  assert(true, 'the floating ball can switch back to the full board');

  console.log('ALL UI CHECKS PASSED');
}

try { await main(); }
finally {
  try { socket?.close(); } catch { /* already closed */ }
  try { child.kill(); } catch { /* already gone */ }
  await wait(500);
}
