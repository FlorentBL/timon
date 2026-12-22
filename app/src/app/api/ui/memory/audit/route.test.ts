/**
 * The curation journal's proxy: it passes the pass id and the line count,
 * and asks the daemon for the pass summaries only when the page wants them.
 */
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

(globalThis as unknown as { AsyncLocalStorage: unknown }).AsyncLocalStorage = AsyncLocalStorage;

const asked: string[] = [];
const server = createServer((req, res) => {
  asked.push(req.url ?? '');
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ audit: [] }));
});

let GET!: (req: Request) => Promise<Response>;

test.before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  process.env.ORCHESTRATOR_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  ({ GET } = await import('./route'));
});

test.after(() => {
  server.closeAllConnections();
  server.close();
});

async function daemonPathFor(query: string): Promise<string> {
  asked.length = 0;
  const res = await GET(new Request(`http://localhost/api/ui/memory/audit${query}`));
  assert.equal(res.status, 200);
  assert.equal(asked.length, 1);
  return asked[0]!;
}

test('the journal keeps its default of 200 lines and its pass filter, as before', async () => {
  assert.equal(await daemonPathFor(''), '/api/memory/audit?limit=200');
  assert.equal(await daemonPathFor('?run=night-1'), '/api/memory/audit?run=night-1&limit=200');
  assert.equal(await daemonPathFor('?limit=400'), '/api/memory/audit?limit=400');
});

test('the latest passes are asked for as summaries, and nothing else passes through', async () => {
  assert.equal(await daemonPathFor('?limit=400&view=runs'), '/api/memory/audit?limit=400&view=runs');
  assert.equal(await daemonPathFor('?limit=400&view=other&agent=sable'), '/api/memory/audit?limit=400');
});
