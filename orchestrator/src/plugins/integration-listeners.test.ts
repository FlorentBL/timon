import { createTestAccount, grantTestPermissions } from '../../tests/helpers/accounts.js';
import '../test-home.js';
import '../../tests/helpers/paid-license.js';
import assert from 'node:assert/strict';
import { test, afterEach } from 'node:test';
import { randomUUID } from 'node:crypto';
import { Context } from '@deepseek-ai/cordis';
import { z } from 'zod';
import { createPluginContext, daemonHost, PluginPermissionError } from './context.js';
import { readManifest, SENSITIVE_PLUGIN_PERMISSIONS, type PluginPermission } from './manifest.js';
import { integrationRegistries, integrationRequestIdentity } from './integration-host.js';
import { currentPluginOwnerUserId, runPluginRequest } from './als.js';
import { dbApi } from '../db.js';
import { startPluginWorkflowTriggers } from '../workflows/plugin-triggers.js';
import type { PluginReceivedBusinessEvent } from './integration-types.js';

const PUBLISHER = 'event-publisher';
const LISTENER = 'event-listener';
const EVENT = `${PUBLISHER}:mail.received@1`;

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  await integrationRegistries.listeners.idle();
  for (const stop of cleanup.splice(0).reverse()) await stop();
});

async function load(id: string, permissions: PluginPermission[], listens?: string[]) {
  const root = new Context();
  let ctx!: Context;
  const fiber = await root.plugin({ name: id, apply(inner: Context) { ctx = inner; } });
  let disposed = false;
  const dispose = async () => { if (disposed) return; disposed = true; await fiber.dispose(); };
  cleanup.push(dispose);
  const result = readManifest({ timon: { id, apiVersion: 22, permissions, ...(listens ? { listens } : {}) } });
  assert.ok(result.ok, result.ok ? '' : result.message);
  return { plugin: createPluginContext(ctx, { manifest: result.manifest, version: '1.0.0' }, daemonHost(root)), dispose };
}

async function publisher() {
  cleanup.push(startPluginWorkflowTriggers(false));
  const loaded = await load(PUBLISHER, ['events:register', 'events:publish']);
  return { ...loaded, register: () => loaded.plugin.businessEvents.register({ name: 'mail.received', version: 1, payloadSchema: z.object({ subject: z.string() }) }) };
}
const listener = () => load(LISTENER, ['events:listen'], [EVENT]);

function account(plugins: string[], extra: { isSuperadmin?: boolean } = {}) {
  const id = randomUUID();
  createTestAccount(dbApi, { id, email: `${id}@example.test`, name: id, passwordHash: 'unused', ...extra });
  grantTestPermissions(dbApi, id, [...plugins.map((plugin) => `plugin:${plugin}`), 'events:publish']);
  return id;
}

async function publishAs(pub: Awaited<ReturnType<typeof publisher>>, owner: string, id: string, subject: string) {
  const runs = await runPluginRequest(integrationRequestIdentity(PUBLISHER, owner),
    () => pub.plugin.businessEvents.publish(EVENT, { id, payload: { subject } }));
  await integrationRegistries.listeners.idle();
  return runs;
}

test('the manifest lists the events listened to, behind a sensitive permission', () => {
  assert.ok((SENSITIVE_PLUGIN_PERMISSIONS as readonly string[]).includes('events:listen'));
  const ok = readManifest({ timon: { id: LISTENER, apiVersion: 22, permissions: ['events:listen'], listens: [EVENT] } });
  assert.ok(ok.ok); assert.deepEqual(ok.manifest.listens, [EVENT]);
  const unpermitted = readManifest({ timon: { id: LISTENER, apiVersion: 22, listens: [EVENT] } });
  assert.ok(!unpermitted.ok); assert.match(unpermitted.message, /events:listen/);
  for (const listens of [['mail.received'], [`${PUBLISHER}:mail.received`], ['Bad:x@1'], [EVENT, EVENT]]) {
    assert.ok(!readManifest({ timon: { id: LISTENER, apiVersion: 22, permissions: ['events:listen'], listens } }).ok, JSON.stringify(listens));
  }
});

test('listening needs the permission and a name the manifest lists', async () => {
  const bare = await load(LISTENER, [], undefined);
  assert.throws(() => bare.plugin.businessEvents.on(EVENT, () => {}), PluginPermissionError);
  await bare.dispose();
  const { plugin } = await listener();
  // Same refusal for an installed publisher's other event and for a plugin that does not exist.
  assert.throws(() => plugin.businessEvents.on(`${PUBLISHER}:mail.sent@1`, () => {}), /does not list this event/);
  assert.throws(() => plugin.businessEvents.on('nobody-here:thing@1', () => {}), /does not list this event/);
  assert.throws(() => plugin.businessEvents.on(EVENT, 'nope' as never), /handler must be a function/);
});

test('a listener subscribed before the publisher registers receives the validated payload in the event account', async () => {
  const { plugin } = await listener();
  const seen: { event: PluginReceivedBusinessEvent; owner: string | null }[] = [];
  plugin.businessEvents.on(EVENT, (event) => { seen.push({ event, owner: currentPluginOwnerUserId(LISTENER) }); });
  const pub = await publisher(); pub.register();
  const alice = account([PUBLISHER, LISTENER]);
  assert.deepEqual(await publishAs(pub, alice, 'm-1', 'hello'), []);
  assert.equal(seen.length, 1);
  const [{ event, owner }] = seen as [typeof seen[number]];
  assert.equal(owner, alice);
  assert.deepEqual({ ...event }, { id: 'm-1', type: EVENT, occurredAt: event.occurredAt, payload: { subject: 'hello' }, identity: { ownerUserId: alice } });
  assert.ok(Object.isFrozen(event.payload));
  // A payload the publisher's schema refuses is never delivered.
  await assert.rejects(publishAs(pub, alice, 'm-2', 42 as never));
  await integrationRegistries.listeners.idle();
  assert.equal(seen.length, 1);
});

test('an event reaches a listener only for an account allowed to use both plugins', async () => {
  const { plugin } = await listener();
  const owners: string[] = [];
  plugin.businessEvents.on(EVENT, (event) => { owners.push(event.identity.ownerUserId); });
  const pub = await publisher(); pub.register();
  const both = account([PUBLISHER, LISTENER]);
  const publisherOnly = account([PUBLISHER]);
  // An administrator holds every plugin, yet gets only the events published for them.
  const admin = account([PUBLISHER], { isSuperadmin: true });
  await publishAs(pub, both, 'a', 'one');
  await publishAs(pub, publisherOnly, 'b', 'two');
  await publishAs(pub, admin, 'c', 'three');
  assert.deepEqual(owners, [both, admin]);
  // The account loses the listener plugin: its events stop at once.
  grantTestPermissions(dbApi, both, [`plugin:${PUBLISHER}`, 'events:publish']);
  await publishAs(pub, both, 'd', 'four');
  assert.deepEqual(owners, [both, admin]);
  // The publisher acting as itself is no account: nothing is delivered.
  await pub.plugin.businessEvents.publish(EVENT, { id: 'e', payload: { subject: 'job' } });
  await integrationRegistries.listeners.idle();
  assert.deepEqual(owners, [both, admin]);
});

test('handlers run one at a time, in order, and a failing one stays the listener failure', async () => {
  const { plugin } = await listener();
  const order: string[] = [];
  let running = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  plugin.businessEvents.on(EVENT, async (event) => {
    running++; assert.equal(running, 1, 'handlers overlapped');
    // The first handler holds the queue until every publication has returned.
    if (event.id === 'first') await gate;
    await new Promise((resolve) => setTimeout(resolve, 2));
    order.push(event.id); running--;
    if (event.id === 'boom') throw new Error('listener broke');
  });
  const pub = await publisher(); pub.register();
  const alice = account([PUBLISHER, LISTENER]);
  const errors: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { errors.push(args); };
  try {
    const publish = (id: string) => runPluginRequest(integrationRequestIdentity(PUBLISHER, alice),
      () => pub.plugin.businessEvents.publish(EVENT, { id, payload: { subject: id } }));
    // Each publication returns before its handler ran: the queue, not the publisher, waits.
    for (const id of ['first', 'boom', 'last']) assert.deepEqual(await publish(id), []);
    assert.deepEqual(order, []);
    release();
    await integrationRegistries.listeners.idle();
  } finally { console.error = original; }
  assert.deepEqual(order, ['first', 'boom', 'last']);
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]![0]), new RegExp(`\\[plugin:${LISTENER}\\]`));
  assert.match(String(errors[0]![1]), /listener broke/);
});

test('unsubscribing or unloading either plugin stops the delivery', async () => {
  const first = await listener();
  const received: string[] = [];
  const stop = first.plugin.businessEvents.on(EVENT, (event) => { received.push(`a:${event.id}`); });
  first.plugin.businessEvents.on(EVENT, (event) => { received.push(`b:${event.id}`); });
  const pub = await publisher(); pub.register();
  const alice = account([PUBLISHER, LISTENER]);
  await publishAs(pub, alice, '1', 'x');
  stop(); stop();
  await publishAs(pub, alice, '2', 'x');
  assert.deepEqual(received, ['a:1', 'b:1', 'b:2']);
  await first.dispose();
  await publishAs(pub, alice, '3', 'x');
  assert.deepEqual(received, ['a:1', 'b:1', 'b:2']);

  // Publisher unloaded while an event waits in the listener's queue: it is dropped.
  const second = await listener();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  second.plugin.businessEvents.on(EVENT, async (event) => { received.push(`c:${event.id}`); if (event.id === '4') await gate; });
  await runPluginRequest(integrationRequestIdentity(PUBLISHER, alice), async () => {
    await pub.plugin.businessEvents.publish(EVENT, { id: '4', payload: { subject: 'x' } });
    await pub.plugin.businessEvents.publish(EVENT, { id: '5', payload: { subject: 'x' } });
  });
  await new Promise((resolve) => setTimeout(resolve, 5));
  await pub.dispose();
  release();
  await integrationRegistries.listeners.idle();
  assert.deepEqual(received.slice(3), ['c:4']);
});
