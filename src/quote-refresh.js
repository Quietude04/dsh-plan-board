import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import quoteModel from '../widget/quote-model.cjs';

export const QUOTE_REQUEST_FILE = 'quote-request.json';
export const QUOTE_RESPONSE_FILE = 'quote-response.json';
export const QUOTE_REFRESH_TIMEOUT_MS = 120000;
export const QUOTE_GENERATION_TIMEOUT_MS = 45000;
export const QUOTE_GENERATION_ATTEMPTS = 2;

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

export function buildQuoteRefreshPrompt(preserved = []) {
  const kept = preserved.length
    ? preserved.map(quote => `- ${quote.text}`).join('\n')
    : '- 暂无收藏或自写句子。';
  return `你正在为“日行”桌面挂件在后台生成一批鼓励语。这是一次后台写作，不面向用户，不要调用任何工具，不要解释，只输出一个 JSON 对象。

要求：
1. 正好 40 句，每句是一行短句，不超过 200 字；语气真诚、自然、有行动的力量，可以温柔，也可以带一点俏皮。
2. 中文和英文随机混合：两种语言都必须出现，不设固定中英条数；不要全是中文或全是英文，也别让某一种语言只剩一两句。
3. 尽量新鲜多样；可以引用广为流传的公版格言或谚语，但不要编造出处或作者，也不要加引号里的作者署名。
4. 不要与下面需要保留的句子重复，也不要在这 40 句里互相重复。

需要保留在挂件里的句子（它们会单独留在「收藏」或「我自己」分组中，不占这 40 句的名额）：
${kept}

只返回这样的 JSON，不要其他文字：
{"quotes":["第一句","第二句", …… 正好 40 句]}`;
}

export function buildQuoteRefreshUserPrompt(request) {
  return `请现在为请求 ${request?.id || ''} 生成一批新的鼓励语。只返回一个包含 quotes 列表的 JSON 对象。`;
}

export function parseQuoteBatch(text) {
  const raw = typeof text === 'string' ? text.trim() : '';
  if (!raw) throw new Error('模型没有返回任何鼓励语。');
  let body = raw;
  const fenced = body.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) body = fenced[1].trim();
  const candidates = [body];
  const objectStart = body.indexOf('{');
  const objectEnd = body.lastIndexOf('}');
  if (objectStart >= 0 && objectEnd > objectStart) candidates.push(body.slice(objectStart, objectEnd + 1));
  const arrayStart = body.indexOf('[');
  const arrayEnd = body.lastIndexOf(']');
  if (arrayStart >= 0 && arrayEnd > arrayStart) candidates.push(body.slice(arrayStart, arrayEnd + 1));
  let parsed;
  let parsedOk = false;
  for (const candidate of candidates) {
    try { parsed = JSON.parse(candidate); parsedOk = true; break; } catch { /* try the next shape */ }
  }
  if (!parsedOk) throw new Error('模型返回的鼓励语不是有效的 JSON。');
  const quotes = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.quotes) ? parsed.quotes : null;
  if (!quotes) throw new Error('模型返回的 JSON 里没有 quotes 列表。');
  return quotes;
}

export async function collectQuoteStream(stream) {
  if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') throw new Error('模型服务没有返回可读的流。');
  let text = '';
  for await (const chunk of stream) {
    if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text;
    else if (chunk?.type === 'finish' && chunk.reason?.kind && chunk.reason.kind !== 'stop') {
      const detail = chunk.reason.failure?.message || chunk.reason.kind;
      throw new Error(`模型生成中断（${detail}）`);
    }
  }
  if (!text.trim()) throw new Error('模型没有返回任何鼓励语。');
  return text;
}

export function resolveQuoteGenerator(ctx) {
  const llm = ctx?.get?.('llm') ?? ctx?.llm;
  if (!llm || typeof llm.stream !== 'function') {
    throw new Error('DSH 的模型服务还没有准备好，请稍后再点「换一批」');
  }
  let selection = null;
  try {
    const defaults = ctx?.get?.('agentDefaultModel') ?? ctx?.agentDefaultModel;
    selection = defaults?.currentSelection?.();
  } catch { /* reported below as a missing default selection */ }
  if (!selection || typeof selection.provider !== 'string' || !selection.provider
    || typeof selection.model !== 'string' || !selection.model) {
    throw new Error('还没有可用的默认模型，请先在 DSH 中选择模型');
  }
  return { llm, provider: selection.provider, model: selection.model };
}

export async function generateQuoteBatch({
  ctx, request, preserved = [], signal,
  timeoutMs = QUOTE_GENERATION_TIMEOUT_MS,
  attempts = QUOTE_GENERATION_ATTEMPTS,
  log = () => {},
}) {
  const { llm, provider, model } = resolveQuoteGenerator(ctx);
  const system = buildQuoteRefreshPrompt(preserved);
  const user = buildQuoteRefreshUserPrompt(request);
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (signal?.aborted) throw new Error('生成已取消。');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    const forwardAbort = () => controller.abort();
    signal?.addEventListener('abort', forwardAbort, { once: true });
    try {
      const stream = llm.stream({
        provider,
        model,
        system,
        messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
        signal: controller.signal,
      });
      const text = await collectQuoteStream(stream);
      const quotes = parseQuoteBatch(text);
      const cleaned = quoteModel.validateGeneratedQuotes(quotes, preserved);
      return { quotes: cleaned, attempt };
    } catch (error) {
      lastError = controller.signal.aborted
        ? new Error(signal?.aborted ? '生成已取消。' : `生成鼓励语超时（${Math.round(timeoutMs / 1000)} 秒）。`)
        : (error instanceof Error ? error : new Error(String(error)));
      log(`quote generation attempt ${attempt}/${attempts} failed: ${lastError.message}`);
      if (signal?.aborted) throw lastError;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', forwardAbort);
    }
  }
  throw lastError || new Error('没有生成新的鼓励语。');
}

export function failQuoteRefresh(root, { requestId, message }) {
  const request = readQuoteRequest(root);
  if (!request || request.id !== requestId) return false;
  const existing = readQuoteResponse(root);
  if (existing && existing.requestId === request.id && existing.status === 'done') return false;
  const text = typeof message === 'string' && message.trim()
    ? message.trim().slice(0, 500)
    : '生成新的鼓励语失败，请稍后再试。';
  atomicWriteJson(join(root, QUOTE_RESPONSE_FILE), {
    version: 1,
    requestId: request.id,
    status: 'error',
    at: new Date().toISOString(),
    message: text,
  });
  return true;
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
