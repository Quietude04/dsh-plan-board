'use strict';

// The first-run library. Existing v1 files keep these entries until the first
// DSH-generated batch arrives; favourite and custom entries are then preserved.
const BUILTIN_SOURCE = Object.freeze([
  ['zh-01', '慢慢来，比较快。'], ['zh-02', '先完成，再完美。'], ['zh-03', '今天的一小步，也算前进。'],
  ['zh-04', '把大事拆小，把小事做好。'], ['zh-05', '你不需要一开始就很厉害。'], ['zh-06', '专注眼前这一步。'],
  ['zh-07', '每一次开始，都值得肯定。'], ['zh-08', '允许自己休息，再继续出发。'], ['zh-09', '别和别人比进度，和昨天的自己握个手。'],
  ['zh-10', '行动会带来新的答案。'], ['zh-11', '先把第一步放在今天。'], ['zh-12', '能做多少就做多少，做了就算数。'],
  ['zh-13', '方向对了，慢一点也没关系。'], ['zh-14', '把注意力留给真正重要的事。'], ['zh-15', '休息不是偷懒，是为了走更远。'],
  ['zh-16', '你走过的路，都算数。'], ['zh-17', '想不清楚的时候，先做眼前最小的一件事。'], ['zh-18', '完成一件，比开始十件更让人安心。'],
  ['zh-19', '给自己一点耐心，也给时间一点时间。'], ['zh-20', '不必每天都很好，能继续就好。'], ['zh-21', '状态可以慢慢找回来。'],
  ['zh-22', '别让“还没准备好”挡住开始。'], ['zh-23', '进步常常发生在看不见的地方。'], ['zh-24', '一次只做一件事。'],
  ['zh-25', '记得为已经做到的事高兴一下。'], ['zh-26', '选择开始，就已经很勇敢。'], ['zh-27', '把今天过好，就是很好的进度。'],
  ['zh-28', '路再远，也由一步一步组成。'], ['zh-29', '你有自己的节奏，不必赶路。'], ['zh-30', '累了就停一停，回来时还在路上。'],
  ['en-01', 'Small steps still move you forward.'], ['en-02', 'Start before you feel ready.'],
  ['en-03', 'One thing at a time is enough.'], ['en-04', 'Progress can be quiet. Keep going.'],
  ['en-05', 'Done is better than perfect.'], ['en-06', 'Give today your attention, not your worry.'],
  ['en-07', 'Rest is part of the work.'], ['en-08', 'You are allowed to go at your own pace.'],
  ['en-09', 'A little progress every day adds up.'], ['en-10', 'Be kind to yourself on the way.'],
]);

const GENERATED_COUNT = 40;
const MAX_QUOTE_LENGTH = 200;
const SOURCES = new Set(['builtin', 'generated', 'custom']);
const CJK_PATTERN = /[\u3400-\u9fff]/;

function cleanText(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function textKey(value) {
  return cleanText(value).toLowerCase()
    .replace(/[\s。.!！?？,，、;；:：'"‘’“”()（）\[\]【】《》<>—\-~～·…]/g, '');
}

function langOf(value) {
  return CJK_PATTERN.test(cleanText(value)) ? 'zh' : 'en';
}

function builtinQuotes(favorites = new Set()) {
  return BUILTIN_SOURCE.map(([id, text]) => ({
    id, text, source: 'builtin', favorite: favorites.has(id),
  }));
}

function emptyQuoteState() {
  const state = { version: 2, autoUpdate: true, currentId: null, quotes: builtinQuotes() };
  ensureCurrentQuote(state);
  return state;
}

function normalizeQuoteState(value) {
  if (!value || typeof value !== 'object') {
    const state = emptyQuoteState();
    ensureCurrentQuote(state);
    return state;
  }

  // v1 -> v2: all legacy sentences stay in the current pool; old favourites
  // become preserved entries. The first generated batch drops non-favourites.
  if (value.version !== 2 || !Array.isArray(value.quotes)) {
    const favorites = new Set(Array.isArray(value.favoriteIds) ? value.favoriteIds : []);
    const state = {
      version: 2,
      autoUpdate: value.autoUpdate !== false,
      currentId: null,
      quotes: builtinQuotes(favorites),
    };
    if (state.quotes.some(quote => quote.id === value.currentId)) state.currentId = value.currentId;
    ensureCurrentQuote(state);
    return state;
  }

  const quotes = [];
  const ids = new Set();
  for (const item of value.quotes) {
    if (!item || typeof item !== 'object') continue;
    const id = cleanText(item.id);
    const text = cleanText(item.text);
    if (!id || ids.has(id) || id.length > 80) continue;
    if (!text || text.length > MAX_QUOTE_LENGTH) continue;
    const source = SOURCES.has(item.source) ? item.source : 'generated';
    ids.add(id);
    quotes.push({ id, text, source, favorite: source === 'custom' ? false : item.favorite === true });
  }
  const state = {
    version: 2,
    autoUpdate: value.autoUpdate !== false,
    currentId: null,
    quotes: quotes.length ? quotes : builtinQuotes(),
  };
  if (state.quotes.some(quote => quote.id === value.currentId)) state.currentId = value.currentId;
  ensureCurrentQuote(state);
  return state;
}

function quoteById(state, id) {
  return state.quotes.find(quote => quote.id === id) || null;
}

function publicQuote(quote) {
  return { id: quote.id, text: quote.text, lang: langOf(quote.text), source: quote.source, favorite: quote.favorite === true };
}

function quoteSnapshot(state) {
  return {
    version: 2,
    autoUpdate: state.autoUpdate !== false,
    currentId: state.currentId,
    quotes: state.quotes.map(publicQuote),
  };
}

function ensureCurrentQuote(state, random = Math.random) {
  if (!quoteById(state, state.currentId)) {
    const roll = Math.min(Math.max(Number(random()) || 0, 0), 0.999999);
    state.currentId = state.quotes[Math.floor(roll * state.quotes.length)].id;
  }
  return state;
}

function nextQuote(state, _reason = 'manual') {
  const index = state.quotes.findIndex(quote => quote.id === state.currentId);
  const next = state.quotes[(index + 1 + state.quotes.length) % state.quotes.length];
  const changed = next.id !== state.currentId;
  state.currentId = next.id;
  return { changed, snapshot: quoteSnapshot(state) };
}

function pickQuote(state, id) {
  if (!quoteById(state, id)) throw new Error('这句鼓励语不存在，请刷新后再试。');
  const changed = state.currentId !== id;
  state.currentId = id;
  return { changed, snapshot: quoteSnapshot(state) };
}

function toggleFavorite(state, id) {
  const quote = quoteById(state, id);
  if (!quote) throw new Error('这句鼓励语不存在，请刷新后再试。');
  if (quote.source === 'custom') throw new Error('自己添加的句子可以删除，不需要收藏。');
  quote.favorite = !quote.favorite;
  return { favorite: quote.favorite, quote: publicQuote(quote), snapshot: quoteSnapshot(state) };
}

function setAutoUpdate(state, enabled) {
  state.autoUpdate = enabled === true;
  return quoteSnapshot(state);
}

function validateText(text) {
  const cleaned = cleanText(text);
  if (!cleaned) throw new Error('请写下一句鼓励的话。');
  if (cleaned.length > MAX_QUOTE_LENGTH) throw new Error(`每句鼓励语最多 ${MAX_QUOTE_LENGTH} 个字。`);
  if (!textKey(cleaned)) throw new Error('这句话需要有实际文字。');
  return cleaned;
}

function addCustomQuote(state, text, { now = Date.now(), id } = {}) {
  const cleaned = validateText(text);
  const key = textKey(cleaned);
  if (state.quotes.some(quote => textKey(quote.text) === key)) throw new Error('这句话已经在列表里了。');
  let quoteId = cleanText(id);
  if (!quoteId) quoteId = `mine-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  while (quoteById(state, quoteId)) quoteId += 'x';
  // Custom sentences live in their own group and are removed directly; they
  // never enter the favourite group or take a favourite slot.
  const quote = { id: quoteId, text: cleaned, source: 'custom', favorite: false };
  state.quotes.push(quote);
  state.currentId = quote.id;
  return { quote: publicQuote(quote), snapshot: quoteSnapshot(state) };
}

function removeCustomQuote(state, id) {
  const index = state.quotes.findIndex(quote => quote.id === id);
  if (index === -1) throw new Error('这句鼓励语不存在，请刷新后再试。');
  const quote = state.quotes[index];
  if (quote.source !== 'custom') throw new Error('只能删除自己添加的鼓励语。');
  const wasCurrent = state.currentId === quote.id;
  state.quotes.splice(index, 1);
  if (!state.quotes.length) {
    state.quotes = builtinQuotes();
    state.currentId = null;
    ensureCurrentQuote(state, () => 0);
  } else if (wasCurrent) {
    // Keep the visible position stable: show the sentence that took the
    // deleted row's place, wrapping to the first row at the end.
    state.currentId = state.quotes[index % state.quotes.length].id;
  }
  return { removed: publicQuote(quote), wasCurrent, snapshot: quoteSnapshot(state) };
}

function validateGeneratedQuotes(texts, existing = []) {
  if (!Array.isArray(texts) || texts.length !== GENERATED_COUNT) {
    throw new Error(`新鼓励语必须正好有 ${GENERATED_COUNT} 句。`);
  }
  const cleaned = texts.map(validateText);
  const kept = existing.map(item => (typeof item === 'string' ? item : item && item.text)).map(textKey).filter(Boolean);
  const keptKeys = new Set(kept);
  const keys = new Set();
  let chinese = 0;
  for (const text of cleaned) {
    const key = textKey(text);
    if (keys.has(key) || keptKeys.has(key)) throw new Error('新鼓励语不能与已有句子重复，也不能在批次内重复。');
    keys.add(key);
    if (langOf(text) === 'zh') chinese += 1;
  }
  if (chinese === 0 || chinese === GENERATED_COUNT) {
    throw new Error('新鼓励语需要中英文混合，不能全是中文或全是英文。');
  }
  return cleaned;
}

// Replace the replaceable pool with the generated sentences while keeping all
// favourites and every user-written sentence (even after un-favouriting mine).
function applyGeneratedQuotes(state, texts, { now = Date.now(), idSeed } = {}) {
  const preserved = state.quotes.filter(quote => quote.source === 'custom' || quote.favorite === true);
  const cleaned = validateGeneratedQuotes(texts, preserved);
  const seed = cleanText(idSeed || `${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`).replace(/[^a-zA-Z0-9-]/g, '-');
  const prefix = `gen-${seed}-`;
  const used = new Set(preserved.map(quote => quote.id));
  const fresh = cleaned.map((text, index) => {
    let id = `${prefix}${String(index + 1).padStart(2, '0')}`;
    while (used.has(id)) id += 'x';
    used.add(id);
    return { id, text, source: 'generated', favorite: false };
  });
  state.quotes = [...fresh, ...preserved];
  if (!quoteById(state, state.currentId)) ensureCurrentQuote(state);
  return {
    snapshot: quoteSnapshot(state),
    generatedCount: fresh.length,
    preservedCount: preserved.length,
    currentId: state.currentId,
  };
}

function refreshMeta(state) {
  const quotes = state.quotes;
  return {
    total: quotes.length,
    favorites: quotes.filter(quote => quote.favorite === true && quote.source !== 'custom').length,
    mine: quotes.filter(quote => quote.source === 'custom').length,
    chinese: quotes.filter(quote => langOf(quote.text) === 'zh').length,
    english: quotes.filter(quote => langOf(quote.text) === 'en').length,
  };
}

module.exports = {
  BUILTIN_SOURCE,
  GENERATED_COUNT,
  MAX_QUOTE_LENGTH,
  cleanText,
  textKey,
  langOf,
  emptyQuoteState,
  normalizeQuoteState,
  quoteById,
  publicQuote,
  quoteSnapshot,
  ensureCurrentQuote,
  nextQuote,
  pickQuote,
  toggleFavorite,
  setAutoUpdate,
  validateText,
  addCustomQuote,
  removeCustomQuote,
  validateGeneratedQuotes,
  applyGeneratedQuotes,
  refreshMeta,
};
