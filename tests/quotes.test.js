import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const q = require('../widget/quote-model.cjs');

const NOVA = [
  'When it feels heavy, take one small step.',
  'A quiet start still counts.',
  'Keep the promise you made to yourself today.',
  ...Array.from({ length: 36 }, (_, index) => `今天也把这一小步走稳 ${index + 1}。`),
  'Finish one thing before you ask for more.',
];

function stateWithFavorite() {
  const state = q.emptyQuoteState();
  q.toggleFavorite(state, 'zh-02');
  q.toggleFavorite(state, 'en-03');
  q.pickQuote(state, 'zh-02');
  return state;
}

test('new library has forty mixed built-in quotes and a valid current quote', () => {
  const snapshot = q.quoteSnapshot(q.emptyQuoteState());
  assert.equal(snapshot.version, 2);
  assert.equal(snapshot.quotes.length, 40);
  assert.equal(snapshot.quotes.filter(item => item.lang === 'zh').length, 30);
  assert.equal(snapshot.quotes.filter(item => item.lang === 'en').length, 10);
  assert.equal(snapshot.autoUpdate, true);
  assert.ok(snapshot.quotes.some(item => item.id === snapshot.currentId));
  assert.ok(snapshot.quotes.every(item => item.source === 'builtin' && item.favorite === false));
});

test('legacy v1 favourites survive migration without renaming or losing sentences', () => {
  const legacy = {
    version: 1,
    autoUpdate: false,
    currentId: 'en-03',
    favoriteIds: ['zh-02', 'en-03'],
    quotes: [{ id: 'old', text: '这段旧缓存不再作为内置句子。' }],
  };
  const state = q.normalizeQuoteState(legacy);
  assert.equal(state.version, 2);
  assert.equal(state.autoUpdate, false);
  assert.equal(state.currentId, 'en-03');
  assert.equal(state.quotes.length, 40);
  assert.deepEqual(state.quotes.filter(item => item.favorite).map(item => item.text), ['先完成，再完美。', 'One thing at a time is enough.']);
  assert.deepEqual(state.quotes.filter(item => item.favorite).map(item => item.source), ['builtin', 'builtin']);
});

test('favouriting changes one sentence in place and keeps the current sentence', () => {
  const state = stateWithFavorite();
  const beforeId = state.currentId;
  const result = q.toggleFavorite(state, 'en-05');
  assert.equal(result.favorite, true);
  assert.equal(result.quote.favorite, true);
  assert.equal(state.currentId, beforeId);
  assert.equal(state.quotes.filter(item => item.favorite).length, 3);
  const back = q.toggleFavorite(state, 'en-05');
  assert.equal(back.favorite, false);
  assert.equal(state.quotes.filter(item => item.favorite).length, 2);
  assert.ok(Object.isFrozen(state.quotes) === false);
});

test('generated batch replaces the non-favourite pool but keeps favourites', () => {
  const state = stateWithFavorite();
  const originalCustom = q.addCustomQuote(state, '我自己的句子：慢一点也可以。', { id: 'mine-1' });
  assert.equal(originalCustom.quote.favorite, true);
  assert.equal(originalCustom.quote.source, 'custom');
  assert.equal(originalCustom.quote.lang, 'zh');
  state.currentId = 'zh-02';
  const result = q.applyGeneratedQuotes(state, NOVA, { idSeed: 'batch-1' });
  assert.equal(result.generatedCount, 40);
  assert.equal(result.preservedCount, 3);
  assert.equal(result.snapshot.quotes.length, 43);
  assert.equal(result.snapshot.quotes.filter(item => item.source === 'generated').length, 40);
  assert.equal(result.snapshot.quotes.filter(item => item.id.startsWith('gen-batch-1-')).length, 40);
  assert.deepEqual(result.snapshot.quotes.filter(item => item.source !== 'generated').map(item => item.text), [
    '先完成，再完美。', 'One thing at a time is enough.', '我自己的句子：慢一点也可以。',
  ]);
  assert.ok(result.snapshot.quotes.filter(item => item.source !== 'generated').every(item => item.favorite));
  assert.ok(result.snapshot.quotes.filter(item => item.source === 'generated').every(item => item.favorite === false && item.source === 'generated'));
  assert.equal(result.snapshot.currentId, 'zh-02');
});

test('a custom sentence stays when un-favourited and is still not counted as a favourite', () => {
  const state = q.emptyQuoteState();
  q.addCustomQuote(state, '给自己留一点空白。', { id: 'mine-2' });
  const toggled = q.toggleFavorite(state, 'mine-2');
  assert.equal(toggled.favorite, false);
  const meta = q.refreshMeta(state);
  assert.equal(meta.favorites, 0);
  assert.equal(meta.mine, 1);
  const result = q.applyGeneratedQuotes(state, NOVA, { idSeed: 'batch-2' });
  assert.equal(result.preservedCount, 1);
  assert.equal(result.snapshot.quotes.find(item => item.id === 'mine-2').text, '给自己留一点空白。');
  assert.equal(result.snapshot.quotes.find(item => item.id === 'mine-2').favorite, false);
});

test('custom sentence can be authored once and rejects invalid or duplicate text', () => {
  const state = q.emptyQuoteState();
  const created = q.addCustomQuote(state, '  今天，\n先做一件小事。  ', { id: 'mine-3' });
  assert.equal(created.quote.text, '今天， 先做一件小事。');
  assert.equal(created.quote.source, 'custom');
  assert.equal(created.quote.favorite, true);
  assert.equal(created.quote.lang, 'zh');
  assert.equal(created.snapshot.currentId, 'mine-3');
  const meta = q.refreshMeta(state);
  assert.equal(meta.total, 41);
  assert.equal(meta.favorites, 0);
  assert.equal(meta.mine, 1);
  assert.throws(() => q.addCustomQuote(state, '   '), /鼓励/);
  assert.throws(() => q.addCustomQuote(state, '今天， 先做一件小事。'), /已经在列表/);
  assert.throws(() => q.addCustomQuote(state, '。！？'), /实际文字/);
  assert.throws(() => q.addCustomQuote(state, '字'.repeat(201)), /最多 200/);
});

test('validateGeneratedQuotes requires exactly forty mixed, unique and new sentences', () => {
  assert.equal(q.validateGeneratedQuotes(NOVA, []).length, 40);
  assert.throws(() => q.validateGeneratedQuotes(NOVA.slice(0, 39), []), /正好有 40/);
  const allChinese = Array.from({ length: 40 }, (_, index) => `中文句子 ${index + 1}。`);
  assert.throws(() => q.validateGeneratedQuotes(allChinese, []), /中英文混合/);
  const allEnglish = Array.from({ length: 40 }, (_, index) => `English sentence ${index + 1}.`);
  assert.throws(() => q.validateGeneratedQuotes(allEnglish, []), /中英文混合/);
  const duplicate = [...NOVA.slice(0, 39), NOVA[0]];
  assert.throws(() => q.validateGeneratedQuotes(duplicate, []), /重复/);
  assert.throws(() => q.validateGeneratedQuotes(NOVA, ['When it feels heavy take one small step']), /重复/);
  assert.throws(() => q.validateGeneratedQuotes([...NOVA.slice(0, 39), '  '], []), /鼓励/);
});

test('generated batch may contain any linguistic mix as long as both languages appear', () => {
  const mostlyChinese = [...Array.from({ length: 39 }, (_, index) => `这次多写一些中文 ${index + 1}。`), 'Keep going.'];
  assert.doesNotThrow(() => q.validateGeneratedQuotes(mostlyChinese, []));
  const mostlyEnglish = [...Array.from({ length: 39 }, (_, index) => `Keep going number ${index + 1}.`), '再走一步。'];
  assert.doesNotThrow(() => q.validateGeneratedQuotes(mostlyEnglish, []));
});

test('manual next and pick only change the current quote and never favourites', () => {
  const state = q.emptyQuoteState();
  q.pickQuote(state, state.quotes[0].id);
  const n1 = q.nextQuote(state, 'manual');
  assert.equal(n1.changed, true);
  assert.equal(n1.snapshot.currentId, state.quotes[1].id);
  const picked = q.pickQuote(state, 'en-05');
  assert.equal(picked.snapshot.currentId, 'en-05');
  assert.equal(state.quotes.filter(item => item.favorite).length, 0);
  assert.throws(() => q.pickQuote(state, 'nope'), /不存在/);
});

test('autoUpdate switch is explicit and serialisable', () => {
  const state = q.emptyQuoteState();
  assert.equal(q.setAutoUpdate(state, false).autoUpdate, false);
  assert.equal(state.autoUpdate, false);
  assert.equal(q.setAutoUpdate(state, true).autoUpdate, true);
  const normalized = q.normalizeQuoteState(JSON.parse(JSON.stringify(state)));
  assert.equal(normalized.autoUpdate, true);
  assert.equal(normalized.version, 2);
});

test('corrupt or partial v2 files recover safely and retain valid entries', () => {
  const state = q.normalizeQuoteState({ version: 2, autoUpdate: 'yes', currentId: 'missing', quotes: [
    { id: 'mine', text: '我的句子。', source: 'custom', favorite: true },
    { id: 'mine', text: '重复 id，应忽略。', source: 'builtin' },
    { id: 'bad', text: '   ', source: 'builtin' },
    { id: 'ok', text: 'Another day, another step.', source: 'weird', favorite: 1 },
  ] });
  assert.equal(state.autoUpdate, true);
  assert.deepEqual(state.quotes, [
    { id: 'mine', text: '我的句子。', source: 'custom', favorite: true },
    { id: 'ok', text: 'Another day, another step.', source: 'generated', favorite: false },
  ]);
  assert.ok(state.quotes.some(item => item.id === state.currentId));
  const empty = q.normalizeQuoteState({ version: 2, quotes: [] });
  assert.equal(empty.quotes.length, 40);
  assert.ok(empty.currentId);
});

test('applying a generated batch keeps an un-favourited custom entry and a valid custom current sentence', () => {
  const state = q.emptyQuoteState();
  q.addCustomQuote(state, '留给自己的一句话。', { id: 'mine-4' });
  q.pickQuote(state, 'mine-4');
  q.toggleFavorite(state, 'mine-4');
  const result = q.applyGeneratedQuotes(state, NOVA, { idSeed: 'batch-3' });
  assert.equal(result.snapshot.currentId, 'mine-4');
  assert.equal(result.preservedCount, 1);
});

test('generated ids are deterministic for a seed and never collide with preserved ids', () => {
  const state = q.emptyQuoteState();
  const first = q.applyGeneratedQuotes(state, NOVA, { idSeed: 'same' });
  assert.equal(first.snapshot.quotes[0].id, 'gen-same-01');
  const a = q.emptyQuoteState();
  const b = q.emptyQuoteState();
  const r1 = q.applyGeneratedQuotes(a, NOVA, { idSeed: 'fixed' });
  const r2 = q.applyGeneratedQuotes(b, NOVA, { idSeed: 'fixed' });
  assert.deepEqual(r1.snapshot.quotes.map(item => item.id), r2.snapshot.quotes.map(item => item.id));
  assert.equal(new Set(r1.snapshot.quotes.map(item => item.id)).size, 40);
});

test('offline generator produces forty fresh mixed sentences without spending favourite slots', () => {
  const seeded = seed => {
    let value = seed >>> 0;
    return () => {
      value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
      return value / 4294967296;
    };
  };
  const state = q.emptyQuoteState();
  for (const id of ['zh-01', 'zh-02', 'en-01', 'en-02', 'en-03']) q.toggleFavorite(state, id);
  q.addCustomQuote(state, '这句话是留给未来自己的。', { id: 'mine-keep' });
  q.toggleFavorite(state, 'mine-keep'); // custom remains in 我自己 but is not a 收藏 slot
  const preserved = state.quotes.filter(item => item.source === 'custom' || item.favorite === true);
  const seen = [];
  for (let seed = 1; seed <= 24; seed += 1) {
    const texts = q.generateDefaultQuotes({ preserved, random: seeded(seed) });
    assert.equal(texts.length, 40);
    assert.equal(new Set(texts).size, 40);
    for (const kept of preserved) assert.ok(!texts.includes(kept.text));
    const chinese = texts.filter(text => /[\u4e00-\u9fff]/.test(text)).length;
    assert.ok(chinese > 0 && chinese < 40);
    seen.push(texts.join('|'));
  }
  assert.ok(new Set(seen).size > 20);
  const result = q.applyGeneratedQuotes(state, q.generateDefaultQuotes({ preserved, random: seeded(9) }), { idSeed: 'offline-1' });
  assert.equal(result.generatedCount, 40);
  assert.equal(result.preservedCount, 6);
  assert.equal(result.snapshot.quotes.length, 46);
  assert.equal(result.snapshot.quotes.filter(item => item.source === 'custom').length, 1);
  const meta = q.refreshMeta(state);
  assert.equal(meta.total, 46);
  assert.equal(meta.favorites, 5);
  assert.equal(meta.mine, 1);
});
