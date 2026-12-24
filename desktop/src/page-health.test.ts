import assert from 'node:assert/strict';
import test from 'node:test';
import { pageHealth, type PageHealthDialog } from './page-health.js';
import type { ShellTranslator } from './shell-i18n.js';

const t: ShellTranslator = Object.assign(
  (key: string, vars?: Record<string, unknown>): string => `${key}${vars ? ` ${JSON.stringify(vars)}` : ''}`,
  { tag: 'en', dir: 'ltr' as const },
);

function harness(options: { ignoring?: () => boolean; answer?: number } = {}) {
  const boxes: PageHealthDialog[] = [];
  const settle: Array<(response: number) => void> = [];
  const lines: string[] = [];
  let reloads = 0;
  const health = pageHealth({
    t: () => t, title: 'Timon', log: (line) => lines.push(line), reload: () => { reloads += 1; },
    ignoring: options.ignoring ?? (() => false), hangDelayMs: 20,
    ask: (box) => new Promise((resolve, reject) => {
      boxes.push(box);
      settle.push((response) => resolve({ response }));
      box.signal.addEventListener('abort', () => reject(new Error('aborted')));
    }),
  });
  return { health, boxes, settle, lines, reloads: () => reloads };
}
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('a page that stays frozen is offered a reload, after a delay and not at once', async () => {
  const { health, boxes, settle, reloads } = harness();
  health.unresponsive();
  assert.equal(boxes.length, 0);
  await later(50);
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0]!.type, 'warning');
  assert.deepEqual(boxes[0]!.buttons, ['pageHealth.reload', 'pageHealth.wait']);
  assert.equal(boxes[0]!.defaultId, 1, 'Enter keeps waiting');
  settle[0]!(0);
  await later(0);
  assert.equal(reloads(), 1);
});

test('keeping on waiting reloads nothing', async () => {
  const { health, boxes, settle, reloads } = harness();
  health.unresponsive();
  await later(50);
  settle[0]!(1);
  await later(0);
  assert.equal(boxes.length, 1);
  assert.equal(reloads(), 0);
});

test('a page that answers again in time shows no box, and one already shown is dismissed', async () => {
  const quick = harness();
  quick.health.unresponsive();
  quick.health.responsive();
  await later(50);
  assert.equal(quick.boxes.length, 0);

  const slow = harness();
  slow.health.unresponsive();
  await later(50);
  slow.health.responsive();
  assert.equal(slow.boxes[0]!.signal.aborted, true);
  await later(0);
  assert.equal(slow.reloads(), 0);
});

test('a second unresponsive event does not stack a second box', async () => {
  const { health, boxes } = harness();
  health.unresponsive();
  health.unresponsive();
  await later(50);
  health.unresponsive();
  assert.equal(boxes.length, 1);
});

test('a dead renderer shows an error with the reason and offers a reload', async () => {
  const { health, boxes, settle, reloads, lines } = harness();
  health.renderProcessGone({ reason: 'crashed', exitCode: 3 });
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0]!.type, 'error');
  assert.match(boxes[0]!.detail, /"reason":"crashed"/);
  assert.match(lines.join('\n'), /crashed, exit code 3/);
  settle[0]!(0);
  await later(0);
  assert.equal(reloads(), 1);
});

test('a clean exit, or a page the shell is closing, is not an error', () => {
  const { health, boxes } = harness();
  health.renderProcessGone({ reason: 'clean-exit', exitCode: 0 });
  assert.equal(boxes.length, 0);
  const closing = harness({ ignoring: () => true });
  closing.health.renderProcessGone({ reason: 'killed' });
  closing.health.unresponsive();
  assert.equal(closing.boxes.length, 0);
});

test('a dead renderer replaces the hang box, and a later answer does not dismiss it', async () => {
  const { health, boxes } = harness();
  health.unresponsive();
  await later(50);
  health.renderProcessGone({ reason: 'oom' });
  assert.equal(boxes.length, 2);
  assert.equal(boxes[0]!.signal.aborted, true);
  health.responsive();
  assert.equal(boxes[1]!.signal.aborted, false);
});

test('disposing drops the pending timer and the box', async () => {
  const pending = harness();
  pending.health.unresponsive();
  pending.health.dispose();
  await later(50);
  assert.equal(pending.boxes.length, 0);
  const shown = harness();
  shown.health.renderProcessGone({ reason: 'crashed' });
  shown.health.dispose();
  assert.equal(shown.boxes[0]!.signal.aborted, true);
});
