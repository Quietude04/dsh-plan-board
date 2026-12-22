import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PlanStore } from '../src/store.js';
import { makeBridge } from '../src/index.js';
import { completeQuoteRefresh } from '../src/quote-refresh.js';

async function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-watch-boot-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new PlanStore(join(root, 'plan.json'));
  await store.mutateTool('primary-session', 'goal.add', {
    horizon: 'short', title: '整理书桌', steps: ['清空桌面'],
  });
  const prompts = [];
  const ctx = { sessionController: { prompt: async request => { prompts.push(request); } } };
  const bridge = makeBridge(ctx, root, store);
  bridge.write();
  t.after(() => bridge.remove());
  return { root, store, prompts, bridge };
}

function writeBoot(root, overrides = {}) {
  const startedAtMs = overrides.startedAtMs ?? Date.now();
  writeFileSync(join(root, 'widget-boot.json'), JSON.stringify({
    version: 1,
    bootId: 'boot-test',
    pid: process.pid,
    startedAtMs,
    startedAt: new Date(startedAtMs).toISOString(),
    ...overrides,
  }), 'utf8');
}

test('a widget already running before DSH is connected passively without sync, cleanup or quote refresh', async t => {
  const { root, store, prompts, bridge } = await setup(t);
  writeBoot(root, { bootId: 'boot-before-dsh', startedAtMs: Date.now() - 60000 });
  assert.equal(await bridge.checkWidgetBoot(), true);
  assert.equal(prompts.length, 0, 'DSH must not prompt the conversation when it starts after the widget');
  assert.match(bridge.bridge.lastCheckMessage, /日行已在 DSH 之前启动/);
  assert.equal(bridge.bridge.lastNotifyOk, true);
  const marker = JSON.parse(readFileSync(join(root, 'startup-check.json'), 'utf8'));
  assert.equal(marker.mode, 'passive');
  assert.equal(marker.bootId, 'boot-before-dsh');
  assert.equal(await bridge.checkWidgetBoot(), false, 'the same boot is handled only once');
  assert.equal(prompts.length, 0);

  const view = await store.viewForUi();
  assert.equal(view.goals.length, 1, 'passive connection leaves the board untouched');
});

test('a widget started after DSH triggers one startup check for that boot only', async t => {
  const { root, prompts, bridge } = await setup(t);
  await new Promise(resolve => setTimeout(resolve, 15));
  writeBoot(root, { bootId: 'boot-after-dsh' });
  assert.equal(await bridge.checkWidgetBoot(), true);
  assert.equal(prompts.length, 1, 'DSH queues the startup sync prompt after seeing the new widget boot');
  assert.match(prompts[0].content[0].text, /启动同步检查/);
  assert.match(bridge.bridge.lastCheckMessage, /已连接主对话/);
  const marker = JSON.parse(readFileSync(join(root, 'startup-check.json'), 'utf8'));
  assert.equal(marker.mode, 'startup');
  assert.equal(marker.bootId, 'boot-after-dsh');
  assert.equal(await bridge.checkWidgetBoot(), false);
  assert.equal(prompts.length, 1);
});

test('a pending quote request queues one refresh prompt and closes after its response arrives', async t => {
  const { root, prompts, bridge } = await setup(t);
  writeFileSync(join(root, 'quote-request.json'), JSON.stringify({
    version: 1, id: 'req-watch-1', reason: 'manual', requestedAt: new Date().toISOString(),
    requesterPid: process.pid, requesterBootId: 'boot-test',
  }), 'utf8');
  assert.equal(await bridge.checkQuoteRequest(), true);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0].content[0].text, /【日行 · 换一批鼓励语】/);
  assert.match(prompts[0].content[0].text, /请求编号：req-watch-1/);
  assert.match(prompts[0].content[0].text, /plan_quotes_refresh/);
  assert.equal(await bridge.checkQuoteRequest(), false, 'the same request id is never queued twice');
  assert.equal(prompts.length, 1);

  const quotes = Array.from({ length: 20 }, (_, i) => `A fresh thought number ${i + 1}.`)
    .concat(Array.from({ length: 20 }, (_, i) => `新的想法，第 ${i + 1} 句。`));
  completeQuoteRefresh(root, { requestId: 'req-watch-1', quotes });
  assert.equal(existsSync(join(root, 'quote-response.json')), true);
  assert.equal(await bridge.checkQuoteRequest(), false);
  assert.equal(prompts.length, 1);
});
