import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FRAME_DELAY_MS, StartupFrame } from './startup-frame.js';
import type { PageStep } from './waiting-page.js';

type Timer = { fn: () => void; ms: number; cleared: boolean };
function harness(input: { verifying: boolean; refuse?: boolean }) {
  const timers: Timer[] = [];
  const events: string[] = [];
  const frame = new StartupFrame({
    verifying: input.verifying,
    open: (step: PageStep) => {
      if (input.refuse) return null;
      events.push(`open ${step}`);
      return { paint: (next) => events.push(`paint ${next}`), close: () => events.push('close') };
    },
    setTimer: (fn, ms) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer; },
    clearTimer: (handle) => { (handle as Timer).cleared = true; },
  });
  const fire = () => { for (const timer of timers) if (!timer.cleared) timer.fn(); };
  return { frame, timers, events, fire };
}

test('the frame appears after its short delay, at the release check, even when the check is already over', () => {
  const { frame, timers, events, fire } = harness({ verifying: true });
  assert.equal(timers.length, 1);
  assert.equal(timers[0]!.ms, FRAME_DELAY_MS);
  assert.ok(FRAME_DELAY_MS >= 150 && FRAME_DELAY_MS <= 250);
  // A check of 170 ms ends before the frame: it opens on the next step, not never.
  frame.verified();
  fire();
  assert.deepEqual(events, ['open service']);
  assert.equal(frame.shown, true);
});

test('a slow check shows the check step, then the service once it passes', () => {
  const { frame, events, fire } = harness({ verifying: true });
  fire();
  frame.verified();
  frame.verified();
  assert.deepEqual(events, ['open verifying', 'paint service']);
});

test('without a release to check (sources), the frame starts on the service', () => {
  const { events, fire } = harness({ verifying: false });
  fire();
  assert.deepEqual(events, ['open service']);
});

test('retired before its delay, the frame never opens; retired after, it closes once and never comes back', () => {
  const early = harness({ verifying: true });
  early.frame.retire();
  assert.equal(early.timers[0]!.cleared, true);
  early.fire();
  early.frame.show();
  assert.deepEqual(early.events, []);

  const late = harness({ verifying: true });
  late.fire();
  late.frame.retire();
  late.frame.retire();
  late.frame.show();
  late.frame.verified();
  assert.deepEqual(late.events, ['open verifying', 'close']);
  assert.equal(late.frame.shown, false);
});

test('a click on the Dock or the tray during the check opens it at once, once', () => {
  const { frame, timers, events } = harness({ verifying: true });
  frame.show();
  frame.show();
  assert.equal(timers[0]!.cleared, true);
  assert.deepEqual(events, ['open verifying']);
});

test('a launch that must not show Timon (an app window only) gets no frame', () => {
  const { frame, events, fire } = harness({ verifying: true, refuse: true });
  fire();
  assert.equal(frame.shown, false);
  frame.retire();
  assert.deepEqual(events, []);
});
