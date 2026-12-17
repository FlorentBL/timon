/**
 * The backend stdout parsers kept every byte of a line that never ended in a
 * newline: one runaway tool output or a binary dump grew the daemon heap
 * without bound, since `buf` was only trimmed when a '\n' arrived.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLineSplitter } from './line-splitter.js';

function collect(maxLineChars: number) {
  const lines: string[] = [];
  let overflows = 0;
  const push = createLineSplitter((l) => lines.push(l), { maxLineChars, onOverflow: () => { overflows += 1; } });
  return { push, lines, overflows: () => overflows };
}

test('splits lines across chunks, strips \\r, skips blank lines', () => {
  const c = collect(1024);
  c.push('{"a":1}\r\n{"b"');
  c.push(':2}\n\n  \n{"c":3}');
  assert.deepEqual(c.lines, ['{"a":1}', '{"b":2}']);
  c.push('\n');
  assert.deepEqual(c.lines, ['{"a":1}', '{"b":2}', '{"c":3}']);
  assert.equal(c.overflows(), 0);
});

test('a line that never ends is dropped once past the cap, not buffered forever', () => {
  const c = collect(100);
  for (let i = 0; i < 50; i++) c.push('x'.repeat(40));
  assert.equal(c.overflows(), 1, 'one overflow per runaway line, not one per chunk');
  assert.deepEqual(c.lines, []);
});

test('the stream resumes at the next newline after an overflow', () => {
  const c = collect(100);
  c.push('y'.repeat(150));
  c.push('y'.repeat(150));
  c.push('tail of the runaway\n{"ok":true}\n{"next":1}');
  assert.deepEqual(c.lines, ['{"ok":true}']);
  c.push('\n');
  assert.deepEqual(c.lines, ['{"ok":true}', '{"next":1}']);
  assert.equal(c.overflows(), 1);
});

test('a complete line longer than the cap in a single chunk is dropped too', () => {
  const c = collect(100);
  c.push(`${'z'.repeat(500)}\n{"ok":1}\n`);
  assert.deepEqual(c.lines, ['{"ok":1}']);
  assert.equal(c.overflows(), 1);
});

test('lines at exactly the cap pass', () => {
  const c = collect(100);
  c.push(`${'a'.repeat(100)}\n`);
  assert.equal(c.lines.length, 1);
  assert.equal(c.overflows(), 0);
});

test('preserves line content across fragments and a split CRLF', () => {
  const c = collect(10);
  c.push('  a');
  c.push(' b ');
  c.push('\r');
  assert.deepEqual(c.lines, []);
  c.push('\n\r');
  c.push('\n next\n');
  assert.deepEqual(c.lines, ['  a b ', ' next']);
  assert.equal(c.overflows(), 0);
});

test('a reentrant onLine drains existing input before its own input', () => {
  const lines: string[] = [];
  const push = createLineSplitter((line) => {
    lines.push(line);
    if (line === 'outer') {
      push('rtial\nnested\nnext');
      lines.push('nested call returned');
    }
  });

  push('outer\nqueued\npa');
  push(' line\n');
  assert.deepEqual(lines, ['outer', 'queued', 'partial', 'nested', 'nested call returned', 'next line']);
});

test('a throwing onLine leaves unread input queued for the next push', () => {
  const lines: string[] = [];
  const failure = new Error('onLine failed');
  const push = createLineSplitter((line) => {
    if (line === 'throw') throw failure;
    lines.push(line);
  });

  push('th');
  assert.throws(() => push('row\nqueued\npar'), (error) => error === failure);
  assert.deepEqual(lines, []);
  push('tial\nafter\n');
  assert.deepEqual(lines, ['queued', 'partial', 'after']);
});

test('a reentrant onOverflow skips an incomplete oversized line once', () => {
  const lines: string[] = [];
  let overflows = 0;
  const push = createLineSplitter((line) => lines.push(line), {
    maxLineChars: 4,
    onOverflow: () => {
      overflows += 1;
      push('discarded tail\nok\n');
    },
  });

  push('1234');
  push('5');
  push('done\n');
  assert.deepEqual(lines, ['ok', 'done']);
  assert.equal(overflows, 1);
});

test('emits an 8 MiB line exactly after receiving all of its chunks', () => {
  const c = collect(8 * 1024 * 1024);
  const chunks = Array.from({ length: 128 }, (_, i) => `${i}:`.padEnd(64 * 1024, 'x'));
  for (const chunk of chunks) c.push(chunk);
  assert.deepEqual(c.lines, []);
  c.push('\n');
  assert.equal(c.lines.length, 1);
  assert.ok(c.lines[0] === chunks.join(''), 'the emitted line matches every input chunk');
  assert.equal(c.overflows(), 0);
});
