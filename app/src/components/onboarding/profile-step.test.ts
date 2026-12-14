/**
 * The profile step, rendered (jsdom) against a fake daemon: the second
 * question is optional and written on click, the agency card carries its
 * badge and one button that opens the partner program application panel
 * (address prefilled, box unticked), "Continue" waits for a profile and never
 * sends anything, the panel refuses an incomplete form without a request,
 * sends a complete one, and keeps the person in it when the site refuses.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { resetOnboardingProfile } from './onboarding-profile';
import {
  EMPTY_APPLICATION, applicationBody, applicationProblems, looksLikeEmail, parseAgencyOffer,
} from '@/lib/agency-offer';
import { COUNTRY_CODES, countryOptions, guessCountry } from '@/lib/countries';

type Call = { url: string; method: string; body: unknown };
type Answer = (call: Call) => Response | undefined;

const NO_OFFER = { state: 'none', email: null, error: null, at: null };

function daemon(override: Answer = () => undefined): { calls: Call[]; fetcher: (input: string, init?: RequestInit) => Promise<Response> } {
  const calls: Call[] = [];
  return {
    calls,
    fetcher: async (input, init) => {
      const call = { url: input, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined };
      calls.push(call);
      const special = override(call);
      if (special) return special;
      if (call.url === '/api/ui/auth/me') {
        return Response.json({ user: { id: 'u1', email: 'boss@agency.example', name: 'Boss', is_superadmin: true, status: 'active' }, needsSetup: false });
      }
      if (call.url === '/api/ui/onboarding/profile') return Response.json(call.method === 'PUT' ? { ...(call.body as object), at: 1 } : { profile: null, at: null });
      if (call.url === '/api/ui/onboarding/usage-kind') return Response.json(call.method === 'PUT' ? { ...(call.body as object), at: 1 } : { usageKind: null, at: null });
      if (call.url === '/api/ui/partners/lead') {
        return Response.json(call.method === 'GET' ? NO_OFFER : { state: 'subscribed', email: 'boss@agency.example', error: null, at: 1 });
      }
      return Response.json({}, { status: 404 });
    },
  };
}

type Dom = { window: Window & typeof globalThis };

async function withDom<T>(run: (dom: Dom, react: typeof import('react')) => Promise<T>): Promise<T> {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/onboarding?step=profile', pretendToBeVisual: true });
  Object.defineProperty(dom.window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: query.includes('reduce'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }),
  });
  const globals = globalThis as Record<string, unknown>;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown): void => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('self', dom.window);
  for (const key of [
    'window', 'document', 'navigator', 'Element', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLTextAreaElement', 'SVGElement',
    'Node', 'NodeFilter', 'DocumentFragment', 'MutationObserver', 'CustomEvent', 'Event', 'KeyboardEvent', 'FocusEvent',
    'getComputedStyle', 'XMLSerializer', 'requestAnimationFrame', 'cancelAnimationFrame',
  ]) {
    install(key, key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  install('React', React);
  try {
    return await run(dom as unknown as Dom, React);
  } finally {
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globals[key];
    }
  }
}

type Rendered = { host: HTMLElement; calls: Call[]; nexts: () => number; react: typeof import('react'); dom: Dom };

async function renderStep(run: (r: Rendered) => Promise<void>, override?: Answer): Promise<void> {
  await withDom(async (dom, React) => {
    resetOnboardingProfile();
    const { createRoot } = await import('react-dom/client');
    const { OnboardingProvider } = await import('./onboarding-context');
    const { ProfileStep } = await import('./steps/profile');
    const fake = daemon(override);
    const savedFetch = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => fake.fetcher(String(input), init)) as typeof fetch;
    let nexts = 0;
    const nav = {
      step: 'profile' as const, direction: 1 as const,
      next: () => { nexts += 1; }, back: () => undefined, goTo: () => undefined,
      setLanguage: async (tag: string) => tag, setBackHandler: () => undefined, skip: () => undefined, setOutcome: () => undefined,
    };
    const host = document.getElementById('root');
    assert.ok(host);
    const root = createRoot(host);
    try {
      await React.act(async () => { root.render(React.createElement(OnboardingProvider, { value: nav }, React.createElement(ProfileStep))); });
      await settle(React);
      await run({ host, calls: fake.calls, nexts: () => nexts, react: React, dom });
    } finally {
      await React.act(async () => { root.unmount(); });
      globalThis.fetch = savedFetch;
      resetOnboardingProfile();
    }
  });
}

const settle = (react: typeof import('react'), ms = 20): Promise<void> => react.act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const q = <T extends Element = HTMLElement>(host: HTMLElement, selector: string): T => {
  const el = host.querySelector<T>(selector);
  assert.ok(el, `${selector} is on screen`);
  return el;
};
const click = async (r: Rendered, selector: string): Promise<void> => {
  await r.react.act(async () => { q<HTMLElement>(r.host, selector).click(); });
  await settle(r.react);
};
const writes = (calls: readonly Call[], url: string): Call[] => calls.filter((c) => c.url === url && c.method !== 'GET');
const panel = (): HTMLElement => q(document.body, '[data-agency-application]');

/** Types into a field the way a person does: React reads the native setter and the event. */
const fill = async (r: Rendered, name: string, value: string): Promise<void> => {
  await r.react.act(async () => {
    const el = q<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(panel(), `[name="${name}"]`);
    const proto = Object.getPrototypeOf(el) as object;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new r.dom.window.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
};
const press = async (r: Rendered, selector: string): Promise<void> => {
  await r.react.act(async () => { q<HTMLElement>(document.body, selector).click(); });
  await settle(r.react);
};

async function openPanel(r: Rendered): Promise<void> {
  await click(r, '[data-profile="beginner"]');
  await click(r, '[data-usage-kind="agency"]');
  await click(r, '[data-agency-apply]');
}

async function fillForm(r: Rendered): Promise<void> {
  await fill(r, 'agencyName', '  Acme Agency ');
  await fill(r, 'firstName', 'Ada');
  await fill(r, 'lastName', 'Lovelace');
  await fill(r, 'country', 'BE');
  await press(r, '[data-agency-consent]');
}

test('the second question is optional: a profile alone opens the agent step', async () => {
  await renderStep(async (r) => {
    assert.equal(q<HTMLButtonElement>(r.host, '[data-profile-continue]').disabled, true, 'a profile is needed first');
    await click(r, '[data-profile="developer"]');
    assert.equal(r.nexts(), 0, 'a profile no longer leaves the step by itself');
    assert.ok(!r.host.querySelector('[data-agency-offer]'));
    await click(r, '[data-profile-continue]');
    assert.equal(r.nexts(), 1);
    assert.deepEqual(writes(r.calls, '/api/ui/onboarding/usage-kind'), []);
    assert.deepEqual(writes(r.calls, '/api/ui/partners/lead'), []);
  });
});

test('the agency card carries its badge and one button; "Continue" sends nothing', async () => {
  await renderStep(async (r) => {
    assert.ok(q(r.host, '[data-usage-kind="agency"] [data-agency-badge]'));
    await click(r, '[data-usage-kind="team"]');
    await click(r, '[data-usage-kind="agency"]');
    assert.deepEqual(writes(r.calls, '/api/ui/onboarding/usage-kind').map((c) => c.body), [{ usageKind: 'team' }, { usageKind: 'agency' }]);
    assert.equal(q(r.host, '[data-usage-kind="agency"]').getAttribute('aria-pressed'), 'true');
    assert.ok(q(r.host, '[data-agency-apply]'));
    assert.ok(!r.host.querySelector('[data-agency-consent], [data-agency-email]'), 'no form on the card itself');
    await click(r, '[data-profile="automation"]');
    await click(r, '[data-profile-continue]');
    assert.equal(r.nexts(), 1);
    assert.deepEqual(writes(r.calls, '/api/ui/partners/lead'), []);
  });
});

test('the panel opens with the account\'s address and an unticked box; an incomplete form sends nothing', async () => {
  await renderStep(async (r) => {
    await openPanel(r);
    assert.equal(q<HTMLInputElement>(panel(), '[name="email"]').value, 'boss@agency.example');
    assert.equal(q<HTMLInputElement>(panel(), '[data-agency-consent]').checked, false, 'never ticked for the person');
    assert.ok(q<HTMLSelectElement>(panel(), '[name="country"]').options.length > 200);
    assert.equal(q<HTMLSelectElement>(panel(), '[name="country"]').value, 'US', 'preselected from the browser\'s en-US');
    await fill(r, 'country', '');
    await press(r, '[data-agency-submit]');
    assert.deepEqual(writes(r.calls, '/api/ui/partners/lead'), []);
    for (const name of ['agencyName', 'firstName', 'lastName', 'country', 'consent']) {
      assert.equal(q(panel(), `[name="${name}"]`).getAttribute('aria-invalid'), 'true', name);
    }
    assert.equal(q(panel(), '[name="phone"]').getAttribute('aria-invalid'), null, 'optional');
  });
});

test('a complete form is sent once, trimmed, without the empty optional fields; the card then says so', async () => {
  await renderStep(async (r) => {
    await openPanel(r);
    await fillForm(r);
    await press(r, '[data-agency-submit]');
    const posted = writes(r.calls, '/api/ui/partners/lead');
    assert.equal(posted.length, 1);
    const body = posted[0]!.body as Record<string, unknown>;
    assert.equal(typeof body.locale, 'string');
    assert.deepEqual({ ...body, locale: 'x' }, {
      email: 'boss@agency.example', locale: 'x', consent: true, agencyName: 'Acme Agency', firstName: 'Ada', lastName: 'Lovelace', country: 'BE',
    });
    assert.ok(!document.body.querySelector('[data-agency-application]'), 'the panel closed');
    assert.ok(q(r.host, '[data-agency-applied]'));
    assert.ok(!r.host.querySelector('[data-agency-apply]'));
    assert.equal(r.nexts(), 0, 'applying does not leave the step');
  });
});

test('a refused application keeps the person in the panel with a readable error', async () => {
  await renderStep(async (r) => {
    await openPanel(r);
    await fillForm(r);
    await press(r, '[data-agency-submit]');
    assert.ok(q(panel(), '[role="alert"]'));
    assert.ok(!r.host.querySelector('[data-agency-applied]'));
  }, (c) => (c.url === '/api/ui/partners/lead' && c.method === 'POST'
    ? Response.json({ state: 'rejected', email: 'boss@agency.example', error: 'invalid', at: 1 })
    : undefined));
});

test('an application sent earlier shows as sent when the step comes back', async () => {
  await renderStep(async (r) => {
    await click(r, '[data-usage-kind="agency"]');
    assert.ok(q(r.host, '[data-agency-applied]'));
  }, (c) => (c.url === '/api/ui/partners/lead' && c.method === 'GET'
    ? Response.json({ state: 'subscribed', email: 'boss@agency.example', error: null, at: 1 })
    : undefined));
});

test('the helpers read the daemon\'s answer and check the form as the site does', () => {
  assert.equal(parseAgencyOffer({ state: 'bogus' }), null);
  assert.deepEqual(parseAgencyOffer({ state: 'pending', email: 'a@b.co', error: 'rate_limited', at: 3 }), { state: 'pending', email: 'a@b.co', error: 'rate_limited', at: 3 });
  assert.equal(parseAgencyOffer({ state: 'rejected', error: 'weird' })?.error, null);
  assert.equal(looksLikeEmail(' boss@agency.example '), true);
  assert.equal(looksLikeEmail('boss@agency'), false);

  const ok = { ...EMPTY_APPLICATION, agencyName: 'A', firstName: 'B', lastName: 'C', email: 'a@b.co', country: 'FR', consent: true };
  assert.deepEqual(applicationProblems(ok), {});
  assert.deepEqual(Object.keys(applicationProblems(EMPTY_APPLICATION)).sort(), ['agencyName', 'consent', 'country', 'email', 'firstName', 'lastName']);
  assert.equal(applicationProblems({ ...ok, agencyName: '  ' }).agencyName?.key, 'agencyApplication.error.required');
  assert.deepEqual(applicationProblems({ ...ok, agencyName: 'x'.repeat(121) }).agencyName, { key: 'agencyApplication.error.tooLong', vars: { max: 120 } });
  assert.equal(applicationProblems({ ...ok, agencyName: 'a\nb' }).agencyName?.key, 'agencyApplication.error.singleLine');
  assert.equal(applicationProblems({ ...ok, phone: '06 12 ab' }).phone?.key, 'agencyApplication.error.phone');
  assert.equal(applicationProblems({ ...ok, phone: '+33 (0)1 23-45.67' }).phone, undefined);
  assert.equal(applicationProblems({ ...ok, message: 'x'.repeat(2001) }).message?.key, 'agencyApplication.error.tooLong');
  assert.deepEqual(applicationBody({ ...ok, phone: ' +33 1 ', message: ' hi ' }, 'fr'), {
    email: 'a@b.co', locale: 'fr', consent: true, agencyName: 'A', firstName: 'B', lastName: 'C', country: 'FR', phone: '+33 1', message: 'hi',
  });
  assert.equal('phone' in applicationBody({ ...ok, phone: '   ' }, 'fr'), false, 'an empty optional field is left out');
});

test('countries: every ISO code once, named in the language; the language preselects one when it can', () => {
  assert.equal(COUNTRY_CODES.length, 249);
  assert.equal(new Set(COUNTRY_CODES).size, 249);
  const french = countryOptions('fr');
  assert.equal(french.find((c) => c.code === 'DE')?.name, 'Allemagne');
  assert.equal(countryOptions('en').find((c) => c.code === 'DE')?.name, 'Germany');
  assert.equal(guessCountry('fr', ['fr-BE', 'en-US']), 'BE', 'the browser\'s region for the same language first');
  assert.equal(guessCountry('fr', ['en-US']), 'FR');
  assert.equal(guessCountry('pt-BR'), 'BR');
  assert.equal(guessCountry('zh-CN'), 'CN');
  assert.equal(guessCountry('ja'), 'JP');
  assert.equal(guessCountry('en'), null, 'English names no country');
  assert.equal(guessCountry('en', ['en-GB']), 'GB');
});
