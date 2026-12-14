/**
 * `useChatMission` (client API 24): the conversation a chat column shows, for
 * the plugin widgets painted in it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatRailProvider, type ChatRailValue } from './chat-rails';
import { useChatMission } from './chat-mission';

function rail(over: Partial<ChatRailValue>): ChatRailValue {
  return { agentId: 'a1', slug: 'proj', currentMissionId: null, ...over } as ChatRailValue;
}

function Probe() {
  return createElement('i', null, JSON.stringify(useChatMission()));
}

function island(value: ChatRailValue | null, child: ReactNode) {
  return createElement(ChatRailProvider, { value, info: null, children: child });
}

test('a widget gets the mission of the column it is painted in', () => {
  const html = renderToStaticMarkup(island(rail({ currentMissionId: 'm1' }), createElement(Probe)));
  assert.match(html, /\{&quot;missionId&quot;:&quot;m1&quot;,&quot;agentId&quot;:&quot;a1&quot;,&quot;project&quot;:&quot;proj&quot;\}/);
});

test('two chat islands side by side each give their own mission', () => {
  const html = renderToStaticMarkup(createElement('div', null,
    island(rail({ agentId: 'a1', currentMissionId: 'm1' }), createElement(Probe)),
    island(rail({ agentId: 'a2', currentMissionId: 'm2', slug: null }), createElement(Probe))));
  assert.match(html, /m1.*a1/);
  assert.match(html, /m2.*a2.*project&quot;:null/);
  assert.ok(html.indexOf('m1') < html.indexOf('m2'));
});

test('missionId is null while no conversation is picked', () => {
  const html = renderToStaticMarkup(island(rail({ currentMissionId: null }), createElement(Probe)));
  assert.match(html, /missionId&quot;:null,&quot;agentId&quot;:&quot;a1/);
});

test('outside a chat column the hook answers null', () => {
  assert.match(renderToStaticMarkup(createElement(Probe)), /<i>null<\/i>/);
  assert.match(renderToStaticMarkup(island(null, createElement(Probe))), /<i>null<\/i>/);
});
