import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  register,
  resetSlotsForTests,
  slotEntries,
  slotKind,
} from './plugin-host/slots';
import { SlotSingle } from './plugin-host/render';
import { clientContext } from './plugin-host/loader';
import {
  ChatComposerSlot,
  CHAT_COMPOSER_ACTION_SLOT,
  CHAT_COMPOSER_SLOT,
  mountComposerSlot,
  type ChatComposerPageValue,
} from '@/components/chat/composer';
import { useComposerDraftStore } from './composer-draft';

const Plugin = () => React.createElement('p', null, 'composer du plugin');

function paint(): string {
  return renderToStaticMarkup(React.createElement(SlotSingle, { name: CHAT_COMPOSER_SLOT }));
}

test('the chat declares the input as a single slot, and its actions as a list', () => {
  resetSlotsForTests();
  const unmount = mountComposerSlot();
  assert.equal(slotKind(CHAT_COMPOSER_SLOT), 'single');
  assert.equal(slotKind(CHAT_COMPOSER_ACTION_SLOT), 'list');
  unmount();
  assert.equal(slotKind(CHAT_COMPOSER_SLOT), null, 'quitter le chat rend ses slots');
});

test('the product composer occupies the slot by default, without closing it', () => {
  resetSlotsForTests();
  const unmount = mountComposerSlot();
  const fallback = slotEntries(CHAT_COMPOSER_SLOT);
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0]?.fallback, true, 'the product gives way, it does not keep the place');
  assert.equal(fallback[0]?.pluginId, '@timon/missions');
  unmount();
});

test('a plugin that declares chat.composer replaces the input, and gives it back when it leaves', () => {
  resetSlotsForTests();
  const unmount = mountComposerSlot();
  const context = clientContext('acme-composer', [CHAT_COMPOSER_SLOT]);
  const dispose = context.slots.register({ slot: CHAT_COMPOSER_SLOT }, Plugin);

  assert.match(paint(), /composer du plugin/);
  dispose();
  // Outside the chat, the product composer paints nothing (no context): what
  // the takeover proves is that it BECAME the occupant again, not its drawing.
  assert.equal(slotEntries(CHAT_COMPOSER_SLOT)[0]?.pluginId, '@timon/missions');
  unmount();
});

test('a widget does not take the input: the slot is not of widget kind', () => {
  resetSlotsForTests();
  const unmount = mountComposerSlot();
  const widget = clientContext('widget-only', ['cockpit.widget']);
  assert.throws(
    () => widget.slots.register({ slot: CHAT_COMPOSER_SLOT }, Plugin),
    /is not allowed in slot chat\.composer/,
  );
  unmount();
});

test('two chats side by side share a registration, and the last one to leave gives it back', () => {
  resetSlotsForTests();
  const first = mountComposerSlot();
  const second = mountComposerSlot();
  assert.equal(slotEntries(CHAT_COMPOSER_SLOT).length, 1, 'one description, not one per cell');
  assert.deepEqual(slotEntries(CHAT_COMPOSER_ACTION_SLOT).map((entry) => entry.pluginId), ['@timon/missions']);

  first();
  assert.equal(slotKind(CHAT_COMPOSER_SLOT), 'single', 'closing a cell does not deprive the others');
  assert.equal(slotEntries(CHAT_COMPOSER_SLOT).length, 1);

  assert.equal(slotEntries(CHAT_COMPOSER_ACTION_SLOT).length, 1);
  second();
  assert.equal(slotKind(CHAT_COMPOSER_SLOT), null);
  assert.deepEqual(slotEntries(CHAT_COMPOSER_ACTION_SLOT), []);
});

test('the chat mounted in a layout that already declares the slots does not redeclare them', () => {
  resetSlotsForTests();
  register({ slot: 'root', pluginId: '@timon/ui-layout', children: { [CHAT_COMPOSER_ACTION_SLOT]: 'list' } }, Plugin);
  const unmount = mountComposerSlot();
  assert.equal(slotKind(CHAT_COMPOSER_ACTION_SLOT), 'list');
  unmount();
  assert.equal(slotKind(CHAT_COMPOSER_ACTION_SLOT), 'list', 'the chat does not give back a slot it did not declare');
});

test('the composer recalls the quoted passage and leaves Escape to an active IME', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const { window } = dom;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const globals = {
    window, document: window.document, Node: window.Node, Element: window.Element,
    HTMLElement: window.HTMLElement, React,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    getComputedStyle: window.getComputedStyle.bind(window),
  };
  for (const [key, value] of Object.entries(globals)) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  resetSlotsForTests();
  const { createRoot } = await import('react-dom/client');
  const { WidgetHost } = await import('@/components/widget-host/widget-host');
  const root = createRoot(document.querySelector('#root')!);
  const quote = { id: 'q1', eventId: 1, author: 'Nova', excerpt: 'Selected passage', markdown: '**Selected passage**' };
  const question = 'Can you explain this?';
  function Fixture({ initialInput }: { initialInput: string }) {
    const draft = useComposerDraftStore('fixture');
    const setInput = draft.set;
    React.useEffect(() => { setInput(initialInput, { store: false }); }, [setInput, initialInput]);
    const [quotes, setQuotes] = React.useState([quote]);
    const value = {
      agent: { name: 'nova', model: 'sonnet', kind: 'live', status: 'idle' },
      liveStats: { model: null },
      currentMissionId: null,
      effBackend: 'claude',
      effModel: 'sonnet',
      draft, setInput, quotes, setQuotes, allSkills: [],
      placeholder: 'Write a message',
      send: () => { setInput(''); setQuotes([]); },
      taRef: React.useRef<HTMLTextAreaElement>(null),
      threadRef: React.useRef<HTMLDivElement>(null),
      fileRef: React.useRef<HTMLInputElement>(null),
      pendingImages: [],
      pendingFiles: [],
      audioLevels: [],
      gptLive: null,
    } as unknown as ChatComposerPageValue;
    return React.createElement(ChatComposerSlot, { value });
  }
  const mount = (key: string, initialInput = question) => React.act(async () => {
    root.render(React.createElement(WidgetHost, null, React.createElement(Fixture, { key, initialInput })));
  });
  const input = () => document.querySelector<HTMLTextAreaElement>('textarea')!;
  const quoteShown = () => document.querySelector('button[aria-label="Remove quote"]') !== null;
  const press = async (key: string, init?: KeyboardEventInit) => {
    const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    await React.act(async () => { input().dispatchEvent(event); });
    return event.defaultPrevented;
  };
  try {
    await mount('first');
    input().focus();
    assert.ok(quoteShown());
    assert.equal(await press('Escape', { isComposing: true }), false);
    assert.ok(quoteShown(), 'an IME handling Escape keeps the excerpt');
    assert.equal(await press('Escape', { keyCode: 229 }), false);
    assert.ok(quoteShown(), 'the legacy IME key code also keeps the excerpt');
    assert.equal(await press('Enter'), true);
    assert.equal(input().value, '');
    assert.equal(await press('ArrowUp'), true);
    assert.equal(input().value, '> **Selected passage**\n\n' + question);
    await mount('second');
    input().focus();
    assert.equal(await press('Escape'), true);
    assert.equal(quoteShown(), false);
    assert.equal(input().value, question);

    await mount('quote-only', '');
    const sendButton = document.querySelector<HTMLButtonElement>('button[aria-label="Send"]');
    assert.ok(sendButton && !sendButton.disabled, 'a quote alone selects the send action');
    await React.act(async () => { sendButton.click(); });
    assert.equal(quoteShown(), false);
  } finally {
    await React.act(async () => root.unmount());
    window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('an early draft can be typed while the conversation opens, and nothing leaves before it is ready', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const { window } = dom;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const globals = {
    window, document: window.document, Node: window.Node, Element: window.Element,
    HTMLElement: window.HTMLElement, React,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    getComputedStyle: window.getComputedStyle.bind(window),
  };
  for (const [key, value] of Object.entries(globals)) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  resetSlotsForTests();
  const { createRoot } = await import('react-dom/client');
  const { WidgetHost } = await import('@/components/widget-host/widget-host');
  const root = createRoot(document.querySelector('#root')!);
  const sent: string[] = [];
  function Fixture({ ready, narrow }: { ready: boolean; narrow: boolean }) {
    const draft = useComposerDraftStore('early-fixture');
    const setInput = draft.set;
    React.useEffect(() => { setInput('Bonjour Sable', { store: false }); }, [setInput]);
    const value = {
      agent: { name: 'sable', model: 'sonnet', kind: 'live', status: 'idle' },
      liveStats: { model: null },
      currentMissionId: null,
      effBackend: 'claude',
      effModel: 'sonnet',
      narrow, dense: narrow,
      draft, setInput, quotes: [], setQuotes: () => {}, allSkills: [],
      placeholder: 'Write a message',
      send: () => { sent.push(draft.get()); setInput(''); },
      sendReady: ready,
      taRef: React.useRef<HTMLTextAreaElement>(null),
      threadRef: React.useRef<HTMLDivElement>(null),
      fileRef: React.useRef<HTMLInputElement>(null),
      pendingImages: [],
      pendingFiles: [],
      audioLevels: [],
      gptLive: null,
    } as unknown as ChatComposerPageValue;
    return React.createElement(ChatComposerSlot, { value });
  }
  const render = (ready: boolean, narrow: boolean) => React.act(async () => {
    root.render(React.createElement(WidgetHost, null, React.createElement(Fixture, { key: String(narrow), ready, narrow })));
  });
  const input = () => document.querySelector<HTMLTextAreaElement>('textarea')!;
  const dock = () => document.querySelector<HTMLElement>('[data-composer-dock]')!;
  const press = async (key: string) => {
    const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    await React.act(async () => { input().dispatchEvent(event); });
  };
  try {
    // A wide window, then a phone-sized one: the same rule.
    for (const narrow of [false, true]) {
      sent.length = 0;
      await render(false, narrow);
      assert.equal(input().disabled, false, 'the field takes keys before the conversation is there');
      assert.equal(input().readOnly, false);
      assert.equal(dock().dataset.sendReady, 'false');
      await press('Enter');
      const waiting = document.querySelector<HTMLButtonElement>('button[aria-label="You can send once the conversation is loaded"]');
      assert.ok(waiting?.disabled, 'the send button says why it waits');
      await React.act(async () => { waiting!.click(); });
      assert.deepEqual(sent, [], 'nothing sent before ready');
      assert.equal(input().value, 'Bonjour Sable', 'the early draft stays in the field');

      await render(true, narrow);
      assert.equal(dock().dataset.sendReady, 'true');
      assert.equal(input().value, 'Bonjour Sable', 'the same words, once ready');
      await press('Enter');
      assert.deepEqual(sent, ['Bonjour Sable']);
    }
  } finally {
    await React.act(async () => root.unmount());
    window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('the model chip shows the provider icon before the model icon, hides it when narrow, and omits it without a brand or icon', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const { window } = dom;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const catalog = {
    defaultBackend: 'copilot',
    modelBrands: [{ match: 'claude', brand: 'claude' }],
    backends: [
      {
        id: 'copilot', label: 'GitHub Copilot', vendor: 'GitHub', brand: 'github',
        defaultModel: 'claude-sonnet-4',
        models: [{ slug: 'claude-sonnet-4', label: 'Claude Sonnet 4' }],
      },
      {
        id: 'custom-emoji', label: 'Custom', icon: '⚡',
        defaultModel: 'claude-sonnet-4',
        models: [{ slug: 'claude-sonnet-4', label: 'Claude Sonnet 4' }],
      },
      {
        id: 'bare', label: 'Bare',
        defaultModel: 'claude-sonnet-4',
        models: [{ slug: 'claude-sonnet-4', label: 'Claude Sonnet 4' }],
      },
    ],
  };
  const globals = {
    window, document: window.document, Node: window.Node, Element: window.Element,
    HTMLElement: window.HTMLElement, React,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    getComputedStyle: window.getComputedStyle.bind(window),
    fetch: async (input: string) => {
      if (String(input).includes('/api/ui/backends/catalog')) {
        return new Response(JSON.stringify(catalog), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({}), { status: 404, headers: { 'content-type': 'application/json' } });
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  resetSlotsForTests();
  const { invalidateBackendCatalog } = await import('./backends');
  const { waitUntil } = await import('./test-wait');
  const { ClaudeIcon, GithubIcon } = await import('@/components/brand-icons');
  const { createRoot } = await import('react-dom/client');
  const { WidgetHost } = await import('@/components/widget-host/widget-host');
  invalidateBackendCatalog();

  const pathOf = (markup: string) => markup.match(/d="([^"]+)"/)?.[1];
  const githubPath = pathOf(renderToStaticMarkup(React.createElement(GithubIcon)));
  const claudePath = pathOf(renderToStaticMarkup(React.createElement(ClaudeIcon)));
  assert.ok(githubPath && claudePath);

  const root = createRoot(document.querySelector('#root')!);
  function Fixture({ effBackend, effModel }: { effBackend: string; effModel: string }) {
    const draft = useComposerDraftStore('dual-icon-fixture');
    const value = {
      agent: { name: 'nova', model: effModel, kind: 'live', status: 'idle' },
      liveStats: { model: null, rateLimits: {} },
      currentMissionId: null,
      effBackend,
      effModel,
      draft, setInput: draft.set, quotes: [], setQuotes: () => {}, allSkills: [],
      placeholder: 'Write a message',
      send: () => {},
      taRef: React.useRef<HTMLTextAreaElement>(null),
      threadRef: React.useRef<HTMLDivElement>(null),
      fileRef: React.useRef<HTMLInputElement>(null),
      pendingImages: [],
      pendingFiles: [],
      audioLevels: [],
      gptLive: null,
      dense: false,
      narrow: false,
    } as unknown as ChatComposerPageValue;
    return React.createElement(ChatComposerSlot, { value });
  }
  const render = (effBackend: string, effModel = 'claude-sonnet-4') => React.act(async () => {
    root.render(React.createElement(WidgetHost, null, React.createElement(Fixture, { effBackend, effModel })));
  });
  const chip = () => document.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;

  try {
    await render('copilot');
    await waitUntil(React.act, () => chip().querySelectorAll('svg').length === 2, 'provider and model icons to render');

    const children = Array.from(chip().children);
    assert.equal(children[0]?.tagName.toLowerCase(), 'svg', 'provider icon comes first');
    assert.equal(children[1]?.tagName.toLowerCase(), 'svg', 'model icon sits directly after provider icon with no separator');
    assert.equal(children[2]?.tagName.toLowerCase(), 'span', 'label follows the two icons');

    const [providerSvg, modelSvg] = children;
    assert.equal(providerSvg?.querySelector('path')?.getAttribute('d'), githubPath);
    assert.equal(modelSvg?.querySelector('path')?.getAttribute('d'), claudePath);
    assert.equal(providerSvg?.getAttribute('fill'), 'currentColor');
    assert.equal(modelSvg?.getAttribute('fill'), 'currentColor');
    assert.ok(providerSvg?.getAttribute('class')?.includes('[@container_(max-width:30rem)]:hidden'), 'provider icon hides on narrow containers');
    assert.ok(!modelSvg?.getAttribute('class')?.includes('[@container_(max-width:30rem)]:hidden'), 'model icon stays visible on narrow containers');

    await render('custom-emoji');
    const emojiChildren = Array.from(chip().children);
    assert.equal(emojiChildren[0]?.textContent, '⚡', 'explicit backend icon is used for the provider');
    assert.equal(emojiChildren[1]?.tagName.toLowerCase(), 'svg', 'model icon follows the provider icon');

    await render('bare');
    const bareChildren = Array.from(chip().children);
    assert.equal(bareChildren[0]?.tagName.toLowerCase(), 'svg', 'only the model icon renders when backend has no brand or icon');
    assert.equal(chip().querySelectorAll('svg').length, 1);
  } finally {
    await React.act(async () => root.unmount());
    invalidateBackendCatalog();
    window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('a suggestion shows only in an empty field, and Tab asks the page to accept it', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const { window } = dom;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const globals = {
    window, document: window.document, Node: window.Node, Element: window.Element,
    HTMLElement: window.HTMLElement, React,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    getComputedStyle: window.getComputedStyle.bind(window),
  };
  for (const [key, value] of Object.entries(globals)) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  resetSlotsForTests();
  const { createRoot } = await import('react-dom/client');
  const { WidgetHost } = await import('@/components/widget-host/widget-host');
  const root = createRoot(document.querySelector('#root')!);
  let accepted = 0;
  let setDraft: (text: string) => void = () => {};
  function Fixture() {
    const draft = useComposerDraftStore('suggestion-fixture');
    setDraft = (text) => draft.set(text, { store: false });
    const value = {
      agent: { name: 'nova', model: 'sonnet', kind: 'live', status: 'idle' },
      liveStats: { model: null },
      currentMissionId: null,
      effBackend: 'claude',
      effModel: 'sonnet',
      draft, setInput: draft.set, quotes: [], setQuotes: () => {}, allSkills: [],
      placeholder: 'Write a message',
      thinking: false,
      promptSuggestion: 'run the tests',
      acceptPromptSuggestion: () => { accepted += 1; },
      dismissPromptSuggestion: () => {},
      send: () => {},
      taRef: React.useRef<HTMLTextAreaElement>(null),
      threadRef: React.useRef<HTMLDivElement>(null),
      fileRef: React.useRef<HTMLInputElement>(null),
      pendingImages: [],
      pendingFiles: [],
      audioLevels: [],
      gptLive: null,
    } as unknown as ChatComposerPageValue;
    return React.createElement(ChatComposerSlot, { value });
  }
  const input = () => document.querySelector<HTMLTextAreaElement>('textarea')!;
  const tab = async () => {
    const event = new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    await React.act(async () => { input().dispatchEvent(event); });
    return event.defaultPrevented;
  };
  try {
    await React.act(async () => { root.render(React.createElement(WidgetHost, null, React.createElement(Fixture))); });
    assert.equal(input().placeholder, 'run the tests');
    assert.equal(await tab(), true);
    assert.equal(accepted, 1);

    await React.act(async () => { setDraft('my own words'); });
    assert.equal(input().placeholder, 'Write a message');
    assert.equal(await tab(), false, 'Tab keeps its usual meaning once the field has text');
    assert.equal(accepted, 1);
  } finally {
    await React.act(async () => root.unmount());
    window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
