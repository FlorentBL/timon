/**
 * `GET /api/projects/:slug/roles` says who would run each kind of task. A doc
 * task goes to the librarian the doc-task creator picks, not to a convention
 * role: the preview must name that same agent, or a screen showing the
 * project's chain leaves the Doc step without its runner.
 */
import '../../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import { Context } from '@deepseek-ai/cordis';

const { createHttpPlugin } = await import('../../kernel/http-service.js');
const { apply } = await import('./index.js');
const { agentDir } = await import('../../paths.js');

function seedAgent(name: string, config: Record<string, unknown>): void {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(join(agentDir(name), 'config.json'), JSON.stringify(config));
  writeFileSync(join(agentDir(name), 'system-prompt.md'), name);
}

async function readResolved(slug: string): Promise<Record<string, { agent: string; source: string } | undefined>> {
  const app = express();
  app.use(express.json());
  const ctx = new Context();
  await ctx.plugin(createHttpPlugin(app));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as { port: number }).port;
  try {
    apply(ctx);
    const res = await fetch(`http://127.0.0.1:${port}/api/projects/${slug}/roles`);
    assert.equal(res.status, 200);
    return ((await res.json()) as { resolved: Record<string, { agent: string; source: string } | undefined> }).resolved;
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    await ctx.fiber.dispose();
  }
}

test('no librarian anywhere: the doc role resolves to nobody', async () => {
  const resolved = await readResolved('lonely');
  assert.equal(resolved.doc, undefined);
  assert.equal(resolved.code?.agent, 'lonely.coder', 'the convention roles are unchanged');
});

test('the doc role names the librarian the doc-task creator picks', async () => {
  seedAgent('Archivist', { role: 'librarian' });
  seedAgent('acme.books', { role: 'librarian', project: 'acme' });
  // The project's own librarian wins over the cross-project one, as for a doc task.
  assert.deepEqual((await readResolved('acme')).doc, { agent: 'acme.books', source: 'role', exists: true });
  // A project without one falls back on the single cross-project librarian.
  assert.deepEqual((await readResolved('other')).doc, { agent: 'Archivist', source: 'role', exists: true });
});
