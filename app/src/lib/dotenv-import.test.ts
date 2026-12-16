import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { importable, parseDotenv } from './dotenv-import';

test('a .env reads like the daemon reads secrets.env: comments, export, quotes, a # kept in a value', () => {
  const raw = [
    '﻿# local settings',
    '',
    'export GITHUB_TOKEN=ghp_sample',
    'OPENAI_API_KEY="sk sample"',
    "SLACK_WEBHOOK='https://hooks.example/a#b'",
    'PASSWORD=abc#def',
    'not a pair',
  ].join('\r\n');
  assert.deepEqual(parseDotenv(raw), [
    { name: 'GITHUB_TOKEN', value: 'ghp_sample', line: 3, problem: null },
    { name: 'OPENAI_API_KEY', value: 'sk sample', line: 4, problem: null },
    { name: 'SLACK_WEBHOOK', value: 'https://hooks.example/a#b', line: 5, problem: null },
    { name: 'PASSWORD', value: 'abc#def', line: 6, problem: null },
  ]);
});

test('what cannot come in is reported with its reason, never dropped silently', () => {
  const entries = parseDotenv('api_key=x\nEMPTY=\nGITHUB_TOKEN=y\nDUP=1\nDUP=2', new Set(['GITHUB_TOKEN']));
  assert.deepEqual(
    entries.map((e) => [e.name, e.problem]),
    [['api_key', 'name'], ['EMPTY', 'empty'], ['GITHUB_TOKEN', 'exists'], ['DUP', 'repeated'], ['DUP', null]],
  );
  assert.deepEqual(importable(entries).map((e) => [e.name, e.value]), [['DUP', '2']]);
});
