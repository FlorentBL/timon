/**
 * The `event` source, for plugin business events: a trigger whose event is a
 * full name (`timon-mail:mail.received@1`) fires when that plugin publishes it.
 *
 * Delivery is no second bus: the source listens through the business event
 * listeners (`integrationRegistries.listeners`), the path a plugin's
 * `ctx.businessEvents.on` takes, after the publication's workflows, queued.
 * Nothing is cached per event name, so a plugin switched off then on again is
 * heard again without the trigger being saved again.
 *
 * Rules a single trigger's test would not show:
 *  - account: a trigger fires only on publications made for its own account,
 *    and only while that account may use the publishing plugin. A superadmin's
 *    trigger is no exception, unlike the built-in events: every other consumer
 *    of a business event (the workflows, the listening plugins) only gets its
 *    own account's, and a plugin's events are that account's data (its mail,
 *    its tickets), not activity on a board the superadmin administers;
 *  - data: the trigger receives `{ event, id, payload }`, the payload as the
 *    publisher's schema validated it. It is untrusted: a task made from it
 *    carries the same notice as a webhook's;
 *  - duplicates: the publisher's event id is the delivery id, as a webhook's;
 *  - loops: a publication traced back to a trigger's output (origin.ts) obeys
 *    the built-in events' rule: nothing fires when it came from an event
 *    trigger, and never the trigger it came from.
 */
import { integrationRegistries, integrationRequestIdentity } from '../plugins/integration-host.js';
import { parseIntegrationId } from '../plugins/integration-primitives.js';
import { businessEventPayloadFields, type BusinessEventOrigin } from '../plugins/integration-registry.js';
import type { PluginBusinessEvent } from '../plugins/integration-types.js';
import { PLUGIN_OWNER_PREFIX } from '../users/api-tokens.js';
import { fireTrigger } from './engine.js';
import { rateLimiter } from './limiter.js';
import { DEFAULT_RATE_LIMIT, isBusinessEventName } from './schema.js';
import { getTriggerRow, listEnabledTriggers, recordDelivery, type TriggerRow } from './store.js';

/** The source's name among the listeners: a module name, which no plugin id can be. */
export const BUSINESS_EVENT_SOURCE = '@timon/triggers';

/** The account a publication was made for, while it may use the publisher; else null. */
function accountOf(event: PluginBusinessEvent, publisherId: string): string | null {
  const owner: unknown = event.identity?.ownerUserId;
  // A plugin's own job identity is no account: no trigger belongs to it.
  if (typeof owner !== 'string' || owner.startsWith(PLUGIN_OWNER_PREFIX)) return null;
  try {
    integrationRequestIdentity(publisherId, owner);
    return owner;
  } catch {
    return null;
  }
}

export type BusinessEventDelivery = (event: PluginBusinessEvent, publisherId: string, origin: BusinessEventOrigin) => void;

export function createBusinessEventDelivery(allow = rateLimiter()): BusinessEventDelivery {
  return (event, publisherId, origin) => {
    const owner = accountOf(event, publisherId);
    if (!owner) return;
    if (origin.triggerId && getTriggerRow(origin.triggerId)?.source === 'event') return;
    const body = { event: event.type, id: event.id, payload: event.payload };
    for (const trigger of listEnabledTriggers('event')) {
      if (trigger.source !== 'event' || trigger.config.event !== event.type) continue;
      if (trigger.ownerUserId !== owner || origin.triggerId === trigger.id) continue;
      if (!allow([{ key: `trigger:${trigger.id}`, max: trigger.config.rate_limit ?? DEFAULT_RATE_LIMIT }])) {
        recordDelivery({ triggerId: trigger.id, status: 'error', reason: 'rate limited', deliveryKey: event.id });
        continue;
      }
      try {
        // A copy per trigger: a burst held for coalescing keeps its own.
        fireTrigger(trigger, { body: structuredClone(body), headers: {} }, { deliveryKey: event.id });
      } catch (err) {
        recordDelivery({ triggerId: trigger.id, status: 'error', reason: (err as Error).message, deliveryKey: event.id });
      }
    }
  };
}

/** Listens to every business event for the triggers; returns the function that stops. */
export function startBusinessEventSource(deliver: BusinessEventDelivery = createBusinessEventDelivery()): () => void {
  return integrationRegistries.listeners.subscribe({
    pluginId: BUSINESS_EVENT_SOURCE,
    type: null,
    async deliver(event, publisherId, _signal, origin) { deliver(event, publisherId, origin); },
  });
}

/**
 * Why an event trigger on a plugin event cannot fire right now, or null:
 * `event_not_registered` (its plugin is off, missing, or no longer publishes
 * it), `owner_not_an_account` (a plugin's own trigger: publications are made
 * for accounts) or `owner_cannot_use_plugin`. A code, for the interface to word.
 */
export type EventTriggerUnavailable = 'event_not_registered' | 'owner_not_an_account' | 'owner_cannot_use_plugin';

export function eventTriggerUnavailable(row: Pick<TriggerRow, 'source' | 'config' | 'owner_user_id'>): EventTriggerUnavailable | null {
  if (row.source !== 'event') return null;
  let event: unknown;
  try { event = (JSON.parse(row.config) as { event?: unknown }).event; } catch { return null; }
  if (!isBusinessEventName(event)) return null;
  if (!integrationRegistries.events.get(event)) return 'event_not_registered';
  const owner = row.owner_user_id;
  if (!owner || owner.startsWith(PLUGIN_OWNER_PREFIX)) return 'owner_not_an_account';
  try {
    integrationRequestIdentity(parseIntegrationId(event)!.pluginId, owner);
    return null;
  } catch {
    return 'owner_cannot_use_plugin';
  }
}

export type BusinessEventInfo = {
  /** Full name, what an event trigger's `config.event` holds. */
  event: string;
  plugin: string;
  name: string;
  version: number;
  /** Top-level payload fields (`payload.<field>`), when the publisher's schema tells them; else null. */
  fields: string[] | null;
};

/** The business events registered now, of the plugins `mayUse` lets through, by full name. */
export function listBusinessEvents(mayUse: (pluginId: string) => boolean): BusinessEventInfo[] {
  return integrationRegistries.events.list()
    .filter((lease) => mayUse(lease.pluginId))
    .map((lease) => {
      const fields = businessEventPayloadFields(lease.definition);
      return {
        event: lease.id, plugin: lease.pluginId, name: lease.definition.name, version: lease.definition.version,
        fields: fields ? [...fields] : null,
      };
    })
    .sort((a, b) => a.event.localeCompare(b.event));
}
