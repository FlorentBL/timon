import assert from 'node:assert/strict';
import test from 'node:test';
import { isNavItemActive } from './nav-active';
import React from 'react';
import { register, resetSlotsForTests, slotEntries } from './plugin-host/slots';
import { UI_LAYOUT_CHILD_SLOTS } from './plugin-host/ui-layout';
import { mountBundledClients } from '@/plugins-client/mount';

// Sources are compiled with the classic JSX runtime, which reads a global `React`.
(globalThis as { React?: typeof React }).React = React;

test('an entry is lit on its own route and below it', () => {
  assert.equal(isNavItemActive('/agents', '/agents'), true);
  assert.equal(isNavItemActive('/agents/x', '/agents'), true);
  assert.equal(isNavItemActive('/agentsx', '/agents'), false);
  assert.equal(isNavItemActive(null, '/agents'), false);
});

test('an alias route lights the entry, its subpaths too, and nothing else does', () => {
  assert.equal(isNavItemActive('/chat', '/agents', ['/chat']), true);
  assert.equal(isNavItemActive('/chat/abc', '/agents', ['/chat']), true);
  assert.equal(isNavItemActive('/chat', '/agents'), false);
  assert.equal(isNavItemActive('/chatter', '/agents', ['/chat']), false);
});

test('the Agents entry, as mounted, lights on /chat', () => {
  resetSlotsForTests();
  register({ slot: 'root', pluginId: '@timon/ui-layout', children: UI_LAYOUT_CHILD_SLOTS }, () => null);
  mountBundledClients(null);
  const entry = slotEntries('nav.item').find((e) => e.pluginId === '@timon/agents' && e.order === 30);
  assert.ok(entry, 'the Agents nav entry is registered');
  const element = (entry.Component as unknown as () => React.ReactElement<{ href: string; activeRoutes?: string[] }>)();
  assert.equal(element.props.href, '/agents');
  assert.deepEqual(element.props.activeRoutes, ['/chat']);
});

test('a route below an entry with an entry of its own lights that one only', () => {
  assert.equal(isNavItemActive('/kanban/pipelines', '/kanban', [], ['/kanban/pipelines']), false);
  assert.equal(isNavItemActive('/kanban', '/kanban', [], ['/kanban/pipelines']), true);
  assert.equal(isNavItemActive('/kanban/other', '/kanban', [], ['/kanban/pipelines']), true);
});

test('the Pipelines entry, as mounted, comes right after the Kanban and is the one lit on both tabs of its page', () => {
  resetSlotsForTests();
  register({ slot: 'root', pluginId: '@timon/ui-layout', children: UI_LAYOUT_CHILD_SLOTS }, () => null);
  mountBundledClients(null);
  type Props = { href: string; labelKey: string; activeRoutes?: string[]; exceptRoutes?: string[] };
  const entries = slotEntries('nav.item')
    .filter((e) => e.pluginId === '@timon/kanban')
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((e) => (e.Component as unknown as () => React.ReactElement<Props>)().props);
  assert.deepEqual(entries.map((p) => [p.href, p.labelKey]), [['/kanban', 'nav.kanban'], ['/kanban/pipelines', 'nav.pipelines']]);
  const kanbanOrder = slotEntries('nav.item').find((e) => e.key === '/kanban')!.order!;
  const next = slotEntries('nav.item').filter((e) => (e.order ?? 0) > kanbanOrder).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))[0];
  assert.equal(next?.key, '/kanban/pipelines', 'right after the Kanban');
  const [kanban, pipelines] = entries as [Props, Props];
  // The tab is a query: the path the nav reads is the page's on both tabs.
  for (const address of ['/kanban/pipelines', '/kanban/pipelines?tab=steps', '/kanban/pipelines?project=acme&pipeline=mine']) {
    const path = new URL(address, 'http://localhost').pathname;
    assert.equal(isNavItemActive(path, pipelines.href, pipelines.activeRoutes, pipelines.exceptRoutes), true);
    assert.equal(isNavItemActive(path, kanban.href, kanban.activeRoutes, kanban.exceptRoutes), false);
  }
  assert.equal(isNavItemActive('/kanban', kanban.href, kanban.activeRoutes, kanban.exceptRoutes), true);
  assert.equal(isNavItemActive('/kanban', pipelines.href, pipelines.activeRoutes, pipelines.exceptRoutes), false);
});
