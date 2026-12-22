/**
 * The lifecycle of a plugin's account links as that plugin hears it
 * (`ctx.events.on('account_link_*')`, API 33): accepted, declined, revoked,
 * suspended, resumed. The store (`account-links-store.ts`) announces every
 * change on the daemon's bus; this hub hands each one to the plugin holding
 * the link, and to no other: a link names an account and a subject of that
 * plugin only.
 *
 * Delivery is deferred and serial per plugin, outside any request: a handler
 * runs as the plugin itself, and one that throws is logged without stopping
 * the next. A request (`requested`) is not relayed: the plugin made it.
 */
import { bus, type BusEvent } from '../bus.js';
import type { Assert, Equals } from '../type-equality.js';
import type {
  PluginAccountLinkEvent, PluginAccountLinkEventKind, PluginAccountLinkEventMap,
} from './sdk-contract/account-links.js';

export const PLUGIN_ACCOUNT_LINK_EVENT_KINDS = Object.freeze([
  'account_link_accepted', 'account_link_declined', 'account_link_revoked', 'account_link_suspended', 'account_link_resumed',
] as const);
/** `PluginAccountLinkEventKind` spells this list out in the public contract; compilation fails if they part. */
type _AccountLinkEventKindsMatchContract = Assert<Equals<(typeof PLUGIN_ACCOUNT_LINK_EVENT_KINDS)[number], PluginAccountLinkEventKind>>;

export function isPluginAccountLinkEventKind(kind: unknown): kind is PluginAccountLinkEventKind {
  return typeof kind === 'string' && (PLUGIN_ACCOUNT_LINK_EVENT_KINDS as readonly string[]).includes(kind);
}

type Handler = (ev: PluginAccountLinkEvent) => void | Promise<void>;
type Hub = { handlers: Map<PluginAccountLinkEventKind, Set<Handler>>; queue: PluginAccountLinkEvent[]; draining: boolean };
const hubs = new Map<string, Hub>();
let listening = false;

function onBus(ev: BusEvent): void {
  if (ev.kind !== 'account_link' || ev.event === 'requested') return;
  const hub = hubs.get(ev.pluginId);
  const kind = `account_link_${ev.event}` as const;
  if (!hub?.handlers.get(kind)?.size) return;
  hub.queue.push(Object.freeze({ kind, linkId: ev.linkId, userId: ev.userId, subject: ev.subject, reasonCode: ev.reasonCode }));
  if (!hub.draining) {
    hub.draining = true;
    setImmediate(() => { void drain(ev.pluginId, hub); });
  }
}

async function drain(pluginId: string, hub: Hub): Promise<void> {
  try {
    for (let ev = hub.queue.shift(); ev; ev = hub.queue.shift()) {
      for (const handler of [...(hub.handlers.get(ev.kind) ?? [])]) {
        try {
          await handler(ev);
        } catch (err) {
          console.error(`[plugin:${pluginId}] ${ev.kind} handler failed:`, (err as Error).message);
        }
      }
    }
  } finally {
    hub.draining = false;
  }
}

export function subscribePluginAccountLinkEvent<K extends PluginAccountLinkEventKind>(
  pluginId: string, kind: K, handler: (ev: PluginAccountLinkEventMap[K]) => void | Promise<void>,
): () => void {
  if (!listening) {
    bus.on('event', onBus);
    listening = true;
  }
  let hub = hubs.get(pluginId);
  if (!hub) { hub = { handlers: new Map(), queue: [], draining: false }; hubs.set(pluginId, hub); }
  let set = hub.handlers.get(kind);
  if (!set) { set = new Set(); hub.handlers.set(kind, set); }
  const entry: Handler = (ev) => handler(ev as PluginAccountLinkEventMap[K]);
  set.add(entry);
  const owned = hub;
  return () => {
    set.delete(entry);
    if ([...owned.handlers.values()].some((s) => s.size) || owned.draining) return;
    if (hubs.get(pluginId) === owned) hubs.delete(pluginId);
  };
}
