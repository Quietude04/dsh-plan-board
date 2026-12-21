'use strict';

const QUOTES = Object.freeze([
  { id: 'zh-01', lang: 'zh', text: '慢慢来，比较快。' },
  { id: 'zh-02', lang: 'zh', text: '先完成，再完美。' },
  { id: 'zh-03', lang: 'zh', text: '今天的一小步，也算前进。' },
  { id: 'zh-04', lang: 'zh', text: '把大事拆小，把小事做好。' },
  { id: 'zh-05', lang: 'zh', text: '你不需要一开始就很厉害。' },
  { id: 'zh-06', lang: 'zh', text: '专注眼前这一步。' },
  { id: 'zh-07', lang: 'zh', text: '每一次开始，都值得肯定。' },
  { id: 'zh-08', lang: 'zh', text: '允许自己休息，再继续出发。' },
  { id: 'zh-09', lang: 'zh', text: '别和别人比进度，和昨天的自己握个手。' },
  { id: 'zh-10', lang: 'zh', text: '行动会带来新的答案。' },
  { id: 'zh-11', lang: 'zh', text: '先把第一步放在今天。' },
  { id: 'zh-12', lang: 'zh', text: '能做多少就做多少，做了就算数。' },
  { id: 'zh-13', lang: 'zh', text: '方向对了，慢一点也没关系。' },
  { id: 'zh-14', lang: 'zh', text: '把注意力留给真正重要的事。' },
  { id: 'zh-15', lang: 'zh', text: '休息不是偷懒，是为了走更远。' },
  { id: 'zh-16', lang: 'zh', text: '你走过的路，都算数。' },
  { id: 'zh-17', lang: 'zh', text: '想不清楚的时候，先做眼前最小的一件事。' },
  { id: 'zh-18', lang: 'zh', text: '完成一件，比开始十件更让人安心。' },
  { id: 'zh-19', lang: 'zh', text: '给自己一点耐心，也给时间一点时间。' },
  { id: 'zh-20', lang: 'zh', text: '不必每天都很好，能继续就好。' },
  { id: 'zh-21', lang: 'zh', text: '状态可以慢慢找回来。' },
  { id: 'zh-22', lang: 'zh', text: '别让“还没准备好”挡住开始。' },
  { id: 'zh-23', lang: 'zh', text: '进步常常发生在看不见的地方。' },
  { id: 'zh-24', lang: 'zh', text: '一次只做一件事。' },
  { id: 'zh-25', lang: 'zh', text: '记得为已经做到的事高兴一下。' },
  { id: 'zh-26', lang: 'zh', text: '选择开始，就已经很勇敢。' },
  { id: 'zh-27', lang: 'zh', text: '把今天过好，就是很好的进度。' },
  { id: 'zh-28', lang: 'zh', text: '路再远，也由一步一步组成。' },
  { id: 'zh-29', lang: 'zh', text: '你有自己的节奏，不必赶路。' },
  { id: 'zh-30', lang: 'zh', text: '累了就停一停，回来时还在路上。' },
  { id: 'en-01', lang: 'en', text: 'Small steps still move you forward.' },
  { id: 'en-02', lang: 'en', text: 'Start before you feel ready.' },
  { id: 'en-03', lang: 'en', text: 'One thing at a time is enough.' },
  { id: 'en-04', lang: 'en', text: 'Progress can be quiet. Keep going.' },
  { id: 'en-05', lang: 'en', text: 'Done is better than perfect.' },
  { id: 'en-06', lang: 'en', text: 'Give today your attention, not your worry.' },
  { id: 'en-07', lang: 'en', text: 'Rest is part of the work.' },
  { id: 'en-08', lang: 'en', text: 'You are allowed to go at your own pace.' },
  { id: 'en-09', lang: 'en', text: 'A little progress every day adds up.' },
  { id: 'en-10', lang: 'en', text: 'Be kind to yourself on the way.' },
]);

const QUOTE_IDS = new Set(QUOTES.map(quote => quote.id));

function emptyQuoteState() {
  return { version: 1, autoUpdate: true, currentId: null, favoriteIds: [] };
}

function normalizeQuoteState(value) {
  const state = emptyQuoteState();
  if (!value || typeof value !== 'object') return state;
  state.autoUpdate = value.autoUpdate !== false;
  if (QUOTE_IDS.has(value.currentId)) state.currentId = value.currentId;
  if (Array.isArray(value.favoriteIds)) {
    state.favoriteIds = [...new Set(value.favoriteIds.filter(id => QUOTE_IDS.has(id)))];
  }
  return state;
}

function quoteById(id) {
  return QUOTES.find(quote => quote.id === id) || null;
}

function ensureCurrentQuote(state, random = Math.random) {
  if (!quoteById(state.currentId)) {
    const roll = Math.min(Math.max(Number(random()) || 0, 0), 0.999999);
    state.currentId = QUOTES[Math.floor(roll * QUOTES.length)].id;
  }
  return state;
}

function quoteSnapshot(state) {
  return {
    version: 1,
    autoUpdate: state.autoUpdate !== false,
    currentId: state.currentId,
    favoriteIds: [...state.favoriteIds],
    quotes: QUOTES.map(quote => ({ id: quote.id, lang: quote.lang, text: quote.text })),
  };
}

function nextQuote(state, reason = 'manual') {
  const current = quoteById(state.currentId);
  if (reason === 'reconnect') {
    if (state.autoUpdate === false || (current && state.favoriteIds.includes(current.id))) {
      return { changed: false, snapshot: quoteSnapshot(state) };
    }
  }
  let index = current ? (QUOTES.indexOf(current) + 1) % QUOTES.length : Math.floor(Math.random() * QUOTES.length);
  const next = QUOTES[index];
  const changed = next.id !== state.currentId;
  state.currentId = next.id;
  return { changed, snapshot: quoteSnapshot(state) };
}

function pickQuote(state, id) {
  if (!QUOTE_IDS.has(id)) throw new Error('这句鼓励语不存在，请刷新后再试。');
  const changed = state.currentId !== id;
  state.currentId = id;
  return { changed, snapshot: quoteSnapshot(state) };
}

function toggleFavorite(state, id) {
  if (!QUOTE_IDS.has(id)) throw new Error('这句鼓励语不存在，请刷新后再试。');
  const index = state.favoriteIds.indexOf(id);
  let favorite;
  if (index >= 0) {
    state.favoriteIds.splice(index, 1);
    favorite = false;
  } else {
    state.favoriteIds.push(id);
    favorite = true;
  }
  return { favorite, snapshot: quoteSnapshot(state) };
}

function setAutoUpdate(state, enabled) {
  state.autoUpdate = enabled === true;
  return quoteSnapshot(state);
}

module.exports = {
  QUOTES,
  QUOTE_IDS,
  emptyQuoteState,
  normalizeQuoteState,
  quoteById,
  ensureCurrentQuote,
  quoteSnapshot,
  nextQuote,
  pickQuote,
  toggleFavorite,
  setAutoUpdate,
};
