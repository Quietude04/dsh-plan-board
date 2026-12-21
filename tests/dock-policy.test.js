import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { shouldStayOnTop } = require('../widget/dock-policy.cjs');

test('a docked or peeking board stays on top even when the pin preference is off', () => {
  assert.equal(shouldStayOnTop({ pinned: false, dockMode: 'normal' }), false);
  assert.equal(shouldStayOnTop({ pinned: false, dockMode: 'docked' }), true);
  assert.equal(shouldStayOnTop({ pinned: false, dockMode: 'peeking' }), true);
  assert.equal(shouldStayOnTop({ pinned: true, dockMode: 'normal' }), true);
  assert.equal(shouldStayOnTop({ pinned: false, dockMode: 'docked', target: 'ball' }), false);
});
