import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import quoteModel from '../widget/quote-model.cjs';

export const QUOTE_REQUEST_FILE = 'quote-request.json';
export const QUOTE_RESPONSE_FILE = 'quote-response.json';
export const QUOTE_REFRESH_TIMEOUT_MS = 120000;

function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch { return null; }
}

function atomicWriteJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', 'utf8');
  try { renameSync(temporary, file); }
  catch {
    try { writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8'); }
    finally { try { unlinkSync(temporary); } catch { /* already moved or absent */ } }
  }
}

export function readQuoteRequest(root) {
  const value = readJson(join(root, QUOTE_REQUEST_FILE));
  if (!value || typeof value !== 'object') return null;
  if (typeof value.id !== 'string' || !value.id.trim()) return null;
  if (!['manual', 'startup'].includes(value.reason)) return null;
  return {
    version: 1,
    id: value.id.trim(),
    reason: value.reason,
    requestedAt: typeof value.requestedAt === 'string' ? value.requestedAt : null,
    requesterPid: Number.isSafeInteger(value.requesterPid) ? value.requesterPid : null,
    requesterBootId: typeof value.requesterBootId === 'string' ? value.requesterBootId : null,
  };
}

export function readQuoteResponse(root) {
  const value = readJson(join(root, QUOTE_RESPONSE_FILE));
  if (!value || typeof value !== 'object') return null;
  if (typeof value.requestId !== 'string' || !value.requestId.trim()) return null;
  if (!['done', 'error'].includes(value.status)) return null;
  return value;
}

export function pendingQuoteRequest(root) {
  const request = readQuoteRequest(root);
  if (!request) return null;
  const response = readQuoteResponse(root);
  if (response && response.requestId === request.id) return null;
  return request;
}

export function preservedQuotesFromFile(root) {
  const raw = readJson(join(root, 'quotes.json'));
  const state = quoteModel.normalizeQuoteState(raw);
  return state.quotes.filter(quote => quote.source === 'custom' || quote.favorite === true);
}

export function buildQuoteRefreshPrompt(request, preserved = []) {
  const kept = preserved.length
    ? preserved.map(quote => `- ${quote.text}`).join('\n')
    : '- 暂无收藏或自写句子。';
  return `【日行 · 换一批鼓励语】
日行桌面挂件发来了更新鼓励语的请求，请为它生成一批新的鼓励语，并在最后调用一次 plan_quotes_refresh 提交。
请求编号：${request.id}

要求：
1. 正好 40 句，每句是一行短句，不超过 200 字；语气真诚、自然、有行动的力量，可以温柔，也可以带一点俏皮。
2. 中文和英文随机混合：两种语言都必须出现，不设固定中英条数；不要全是中文或全是英文，也别让某一种语言只剩一两句。
3. 尽量新鲜多样；可以引用广为流传的公版格言或谚语，但不要编造出处或作者，也不要加引号里的作者署名。
4. 不要与下面需要保留的句子重复，也不要在这 40 句里互相重复。

需要保留在挂件里的句子（它们会单独留在「收藏」或「我自己」分组中，不占这 40 句的名额）：
${kept}

提交方式：调用 plan_quotes_refresh({ requestId: "${request.id}", quotes: ["第一句", "第二句", ……] })。如果工具返回格式、重复或语言问题，请按要求修正后再次提交；成功后不要在对话里贴出整批句子，只简短回复已生成即可。不要修改目标、步骤、建议或其他设置。`;
}

export function completeQuoteRefresh(root, { requestId, quotes }) {
  const request = readQuoteRequest(root);
  if (!request) throw new Error('日行目前没有待处理的鼓励语请求。');
  if (request.id !== requestId) throw new Error('这个换一批请求已经过期，请等待日行重新发起请求。');
  const existing = readQuoteResponse(root);
  if (existing && existing.requestId === request.id && existing.status === 'done') {
    throw new Error('这一批鼓励语已经提交过了，无需重复提交。');
  }
  const raw = readJson(join(root, 'quotes.json'));
  const state = quoteModel.normalizeQuoteState(raw);
  const preserved = state.quotes.filter(quote => quote.source === 'custom' || quote.favorite === true);
  const cleaned = quoteModel.validateGeneratedQuotes(quotes, preserved);
  const at = new Date().toISOString();
  atomicWriteJson(join(root, QUOTE_RESPONSE_FILE), {
    version: 1,
    requestId: request.id,
    status: 'done',
    at,
    quotes: cleaned,
  });
  return { ok: true, requestId: request.id, count: cleaned.length, message: '已送出 40 句新的鼓励语。' };
}
