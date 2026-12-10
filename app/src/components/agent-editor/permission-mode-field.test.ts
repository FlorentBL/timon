/**
 * TIM-0126 — a backend that arbitrates its own tool uses never reads the
 * agent's permission mode: the choice is frozen and says so, instead of
 * letting a user pick `plan` and believe the agent is read-only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

test('the mode is frozen with a warning only when the backend ignores it', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'MouseEvent']) {
    install(key, key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('self', dom.window);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.getElementById('root')!);
  try {
    const { agentPermissionMode, PermissionModeField } = await import('./permission-mode-field');
    const picked: string[] = [];
    const render = (ignored: boolean) => React.act(async () => {
      root.render(React.createElement(PermissionModeField, { value: 'auto', onChange: (m: string) => picked.push(m), ignored }));
    });
    const plan = () => document.querySelector<HTMLButtonElement>('button[data-mode="plan"]')!;
    const checkedMode = () => document.querySelector('[aria-checked="true"]')?.getAttribute('data-mode') ?? null;

    await render(false);
    assert.ok(!document.querySelector('[data-permission-mode-ignored]'));
    await React.act(async () => { plan().click(); });
    assert.deepEqual(picked, ['plan']);

    await render(true);
    const note = document.querySelector('[data-permission-mode-ignored]');
    assert.ok(note, 'the warning is shown');
    assert.match(note.textContent ?? '', /opencode\.json/);
    assert.match(note.textContent ?? '', /ignored/);
    assert.ok(Array.from(document.querySelectorAll('button')).every((b) => b.disabled), 'every mode is disabled');
    await React.act(async () => { plan().click(); });
    assert.deepEqual(picked, ['plan'], 'a disabled mode cannot be picked');
    // The saved choice stays visible, so switching backend restores it.
    assert.equal(checkedMode(), 'auto');

    // A backend that honours only some modes offers only those…
    const show = (value: string, supported: readonly string[] | null) => React.act(async () => {
      root.render(React.createElement(PermissionModeField, { value, onChange: (m: string) => picked.push(m), ignored: false, supported }));
    });
    const offered = () => Array.from(document.querySelectorAll('button')).map((b) => b.getAttribute('data-mode'));
    await show('auto', ['plan', 'bypassPermissions']);
    assert.deepEqual(offered(), ['plan', 'bypassPermissions']);
    // …and a stored mode outside them checks the one it runs as, and says so.
    const runsAs = document.querySelector('[data-permission-mode-runs-as="plan"]');
    assert.ok(runsAs, 'the runs-as note is shown');
    assert.match(runsAs.textContent ?? '', /cannot run auto/);
    assert.match(runsAs.textContent ?? '', /read-only/);
    assert.equal(checkedMode(), 'plan', 'the mode it runs in is checked, not an empty field');
    await React.act(async () => { document.querySelector<HTMLButtonElement>('button[data-mode="bypassPermissions"]')!.click(); });
    assert.equal(picked.at(-1), 'bypassPermissions');
    await show('bypassPermissions', ['plan', 'bypassPermissions']);
    assert.ok(!document.querySelector('[data-permission-mode-runs-as]'), 'a supported mode needs no note');
    // A backend with no judge of its own: no Auto, and an agent stored in auto shows Accept edits.
    await show('auto', ['default', 'acceptEdits', 'plan', 'bypassPermissions']);
    assert.deepEqual(offered(), ['default', 'acceptEdits', 'plan', 'bypassPermissions']);
    assert.equal(checkedMode(), 'acceptEdits');
    assert.match(document.querySelector('[data-permission-mode-runs-as="acceptEdits"]')?.textContent ?? '', /no judge/);
    assert.ok(!document.querySelector('[data-permission-mode-unavailable]'));
    // Codex under Timon's isolation: Auto is taken away by this machine, and the note says so.
    await React.act(async () => {
      root.render(React.createElement(PermissionModeField, {
        value: 'auto', onChange: (m: string) => picked.push(m), ignored: false,
        supported: ['plan', 'default', 'acceptEdits', 'dontAsk', 'bypassPermissions'],
        unavailable: { auto: 'fenced' }, backendLabel: 'Codex',
      }));
    });
    assert.equal(offered().includes('auto'), false);
    assert.equal(checkedMode(), 'acceptEdits');
    const fenced = document.querySelector('[data-permission-mode-unavailable="fenced"]');
    assert.ok(fenced, 'the isolation note is shown');
    assert.match(fenced.textContent ?? '', /Auto runs as Accept edits: under Timon's isolation, Codex's reviewer is never consulted/);
    // A mode the agent picked itself needs no note.
    await React.act(async () => {
      root.render(React.createElement(PermissionModeField, {
        value: 'acceptEdits', onChange: (m: string) => picked.push(m), ignored: false,
        supported: ['plan', 'default', 'acceptEdits', 'dontAsk', 'bypassPermissions'],
        unavailable: { auto: 'fenced' }, backendLabel: 'Codex',
      }));
    });
    assert.ok(!document.querySelector('[data-permission-mode-runs-as]'));
    // No list (claude): every mode, no note, named for a person; Auto's hint names the LLM's judge.
    await show('auto', null);
    assert.deepEqual(offered(), ['default', 'auto', 'acceptEdits', 'plan', 'bypassPermissions']);
    assert.ok(!document.querySelector('[data-permission-mode-runs-as]'));
    const auto = document.querySelector<HTMLButtonElement>('button[data-mode="auto"]')!;
    assert.match(auto.textContent ?? '', /^Auto$/);
    assert.match(auto.title, /judge decides/);
    // An agent with no stored mode runs in claude's `default`: that is what is checked.
    await show(agentPermissionMode(undefined), null);
    assert.equal(checkedMode(), 'default');
  } finally {
    await React.act(async () => { root.unmount(); });
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  }
});

test('an empty stored mode reads as default, a stored one as itself', async () => {
  const { agentPermissionMode } = await import('./permission-mode-field');
  assert.equal(agentPermissionMode(undefined), 'default');
  assert.equal(agentPermissionMode(null), 'default');
  assert.equal(agentPermissionMode(''), 'default');
  assert.equal(agentPermissionMode('auto'), 'auto');
  assert.equal(agentPermissionMode('plan'), 'plan');
});
