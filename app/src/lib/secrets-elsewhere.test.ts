import { strict as assert } from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { elsewhereTotal, ownerRows, type Holder } from './secrets-elsewhere';

const h = (id: string, owner: string, count: number | null, extra: Partial<Holder> = {}): Holder =>
  ({ id, owner, rotates: true, manage: null, count, ...extra });

test('one row per owner, the vault itself left out, empty owners dropped', () => {
  const rows = ownerRows([
    h('vault', 'vault', 4, { manage: '/secrets' }),
    h('plugin-settings', 'plugin', 2, { manage: '/plugins' }),
    h('plugin-own', 'plugin', 1, { manage: '/plugins' }),
    h('machines', 'machine', 0, { manage: '/machines' }),
    h('browser-native', 'browser', null, { rotates: false }),
  ]);
  assert.deepEqual(rows.map((r) => [r.owner, r.count, r.manage, r.outsideRotation]), [
    ['plugin', 3, '/plugins', false],
    ['browser', 0, null, true],
  ]);
  assert.equal(elsewhereTotal(rows), 3);
});

test('every language carries the same secretsElsewhere keys', () => {
  const keys = (obj: unknown, prefix = ''): string[] =>
    Object.entries(obj as Record<string, unknown>).flatMap(([k, v]) =>
      typeof v === 'object' && v !== null ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`]);
  const dir = new URL('../locales/', import.meta.url);
  const read = (lang: string) => keys(JSON.parse(readFileSync(new URL(`${lang}/secretsElsewhere.json`, dir), 'utf8'))).sort();
  const en = read('en');
  for (const lang of readdirSync(dir).filter((name) => !name.startsWith(".") && name !== "en")) assert.deepEqual(read(lang), en, lang);
});
