import test from 'node:test';
import assert from 'node:assert/strict';

import { emptyDraft, freeId, isIncomplete, joinCommandLine, slugOf, splitCommandLine, transportOf, type McpDraft } from './mcp-draft';
import { isPlaceholder, readMcpPaste, redactPaste, restorePaste } from './mcp-paste';

function one(text: string): McpDraft {
  const found = readMcpPaste(text);
  assert.equal(found.length, 1, `one server in ${JSON.stringify(text)}`);
  return found[0]!;
}

const asked = (draft: McpDraft): string[] => draft.pairs.filter((pair) => pair.ask).map((pair) => pair.name);
const stdio = (draft: McpDraft) => {
  const transport = transportOf(draft);
  assert.equal(transport.type, 'stdio');
  return transport as Extract<typeof transport, { type: 'stdio' }>;
};
const http = (draft: McpDraft) => {
  const transport = transportOf(draft);
  assert.equal(transport.type, 'http');
  return transport as Extract<typeof transport, { type: 'http' }>;
};

test('an address is a server online, named after its host', () => {
  const draft = one('https://mcp.posthog.com/mcp');
  assert.equal(draft.type, 'http');
  assert.equal(draft.name, 'Posthog');
  assert.deepEqual(http(draft), { type: 'http', url: 'https://mcp.posthog.com/mcp', headers: {} });
  assert.equal(isIncomplete(draft), false);
});

test('a command line is a program, named after its package', () => {
  const draft = one('npx -y @modelcontextprotocol/server-filesystem ~/Documents');
  assert.equal(draft.name, 'Filesystem');
  assert.deepEqual(stdio(draft), { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '~/Documents'], env: {} });
});

test('uvx, with a leading variable and a prompt sign', () => {
  const draft = one('$ FETCH_TOKEN=<your-token> uvx mcp-server-fetch --ignore-robots-txt');
  assert.equal(draft.name, 'Fetch');
  assert.deepEqual(asked(draft), ['FETCH_TOKEN']);
  assert.equal(isIncomplete(draft), true);
  draft.pairs[0]!.value = 'abc';
  assert.deepEqual(stdio(draft).env, { FETCH_TOKEN: 'abc' });
});

test('claude mcp add with a transport and a header', () => {
  const draft = one('claude mcp add --transport http --scope user sentry https://mcp.sentry.dev/mcp --header "Authorization: Bearer YOUR_TOKEN"');
  assert.equal(draft.name, 'Sentry');
  assert.equal(draft.pairs[0]!.prefix, 'Bearer ');
  assert.deepEqual(asked(draft), ['Authorization']);
  draft.pairs[0]!.value = 'tok';
  assert.deepEqual(http(draft).headers, { Authorization: 'Bearer tok' });
  draft.pairs[0]!.value = 'bearer tok';
  assert.deepEqual(http(draft).headers, { Authorization: 'bearer tok' });
});

test('claude mcp add over continued lines, variables before the command', () => {
  const draft = one([
    'claude mcp add airtable \\',
    '  --env AIRTABLE_API_KEY=YOUR_KEY \\',
    '  -e LOG_LEVEL=info \\',
    '  -- npx -y airtable-mcp-server',
  ].join('\n'));
  assert.equal(draft.name, 'Airtable');
  assert.deepEqual(asked(draft), ['AIRTABLE_API_KEY']);
  assert.deepEqual(stdio(draft), { type: 'stdio', command: 'npx', args: ['-y', 'airtable-mcp-server'], env: { AIRTABLE_API_KEY: '', LOG_LEVEL: 'info' } });
});

test('claude mcp add with no `--`: what follows the command is its own', () => {
  const draft = one('claude mcp add --transport stdio playwright npx -y @playwright/mcp@latest --headless');
  assert.equal(draft.name, 'Playwright');
  assert.deepEqual(stdio(draft).args, ['-y', '@playwright/mcp@latest', '--headless']);
});

test('claude mcp add-json', () => {
  const draft = one(`claude mcp add-json weather '{"type":"stdio","command":"uvx","args":["weather-mcp"]}'`);
  assert.equal(draft.name, 'Weather');
  assert.deepEqual(stdio(draft).args, ['weather-mcp']);
});

test('codex mcp add, a program and an address with its bearer variable', () => {
  const program = one('codex mcp add context7 --env CONTEXT7_API_KEY=... -- npx -y @upstash/context7-mcp');
  assert.equal(program.name, 'Context7');
  assert.deepEqual(asked(program), ['CONTEXT7_API_KEY']);
  const online = one('codex mcp add figma --url https://mcp.figma.com/mcp --bearer-token-env-var FIGMA_OAUTH_TOKEN');
  assert.equal(online.type, 'http');
  assert.deepEqual(asked(online), ['Authorization']);
});

test('cmd /c npx on Windows keeps its backslashes and its wrapper', () => {
  const draft = one('cmd /c npx -y @modelcontextprotocol/server-filesystem C:\\Users\\Ana\\Desktop "C:\\Program Files\\data"');
  assert.equal(draft.name, 'Filesystem');
  assert.equal(stdio(draft).command, 'cmd');
  assert.deepEqual(stdio(draft).args.slice(-2), ['C:\\Users\\Ana\\Desktop', 'C:\\Program Files\\data']);
  const json = one('{"mcpServers":{"files":{"command":"cmd","args":["/c","npx","-y","@modelcontextprotocol/server-filesystem","C:\\\\Data"]}}}');
  assert.deepEqual(stdio(json).args.at(-1), 'C:\\Data');
});

test('docker: variables passed to the container are asked for and sealed, not left in the line', () => {
  const draft = one('docker run -i --rm -e GITHUB_PERSONAL_ACCESS_TOKEN ghcr.io/github/github-mcp-server');
  assert.equal(draft.name, 'Github');
  assert.deepEqual(asked(draft), ['GITHUB_PERSONAL_ACCESS_TOKEN']);
  const inline = one('docker run -i --rm -e API_KEY=sk-live-0123456789abcdef acme/notes-mcp:latest');
  assert.equal(inline.name, 'Notes');
  assert.deepEqual(stdio(inline).args, ['run', '-i', '--rm', '-e', 'API_KEY', 'acme/notes-mcp:latest']);
  assert.deepEqual(stdio(inline).env, { API_KEY: 'sk-live-0123456789abcdef' });
});

test('the JSON block of a documentation page, with placeholders in variables and arguments', () => {
  const draft = one(`{
    "mcpServers": {
      "github": {
        "command": "docker",
        "args": ["run", "-i", "--rm", "-e", "GITHUB_PERSONAL_ACCESS_TOKEN", "ghcr.io/github/github-mcp-server"],
        // Create one in your settings
        "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "<YOUR_TOKEN>" },
      }
    }
  }`);
  assert.equal(draft.name, 'Github');
  assert.deepEqual(asked(draft), ['GITHUB_PERSONAL_ACCESS_TOKEN']);
});

test('`servers` with `inputs`, a bare entry, a fragment without braces', () => {
  const vscode = one('{"inputs":[{"type":"promptString","id":"perplexity-key","description":"Perplexity API key","password":true}],"servers":{"perplexity":{"type":"stdio","command":"npx","args":["-y","server-perplexity-ask"],"env":{"PERPLEXITY_API_KEY":"${input:perplexity-key}"}}}}');
  assert.equal(vscode.pairs[0]!.label, 'Perplexity API key');
  const bare = one('{"url":"https://mcp.linear.app/mcp","headers":{"Authorization":"Bearer <token>"}}');
  assert.equal(bare.name, 'Linear');
  const fragment = one('"memory": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-memory"] }');
  assert.equal(fragment.name, 'Memory');
});

test('several servers in a block are all given, to choose from', () => {
  const found = readMcpPaste('{"mcpServers":{"a":{"command":"npx","args":["a-mcp"]},"b":{"url":"https://b.example.com/mcp"}}}');
  assert.deepEqual(found.map((draft) => [draft.name, draft.type]), [['A', 'stdio'], ['B', 'http']]);
  const lines = readMcpPaste('claude mcp add one -- npx one-mcp\nclaude mcp add two -- npx two-mcp');
  assert.equal(lines.length, 2);
});

test('placeholders in the address and in arguments are asked for, then filled in', () => {
  const online = one('https://mcp.example.com/<workspace>/mcp?api_key=YOUR_API_KEY');
  assert.deepEqual(online.blanks.map((blank) => [blank.label, blank.secret]), [['Workspace', false], ['API key', true]]);
  assert.equal(isIncomplete(online), true);
  online.blanks[0]!.value = 'acme';
  online.blanks[1]!.value = 'k1';
  assert.equal(http(online).url, 'https://mcp.example.com/acme/mcp?api_key=k1');

  const program = one('npx -y @modelcontextprotocol/server-filesystem /path/to/allowed/dir --api-key <key>');
  assert.equal(program.blanks.length, 2);
  assert.equal(program.blanks[0]!.path, true);
  assert.equal(program.blanks[1]!.sealed, true);
  program.blanks[0]!.value = '/srv/data';
  program.blanks[1]!.value = 'k2';
  assert.deepEqual(stdio(program).args.slice(-3), ['/srv/data', '--api-key', 'k2']);
});

test('what is not a server is not recognised', () => {
  for (const text of ['', 'Install the server first', 'rm -rf /', '{"name": "x"}', '{ not json', 'ftp://example.com']) {
    assert.deepEqual(readMcpPaste(text), [], JSON.stringify(text));
  }
  // One line understood and one not: the whole text is not.
  assert.deepEqual(readMcpPaste('npx -y a-mcp\nthen restart your editor'), []);
});

test('what counts as a value left to fill', () => {
  for (const value of ['', '<token>', 'YOUR_KEY', 'your-api-key', '...', 'sk-...', 'xxxxxxxx', '${env:KEY}', '$API_KEY', '{{token}}', 'ghp_xxxxxxxxxxxx', '***']) {
    assert.equal(isPlaceholder(value), true, value);
  }
  for (const value of ['info', 'production', 'sk-live-0123456789abcdef', 'https://api.example.com', 'yournal']) {
    assert.equal(isPlaceholder(value), value === 'yournal', value);
  }
});

test('a real key is taken out of the shown text and still read from it', () => {
  const key = 'ghp_0123456789abcdefghij';
  const raw = `claude mcp add --transport http gh https://api.githubcopilot.com/mcp --header "Authorization: Bearer ${key}"`;
  const draft = one(raw);
  assert.equal(draft.pairs[0]!.secret, true);
  assert.equal(draft.pairs[0]!.ask, true);
  const { shown, kept } = redactPaste(raw, []);
  assert.ok(!shown.includes(key));
  assert.deepEqual(kept, [key]);
  assert.equal(restorePaste(shown, kept), raw);
  // Reading again changes nothing.
  assert.deepEqual(redactPaste(shown, kept), { shown, kept });
  const two = redactPaste('{"env":{"A_TOKEN":"first-secret-value","B_TOKEN":"second-secret-value"},"command":"npx","args":["x-mcp"]}', []);
  assert.ok(!two.shown.includes('secret-value'));
  assert.deepEqual(one(restorePaste(two.shown, two.kept)).pairs.map((pair) => pair.value), ['first-secret-value', 'second-secret-value']);
});

test('a value kept by the daemon goes back as its mask', () => {
  const draft: McpDraft = { ...emptyDraft('stdio'), command: 'npx', args: ['--token', '••••'], pairs: [{ name: 'K', prefix: '', value: '', secret: true, ask: true, kept: true }], blanks: [{ token: '••••', label: 'Token', secret: true, sealed: true, value: '', kept: true }] };
  assert.equal(isIncomplete(draft), false);
  assert.deepEqual(stdio(draft), { type: 'stdio', command: 'npx', args: ['--token', '***'], env: { K: '***' } });
});

test('a command line survives one field, both ways', () => {
  const parts = ['npx', '-y', 'C:\\Program Files\\x', 'a "quoted" word', '', "it's"];
  assert.deepEqual(splitCommandLine(joinCommandLine(parts)), parts);
});

test('the identifier comes from the name and takes no server’s place', () => {
  assert.equal(slugOf('Météo locale!'), 'meteo-locale'); // french-ok: accents are what the identifier must drop
  assert.equal(freeId('PostHog', new Set()), 'posthog');
  assert.equal(freeId('PostHog', new Set(['posthog', 'posthog-2'])), 'posthog-3');
  assert.equal(freeId('***', new Set()), 'server');
});
