import { strict as assert } from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

import en from '../locales/en/core.json';
import {
  ACCESS_KIND_KEYS,
  BROKER_ERROR_KEYS,
  BROKER_PRESET_HINT_KEYS,
  BROKER_PRESET_LABEL_KEYS,
  MODE_HINT_KEYS,
  MODE_LABEL_KEYS,
  RECIPIENT_LABEL_KEYS,
  RECIPIENT_NAMED_KEYS,
  RECIPIENT_THE_KEYS,
} from './secrets';

/**
 * Every key the page uses exists in English, read from the JSON: `t()`
 * returns the key itself when nobody has it. Only English is required whole;
 * another language that lacks a key reads it in English (docs/I18N.md).
 */

type Dict = Record<string, unknown>;

function has(dict: Dict, key: string): boolean {
  const found = key
    .split('.')
    .reduce<unknown>((acc, part) => (acc && typeof acc === 'object' ? (acc as Dict)[part] : undefined), dict);
  return typeof found === 'string';
}

// Every file of the page, and the model whose sentences it prints.
const DIR = new URL('../plugins-client/secrets-vault/', import.meta.url);
const SOURCES = [
  new URL('./secrets.ts', import.meta.url),
  new URL('./secrets-vault-view.ts', import.meta.url),
  ...readdirSync(DIR).filter((f) => /\.tsx?$/.test(f)).map((f) => new URL(f, DIR)),
];

test('the navigation names the secrets page', () => {
  assert.equal(has(en as Dict, 'nav.secrets'), true);
});

test('keys built by template resolve in English', () => {
  const templated = [
    ...Object.values(RECIPIENT_LABEL_KEYS),
    ...Object.values(RECIPIENT_NAMED_KEYS),
    ...Object.values(RECIPIENT_THE_KEYS),
    ...Object.values(ACCESS_KIND_KEYS),
    ...Object.values(MODE_LABEL_KEYS),
    ...Object.values(MODE_HINT_KEYS),
    ...Object.values(BROKER_PRESET_LABEL_KEYS),
    ...Object.values(BROKER_PRESET_HINT_KEYS),
    ...BROKER_ERROR_KEYS,
  ];
  for (const key of templated) {
    assert.equal(has(en as Dict, key), true, `missing in en: ${key}`);
  }
});

test('no key of the page is left without a user', () => {
  const sources = SOURCES.map((url) => readFileSync(url, 'utf8')).join('\n');
  const page = (en as Dict)['secretsPage'] as Dict;
  const keys: string[] = [];
  const walk = (node: Dict, prefix: string): void => {
    for (const [k, v] of Object.entries(node)) {
      const path = `${prefix}.${k}`;
      if (typeof v === 'string') keys.push(path);
      else walk(v as Dict, path);
    }
  };
  walk(page, 'secretsPage');
  const unused = keys.filter((key) => !sources.includes(`'${key}'`) && !sources.includes(`\`${key}\``));
  assert.deepEqual(unused, []);
});

test('every literal key used by the page exists in English', () => {
  // Any quoted key from a dictionary the page draws on, not only the ones
  // directly after `t(`: several are picked by a ternary inside the call.
  const used = new Set<string>();
  for (const url of SOURCES) {
    const source = readFileSync(url, 'utf8');
    for (const m of source.matchAll(/'((?:secretsPage|common|nav)\.[\w.]+)'/g)) {
      if (m[1]) used.add(m[1]);
    }
  }
  assert.ok(used.size > 60, 'no i18n call found — did the page move?');
  for (const key of used) {
    assert.equal(has(en as Dict, key), true, `missing in en: ${key}`);
  }
});
