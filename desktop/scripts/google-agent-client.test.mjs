import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GOOGLE_AGENT_CLIENT_ENV, GOOGLE_AGENT_CLIENT_STAGED, googleAgentClientFromEnv, googleAgentClientSource,
  stageGoogleAgentClient, syncGoogleAgentClient,
} from './google-agent-client.mjs';

// Shapes only: not a client Google knows.
const PAIR = { clientId: '123456789012-abcdefghijklmnop.apps.googleusercontent.com', clientSecret: 'test-only-secret-0123456789' };
const scratch = () => mkdtempSync(join(tmpdir(), 'google-agent-client-'));

test('the build variables give a pair, nothing, or a refusal that quotes no value', () => {
  assert.equal(googleAgentClientFromEnv({}), null);
  // A workflow passes an empty string for a secret its environment lacks.
  assert.equal(googleAgentClientFromEnv({ [GOOGLE_AGENT_CLIENT_ENV.clientId]: '', [GOOGLE_AGENT_CLIENT_ENV.clientSecret]: '  ' }), null);
  assert.deepEqual(googleAgentClientFromEnv({
    [GOOGLE_AGENT_CLIENT_ENV.clientId]: ` ${PAIR.clientId}\n`,
    [GOOGLE_AGENT_CLIENT_ENV.clientSecret]: PAIR.clientSecret,
  }), PAIR);
  assert.throws(() => googleAgentClientFromEnv({ [GOOGLE_AGENT_CLIENT_ENV.clientId]: PAIR.clientId }), /go together/);
  for (const [clientId, clientSecret, why] of [
    [PAIR.clientSecret, PAIR.clientSecret, /client id/],
    [PAIR.clientId, 'short', /client secret/],
    [PAIR.clientId, `"${PAIR.clientSecret}"`, /client secret/],
  ]) {
    assert.throws(() => googleAgentClientFromEnv({ [GOOGLE_AGENT_CLIENT_ENV.clientId]: clientId, [GOOGLE_AGENT_CLIENT_ENV.clientSecret]: clientSecret }), (error) => {
      assert.match(error.message, why);
      assert.ok(!error.message.includes(clientId) && !error.message.includes(clientSecret), error.message);
      return true;
    });
  }
});

test('the generated file follows the build: written owner-only, removed without a pair', () => {
  const orchestrator = scratch();
  const file = googleAgentClientSource(orchestrator);
  assert.equal(syncGoogleAgentClient(orchestrator, null), 'none');
  assert.equal(syncGoogleAgentClient(orchestrator, PAIR), 'written');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), PAIR);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(syncGoogleAgentClient(orchestrator, null), 'removed');
  assert.equal(existsSync(file), false);
  assert.throws(() => syncGoogleAgentClient(orchestrator, { clientId: 'x', clientSecret: PAIR.clientSecret }), /client id/);
});

test('the daemon release stages the file beside the compiled connector, checked first', () => {
  const orchestrator = scratch();
  const stage = scratch();
  const staged = join(stage, ...GOOGLE_AGENT_CLIENT_STAGED);
  assert.equal(stageGoogleAgentClient(stage, orchestrator), false);
  assert.equal(existsSync(staged), false);

  syncGoogleAgentClient(orchestrator, PAIR);
  assert.equal(stageGoogleAgentClient(stage, orchestrator), true);
  assert.deepEqual(JSON.parse(readFileSync(staged, 'utf8')), PAIR);
  assert.match(staged, /dist[\\/]plugins-bundled[\\/]google-connector[\\/]agent-client\.generated\.json$/);

  // A malformed file stops the release, and the parser's message (which may
  // quote the secret) is not passed on.
  const broken = scratch();
  mkdirSync(join(googleAgentClientSource(broken), '..'), { recursive: true });
  writeFileSync(googleAgentClientSource(broken), `{"clientSecret": "${PAIR.clientSecret}"`);
  assert.throws(() => stageGoogleAgentClient(scratch(), broken), (error) => /not valid JSON/.test(error.message) && !error.message.includes(PAIR.clientSecret));
  writeFileSync(googleAgentClientSource(broken), JSON.stringify({ clientId: PAIR.clientId }));
  assert.throws(() => stageGoogleAgentClient(scratch(), broken), /client secret/);
});

test('the staged path is the one the connector reads beside its compiled module', () => {
  const client = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'orchestrator', 'src', 'plugins-bundled', 'google-connector', 'client.ts'), 'utf8');
  assert.match(client, new RegExp(`new URL\\('\\./${GOOGLE_AGENT_CLIENT_STAGED.at(-1).replace(/\./g, '\\.')}', import\\.meta\\.url\\)`));
  assert.deepEqual(GOOGLE_AGENT_CLIENT_STAGED.slice(0, -1), ['dist', 'plugins-bundled', 'google-connector']);
});
