'use strict';

/**
 * The main board must stay above other windows while it is parked above the
 * top screen edge, otherwise other windows can cover the reveal strip and the
 * user cannot bring the board back. This is temporary and does not change the
 * user's saved "always on top" preference; leaving the dock restores it.
 */
function shouldStayOnTop({ pinned = false, dockMode = 'normal', target = 'main' } = {}) {
  if (target === 'main') return Boolean(pinned) || dockMode !== 'normal';
  return Boolean(pinned);
}

module.exports = { shouldStayOnTop };
