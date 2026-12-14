import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DOCUMENT_BASE_CSP, ERROR_DOCUMENT_CSP, uiDocumentProxyHeaders } from './ui-document-headers';

const DAEMON_CSP = "sandbox allow-scripts allow-forms; default-src 'none'; frame-ancestors 'self'";

/** The policies a response enforces: one per comma-separated entry (CSP3 §3.1). */
function policies(headers: Headers): string[] {
  return (headers.get('content-security-policy') ?? '').split(',').map((p) => p.trim()).filter(Boolean);
}

function directives(policy: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of policy.split(';')) {
    const [name, ...rest] = part.trim().split(/\s+/);
    if (name && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), rest.join(' '));
  }
  return out;
}

test('the proxy\'s base policy is the daemon\'s DOCUMENT_CSP, directive for directive', () => {
  const model = readFileSync(new URL('../../../../orchestrator/src/plugins-bundled/ui-documents/model.ts', import.meta.url), 'utf8');
  const block = /export const DOCUMENT_CSP = \[([\s\S]*?)\]\.join\('; '\)/.exec(model);
  assert.ok(block, 'DOCUMENT_CSP not found in the daemon model');
  const daemon = [...block[1]!.matchAll(/'((?:[^'\\]|\\.)*)'|"([^"]*)"/g)].map((m) => m[1] ?? m[2]);
  assert.deepEqual(DOCUMENT_BASE_CSP.split('; '), daemon, 'copy DOCUMENT_CSP of ui-documents/model.ts into DOCUMENT_BASE_CSP');
});

test('a document carries the base policy and the daemon\'s, and nothing outside the white list', () => {
  const upstream = new Headers({
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': DAEMON_CSP,
    'x-content-type-options': 'nosniff',
    'set-cookie': 'timon_session=stolen',
    'x-powered-by': 'Express',
  });
  const out = uiDocumentProxyHeaders(upstream, true);
  assert.deepEqual(policies(out), [DOCUMENT_BASE_CSP, DAEMON_CSP]);
  assert.equal(out.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(out.get('x-content-type-options'), 'nosniff');
  assert.equal(out.get('cache-control'), 'private, no-store');
  assert.equal(out.get('set-cookie'), null);
  assert.equal(out.get('x-powered-by'), null);
});

test('a reordered or rewritten daemon policy no longer blanks the card', () => {
  // What a loopback HTTP filter made of it on the reporter's machine: a source
  // prepended, the directives reordered, `sandbox` no longer first.
  const rewritten = "default-src local.adguard.org 'none'; frame-ancestors 'self'; script-src 'unsafe-inline'; sandbox allow-scripts allow-forms";
  const out = uiDocumentProxyHeaders(new Headers({ 'content-security-policy': rewritten }), true);
  for (const policy of policies(out)) {
    assert.notEqual(directives(policy).get('frame-ancestors'), "'none'", `a policy forbids every frame: ${policy}`);
  }
  assert.deepEqual(policies(out), [DOCUMENT_BASE_CSP, rewritten]);
});

test('the document stays an opaque origin whatever the upstream says', () => {
  const cases = [
    null,
    "default-src *",
    "sandbox allow-scripts allow-same-origin allow-top-navigation allow-popups; default-src *; frame-ancestors *",
    "sandboxed-thing; default-src *",
  ];
  for (const upstream of cases) {
    const headers = new Headers(upstream === null ? {} : { 'content-security-policy': upstream });
    const out = policies(uiDocumentProxyHeaders(headers, true));
    // Every policy is enforced: the base one alone must hold the document.
    const base = directives(out[0]!);
    assert.equal(out[0], DOCUMENT_BASE_CSP, `base first for ${String(upstream)}`);
    assert.equal(base.get('sandbox'), 'allow-scripts allow-forms');
    assert.equal(base.get('default-src'), "'none'");
    assert.equal(base.get('connect-src'), "'none'");
    assert.equal(base.get('frame-ancestors'), "'self'");
  }
});

test('an error answer is inert text the card can still show, never a blank frame', () => {
  const notFound = uiDocumentProxyHeaders(new Headers({
    'content-type': 'application/json',
    'content-security-policy': "sandbox allow-scripts allow-same-origin; default-src *",
  }), false);
  assert.deepEqual(policies(notFound), [ERROR_DOCUMENT_CSP]);
  const d = directives(ERROR_DOCUMENT_CSP);
  assert.equal(d.get('sandbox'), '');
  assert.equal(d.get('default-src'), "'none'");
  assert.equal(d.get('frame-ancestors'), "'self'");
  assert.equal(notFound.get('content-type'), 'application/json');
  assert.equal(notFound.get('x-content-type-options'), 'nosniff');
});
