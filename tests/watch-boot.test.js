import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PlanStore } from '../src/store.js';
import { makeBridge } from '../src/index.js';
import { pendingQuoteRequest, readQuoteResponse } from '../src/quote-refresh.js';

const NOVA = Array.from({ length: 20 }, (_, index) => `A fresh thought number ${index + 1} for today.`)
  .concat(Array.from({ length: 20 }, (_, index) => `新的想法，第 ${index + 1} 句。`));

function fakeLLM(outputs) {
  const calls = [];
  return {
    calls,
    async *stream(options) {
      calls.push(options);
      const output = outputs[Math.min(calls.length - 1, outputs.length - 1)];
      if (typeof output === 'string') yield { type: 'text-delta', text: output };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
}

async function setup(t, { llm = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-watch-boot-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new PlanStore(join(root, 'plan.json'));
  await store.mutateTool('primary-session', 'goal.add', {
    horizon: 'short', title: '整理书桌', steps: ['清空桌面'],
  });
  const prompts = [];
  const ctx = {
    sessionController: { prompt: async request => { prompts.push(request); } },
    get(service) {
      if (service === 'llm' && llm) return llm;
      if (service === 'agentDefaultModel' && llm) {
        return { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-test' }) };
      }
      return undefined;
    },
  };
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

function writeQuoteRequest(root, id = 'req-watch-1') {
  writeFileSync(join(root, 'quote-request.json'), JSON.stringify({
    version: 1, id, reason: 'manual', requestedAt: new Date().toISOString(),
    requesterPid: process.pid, requesterBootId: 'boot-test',
  }), 'utf8');
}

test('a widget already running before DSH is connected passively without sync, cleanup or any prompt', async t => {
  const { root, store, prompts, bridge } = await setup(t);
  writeBoot(root, { bootId: 'boot-before-dsh', startedAtMs: Date.now() - 60000 });
  assert.equal(await bridge.checkWidgetBoot(), true);
  assert.equal(prompts.length, 0, 'DSH must never prompt a conversation for startup');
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

test('a widget started after DSH gets one local check for that boot and never prompts the conversation', async t => {
  const { root, prompts, bridge } = await setup(t);
  await new Promise(resolve => setTimeout(resolve, 15));
  writeBoot(root, { bootId: 'boot-after-dsh' });
  assert.equal(await bridge.checkWidgetBoot(), true);
  assert.equal(prompts.length, 0, 'startup check stays local even with a bound conversation');
  assert.match(bridge.bridge.lastCheckMessage, /已连接主对话/);
  assert.match(bridge.bridge.lastNotifyMessage, /只做本地数据检查/);
  const marker = JSON.parse(readFileSync(join(root, 'startup-check.json'), 'utf8'));
  assert.equal(marker.mode, 'local');
  assert.equal(marker.bootId, 'boot-after-dsh');
  assert.equal(await bridge.checkWidgetBoot(), false);
  assert.equal(prompts.length, 0);
});

test('a pending quote request is generated directly through the configured model without prompting any conversation', async t => {
  const llm = fakeLLM([JSON.stringify({ quotes: NOVA })]);
  const { root, prompts, bridge } = await setup(t, { llm });
  writeQuoteRequest(root, 'req-watch-1');
  assert.equal(await bridge.checkQuoteRequest(), true);

  assert.equal(llm.calls.length, 1);
  const options = llm.calls[0];
  assert.equal(options.provider, 'deepseek');
  assert.equal(options.model, 'deepseek-test');
  assert.match(options.system, /你正在为“日行”桌面挂件在后台生成一批鼓励语/);
  assert.match(options.system, /只输出一个 JSON 对象/);
  assert.doesNotMatch(options.system, /plan_quotes_refresh|主规划对话|请求编号/);
  assert.match(options.messages[0].content[0].text, /req-watch-1/);
  assert.ok(options.signal instanceof AbortSignal, 'generation receives an abort signal');
  assert.equal(prompts.length, 0, 'no conversation prompt is queued');

  const response = readQuoteResponse(root);
  assert.equal(response.status, 'done');
  assert.equal(response.requestId, 'req-watch-1');
  assert.equal(response.quotes.length, 40);
  assert.equal(pendingQuoteRequest(root), null);
  assert.equal(await bridge.checkQuoteRequest(), false, 'a completed request is never generated twice');
  assert.equal(llm.calls.length, 1);
  assert.equal(prompts.length, 0);
});

test('invalid model output is retried once and still completes without touching the conversation', async t => {
  const llm = fakeLLM(['这不是 JSON。', JSON.stringify({ quotes: NOVA })]);
  const { root, prompts, bridge } = await setup(t, { llm });
  writeQuoteRequest(root, 'req-retry');
  assert.equal(await bridge.checkQuoteRequest(), true);
  assert.equal(llm.calls.length, 2);
  const response = readQuoteResponse(root);
  assert.equal(response.status, 'done');
  assert.equal(response.quotes.length, 40);
  assert.equal(prompts.length, 0);
});

test('missing model service produces a visible error response without queuing a conversation prompt', async t => {
  const { root, prompts, bridge } = await setup(t);
  writeQuoteRequest(root, 'req-no-model');
  assert.equal(await bridge.checkQuoteRequest(), false);
  assert.equal(prompts.length, 0);
  const response = readQuoteResponse(root);
  assert.equal(response.status, 'error');
  assert.equal(response.requestId, 'req-no-model');
  assert.match(response.message, /模型服务还没有准备好/);
  assert.equal(existsSync(join(root, 'quote-response.json')), true);
});
