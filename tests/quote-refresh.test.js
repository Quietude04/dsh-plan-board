import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import quoteModel from '../widget/quote-model.cjs';
import {
  QUOTE_REQUEST_FILE, QUOTE_RESPONSE_FILE,
  readQuoteRequest, readQuoteResponse, pendingQuoteRequest,
  preservedQuotesFromFile, buildQuoteRefreshPrompt, completeQuoteRefresh,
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
  quoteModel.toggleFavorite(state, 'mine-1');
  writeFileSync(join(root, 'quotes.json'), JSON.stringify(state), 'utf8');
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

test('only favourited and custom sentences are preserved and sent to the main conversation', () => withRoot(root => {
  writeFavourites(root);
  const preserved = preservedQuotesFromFile(root);
  assert.equal(preserved.length, 6);
  assert.ok(preserved.every(item => item.source === 'custom' || item.favorite === true));
  writeRequest(root, 'req-keep');
  const prompt = buildQuoteRefreshPrompt(readQuoteRequest(root), preserved);
  assert.match(prompt, /【日行 · 换一批鼓励语】/);
  assert.match(prompt, /请求编号：req-keep/);
  assert.match(prompt, /正好 40 句/);
  assert.match(prompt, /不设固定中英条数/);
  assert.match(prompt, /这句话属于我自己。/);
  assert.match(prompt, /先完成，再完美。/);
  assert.match(prompt, /plan_quotes_refresh/);
  assert.match(prompt, /不要修改目标、步骤、建议或其他设置。/);
  assert.match(buildQuoteRefreshPrompt({ id: 'fresh' }, []), /暂无收藏或自写句子/);
}));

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
