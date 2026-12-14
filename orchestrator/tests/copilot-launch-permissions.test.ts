import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import type { ProviderPluginContext } from '../../packages/sdk/src/provider.js';
import { bindDialect, createProviderContext, spawnOptions } from '../../packages/provider-testing/src/index.js';

const { apply } = await import('../official-providers/provider-copilot/lib/index.js') as {
  apply(ctx: ProviderPluginContext): void;
};

test('only Copilot full-access launches allow all paths', async (t) => {
  const ctx = createProviderContext();
  t.after(() => ctx.cleanup());
  apply(ctx);
  const provider = bindDialect(ctx.registered.dialect('copilot'), { id: 'copilot', cmd: 'copilot' });
  const opts = spawnOptions({ cwd: tmpdir() }, 'auto', null);

  for (const [mode, allowsAllPaths] of [
    ['bypassPermissions', true],
    ['danger-full-access', true],
    ['plan', false],
    ['read-only', false],
    ['workspace-write', false],
    ['auto', false],
    ['default', false],
    ['acceptEdits', false],
    [undefined, false],
  ] as const) {
    await t.test(String(mode), async () => {
      const { args } = await provider.buildSpawn({ ...opts, cfg: { ...opts.cfg, permission_mode: mode } });
      assert.equal(args.includes('--allow-all-paths'), allowsAllPaths);
    });
  }

  await t.test('readOnlyTools overrides full access', async () => {
    const { args } = await provider.buildSpawn({
      ...opts,
      cfg: { ...opts.cfg, permission_mode: 'bypassPermissions' },
      readOnlyTools: true,
    });
    assert.ok(!args.includes('--allow-all-paths'));
  });
});
