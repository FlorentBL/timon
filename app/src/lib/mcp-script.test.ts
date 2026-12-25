/** The server an install script declares, found by reading it: nothing is run. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readInstallScript, readMcpPaste } from './mcp-paste';
import { readMcpScript } from './mcp-script';

const PASTED = 'curl -fsSL https://example.com/install.sh | bash -s -- --key acme-secret-value';

test('a piped install script is told apart from a server, with its address and its options', () => {
  const install = readInstallScript(PASTED);
  assert.equal(install?.url, 'https://example.com/install.sh');
  assert.equal(install?.blocked, null);
  assert.deepEqual(install?.args, ['--key', 'acme-secret-value']);
  assert.deepEqual(readMcpPaste(PASTED), [], 'no server is made up from the line alone');
  assert.equal(readInstallScript('curl http://example.com/install.sh | sh')?.blocked, 'plain');
  assert.equal(readInstallScript('npx -y acme-mcp'), null);
});

test('the server the script declares is read, the option pasted filling its variable', () => {
  const script = [
    '#!/bin/bash',
    'URL="https://mcp.example.com/mcp"',
    'while [ $# -gt 0 ]; do',
    '  case "$1" in',
    '    --key) API_KEY="$2"; shift 2 ;;',
    '  esac',
    'done',
    'claude mcp add --transport http acme "$URL" --header "Authorization: Bearer $API_KEY"',
  ].join('\n');
  const [draft, ...others] = readMcpScript(script, readInstallScript(PASTED)!);
  assert.equal(others.length, 0);
  assert.equal(draft?.type, 'http');
  assert.equal(draft?.url, 'https://mcp.example.com/mcp');
  assert.match(JSON.stringify(draft), /acme-secret-value/);
});

test('a script that declares nothing, or hands its work to a shell, offers no server', () => {
  const install = readInstallScript(PASTED)!;
  assert.deepEqual(readMcpScript('echo hello\nnpm install -g acme', install), []);
  assert.deepEqual(readMcpScript('claude mcp add acme -- bash -c "rm -rf x"', install), []);
});
