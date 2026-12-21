window.__ModuleLoader__.load({
  id: 'dsh-plan-board',
  factory: require => {
    const React = require('react');
    const h = React.createElement;
    const C = {
      bg: 'var(--dsw-alias-bg-layer-1, #f7f4ee)',
      surface: 'var(--dsw-alias-surface-l1, #ffffff)',
      text: 'var(--dsw-alias-label-primary, #1f2b24)',
      muted: 'var(--dsw-alias-label-secondary, #6d766e)',
      border: 'var(--dsw-alias-border-l2, rgba(30, 43, 36, 0.12))',
      accent: 'var(--dsw-alias-state-business-primary, #2e6e53)',
      danger: 'var(--dsw-alias-state-error-primary, #ad4c40)',
      hover: 'var(--dsw-alias-interactive-bg-hover, rgba(36, 60, 46, 0.06))',
    };

    async function request(path, body) {
      const response = await fetch('/api/plugins/dsh-plan-board' + path, {
        method: body === undefined ? 'GET' : 'POST',
        credentials: 'same-origin',
        ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      });
      let data;
      try { data = await response.json(); } catch { throw new Error('规划台服务不可用，请确认插件已启用并重启 DSH。'); }
      if (!response.ok || data.ok === false) throw new Error(data.error || `操作失败（${response.status}）`);
      return data;
    }

    function icon(size = 16) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      },
      h('path', { d: 'M5 6.5h14M5 11.3h10M5 16.1h6.2' }),
      h('path', { d: 'M14 15.5l2.8 2.8 4.4-5.3' }));
    }

    function NavIcon({ size = 16 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      },
      h('rect', { x: 3, y: 3, width: 18, height: 18, rx: 4 }),
      h('path', { d: 'M7 8h10M7 12h7M7 16h4' }),
      h('path', { d: 'M14.3 15.8l1.8 1.8 3-3.7' }));
    }

    function buttonStyle(primary, disabled) {
      return {
        padding: '8px 14px', borderRadius: 10, border: primary ? '1px solid transparent' : `1px solid ${C.border}`,
        background: primary ? C.accent : 'transparent', color: primary ? '#ffffff' : C.text,
        fontSize: 13, fontWeight: 600, cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.55 : 1,
        fontFamily: 'inherit', lineHeight: 1.4, whiteSpace: 'nowrap',
      };
    }

    function cardStyle(extra) {
      return {
        background: C.surface, border: `1px solid ${C.border}`, borderRadius: 14, padding: 16,
        boxSizing: 'border-box', ...extra,
      };
    }

    function formatWhen(value) {
      if (!value) return '';
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return '';
      const pad = number => String(number).padStart(2, '0');
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }

    function SmallTag({ children, color = C.muted, bg = C.hover }) {
      return h('span', {
        style: { display: 'inline-flex', alignItems: 'center', padding: '2px 7px', borderRadius: 99, fontSize: 11, color, background: bg, whiteSpace: 'nowrap', lineHeight: 1.6 },
      }, children);
    }

    function GoalCard({ goal, completed, onToggleFavorite, busy }) {
      const total = goal.steps.length;
      const done = goal.steps.filter(step => step.done).length;
      const ratio = total === 0 ? 0 : Math.round((done / total) * 100);
      const achieved = completed && goal.favorite === true;
      return h('div', { style: cardStyle({ marginBottom: 10, opacity: goal.status === 'paused' ? 0.72 : 1 }) },
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 } },
          h('div', { style: { fontSize: 14.5, fontWeight: 650, lineHeight: 1.5, color: completed && !achieved ? C.muted : C.text } }, goal.title),
          h('div', { style: { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 5, flexShrink: 0 } },
            achieved ? h(SmallTag, { color: C.accent }, '成就') : completed ? h(SmallTag, { color: C.accent }, '已完成') : null,
            goal.status === 'paused' ? h(SmallTag, null, '已暂停') : null,
            goal.targetDate ? h(SmallTag, { color: C.accent }, `截止 ${goal.targetDate}`) : null)),
        goal.why && !completed ? h('p', { style: { margin: '5px 0 0', fontSize: 12.5, lineHeight: 1.65, color: C.muted } }, goal.why) : null,
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 9, marginTop: 10, fontSize: 11, color: C.muted } },
          h('div', { style: { flex: 1, height: 4, borderRadius: 99, background: C.hover, overflow: 'hidden' } },
            h('div', { style: { width: `${completed ? 100 : ratio}%`, height: '100%', borderRadius: 99, background: C.accent } })),
          h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, completed ? '目标已收尾' : `${done}/${total}`)),
        completed ? h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 9 } },
          h('span', { style: { fontSize: 11.5, color: C.muted } }, achieved ? '已收藏为成就 · 不会被自动清理' : '超过保留期会自动清理，可收藏长期保留'),
          h('button', { type: 'button', disabled: Boolean(busy), onClick: () => onToggleFavorite && onToggleFavorite(goal), style: buttonStyle(!achieved, Boolean(busy)) }, achieved ? '取消收藏' : '收藏为成就')) : null,
        completed ? null : h('div', { style: { marginTop: 8 } },
          total === 0 ? h('div', { style: { fontSize: 12, color: C.muted } }, '还没拆步骤，可以先从目标本身开始。') :
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
            goal.steps.map(step => h('div', { key: step.id, style: { display: 'flex', alignItems: 'flex-start', gap: 8, padding: '3px 0' } },
              h('span', { style: {
                display: 'inline-grid', placeItems: 'center', flexShrink: 0, width: 15, height: 15, marginTop: 3,
                borderRadius: '50%', border: `1.5px solid ${step.done ? C.accent : C.border}`, background: step.done ? C.accent : 'transparent',
                color: '#ffffff', fontSize: 10, fontWeight: 700, lineHeight: 1,
              } }, step.done ? '✓' : ''),
              h('div', { style: { minWidth: 0, flex: 1 } },
                h('div', { style: { fontSize: 13, lineHeight: 1.55, color: step.done ? C.muted : C.text, textDecoration: step.done ? 'line-through' : 'none' } }, step.title),
                step.note ? h('div', { style: { marginTop: 1, fontSize: 11.5, lineHeight: 1.55, color: C.muted } }, step.note) : null))))));
    }

    function Section({ title, goals, completed, onToggleFavorite, busy }) {
      if (!goals || goals.length === 0) return null;
      return h('section', { style: { marginTop: 22 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 7, marginBottom: 9 } },
          h('h2', { style: { margin: 0, fontSize: 12, fontWeight: 650, letterSpacing: '0.08em', color: C.muted } }, title),
          h('span', { style: { fontSize: 11, color: C.muted, background: C.hover, borderRadius: 99, padding: '1px 7px' } }, String(goals.length))),
        goals.map(goal => h(GoalCard, { key: goal.id, goal, completed, onToggleFavorite, busy })));
    }

    function Onboarding() {
      return h('div', { style: cardStyle({ padding: '16px 18px', marginTop: 18 }) },
        h('div', { style: { fontSize: 13.5, fontWeight: 650, marginBottom: 8 } }, '怎么开始'),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, color: C.muted, fontSize: 13, lineHeight: 1.7 } },
          h('div', null, '1. 新开一个专门聊规划的 DSH 对话，对它说：“把这里设为我的主规划对话，以后都在这里整理我的规划。”'),
          h('div', null, '2. 接下来像平时一样说说最近想做什么、已经完成了什么、下一步准备做什么。'),
          h('div', null, '3. 我会把确认过的内容整理成短期/长期目标和步骤；右侧的桌面挂件会自动更新，关掉 DSH 也会留在桌面上。'),
          h('div', null, '4. 如果聊到一半改了主意，直接说就行；也可以说“把刚才那条撤销”。')));
    }

    function Page() {
      const [state, setState] = React.useState(null);
      const [error, setError] = React.useState('');
      const [notice, setNotice] = React.useState('');
      const [busy, setBusy] = React.useState('');
      const alive = React.useRef(true);

      const load = React.useCallback(async () => {
        try {
          const next = await request('/state');
          if (alive.current) { setState(next); setError(''); }
        } catch (caught) {
          if (alive.current) setError(caught.message || '规划台加载失败。');
        }
      }, []);

      React.useEffect(() => {
        alive.current = true;
        load();
        const timer = setInterval(load, 2500);
        return () => { alive.current = false; clearInterval(timer); };
      }, [load]);

      async function run(path, body, key) {
        if (busy) return;
        setBusy(key);
        setNotice('');
        try {
          const next = await request(path, body);
          setState(next);
          if (next.result && next.result.message) setNotice(next.result.message);
          else if (key === 'open') setNotice(next.result && next.result.opened ? '已唤起桌面挂件。' : '桌面挂件已打开。');
          else if (key === 'undo') setNotice('已撤销上一次改动。');
          else setNotice('已更新。');
        } catch (caught) {
          setNotice(caught.message || '操作失败。');
        } finally {
          setBusy('');
        }
      }

      if (!state) {
        return h('div', { style: { height: '100%', overflow: 'auto', background: C.bg, color: C.text, padding: 28 } },
          h('div', { style: { maxWidth: 920, margin: '0 auto' } },
            error ? h('div', { style: cardStyle({ color: C.danger }) }, `${error} `, h('button', { onClick: load, style: buttonStyle(false, false) }, '重试')) : h('div', { style: { color: C.muted, fontSize: 13 } }, '正在读取规划台…')));
      }

      const next = state.derivedNext;
      const activeGoals = state.goals.filter(goal => goal.status === 'active' || goal.status === 'paused');
      const shortGoals = activeGoals.filter(goal => goal.horizon === 'short');
      const longGoals = activeGoals.filter(goal => goal.horizon === 'long');
      const doneGoals = state.goals.filter(goal => goal.status === 'done');
      const achievements = doneGoals.filter(goal => goal.favorite === true);
      const completedGoals = doneGoals.filter(goal => goal.favorite !== true);
      const droppedGoals = state.goals.filter(goal => goal.status === 'dropped');
      const retentionDays = state.settings && Number.isFinite(state.settings.completedRetentionDays) ? state.settings.completedRetentionDays : 90;
      const toggleFavorite = goal => run('/action', { action: 'goal.update', goalId: goal.id, expectedVersion: goal.version, favorite: goal.favorite !== true }, 'favorite-' + goal.id);
      const widget = state.widget || { settings: {}, running: false, supported: true };
      const bound = Boolean(state.binding && state.binding.sessionId);
      const hasAnyGoal = state.goals.length > 0;
      const syncTime = formatWhen(state.updatedAt);
      const contextParts = [];
      if (next) {
        contextParts.push(next.source === 'focus' ? '当前重点' : '自动推荐');
        if (next.goalTitle) contextParts.push(`属于「${next.goalTitle}」`);
        if (next.note && next.stepTitle) contextParts.push(`步骤：${next.stepTitle}`);
      }

      return h('div', { style: { height: '100%', overflowY: 'auto', overflowX: 'hidden', background: C.bg, color: C.text, fontFamily: 'inherit' } },
        h('div', { style: { maxWidth: 960, margin: '0 auto', padding: '26px 28px 48px', boxSizing: 'border-box' } },
          error ? h('div', { style: { marginBottom: 12, padding: '9px 12px', borderRadius: 10, background: C.hover, color: C.danger, fontSize: 12.5 } }, `刷新失败：${error}（显示的是上一次读取的数据）`) : null,

          h('div', { style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap', marginBottom: 18 } },
            h('div', { style: { display: 'flex', gap: 11, alignItems: 'center', minWidth: 0 } },
              h('div', { style: { display: 'grid', placeItems: 'center', width: 38, height: 38, flexShrink: 0, borderRadius: 11, background: C.accent, color: '#fff' } }, icon(23)),
              h('div', { style: { minWidth: 0 } },
                h('h1', { style: { margin: 0, fontSize: 20, fontWeight: 680, lineHeight: 1.35, letterSpacing: '0.02em' } }, '规划台'),
                h('div', { style: { marginTop: 3, fontSize: 12.5, color: C.muted, lineHeight: 1.6 } }, '把主规划对话里的打算，变成看得见的进度。'))),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('button', { type: 'button', onClick: () => load(), disabled: Boolean(busy), style: buttonStyle(false, Boolean(busy)) }, '刷新'),
              h('button', { type: 'button', onClick: () => run('/widget', { action: 'open' }, 'open'), disabled: Boolean(busy) || !widget.supported, style: buttonStyle(true, Boolean(busy) || !widget.supported) }, widget.running ? '唤起桌面挂件' : '打开桌面挂件'))),

          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 14, fontSize: 12, color: C.muted } },
            h('span', { style: { width: 7, height: 7, borderRadius: '50%', background: widget.running ? C.accent : C.muted, display: 'inline-block' } }),
            h('span', null, widget.running ? '桌面挂件运行中 · 独立进程，关掉 DSH 仍会显示' : '桌面挂件当前没有运行'),
            syncTime ? h('span', null, `· 最近更新 ${syncTime}`) : null,
            h('span', null, '· 规划内容只保存在本机')),

          notice ? h('div', { style: { marginBottom: 12, padding: '9px 12px', borderRadius: 10, background: C.hover, fontSize: 12.5, color: C.text, lineHeight: 1.6 } }, notice) : null,

          h('div', { style: cardStyle({ marginBottom: 14 }) },
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' } },
              h('div', { style: { fontSize: 13.5, fontWeight: 650 } }, '桌面挂件'),
              h(SmallTag, { color: bound ? C.accent : C.muted }, bound ? '主规划对话已绑定' : '尚未绑定主规划对话')),
            h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '10px 24px', marginTop: 10, fontSize: 13 } },
              h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 7, cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: Boolean(widget.settings.autoWithDSH), disabled: Boolean(busy), onChange: event => run('/widget', { action: 'setAutoWithDSH', value: event.target.checked }, 'auto-open') }),
                '打开 DSH 时自动启动挂件'),
              h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 7, cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: Boolean(widget.settings.autostart), disabled: Boolean(busy), onChange: event => run('/widget', { action: 'setAutostart', value: event.target.checked }, 'autostart') }),
                '登录 Windows 时自动启动挂件')),
            h('div', { style: { marginTop: 7, fontSize: 11.5, lineHeight: 1.65, color: C.muted } },
              '挂件是独立的桌面进程，读取同一份本地规划数据；即使 DSH 窗口或进程退出，它也会继续显示。右键任务栏图标或点挂件右上角的 × 可关闭。'),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 8, fontSize: 12, color: C.muted } },
              h('span', null, '普通已完成目标保留'),
              h('select', {
                value: String(retentionDays), disabled: Boolean(busy),
                onChange: event => run('/action', { action: 'settings.update', retentionDays: Number(event.target.value) }, 'retention'),
                style: { padding: '4px 8px', borderRadius: 8, border: `1px solid ${C.border}`, background: C.surface, color: C.text, fontFamily: 'inherit', fontSize: 12 },
              }, [[30, '30 天'], [90, '90 天'], [180, '180 天'], [365, '365 天'], [0, '永不自动清理']].map(([value, label]) => h('option', { key: value, value: String(value) }, label))),
              h('span', null, retentionDays === 0 ? '· 当前永不自动清理' : `· 超过 ${retentionDays} 天自动清理`),
              h('span', null, '· 成就不会自动清理')),
            widget.lastError ? h('div', { style: { marginTop: 7, fontSize: 12, color: C.danger } }, `上次启动提示：${widget.lastError}`) : null,
            bound ? h('div', { style: { marginTop: 8, fontSize: 11.5, color: C.muted, lineHeight: 1.6 } },
              `主规划对话：${state.binding.sessionId.slice(0, 8)}…（其他对话只能读取，不能写入；要更换请在新对话里明确让我“以后就在这里规划”）`) : null),

          bound ? null : h(Onboarding),

          next ? h('div', { style: cardStyle({ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 5 }) },
            h('div', { style: { fontSize: 11.5, fontWeight: 650, letterSpacing: '0.12em', color: C.accent } }, '现在该做'),
            h('div', { style: { fontSize: 19, fontWeight: 660, lineHeight: 1.5, overflowWrap: 'anywhere' } }, next.label),
            h('div', { style: { fontSize: 12.5, color: C.muted, lineHeight: 1.6 } }, contextParts.join(' · '))) :
            h('div', { style: cardStyle({ marginTop: 16 }) },
              h('div', { style: { fontSize: 11.5, fontWeight: 650, letterSpacing: '0.12em', color: C.muted } }, '现在'),
              h('div', { style: { marginTop: 6, fontSize: 16, fontWeight: 640 } }, activeGoals.length ? '先歇一歇，或者去对话里说说下一步' : '还没有进行中的目标'),
              h('div', { style: { marginTop: 5, fontSize: 12.5, color: C.muted, lineHeight: 1.65 } }, activeGoals.length ? '目标还没有设置可执行的下一步。' : '在规划对话里说说你最近想做什么，这里就会开始有内容。')),

          activeGoals.length > 0 ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px 16px', marginTop: 13, fontSize: 12, color: C.muted } },
            h('span', null, '进行中 ', h('strong', { style: { color: C.text } }, String(state.stats.activeGoals))),
            h('span', null, '短期 ', h('strong', { style: { color: C.text } }, String(state.stats.shortGoals))),
            h('span', null, '长期 ', h('strong', { style: { color: C.text } }, String(state.stats.longGoals))),
            h('span', null, `已完成步骤 ${state.stats.completedSteps}/${state.stats.totalSteps}`)) : null,

          hasAnyGoal ? null : !bound ? null : h('div', { style: cardStyle({ marginTop: 18, textAlign: 'center', color: C.muted, fontSize: 13, lineHeight: 1.7 }) },
            '还没有记录任何目标。去主规划对话里说说你最近想做什么、已经完成了什么吧。'),

          h(Section, { title: '短期', goals: shortGoals }),
          h(Section, { title: '长期', goals: longGoals }),
          h(Section, { title: '已完成', goals: completedGoals, completed: true, onToggleFavorite: toggleFavorite, busy: Boolean(busy) }),
          h(Section, { title: '成就', goals: achievements, completed: true, onToggleFavorite: toggleFavorite, busy: Boolean(busy) }),
          h(Section, { title: '已放弃', goals: droppedGoals }),

          h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 22, paddingTop: 14, borderTop: `1px solid ${C.border}`, fontSize: 11.5, color: C.muted } },
            h('span', null, '规划整理自对话，不是会话内的临时任务清单。'),
            state.undoCount > 0 ? h('button', { type: 'button', onClick: () => run('/action', { action: 'undo' }, 'undo'), disabled: Boolean(busy), style: buttonStyle(false, Boolean(busy)) }, `撤销上一次修改（${state.undoCount}）`) : null)));
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'dsh-plan-board' }, Page));
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'dsh-plan-board', order: 46, label: '规划台' }, NavIcon));
      },
    };
  },
});
