import { runPluginRequest, type PluginRequestIdentity } from './als.js';
import { integrationRegistries, integrationRequestIdentity } from './integration-host.js';
import { integrationJson, parseIntegrationValue, PluginIntegrationError } from './integration-primitives.js';
import type { PluginBusinessEvent, PluginBusinessEventInput } from './integration-types.js';
import { currentTriggerOrigin } from '../triggers/origin.js';

export function eventInput(value: PluginBusinessEventInput): Required<PluginBusinessEventInput> {
  const parsed = integrationJson(value);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
    || typeof parsed.id !== 'string' || !parsed.id.trim() || parsed.id.length > 256 || !Object.hasOwn(parsed, 'payload')) {
    throw new PluginIntegrationError('invalid', 'Event requires a stable id and JSON payload');
  }
  const occurredAt = parsed.occurredAt === undefined ? Date.now() : parsed.occurredAt;
  if (typeof occurredAt !== 'number' || !Number.isSafeInteger(occurredAt) || occurredAt < 0) {
    throw new PluginIntegrationError('invalid', 'Invalid event timestamp');
  }
  return { id: parsed.id, payload: parsed.payload!, occurredAt };
}

/** Publish with the account resolved by the host facade. */
export async function publishPluginBusinessEvent(
  pluginId: string, type: string, ownerUserId: string, input: PluginBusinessEventInput, connectionId?: string, authorize?: () => PluginRequestIdentity,
): Promise<string[]> {
  const { deliverBusinessEventToWorkflows } = await import('../workflows/plugin-triggers.js');
  authorize?.();
  const lease = integrationRegistries.events.get(type);
  if (!lease || lease.pluginId !== pluginId) throw new Error('Business event is unavailable or belongs to another plugin');
  if (connectionId !== undefined && (typeof connectionId !== 'string' || !connectionId.trim() || connectionId.length > 256)) {
    throw new PluginIntegrationError('invalid', 'Invalid connection id');
  }
  const currentIdentity = () => authorize?.() ?? integrationRequestIdentity(pluginId, ownerUserId);
  const event = await lease.invoke((definition) => runPluginRequest(currentIdentity(), () => {
    const value = eventInput(input);
    return {
      ...value, type: lease.id, payload: parseIntegrationValue(definition.payloadSchema, value.payload),
      identity: { ownerUserId }, ...(connectionId === undefined ? {} : { connectionId }),
    } satisfies PluginBusinessEvent;
  }));
  if (lease.signal.aborted) throw new Error('Business event publisher was unloaded');
  currentIdentity();
  try {
    return deliverBusinessEventToWorkflows(event);
  } finally {
    // Listeners and native triggers still receive an event if a workflow fails.
    integrationRegistries.listeners.dispatch(event, pluginId, lease.signal, { triggerId: currentTriggerOrigin() });
  }
}
