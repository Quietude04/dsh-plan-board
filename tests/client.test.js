import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const clientPath = fileURLToPath(new URL('../client.js', import.meta.url));

test('browser bundle registers the page and sidebar entry', () => {
  let loaded;
  const sandbox = { window: { __ModuleLoader__: { load(definition) { loaded = definition; } } } };
  vm.runInNewContext(readFileSync(clientPath, 'utf8'), sandbox, { filename: clientPath });

  assert.equal(loaded.id, 'dsh-plan-board');
  const fakeReact = { createElement: () => null };
  const plugin = loaded.factory(() => fakeReact);
  assert.deepEqual([...plugin.inject], ['slots']);

  const registered = [];
  const ctx = {
    slots: {
      inject: (_name, callback) => callback(),
      register: (config, component) => { registered.push({ config, component }); return () => {}; },
    },
  };
  plugin.apply(ctx);

  assert.equal(registered.length, 2);
  assert.equal(registered[0].config.name, 'main');
  assert.equal(registered[0].config.key, 'dsh-plan-board');
  assert.equal(typeof registered[0].component, 'function');
  assert.equal(registered[1].config.name, 'sidebar.panellist');
  assert.equal(registered[1].config.id, 'dsh-plan-board');
  assert.equal(registered[1].config.label, '规划台');
  assert.equal(typeof registered[1].component, 'function');
});
