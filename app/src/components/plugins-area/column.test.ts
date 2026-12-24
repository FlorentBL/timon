/** No screen of the Plugins area sets a width of its own: `column.ts` says them. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOG_COLUMN, READING_COLUMN } from './column';

const COMPONENTS = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOTS = ['plugins-area', 'marketplace', 'plugin-page'];

/** A centred column, its side margin, or a width only a column has (600 px and more). */
const OWN_WIDTH = /(?<![\w-])(?:mx-auto|px-8)(?![\w-])|max-w-\[(?:[6-9]\d\d|\d{4,})px\]|max-w-(?:screen-\w+|[4-7]xl)/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith('.tsx') ? [path] : [];
  });
}

/** A dialog floats over the area: its width is not a column's. */
const offenders = (source: string): string[] => source
  .replace(/<DialogContent\b[^>]*>/g, '')
  .split('\n')
  .filter((line) => OWN_WIDTH.test(line));

test('the screens of the area set no width of their own', () => {
  const found = ROOTS.flatMap((root) => sources(join(COMPONENTS, root))).flatMap((path) =>
    offenders(readFileSync(path, 'utf8')).map((line) => `${relative(COMPONENTS, path)}: ${line.trim()}`));
  assert.deepEqual(found, []);
});

test('the guard sees a width of its own', () => {
  for (const line of ['<div className="mx-auto w-full">', 'className="max-w-[1240px]"', '<Screen className="px-8">', 'max-w-5xl']) {
    assert.equal(offenders(line).length, 1, line);
  }
  assert.deepEqual(offenders('<p className="max-w-[62ch] px-4">\n<DialogContent className="max-w-[760px]">'), []);
});

test('both columns share their margin, and the scroll keeps the scrollbar its room', () => {
  const margin = (column: string): string => column.split(' ').filter((name) => !name.startsWith('max-w-')).join(' ');
  assert.equal(margin(CATALOG_COLUMN), margin(READING_COLUMN));
  const shell = readFileSync(join(COMPONENTS, 'plugins-area', 'shell.tsx'), 'utf8');
  assert.match(shell, /AREA_SCROLL/);
});
