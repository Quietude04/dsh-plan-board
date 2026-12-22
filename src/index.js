import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PlanStore, fail } from './store.js';
import { WidgetManager } from './widget-manager.js';
import { defaultDataRoot, legacyDataRoot, migrateLegacyData, migratePreviousData, previousDataRoot } from './paths.js';
import {
  buildQuoteRefreshPrompt,
  completeQuoteRefresh,
  pendingQuoteRequest,
  preservedQuotesFromFile,
} from './quote-refresh.js';

export const name = 'dsh-rising';
export const inject = ['tools', 'connection', 'agents', 'systemPrompt', 'sessionController'];
export const ROUTE = '/api/plugins/dsh-rising';

const json = (body, status = 200) => Response.json(body, {
  status,
  headers: { 'Cache-Control': 'no-store' },
});

function pluginNote(root, message) {
  try {
    mkdirSync(root, { recursive: true });
    appendFileSync(join(root, 'plugin.log'), `[${new Date().toISOString()}] ${message}\n`, 'utf8');
  } catch {
    // Diagnostics must never prevent the plugin from loading.
  }
}

export async function readBody(request) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw fail('需要 JSON 请求。', 415);
  const reader = request.body?.getReader();
  if (!reader) throw fail('缺少请求正文。');
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 200000) {
        await reader.cancel();
        throw fail('请求过大。', 413);
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    if (error.status) throw error;
    throw fail('请求 JSON 格式无效。');
  } finally {
    reader.releaseLock();
  }
}

function currentSessionId(ctx) {
  try {
    const initiator = ctx.agents?.currentInitiator?.();
    if (typeof initiator?.id === 'string' && initiator.id) return initiator.id;
    if (typeof initiator?.session?.id === 'string' && initiator.session.id) return initiator.session.id;
  } catch {
    // A missing initiator is reported to the tool caller as a readable error.
  }
  return null;
}

function requireSession(ctx) {
  const sessionId = currentSessionId(ctx);
  if (!sessionId) throw fail('无法识别当前对话，暂时不能写入规划。请从 DSH 对话中调用规划工具。', 503);
  return sessionId;
}

const PROMPT = `## 用户的日行（dsh-rising 插件）
当用户在对话中提到目标、近期或长期打算、正在推进或已经完成的事情时，可以主动把可执行的信息整理到用户的日行。这份规划由 DSH 对话和独立桌面挂件共用，跨会话、重启 DSH 后仍会保留；它不是当前会话的任务清单，不要与 Todo 工具或其他任务计划混用。
- 先调用 plan_get 看已有目标、步骤、focus 和 binding。写入前先读，避免重复建同一个目标；用工具返回的最新 id 与 version。
- 只有当用户自己表达了目标、完成、改变或要求整理时才写入。不要把闲聊、猜测、AI 自己的建议或用户还在犹豫的想法当成已确认目标。短期/长期按用户原意判断；标题短而可执行，why 只记录用户给出的理由或关键背景；targetDate 仅在用户明确提到期限时用 YYYY-MM-DD，绝不编造日期；步骤要小而具体，通常 2–5 步，不凑数。
- 对复杂、含糊或正在纠结的规划，不要只当记录员，也不要只补充背景或把问题丢回给用户。要主动独立思考并给出真正实用、可执行的建议：先说明关键判断（目标是否现实、最该先做什么、主要风险与取舍），再给出 1–3 条具体建议和一条可行的分阶段规划（通常 3–5 个有顺序的里程碑，写清每一步的行动、完成标准与大致投入；没有依据时明确说明假设，不虚构精确数字）。如果当前会话提供跨对话记忆或历史检索工具（例如 memory_search / conversation_search），可用相关关键词找之前聊过的背景作为补充；没有也不要假装查过，仍要基于当前对话和你的判断给出建议。记忆里的信息过时或矛盾时不要当事实，只取相关部分，不搬出无关隐私。只有当关键信息会显著改变路线时，才问用户 1–3 个最关键的问题，并且可以先给出可讨论的初版方案，不要用一连串问题代替建议。用户认可或明确说要做时，再把确认的部分写成目标、步骤与备注；不要把 AI 自己的建议当成用户已确认的目标。
- 用户说“只记录”“先记下来就行”“不用规划/不用建议”时，立即照做：只记录用户已经说出的目标、步骤、日期或备注，不追问、不主动扩写、不附建议。用户只是在陈述一件已完成的事时也直接记录完成，不必强行规划。建议与用户确认的决定要分开，不要把 AI 的推测写成事实。
- 把值得回看的建议、背景备注或用户确认的决定用 plan_note_add 记到对应目标卡里（kind=advice/note/decision，text 写成完整可独立理解的一两句话）；之后用户改了主意用 plan_note_update 更新，用户要求删掉才用 plan_note_remove。用户可以在桌面挂件点开目标卡查看这些详细内容；不要把所有建议都塞进步骤 note，步骤 note 只写该步骤自己的操作细节。
- 用户说“做完了/已经完成”时，把对应的未完成步骤用 plan_step_update(done:true) 标为完成；只说完一个更大的目标而步骤未逐项完成时，不要凭感觉把所有步骤都标完成。完全结束目标可用 plan_goal_update(status:"done")。用户想暂停可用 paused；计划有变用 goal_update、step_add、step_update、step_remove，不要删掉重来。用户明确要求删除整个目标（短期或长期均可）时，先 plan_get 取得 goalId 与 version，再调用 plan_goal_delete；删除会连同步骤、建议备注和打卡记录一起移除，但可由用户或你在下一步撤销。不确定是删整个目标还是只删一条步骤时先问一句。
- 已完成目标会按用户设置的天数自动清理（默认 90 天，0 表示永不清理）。用户希望把某条已完成目标长期保留为成就时，用 plan_goal_update(favorite:true)；取消收藏用 favorite:false。只有已完成目标能收藏，恢复为进行中/暂停/放弃会自动取消收藏；成就不会自动清理。用户想调整保留期限时用 plan_retention_set（0 或 7–3650 天），不要擅自改用户的设置。
- 当用户明确指定了“接下来先做这个”或当前下一步看不出时，用 plan_focus_set 指定聚焦目标/步骤/说明；普通完成一步后不用手动清 focus。plan_undo 用于撤回最近一次误操作。
- 独立桌面挂件和 DSH 的“日行”页面里也能直接新增、编辑、标记完成或恢复、撤销；这些来自用户本人的界面操作，不需要在对话里再逐条确认，也不要用旧对话里的计划覆盖它们。
- 在挂件里手动勾完最后一步时，会弹出“已完成 / 还没”的确认：只有用户选“已完成”或明确说完成时才把它标为 done；用户选“还没”后，不要擅自替用户标记完成或反复追问，除非之后新增了步骤或用户明确说已完成。
- 日行还提供专注计时与每日打卡（目前是桌面界面功能，没有对应的 Agent 工具）：计时支持倒计时、正计时和番茄钟，可纯计时或关联目标及未完成步骤。普通长期目标不会默认显示打卡；只有为进行中或已暂停的长期目标开始倒计时/番茄钟并勾选“本次计时结束后，同时记入这个目标的每日打卡”时，结束才会自动开启并写入结束当天的打卡（正计时、单纯计时和未勾选都不会写）。已开启或留有历史的目标可在详情里查看连续天数、最长连续、累计和最近 8 周记录，补记或取消过去日期，或关闭打卡并保留历史；未来日期不能提前打卡。详情还会显示该目标关联计时的专注统计：专注次数、累计时长、专注天数、近 7 天柱状图和最近记录。计时记录可在计时面板单条删除或全部清空。计时结束只保留记录并按勾选打卡，不会自动完成步骤或目标。用户问起时直接说明入口；不要声称你替用户打卡或启动了计时。plan_get 中目标的 checkin 字段可用于了解打卡统计；工具栏“设置”里可调整保留期限、新目标默认分类、完成确认、顶部贴边收纳、启动同步、撤销步数和缓存清理；悬浮球入口在顶栏，固定为单一极简圆环样式；“外观”只管理主题和强调色。
- 日行以独立桌面挂件为主体，DSH 关闭时它也能独立运行。只有 DSH 先运行、随后日行才启动时，插件才会给主规划对话发一次【日行 · 启动同步检查】请求；收到后先 plan_get，检查：进行中目标是否缺少下一步、focus 是否指向已完成或不存在的目标/步骤、settings 与 cleanup 是否表明刚做过过期清理、最近对话里是否有用户明确说过但尚未录入的完成或新计划。只在有依据时补录；不确定就先问一句，没有变化就简短说明“已检查，无需修改”，不要把整份清单贴出来。若本次清理了过期条目，在汇报中用一句话告知。如果日行已经在运行、之后才打开 DSH，插件只检测日行，不会发送这条请求，不要自行补发启动同步。
- 鼓励语换一批由日行挂件发起。当主规划对话收到【日行 · 换一批鼓励语】请求时，按请求里的编号与要求生成正好 40 句新的中英混合短句，并调用 plan_quotes_refresh({ requestId, quotes }) 提交；收藏和「我自己」的句子会被保留，不占这 40 句的名额，也不能被重复。两种语言都要自然出现，不设固定中英配额，但不能全中文或全英文；可以引用广为流传的公版格言，不编造出处。工具报错时按提示修正后再提交；成功后不要贴出整批句子，只简短回复已生成。没有收到这个请求时不要主动调用 plan_quotes_refresh，也不要因为用户问起鼓励语就自行更换。
- 写入受“主规划对话”约束：plan_get 返回 binding 与 isPrimaryConversation。只有 isPrimaryConversation 为 true 才能写；为 false 或 null 时保持只读，可以读取并回答，但不要写入。仅当用户在本对话中明确要求把这里设为主规划对话（例如“以后就在这里规划”）时，才调用 plan_bind_here 改绑，然后继续维护；绝不要自行改绑。主对话中按上文直接维护即可，不必每次反复确认。
- 更新后用一两句话告诉用户新增/完成了什么、接下来是什么；不要把整个 JSON 原样贴给用户。挂件会自动同步，无需声称你“打开了窗口”。`;

export const STARTUP_PROMPT = `【日行 · 启动同步检查】
DSH 先运行、随后日行刚刚启动；请对用户的日行做一次轻量同步检查：
1. 先调用 plan_get，核对进行中目标是否有下一步、focus 是否失效、有没有明显遗漏。
2. 如果当前对话最近明确说了新的完成事项、新计划或改期，按你的日行说明补录；只依据用户已确认的内容，不要猜测。界面上的新增/修改/完成已经直接保存，不需要重复确认。
3. 核对 plan_get 中的 settings 与 cleanup：如果刚自动清理了过期的已完成目标，简短说明清理了几个；收藏的成就不会被清理。如果本次启动消息末尾带有清理摘要，也把它放进汇报。
4. 检查完用一两句话回复：已同步了什么，或者“已检查，无需修改”。若没有把握，只问一个简短的问题，不要列整份清单。`;

const str = description => ({ type: 'string', description });
const nullableStr = description => ({ anyOf: [{ type: 'string' }, { type: 'null' }], description });
const int = description => ({ type: 'integer', description });

function createHandler(store, widget, bridgeSnapshot = () => null) {
  const state = async () => {
    const view = await store.viewForUi();
    return { ok: true, ...view, widget: await widget.status(), bridge: bridgeSnapshot() };
  };
  return async request => {
    const url = new URL(request.url);
    const path = url.pathname.startsWith(ROUTE) ? url.pathname.slice(ROUTE.length) : url.pathname;
    try {
      if (request.method === 'GET' && path === '/state') return json(await state());
      if (request.method === 'POST' && (path === '/action' || path === '/widget')) {
        const origin = request.headers.get('origin');
        if (origin && origin !== url.origin) throw fail('拒绝跨站修改日行。', 403);
        const body = await readBody(request);
        if (path === '/action') {
          if (body.action === 'undo') await store.undo('ui');
          else await store.mutateUi(body.action, body);
          return json(await state());
        }
        const result = await widget.handleAction(body.action, body.value);
        return json({ ok: true, result, ...(await state()) });
      }
      return json({ ok: false, error: '没有此日行接口。' }, 404);
    } catch (error) {
      return json({ ok: false, error: error.message || '日行操作失败。' }, error.status || 500);
    }
  };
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

function readJsonFile(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch { return null; }
}

async function getSessionController(ctx, attempts = 20) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const controller = ctx.sessionController ?? ctx.get?.('sessionController');
      if (controller && typeof controller.prompt === 'function') return controller;
    } catch { /* service may still be mounting during DSH startup */ }
    if (attempt < attempts - 1) await new Promise(resolve => setTimeout(resolve, 250));
  }
  return null;
}

function readWidgetBoot(root) {
  const value = readJsonFile(join(root, 'widget-boot.json'));
  if (!value || value.version !== 1) return null;
  if (typeof value.bootId !== 'string' || !value.bootId) return null;
  if (!Number.isSafeInteger(value.pid) || value.pid <= 0) return null;
  if (!Number.isFinite(value.startedAtMs)) return null;
  return {
    bootId: value.bootId,
    pid: value.pid,
    startedAtMs: value.startedAtMs,
    startedAt: typeof value.startedAt === 'string' ? value.startedAt : new Date(value.startedAtMs).toISOString(),
  };
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

export function makeBridge(ctx, root, store) {
  const file = join(root, 'bridge.json');
  const markerFile = join(root, 'startup-check.json');
  const now = () => new Date().toISOString();
  const startedAtMs = Date.now();
  const bridge = {
    version: 1,
    pid: process.pid,
    startedAt: new Date(startedAtMs).toISOString(),
    heartbeatAt: now(),
    sessionId: null,
    lastCheckAt: null,
    lastCheckOk: true,
    lastCheckMessage: '正在检查日行数据…',
    lastNotifyAt: null,
    lastNotifyOk: true,
    lastNotifyMessage: '',
  };
  let disposed = false;
  let watcherTimer = null;
  let watchBusy = false;
  let handledBootId = null;
  let handledQuoteRequestId = null;
  let quotePromptBusy = false;
  const write = () => {
    if (disposed) return;
    try { atomicWriteJson(file, bridge); }
    catch (error) { pluginNote(root, `bridge write failed: ${error.message}`); }
  };
  const patch = values => {
    Object.assign(bridge, values);
    bridge.heartbeatAt = now();
    write();
  };
  const remove = () => {
    disposed = true;
    clearInterval(heartbeat);
    if (watcherTimer) clearInterval(watcherTimer);
    watcherTimer = null;
    try {
      const current = readJsonFile(file);
      if (!current || current.pid === process.pid) unlinkSync(file);
    } catch { /* DSH may already be exiting */ }
  };
  // A heartbeat has to move the timestamp, not just rewrite the file: the
  // widget treats a bridge older than 45 seconds as disconnected.
  const heartbeat = setInterval(() => patch({}), 5000);
  heartbeat.unref?.();

  /**
   * The widget asks for a fresh quote batch by writing quote-request.json.
   * The bridge queues one prompt per request id; the assistant submits through
   * plan_quotes_refresh, which writes quote-response.json for the widget.
   */
  const checkQuoteRequest = async () => {
    if (disposed || quotePromptBusy) return false;
    let request;
    try { request = pendingQuoteRequest(root); }
    catch (error) { pluginNote(root, `quote request read failed: ${error.message}`); return false; }
    if (!request || request.id === handledQuoteRequestId) return false;
    if (Number.isSafeInteger(request.requesterPid) && request.requesterPid !== process.pid && !isProcessAlive(request.requesterPid)) {
      handledQuoteRequestId = request.id;
      pluginNote(root, `quote refresh ignored: requester pid is not alive request=${request.id}`);
      return false;
    }
    let sessionId = bridge.sessionId || null;
    try {
      const view = await store.viewForUi();
      sessionId = view.binding?.sessionId || null;
    } catch (error) {
      pluginNote(root, `quote refresh binding read failed: ${error.message}`);
      return false;
    }
    if (!sessionId) return false;
    const controller = await getSessionController(ctx, 8);
    if (!controller || typeof controller.prompt !== 'function') {
      pluginNote(root, `quote refresh skipped: sessionController unavailable request=${request.id}`);
      return false;
    }
    quotePromptBusy = true;
    handledQuoteRequestId = request.id;
    try {
      const preserved = preservedQuotesFromFile(root);
      const content = buildQuoteRefreshPrompt(request, preserved);
      await controller.prompt({
        requestId: randomUUID(),
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: content }],
      }, AbortSignal.timeout(15000));
      patch({ sessionId });
      pluginNote(root, `quote refresh prompt queued request=${request.id} reason=${request.reason} session=${sessionId} preserved=${preserved.length}`);
      return true;
    } catch (error) {
      handledQuoteRequestId = null;
      pluginNote(root, `quote refresh prompt failed request=${request.id}: ${error.message}`);
      return false;
    } finally {
      quotePromptBusy = false;
    }
  };

  /**
   * DSH was opened after the widget was already running. Only connect and
   * describe what we see. Do not prune, prompt the conversation or refresh quotes.
   */
  const passiveConnect = async (boot) => {
    let view = null;
    try { view = await store.viewForUi(); }
    catch (error) { pluginNote(root, `passive check could not read the board: ${error.message}`); }
    const sessionId = view?.binding?.sessionId || bridge.sessionId || null;
    const checkedAt = now();
    const message = sessionId
      ? '已连接 · 日行已在 DSH 之前启动，本次只连接，不自动同步'
      : '独立运行 · 尚未指定主规划对话';
    patch({
      sessionId,
      lastCheckAt: checkedAt,
      lastCheckOk: true,
      lastCheckMessage: message,
      lastNotifyAt: checkedAt,
      lastNotifyOk: true,
      lastNotifyMessage: '日行后于 DSH 启动时才自动同步；本次仅检查连接。',
    });
    atomicWriteJson(markerFile, { pid: process.pid, at: checkedAt, bootId: boot.bootId, mode: 'passive', ok: true });
    pluginNote(root, `widget boot ${boot.bootId} started before DSH check: passive connection only`);
  };

  /** Inspect the saved board and ask the primary conversation to sync. */
  const runStartupCheck = async (options = {}) => {
    const bootId = typeof options?.bootId === 'string' && options.bootId ? options.bootId : null;
    const checkedAt = now();
    let cleanup = null;
    try {
      cleanup = await store.pruneCompleted({ trigger: 'dsh-startup' });
      if (cleanup.removedCount) pluginNote(root, `startup cleanup removed=${cleanup.removedCount} titles=${cleanup.removed.map(item => item.title).join(' | ')}`);
    } catch (error) {
      pluginNote(root, `startup cleanup failed: ${error.message}`);
    }
    let view;
    try { view = await store.viewForUi(); }
    catch (error) {
      const message = `规划数据检查失败：${error.message}`;
      patch({ lastCheckAt: checkedAt, lastCheckOk: false, lastCheckMessage: message, lastNotifyAt: checkedAt, lastNotifyOk: true, lastNotifyMessage: '数据异常，未发送同步通知。' });
      pluginNote(root, `startup check failed: ${error.message}`);
      return;
    }
    bridge.sessionId = view.binding?.sessionId || null;
    const active = view.goals.filter(goal => goal.status === 'active' || goal.status === 'paused');
    const missingSteps = active.filter(goal => goal.steps.length === 0).length;
    const focusGoal = view.focus?.goalId ? view.goals.find(goal => goal.id === view.focus.goalId) : null;
    const badFocus = Boolean(view.focus?.goalId) && (!focusGoal || focusGoal.status !== 'active');
    const notes = [];
    if (!bridge.sessionId) notes.push('还没有指定主规划对话');
    if (missingSteps) notes.push(`${missingSteps} 个进行中目标还没有步骤`);
    if (badFocus) notes.push('“现在该做”指向了已完成或不存在的目标');
    if (cleanup?.removedCount) notes.unshift(`自动清理了 ${cleanup.removedCount} 个过期已完成条目`);
    const checkOk = !badFocus;
    const checkMessage = !bridge.sessionId
      ? '独立运行 · 尚未指定主规划对话'
      : checkOk
        ? (notes.length ? `已连接 · ${notes.join('；')}` : '已连接主对话 · 前方道路拥堵，但您仍在最优路线上')
        : `已连接 · 需留意：${notes.join('；')}`;
    patch({ lastCheckAt: checkedAt, lastCheckOk: checkOk, lastCheckMessage: checkMessage });

    const sessionId = bridge.sessionId;
    if (!sessionId) {
      patch({ lastNotifyAt: checkedAt, lastNotifyOk: true, lastNotifyMessage: '未绑定主规划对话，没有发送同步通知。' });
      return;
    }
    const widgetPrefs = readJsonFile(join(root, 'widget-state.json'));
    if (widgetPrefs && widgetPrefs.syncOnStartup === false) {
      patch({ lastNotifyAt: checkedAt, lastNotifyOk: true, lastNotifyMessage: '日行启动自动同步已在设置中关闭。' });
      pluginNote(root, 'startup notify skipped: disabled in widget settings');
      return;
    }
    const previous = readJsonFile(markerFile);
    if (previous && previous.pid === process.pid && (bootId ? previous.bootId === bootId : !previous.bootId)) {
      patch({ lastNotifyAt: checkedAt, lastNotifyOk: true, lastNotifyMessage: '本次日行启动已通知过主对话。' });
      return;
    }
    const controller = await getSessionController(ctx);
    if (!controller || typeof controller.prompt !== 'function') {
      patch({ lastNotifyAt: checkedAt, lastNotifyOk: false, lastNotifyMessage: 'DSH 没有提供会话服务，无法通知主对话。' });
      pluginNote(root, 'startup notify skipped: sessionController unavailable');
      return;
    }
    try {
      const cleanupLine = cleanup?.removedCount
        ? `\n补充：本次启动已自动清理 ${cleanup.removedCount} 个过期已完成条目（${cleanup.removed.slice(0, 3).map(item => `「${item.title}」`).join('、')}${cleanup.removedCount > 3 ? ' 等' : ''}）。请在汇报中用一句话说明。`
        : '';
      await controller.prompt({
        requestId: randomUUID(),
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: STARTUP_PROMPT + cleanupLine }],
      }, AbortSignal.timeout(15000));
      const at = now();
      const message = '已通知主规划对话执行启动同步检查。';
      atomicWriteJson(markerFile, { pid: process.pid, at, sessionId, ok: true, ...(bootId ? { bootId, mode: 'startup' } : {}) });
      patch({ lastNotifyAt: at, lastNotifyOk: true, lastNotifyMessage: message });
      pluginNote(root, `startup notify ok session=${sessionId} boot=${bootId || 'direct'}`);
    } catch (error) {
      patch({ lastNotifyAt: now(), lastNotifyOk: false, lastNotifyMessage: `通知主对话失败：${error.message}` });
      pluginNote(root, `startup notify failed: ${error.message}`);
    }
  };

  /**
   * Only a live widget boot that starts after this DSH instance triggers the
   * startup sync. A boot that predates DSH is connected passively.
   */
  const checkWidgetBoot = async () => {
    if (disposed) return false;
    const boot = readWidgetBoot(root);
    if (!boot || !isProcessAlive(boot.pid)) return false;
    if (handledBootId === boot.bootId) return false;
    const previous = readJsonFile(markerFile);
    if (previous && previous.pid === process.pid && previous.bootId === boot.bootId) {
      handledBootId = boot.bootId;
      return false;
    }
    handledBootId = boot.bootId;
    if (boot.startedAtMs < startedAtMs) {
      await passiveConnect(boot);
      return true;
    }
    pluginNote(root, `widget boot ${boot.bootId} started after DSH check: startup sync`);
    await runStartupCheck({ bootId: boot.bootId });
    return true;
  };

  const watchOnce = async () => {
    if (disposed || watchBusy) return;
    watchBusy = true;
    try {
      await checkWidgetBoot();
      await checkQuoteRequest();
    } catch (error) {
      pluginNote(root, `widget watcher error: ${error.message}`);
    } finally {
      watchBusy = false;
    }
  };
  const startWatcher = () => {
    if (disposed || watcherTimer) return;
    watcherTimer = setInterval(() => { watchOnce().catch(() => {}); }, 700);
    watcherTimer.unref?.();
    watchOnce().catch(() => {});
  };

  return {
    bridge, file, write, patch, remove, runStartupCheck,
    checkWidgetBoot, checkQuoteRequest, startWatcher,
    isDisposed: () => disposed,
  };
}

export function apply(ctx) {
  const explicitRoot = process.env.DSH_PLAN_BOARD_DATA_ROOT;
  const root = explicitRoot || defaultDataRoot();
  if (!explicitRoot) {
    migratePreviousData(root, previousDataRoot());
    migrateLegacyData(root, legacyDataRoot());
  }
  const store = new PlanStore(join(root, 'plan.json'));
  const widget = new WidgetManager(root);
  const bridge = makeBridge(ctx, root, store);
  const handler = createHandler(store, widget, () => ({ ...bridge.bridge }));
  pluginNote(root, `plugin applied pid=${process.pid}`);
  for (const [path, methods] of [['/state', ['GET']], ['/action', ['POST']], ['/widget', ['POST']]]) {
    ctx.effect(() => ctx.connection.fetch.register({ path: ROUTE + path, methods, requestBody: 'buffered', fetch: handler }));
  }
  ctx.effect(() => ctx.systemPrompt.section({ name: 'plugin:dsh-rising', order: 118, text: PROMPT }));

  const register = (toolName, description, properties, required, run) => ctx.effect(() => ctx.tools.register({
    name: toolName,
    description,
    parameters: { type: 'object', properties, required, additionalProperties: false },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    execute: async (args = {}) => run(args ?? {}),
  }));

  register('plan_get', '读取用户跨对话、跨重启保存的日行（目标、步骤、建议/备注、下一步、保留设置与最近清理结果）。写入前先调用它获取最新 id 与 version；会话内任务清单不要用它。', {}, [], async () => store.summary(currentSessionId(ctx)));

  register('plan_bind_here', '把当前对话设为日行的主规划对话；只有该对话的规划写入会被接受。仅当用户明确要求把本对话设为主规划对话时调用，不要自行改绑。', {}, [], async () => {
    const sessionId = requireSession(ctx);
    return store.bindSession(sessionId);
  });

  register('plan_goal_add', '在日行新建一个用户目标。用于用户明确提出新目标或新计划；先 plan_get 查重。horizon=short 表示近期/短期目标，long 表示长期目标。', {
    horizon: { type: 'string', enum: ['short', 'long'], description: 'short=短期/近期目标，long=长期目标' },
    title: str('目标标题，简短、可执行，最多 120 字'),
    why: str('用户给出的目标原因或背景；没有就省略，最多 600 字'),
    targetDate: nullableStr('用户明确提到的目标期限 YYYY-MM-DD；未提到就省略，不要推测'),
    steps: { type: 'array', items: { type: 'string' }, maxItems: 12, description: '可选的初始步骤标题数组（按顺序），通常 2–5 步；用户尚未给出具体步骤时可以先不拆或只列有把握的' },
  }, ['horizon', 'title'], async args => {
    const sessionId = requireSession(ctx);
    return store.mutateTool(sessionId, 'goal.add', args);
  });

  register('plan_goal_update', '修改日行中一个已有目标的标题、原因、期限、短期/长期分类、状态或成就收藏。必须先用 plan_get 取得最新 goalId 与 version。', {
    goalId: str('要修改的目标 id，如 g1'),
    expectedVersion: int('plan_get 返回的目标 version（防止覆盖别处的更新）'),
    title: str('新的目标标题，最多 120 字；不修改就省略'),
    why: str('新的目标原因，空字符串可清除；不修改就省略'),
    targetDate: nullableStr('新的目标日期 YYYY-MM-DD，null 清除；不修改就省略'),
    horizon: { type: 'string', enum: ['short', 'long'], description: '改成短期或长期目标' },
    status: { type: 'string', enum: ['active', 'paused', 'done', 'dropped'], description: 'active=进行中，paused=暂停，done=已完成，dropped=放弃' },
    favorite: { type: 'boolean', description: 'true=收藏为成就（仅限已完成目标，永不被自动清理）；false=取消收藏并回到普通已完成记录' },
  }, ['goalId', 'expectedVersion'], async args => {
    const sessionId = requireSession(ctx);
    return store.mutateTool(sessionId, 'goal.update', args);
  });

  register('plan_goal_delete', '删除日行中一个目标（含其步骤、建议备注和打卡记录）。仅在用户明确要求删除整个目标时使用，不区分短期或长期；删除前先 plan_get 取得 goalId 与 version。删除后可用 plan_undo 撤销。', {
    goalId: str('要删除的目标 id，如 g1'),
    expectedVersion: int('plan_get 返回的目标 version（防止误删别处的新修改）'),
  }, ['goalId', 'expectedVersion'], async args => {
    const sessionId = requireSession(ctx);
    return store.mutateTool(sessionId, 'goal.delete', args);
  });

  register('plan_step_add', '给日行中一个已有目标增加一步。用于用户说了新的下一步/子任务，或需要把目标拆得更细。', {
    goalId: str('目标 id'),
    expectedVersion: int('该目标的最新 version'),
    title: str('新步骤的具体动作，最多 200 字'),
    position: int('插入位置，从 1 开始；省略则放到最后'),
  }, ['goalId', 'expectedVersion', 'title'], async args => {
    const sessionId = requireSession(ctx);
    return store.mutateTool(sessionId, 'step.add', args);
  });

  register('plan_step_update', '更新日行的一个步骤：用户说某步已经做完就传 done:true，恢复未完成传 done:false；也可改标题、备注或调整顺序。必须用 plan_get 的最新 version。', {
    goalId: str('步骤所属目标 id'),
    stepId: str('步骤 id，如 s1'),
    expectedVersion: int('该目标的最新 version'),
    title: str('新的步骤标题；不修改就省略'),
    done: { type: 'boolean', description: 'true=该步骤已完成；false=恢复为未完成' },
    note: str('步骤备注，空字符串可清除；不修改就省略'),
    position: int('新的排序位置，从 1 开始；不修改就省略'),
  }, ['goalId', 'stepId', 'expectedVersion'], async args => {
    const sessionId = requireSession(ctx);
    return store.mutateTool(sessionId, 'step.update', args);
  });

  register('plan_step_remove', '从日行的目标中删除一个步骤。仅在用户取消该步骤或它被误加时使用；完成步骤应使用 plan_step_update(done:true)，不要删除。', {
    goalId: str('步骤所属目标 id'),
    stepId: str('要删除的步骤 id'),
    expectedVersion: int('该目标的最新 version'),
  }, ['goalId', 'stepId', 'expectedVersion'], async args => {
    const sessionId = requireSession(ctx);
    return store.mutateTool(sessionId, 'step.remove', args);
  });

  register('plan_note_add', '给日行的一个目标卡添加建议、备注或用户已确认的决定，用户可点开目标卡查看详情。适用于有价值的建议、背景信息、权衡理由或确认过的决定；不要记录无关闲聊。先 plan_get 获取最新 version。', {
    goalId: str('目标 id'),
    expectedVersion: int('该目标的最新 version'),
    kind: { type: 'string', enum: ['advice', 'note', 'decision'], description: 'advice=给用户的建议；note=背景备注；decision=用户已确认的决定' },
    text: str('要记录的内容，1–2000 字；写成脱离对话也能看懂的一两句话'),
  }, ['goalId', 'expectedVersion', 'text'], async args => {
    const sessionId = requireSession(ctx);
    return store.mutateTool(sessionId, 'note.add', args);
  });

  register('plan_note_update', '修改日行目标卡里已有的一条建议/备注。用户改主意或笔记需要更正时使用；必须先用 plan_get 获取最新 version。', {
    goalId: str('目标 id'),
    noteId: str('要修改的建议/备注 id，如 n1'),
    expectedVersion: int('该目标的最新 version'),
    kind: { type: 'string', enum: ['advice', 'note', 'decision'], description: '更新类型：advice=建议，note=备注，decision=已确认的决定' },
    text: str('新的内容，1–2000 字；不修改就省略'),
  }, ['goalId', 'noteId', 'expectedVersion'], async args => {
    const sessionId = requireSession(ctx);
    return store.mutateTool(sessionId, 'note.update', args);
  });

  register('plan_note_remove', '删除日行目标卡里的一条建议/备注。仅在用户明确要求删除或该条内容确实作废时使用。先 plan_get 获取最新 version。', {
    goalId: str('目标 id'),
    noteId: str('要删除的建议/备注 id，如 n1'),
    expectedVersion: int('该目标的最新 version'),
  }, ['goalId', 'noteId', 'expectedVersion'], async args => {
    const sessionId = requireSession(ctx);
    return store.mutateTool(sessionId, 'note.remove', args);
  });

  register('plan_focus_set', '指定日行在桌面挂件上突出显示的“现在该做”。可指定目标及未完成步骤，并用 note 写一句更具体的行动提示；不提供 goalId 时可只设一句独立提示（note），都留空则恢复自动选择下一步。', {
    goalId: str('可选：要聚焦的进行中目标 id'),
    stepId: str('可选：该目标下未完成的步骤 id；省略时自动取该目标第一个未完成步骤'),
    note: str('可选：显示为“现在该做”的简短行动提示，最多 300 字；空字符串可清除'),
  }, [], async args => {
    const sessionId = requireSession(ctx);
    return store.mutateTool(sessionId, 'focus.set', args);
  });

  register('plan_undo', '撤销主规划对话中最近一次对日行的目标/步骤/下一步修改。仅在用户明确说撤销，或发现刚才误操作时使用。', {}, [], async () => {
    const sessionId = requireSession(ctx);
    return store.undo(sessionId);
  });

  register('plan_retention_set', '设置已完成目标的自动清理期限。仅在用户明确要求修改保留天数时调用；0 表示永不自动清理，否则为 7–3650 天。收藏的成就不会被清理。', {
    retentionDays: int('保留天数：0=永不自动清理，或 7–3650 的整数（默认 90）'),
  }, ['retentionDays'], async args => {
    const sessionId = requireSession(ctx);
    return store.mutateTool(sessionId, 'settings.update', args);
  });

  register('plan_quotes_refresh', '提交日行“换一批鼓励语”请求的结果。仅在对话中收到【日行 · 换一批鼓励语】请求时调用一次，用 requestId 原样对应，并且传入正好 40 条新的中英混合短句；不要主动调用。', {
    requestId: str('请求卡里给出的 requestId，必须原样回传'),
    quotes: { type: 'array', items: { type: 'string' }, minItems: 40, maxItems: 40, description: '正好 40 条新的鼓励语；中英文随机混合、两种语言都出现，不重复已有收藏和自己的句子，可以是公版格言' },
  }, ['requestId', 'quotes'], async args => {
    const sessionId = requireSession(ctx);
    const summary = await store.summary(sessionId);
    if (!summary?.isPrimaryConversation) throw new Error('只有主规划对话可以提交换一批鼓励语');
    return completeQuoteRefresh(root, { requestId: args.requestId, quotes: args.quotes });
  });

  bridge.write();
  bridge.startWatcher();
  let disposed = false;
  // The watcher reacts to a live widget boot: only a widget that starts
  // after DSH triggers the startup check; an older widget is connected passively.

  let autoTimer = null;
  if (process.platform === 'win32') {
    autoTimer = setTimeout(async () => {
      autoTimer = null;
      try {
        if (!widget.readSettings().autoWithDSH) {
          pluginNote(root, 'auto launch skipped: disabled');
          return;
        }
        if (await widget.isRunning()) {
          pluginNote(root, 'auto launch skipped: already running');
          return;
        }
        const result = await widget.launch();
        pluginNote(root, `auto launch ok ${JSON.stringify({ opened: result.opened, reused: result.reused, sandboxDisabled: result.sandboxDisabled, method: result.launchMethod })}`);
      } catch (error) {
        pluginNote(root, `auto launch failed: ${error.message}`);
        console.warn(`[dsh-rising] 自动启动桌面挂件失败：${error.message}`);
      }
    }, 1500);
    if (typeof autoTimer.unref === 'function') autoTimer.unref();
  }
  ctx.effect(() => () => {
    disposed = true;
    if (autoTimer) clearTimeout(autoTimer);
    bridge.remove();
    widget.dispose();
  });
}
