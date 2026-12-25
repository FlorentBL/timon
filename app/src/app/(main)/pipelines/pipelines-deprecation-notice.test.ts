/**
 * The legacy `/pipelines` page says it is deprecated: a note on a tinted
 * surface, one sentence naming Kanban pipelines as the replacement, and a
 * link to `/kanban/pipelines`. Nothing else on the page changes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { t } from '@/lib/i18n';
import { KANBAN_PIPELINES_HREF, PipelinesDeprecationNotice } from './pipelines-deprecation-notice';

// The test runner compiles JSX to `React.createElement`: React must be in scope.
Object.defineProperty(globalThis, 'React', { value: React, configurable: true, writable: true });

test('the notice explains the replacement and links to the Kanban pipelines editor', () => {
  const html = renderToStaticMarkup(React.createElement(PipelinesDeprecationNotice));
  assert.match(html, /role="note"/);
  assert.match(html, /Kanban pipelines replace them/);
  assert.match(html, new RegExp(`<a[^>]*href="${KANBAN_PIPELINES_HREF}"[^>]*>${t('pipelinesPage.deprecatedLink')}</a>`));
  assert.equal(KANBAN_PIPELINES_HREF, '/kanban/pipelines');
  // A tinted surface, never a separator line (AGENTS.md rule 7).
  assert.match(html, /bg-\[hsl\(var\(--warning\)\/0\.1\)\]/);
  assert.doesNotMatch(html, /\bborder\b|<hr/);
});

test('the page mounts the notice above its content', () => {
  const source = readFileSync(new URL('./pipelines-client.tsx', import.meta.url), 'utf8');
  const notice = source.indexOf('<PipelinesDeprecationNotice />');
  assert.ok(notice > 0, 'mounted');
  assert.ok(notice < source.indexOf('{/* sidebar */}'), 'before the list and the detail');
});

test('below md the list and the detail share one vertical scroll, from md the detail scrolls on its own', () => {
  const source = readFileSync(new URL('./pipelines-client.tsx', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('<PipelinesDeprecationNotice />'));
  // The notice takes part of the fixed height: a detail pane that scrolled
  // alone below md could shrink to nothing under a long template list.
  assert.match(body, /className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden"/);
  assert.match(body, /<aside className="[^"]*\bshrink-0\b[^"]*\bmd:overflow-y-auto\b/);
  const detail = body.slice(body.indexOf('{/* detail */}'));
  assert.match(detail, /^\{\/\* detail \*\/\}\s*<div className="flex flex-1 flex-col md:min-h-0 md:overflow-auto">/);
});
