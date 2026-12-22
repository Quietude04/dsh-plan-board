import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import quoteModel from '../widget/quote-model.cjs';
import {
  QUOTE_REQUEST_FILE, QUOTE_RESPONSE_FILE,
  readQuoteRequest, readQuoteResponse, pendingQuoteRequest,
  preservedQuotesFromFile, buildQuoteRefreshPrompt, buildQuoteRefreshUserPrompt,
  parseQuoteBatch, collectQuoteStream, resolveQuoteGenerator, generateQuoteBatch,
  failQuoteRefresh, completeQuoteRefresh,
} from '../src/quote-refresh.js';

const NOVA = Array.from({ length: 20 }, (_, index) => `A small new beginning number ${index + 1}.`)
  .concat(Array.from({ length: 20 }, (_, index) => `新的小开始，第 ${index + 1} 句。`));

function withRoot(run) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-quote-refresh-'));
  try { return run(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
}

function writeRequest(root, id = 'req-1', reason = 'manual') {
  writeFileSync(join(root, QUOTE_REQUEST_FILE), JSON.stringify({
    version: 1, id, reason, requestedAt: new Date().toISOString(), requesterPid: process.pid, requesterBootId: 'boot-1',
  }), 'utf8');
}

function writeFavourites(root) {
  const state = quoteModel.emptyQuoteState();
  for (const id of ['zh-01', 'zh-02', 'en-01', 'en-02', 'en-03']) quoteModel.toggleFavorite(state, id);
  quoteModel.addCustomQuote(state, '这句话属于我自己。', { id: 'mine-1' });
  writeFileSync(join(root, 'quotes.json'), JSON.stringify(state), 'utf8');
}

function fakeContext(outputs, calls = []) {
  return {
    get(name) {
      if (name === 'llm') {
        return {
          async *stream(options) {
            calls.push(options);
            const output = outputs[Math.min(calls.length - 1, outputs.length - 1)];
            if (typeof output === 'string') yield { type: 'text-delta', text: output };
            yield { type: 'finish', reason: { kind: 'stop' } };
          },
        };
      }
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-test' }) };
      return undefined;
    },
  };
}

test('request files are validated and a matching response closes the request', () => withRoot(root => {
  assert.equal(readQuoteRequest(root), null);
  writeRequest(root, 'req-ok', 'manual');
  assert.deepEqual(readQuoteRequest(root), {
    version: 1, id: 'req-ok', reason: 'manual', requestedAt: readQuoteRequest(root).requestedAt,
    requesterPid: process.pid, requesterBootId: 'boot-1',
  });
  assert.equal(pendingQuoteRequest(root).id, 'req-ok');
  writeFileSync(join(root, QUOTE_RESPONSE_FILE), JSON.stringify({ requestId: 'another', status: 'done' }), 'utf8');
  assert.equal(pendingQuoteRequest(root).id, 'req-ok');
  writeFileSync(join(root, QUOTE_REQUEST_FILE), JSON.stringify({ id: '', reason: 'manual' }), 'utf8');
  assert.equal(readQuoteRequest(root), null);
  writeRequest(root, 'req-ok', 'not-a-reason');
  assert.equal(readQuoteRequest(root), null);
}));

test('the background prompt asks for JSON only, with no conversation request or tool call', () => withRoot(root => {
  writeFavourites(root);
  const preserved = preservedQuotesFromFile(root);
  assert.equal(preserved.length, 6);
  assert.ok(preserved.every(item => item.source === 'custom' || item.favorite === true));
  const system = buildQuoteRefreshPrompt(preserved);
  assert.match(system, /你正在为“日行”桌面挂件在后台生成一批鼓励语/);
  assert.match(system, /不要调用任何工具/);
  assert.match(system, /只输出一个 JSON 对象/);
  assert.match(system, /正好 40 句/);
  assert.match(system, /两种语言都必须出现/);
  assert.match(system, /这句话属于我自己。/);
  assert.match(system, /先完成，再完美。/);
  assert.doesNotMatch(system, /plan_quotes_refresh|【日行|请求编号|主规划对话/);
  assert.match(buildQuoteRefreshPrompt([]), /暂无收藏或自写句子/);
  assert.match(buildQuoteRefreshUserPrompt({ id: 'req-keep' }), /req-keep/);
  assert.match(buildQuoteRefreshUserPrompt({ id: 'req-keep' }), /quotes/);
}));

test('parseQuoteBatch accepts plain, fenced, wrapped objects and arrays', () => {
  assert.deepEqual(parseQuoteBatch('{"quotes":["a","b"]}'), ['a', 'b']);
  assert.deepEqual(parseQuoteBatch('```json\n{"quotes":["a","b"]}\n```'), ['a', 'b']);
  assert.deepEqual(parseQuoteBatch('好的，结果如下：\n{"quotes":["x"]}\n希望你喜欢。'), ['x']);
  assert.deepEqual(parseQuoteBatch('["一"]'), ['一']);
  assert.throws(() => parseQuoteBatch(''), /没有返回任何鼓励语/);
  assert.throws(() => parseQuoteBatch('not json'), /不是有效的 JSON/);
  assert.throws(() => parseQuoteBatch('{"something":[]}'), /没有 quotes 列表/);
});

test('collectQuoteStream joins text deltas and rejects interrupted or empty streams', async () => {
  async function* chunks(values) { yield* values; }
  const text = await collectQuoteStream(chunks([
    { type: 'text-delta', text: '{"quotes":' }, { type: 'text-delta', text: '[]}' }, { type: 'finish', reason: { kind: 'stop' } },
  ]));
  assert.equal(text, '{"quotes":[]}');
  await assert.rejects(() => collectQuoteStream(chunks([{ type: 'finish', reason: { kind: 'stop' } }])), /没有返回任何鼓励语/);
  await assert.rejects(() => collectQuoteStream(chunks([
    { type: 'finish', reason: { kind: 'error', failure: { message: 'rate limit' } } },
  ])), /模型生成中断（rate limit）/);
  await assert.rejects(() => collectQuoteStream(null), /没有返回可读的流/);
});

test('resolveQuoteGenerator requires both an llm service and a default provider/model', () => {
  const llm = { async *stream() {} };
  const resolved = resolveQuoteGenerator({ get: name => name === 'llm' ? llm : { currentSelection: () => ({ provider: 'p', model: 'm' }) } });
  assert.equal(resolved.provider, 'p');
  assert.equal(resolved.model, 'm');
  assert.throws(() => resolveQuoteGenerator({}), /模型服务还没有准备好/);
  assert.throws(() => resolveQuoteGenerator({ get: name => name === 'llm' ? llm : { currentSelection: () => null } }), /还没有可用的默认模型/);
});

test('generateQuoteBatch streams the configured default model, preserves protected text and returns validated quotes', async () => {
  const calls = [];
  const ctx = fakeContext(['```json\n' + JSON.stringify({ quotes: NOVA }) + '\n```'], calls);
  const result = await generateQuoteBatch({
    ctx, request: { id: 'req-direct' }, signal: new AbortController().signal,
    preserved: [{ text: '先完成，再完美。' }],
  });
  assert.equal(result.attempt, 1);
  assert.equal(result.quotes.length, 40);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].provider, 'deepseek');
  assert.equal(calls[0].model, 'deepseek-test');
  assert.match(calls[0].system, /先完成，再完美。/);
  assert.match(calls[0].messages[0].content[0].text, /req-direct/);
  assert.ok(calls[0].signal instanceof AbortSignal);
});

test('generateQuoteBatch retries one bad answer and reports the last validation error after the final attempt', async () => {
  const calls = [];
  const good = await generateQuoteBatch({
    ctx: fakeContext(['not json', JSON.stringify({ quotes: NOVA })], calls),
    request: { id: 'req-retry' }, attempts: 2,
  });
  assert.equal(good.attempt, 2);
  assert.equal(calls.length, 2);

  const repeated = [];
  await assert.rejects(() => generateQuoteBatch({
    ctx: fakeContext(['not json'], repeated), request: { id: 'req-bad' }, attempts: 2,
  }), /不是有效的 JSON/);
  assert.equal(repeated.length, 2);
});

test('generateQuoteBatch aborts on timeout and on an already-cancelled request', async () => {
  let calls = 0;
  const ctx = {
    get(name) {
      if (name === 'llm') {
        return {
          stream({ signal }) {
            calls += 1;
            return (async function* () {
              await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
              yield { type: 'text-delta', text: JSON.stringify({ quotes: NOVA }) };
            })();
          },
        };
      }
      return name === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'p', model: 'm' }) } : undefined;
    },
  };
  await assert.rejects(() => generateQuoteBatch({ ctx, request: { id: 'req-slow' }, attempts: 1, timeoutMs: 25 }), /超时/);
  assert.equal(calls, 1);

  const before = new AbortController();
  before.abort();
  await assert.rejects(() => generateQuoteBatch({ ctx, request: { id: 'req-cancelled' }, signal: before.signal }), /已取消/);
  assert.equal(calls, 1, 'a pre-aborted request never calls the model');
});

test('a valid submission writes exactly forty new sentences and rejects a duplicate submission', () => withRoot(root => {
  writeFavourites(root);
  writeRequest(root, 'req-submit');
  const result = completeQuoteRefresh(root, { requestId: 'req-submit', quotes: NOVA });
  assert.deepEqual(result, { ok: true, requestId: 'req-submit', count: 40, message: '已送出 40 句新的鼓励语。' });
  const response = readQuoteResponse(root);
  assert.equal(response.status, 'done');
  assert.equal(response.requestId, 'req-submit');
  assert.equal(response.quotes.length, 40);
  assert.equal(pendingQuoteRequest(root), null);
  assert.throws(() => completeQuoteRefresh(root, { requestId: 'req-submit', quotes: NOVA }), /已经提交过/);
}));

test('stale ids, missing requests and invalid batches are rejected without writing a response', () => withRoot(root => {
  writeFavourites(root);
  assert.throws(() => completeQuoteRefresh(root, { requestId: 'req-missing', quotes: NOVA }), /没有待处理/);
  writeRequest(root, 'req-current');
  assert.throws(() => completeQuoteRefresh(root, { requestId: 'req-old', quotes: NOVA }), /已经过期/);
  assert.throws(() => completeQuoteRefresh(root, { requestId: 'req-current', quotes: NOVA.slice(0, 39) }), /正好有 40/);
  assert.throws(() => completeQuoteRefresh(root, { requestId: 'req-current', quotes: [...NOVA.slice(0, 39), NOVA[0]] }), /重复/);
  assert.throws(() => completeQuoteRefresh(root, { requestId: 'req-current', quotes: Array.from({ length: 40 }, (_, i) => `全中文短句 ${i + 1}。`) }), /中英文混合/);
  assert.throws(() => completeQuoteRefresh(root, { requestId: 'req-current', quotes: [...NOVA.slice(0, 39), '先完成，再完美。'] }), /重复/);
  assert.equal(existsSync(join(root, QUOTE_RESPONSE_FILE)), false);
  assert.equal(readFileSync(join(root, QUOTE_REQUEST_FILE), 'utf8').includes('req-current'), true);
}));

test('failQuoteRefresh writes a bounded error once and never replaces a successful reply', () => withRoot(root => {
  writeRequest(root, 'req-error');
  assert.equal(failQuoteRefresh(root, { requestId: 'req-error', message: '  请稍后再试。  ' }), true);
  assert.deepEqual(readQuoteResponse(root), {
    version: 1, requestId: 'req-error', status: 'error', at: readQuoteResponse(root).at, message: '请稍后再试。',
  });
  assert.equal(pendingQuoteRequest(root), null);
  assert.equal(failQuoteRefresh(root, { requestId: 'stale', message: '不相关' }), false);
  assert.equal(readQuoteResponse(root).message, '请稍后再试。');

  completeQuoteRefresh(root, { requestId: 'req-error', quotes: NOVA });
  assert.equal(failQuoteRefresh(root, { requestId: 'req-error', message: '不能覆盖成功结果' }), false);
  assert.equal(readQuoteResponse(root).status, 'done');
}));
