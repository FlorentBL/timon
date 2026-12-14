/**
 * The wording of the trigger editor for a plugin event: its data is
 * `{ event, id, payload }`, so paths and placeholders read `payload.<field>`,
 * and a plugin that lists no fields says so. Built-in events and webhooks keep
 * their own examples.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

test('the trigger editor words a plugin event with payload paths, with and without listed fields', async (suite) => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/triggers?tab=events', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'FocusEvent', 'MouseEvent', 'PointerEvent', 'CustomEvent', 'DocumentFragment', 'NodeFilter', 'HTMLInputElement', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    const value = (dom.window as unknown as Record<string, unknown>)[key];
    install(key, key === 'window' ? dom.window : typeof value === 'function' && /^[a-z]/.test(key) ? value.bind(dom.window) : value);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { TriggerEditor } = await import('../plugins-client/triggers/trigger-editor');
  const { TriggerList } = await import('../plugins-client/triggers/trigger-list');
  const { TestDialog } = await import('../plugins-client/triggers/test-and-journal');

  const originalFetch = globalThis.fetch;
  let fields: string[] | null = null;
  const base = {
    slug: null, source: 'event', filter: null, actions: [{ type: 'notify', title: 'x' }], created_by: 'user', creator_agent: null,
    has_secret: false, url: null, last_run_at: null, next_run_at: null, created_at: 1, updated_at: 1,
  };
  const pluginConfig = { event: 'webhook-bridge:message.received@1' };
  const listed: Record<string, unknown>[] = [
    { ...base, id: 'a', name: 'Firing', enabled: true, config: { event: 'task_done' } },
    { ...base, id: 'b', name: 'Blocked', enabled: true, config: pluginConfig, unavailable: 'event_not_registered' },
    { ...base, id: 'c', name: 'Off and blocked', enabled: false, config: pluginConfig, unavailable: 'event_not_registered' },
  ];
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url === '/api/ui/triggers/business-events') {
      return Response.json({ events: [{ event: 'webhook-bridge:message.received@1', plugin: 'webhook-bridge', name: 'message.received', version: 1, fields }] });
    }
    if (url === '/api/ui/agents') return Response.json({ agents: [] });
    if (url === '/api/ui/triggers?source=event') return Response.json({ triggers: listed });
    if (url === '/api/ui/plugins') return Response.json({ plugins: [{ id: 'webhook-bridge', label: 'Signed webhook bridge' }] });
    throw new Error(`unexpected fetch ${url}`);
  };

  const root = createRoot(document.getElementById('root')!);
  const settle = async () => { await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
  const button = (label: RegExp) => Array.from(document.querySelectorAll('button')).find((b) => label.test(b.textContent ?? ''));
  const click = async (el: Element | undefined | null) => {
    assert.ok(el, 'element to click');
    await React.act(async () => { (el as HTMLElement).click(); });
    await settle();
  };
  const fill = async (selector: string, value: string) => {
    const el = document.querySelector<HTMLSelectElement>(selector);
    assert.ok(el, selector);
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value')!.set!.call(el, value);
      el.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    });
    await settle();
  };
  const placeholder = (selector: string) => document.querySelector<HTMLInputElement>(selector)?.placeholder;
  const dialogText = () => document.querySelector('[role="dialog"]')?.textContent ?? '';
  const walk = async (event: string) => {
    await React.act(async () => root.render(React.createElement('div')));
    await React.act(async () => root.render(React.createElement(TriggerEditor, {
      source: 'event', trigger: null, agents: [], onClose: () => {}, onSaved: () => {},
    })));
    await settle();
    if (event) await fill('#trigger-event', event);
  };
  const toFilter = async () => {
    // The name is required to leave the first step; conditions mode shows the path rows.
    const name = document.querySelector<HTMLInputElement>('#trigger-name')!;
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(name, 'Sample');
      name.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await click(button(/^Next$/));
    await click(Array.from(document.querySelectorAll('label')).find((l) => /^Conditions/.test(l.textContent ?? ''))?.querySelector('input'));
  };
  // The empty condition row would refuse the step: go back to "every call".
  const toAction = async () => {
    await click(Array.from(document.querySelectorAll('label')).find((l) => /^Every call/.test(l.textContent ?? ''))?.querySelector('input'));
    await click(button(/^Next$/));
  };
  const plugin = 'webhook-bridge:message.received@1';

  try {
    await suite.test('a plugin event names its plugin once selected, and keeps the list grouped', async () => {
      await walk(plugin);
      const select = document.querySelector<HTMLSelectElement>('#trigger-event')!;
      assert.equal(select.selectedOptions[0]?.textContent, 'Signed webhook bridge · message.received@1');
      assert.equal(select.querySelector('optgroup')?.label, 'Signed webhook bridge');
    });

    await suite.test('without listed fields: payload.id examples and one sentence about payload', async () => {
      fields = null;
      await walk(plugin);
      assert.equal(placeholder('#trigger-coalesce-key'), 'payload.id');
      await toFilter();
      assert.equal(placeholder('[data-testid="filter-condition"] input'), 'payload.id');
      assert.match(dialogText(), /Dotted paths into the event data: payload\.id/);
      await toAction();
      assert.match(dialogText(), /Insert a value of the event with \{payload\.id\}: the values sit under payload\./);
      assert.match(dialogText(), /This plugin does not list its fields: look for them under payload, for example \{payload\.id\}\./);
      assert.equal(placeholder('#trigger-action-0-text'), 'Bug: {payload.id}');
      assert.doesNotMatch(dialogText(), /issue\.title/);
    });

    await suite.test('with listed fields: a known field as the example, no unlisted sentence', async () => {
      fields = ['title', 'number'];
      await walk(plugin);
      assert.equal(placeholder('#trigger-coalesce-key'), 'payload.title');
      await toFilter();
      assert.equal(placeholder('[data-testid="filter-condition"] input'), 'payload.title');
      await toAction();
      assert.match(dialogText(), /Insert a value of the event with \{payload\.title\}/);
      assert.doesNotMatch(dialogText(), /does not list its fields/);
      assert.equal(placeholder('#trigger-action-0-text'), 'Bug: {payload.title}');
    });

    await suite.test('a built-in event keeps its wording', async () => {
      await walk('');
      assert.equal(placeholder('#trigger-coalesce-key'), 'pull_request.number');
      await toFilter();
      assert.equal(placeholder('[data-testid="filter-condition"] input'), 'action');
      assert.match(dialogText(), /Dotted paths into the payload: issue\.title/);
      await toAction();
      assert.match(dialogText(), /Insert a value of the payload with \{field\.path\}, e\.g\. \{issue\.title\}\./);
      assert.equal(placeholder('#trigger-action-0-text'), 'Bug: {issue.title}');
    });

    await suite.test('the list dot tells a blocked trigger from an active and a switched-off one', async () => {
      await React.act(async () => root.render(React.createElement('div')));
      await React.act(async () => root.render(React.createElement(TriggerList, { source: 'event' })));
      await settle();
      const dot = (name: string) => Array.from(document.querySelectorAll('article')).find((a) => a.textContent?.includes(name))?.querySelector('button');
      assert.equal(dot('Firing')?.dataset.state, 'active');
      assert.equal(dot('Firing')?.getAttribute('aria-label'), 'Click to disable');
      assert.equal(dot('Blocked')?.dataset.state, 'blocked');
      assert.match(dot('Blocked')?.getAttribute('aria-label') ?? '', /cannot fire right now/);
      assert.equal(dot('Off and blocked')?.dataset.state, 'off');
      assert.equal(dot('Off and blocked')?.getAttribute('aria-label'), 'Click to enable');
      assert.match(document.body.textContent ?? '', /switched off or uninstalled\. The trigger starts working again by itself when the plugin is back\./);
    });

    await suite.test('the example dialog of a plugin event starts from that event payload', async () => {
      const trigger = { ...base, id: 'b', name: 'Blocked', enabled: true, config: pluginConfig };
      for (const [list, sample] of [[null, JSON.stringify({ id: '…' }, null, 2)], [['title', 'number'], JSON.stringify({ title: '…', number: '…' }, null, 2)]] as const) {
        fields = list ? [...list] : null;
        await React.act(async () => root.render(React.createElement('div')));
        await React.act(async () => root.render(React.createElement(TestDialog, { trigger: trigger as never, onClose: () => {} })));
        await settle();
        assert.equal(document.querySelector<HTMLTextAreaElement>('#trigger-test-payload')?.placeholder, sample);
        assert.match(dialogText(), /Event payload \(JSON, pasted\)/);
        assert.match(dialogText(), new RegExp(`This JSON is the event's payload: .payload\.${list ? 'title' : 'id'}. in the actions`));
      }
      await React.act(async () => root.render(React.createElement(TestDialog, { trigger: { ...trigger, config: { event: 'task_done' } } as never, onClose: () => {} })));
      await settle();
      assert.match(document.querySelector<HTMLTextAreaElement>('#trigger-test-payload')?.placeholder ?? '', /"issue": \{ "title": "Crash on start" \}/);
      assert.doesNotMatch(dialogText(), /event's payload/);
    });
  } finally {
    await React.act(async () => root.unmount());
    // Radix tears its dialog down on timers (focus return, presence): let
    // them run while jsdom and the globals they reach are still in place.
    for (let tick = 0; tick < 2; tick += 1) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    globalThis.fetch = originalFetch;
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
    dom.window.close();
  }
});
