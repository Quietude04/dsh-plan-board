import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const quotes = require('../widget/quote-model.cjs');

test('the built-in encouragement library has 30 Chinese and 10 English unique sentences', () => {
  assert.equal(quotes.QUOTES.length, 40);
  assert.equal(new Set(quotes.QUOTES.map(item => item.id)).size, 40);
  assert.equal(quotes.QUOTES.filter(item => item.lang === 'zh').length, 30);
  assert.equal(quotes.QUOTES.filter(item => item.lang === 'en').length, 10);
  for (const item of quotes.QUOTES) {
    assert.ok(item.text.trim().length > 0);
    assert.ok(['zh', 'en'].includes(item.lang));
  }
});

test('quote state is repaired and a missing current sentence is chosen deterministically', () => {
  assert.deepEqual(quotes.emptyQuoteState(), { version: 1, autoUpdate: true, currentId: null, favoriteIds: [] });
  const state = quotes.normalizeQuoteState({ autoUpdate: false, currentId: 'missing', favoriteIds: ['zh-01', 'zh-01', 'missing', 'en-10'] });
  assert.deepEqual(state, { version: 1, autoUpdate: false, currentId: null, favoriteIds: ['zh-01', 'en-10'] });
  quotes.ensureCurrentQuote(state, () => 0);
  assert.equal(state.currentId, 'zh-01');
  assert.equal(quotes.normalizeQuoteState(null).autoUpdate, true);
});

test('manual next, pick, and reconnect follow the chosen sentence', () => {
  const state = quotes.emptyQuoteState();
  quotes.ensureCurrentQuote(state, () => 0);
  let result = quotes.nextQuote(state, 'manual');
  assert.equal(result.changed, true);
  assert.equal(result.snapshot.currentId, 'zh-02');
  result = quotes.nextQuote(state, 'reconnect');
  assert.equal(result.snapshot.currentId, 'zh-03');
  assert.equal(quotes.pickQuote(state, 'en-01').snapshot.currentId, 'en-01');
  assert.equal(quotes.pickQuote(state, 'en-01').changed, false);
  assert.throws(() => quotes.pickQuote(state, 'nope'), /不存在/);
});

test('favorites opt a sentence out of automatic reconnect changes, and auto-update can be disabled', () => {
  const state = quotes.emptyQuoteState();
  quotes.pickQuote(state, 'zh-07');
  let result = quotes.toggleFavorite(state, 'zh-07');
  assert.equal(result.favorite, true);
  assert.deepEqual(state.favoriteIds, ['zh-07']);
  result = quotes.nextQuote(state, 'reconnect');
  assert.equal(result.changed, false);
  assert.equal(result.snapshot.currentId, 'zh-07');
  assert.equal(quotes.nextQuote(state, 'manual').snapshot.currentId, 'zh-08');
  const blocked = quotes.setAutoUpdate(state, false);
  assert.equal(blocked.autoUpdate, false);
  assert.equal(quotes.nextQuote(state, 'reconnect').changed, false);
  assert.equal(quotes.nextQuote(state, 'manual').changed, true);
  assert.equal(quotes.toggleFavorite(state, 'zh-07').favorite, false);
});

test('snapshots are independent copies and invalid favorite ids are rejected', () => {
  const state = quotes.emptyQuoteState();
  const snapshot = quotes.quoteSnapshot(state);
  state.favoriteIds.push('zh-01');
  assert.deepEqual(snapshot.favoriteIds, []);
  assert.notEqual(snapshot.quotes, quotes.QUOTES);
  assert.throws(() => quotes.toggleFavorite(state, 'nope'), /不存在/);
  assert.equal(quotes.quoteById('zh-01')?.lang, 'zh');
  assert.equal(quotes.quoteById('nope'), null);
});
