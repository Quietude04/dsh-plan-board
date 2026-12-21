// Pure read-only projections shared by the Host plugin and tests.

export function progressOf(goal) {
  const total = goal.steps.length;
  const done = goal.steps.filter(step => step.done).length;
  return { done, total, ratio: total === 0 ? 0 : done / total };
}

export function deriveNext(data) {
  const active = data.goals.filter(goal => goal.status === 'active');
  const focus = data.focus || { goalId: null, stepId: null, note: '' };

  if (focus.goalId) {
    const goal = active.find(item => item.id === focus.goalId);
    if (goal) {
      if (focus.stepId) {
        const step = goal.steps.find(item => item.id === focus.stepId && !item.done);
        if (step) {
          return {
            source: 'focus',
            goalId: goal.id,
            goalTitle: goal.title,
            horizon: goal.horizon,
            stepId: step.id,
            stepTitle: step.title,
            note: focus.note || '',
            label: focus.note || step.title,
          };
        }
      }
      if (focus.note) {
        const step = goal.steps.find(item => !item.done);
        return {
          source: 'focus',
          goalId: goal.id,
          goalTitle: goal.title,
          horizon: goal.horizon,
          stepId: step?.id || null,
          stepTitle: step?.title || '',
          note: step ? focus.note : '',
          label: step ? focus.note : focus.note,
        };
      }
      const step = goal.steps.find(item => !item.done);
      if (step) {
        return {
          source: 'focus',
          goalId: goal.id,
          goalTitle: goal.title,
          horizon: goal.horizon,
          stepId: step.id,
          stepTitle: step.title,
          note: '',
          label: step.title,
        };
      }
    }
  } else if (focus.note) {
    return {
      source: 'focus',
      goalId: null,
      goalTitle: '',
      horizon: null,
      stepId: null,
      stepTitle: '',
      note: '',
      label: focus.note,
    };
  }

  const ordered = [
    ...active.filter(goal => goal.horizon === 'short'),
    ...active.filter(goal => goal.horizon === 'long'),
  ];
  for (const goal of ordered) {
    const step = goal.steps.find(item => !item.done);
    if (step) {
      return {
        source: 'auto',
        goalId: goal.id,
        goalTitle: goal.title,
        horizon: goal.horizon,
        stepId: step.id,
        stepTitle: step.title,
        note: '',
        label: step.title,
      };
    }
  }
  for (const goal of ordered) {
    return {
      source: 'auto',
      goalId: goal.id,
      goalTitle: goal.title,
      horizon: goal.horizon,
      stepId: null,
      stepTitle: '',
      note: '',
      label: goal.title,
    };
  }
  return null;
}

export function statsOf(data) {
  const visible = data.goals.filter(goal => goal.status === 'active' || goal.status === 'paused');
  const steps = visible.flatMap(goal => goal.steps);
  return {
    activeGoals: visible.filter(goal => goal.status === 'active').length,
    shortGoals: data.goals.filter(goal => goal.horizon === 'short' && goal.status === 'active').length,
    longGoals: data.goals.filter(goal => goal.horizon === 'long' && goal.status === 'active').length,
    completedSteps: steps.filter(step => step.done).length,
    totalSteps: steps.length,
    completedGoals: data.goals.filter(goal => goal.status === 'done' && !goal.favorite).length,
    achievementGoals: data.goals.filter(goal => goal.status === 'done' && goal.favorite).length,
  };
}

export function publicGoal(goal) {
  return {
    id: goal.id,
    horizon: goal.horizon,
    title: goal.title,
    why: goal.why,
    targetDate: goal.targetDate,
    status: goal.status,
    favorite: goal.favorite === true,
    favoritedAt: goal.favoritedAt || null,
    completedAt: goal.completedAt || null,
    completionPromptDismissedFor: goal.completionPromptDismissedFor || '',
    version: goal.version,
    createdAt: goal.createdAt || null,
    updatedAt: goal.updatedAt || null,
    notes: (goal.notes || []).map(note => ({
      id: note.id,
      kind: note.kind,
      text: note.text,
      createdAt: note.createdAt || null,
      updatedAt: note.updatedAt || null,
    })),
    progress: progressOf(goal),
    steps: goal.steps.map(step => ({
      id: step.id,
      title: step.title,
      done: step.done,
      note: step.note,
      completedAt: step.completedAt,
    })),
  };
}

export function summarize(data, sessionId, extra = {}) {
  return {
    revision: data.revision,
    updatedAt: data.updatedAt,
    binding: data.binding,
    conversationId: sessionId,
    isPrimaryConversation: data.binding.sessionId ? data.binding.sessionId === sessionId : null,
    focus: data.focus,
    next: deriveNext(data),
    stats: statsOf(data),
    settings: data.settings,
    cleanup: data.cleanup,
    goals: data.goals.map(publicGoal),
    undoCount: data.undoStack.length,
    ...extra,
  };
}
