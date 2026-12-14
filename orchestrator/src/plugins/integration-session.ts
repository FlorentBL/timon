import { integrationRegistries, grantIntegrationPermissions, integrationRequestIdentity, assertIntegrationPermission } from './integration-host.js';
import { callIntegration, integrationJson, PluginIntegrationError } from './integration-primitives.js';
import { currentPluginOwnerUserId, currentPluginViewer, pluginCallBySession, runPluginRequest, type PluginRequestIdentity } from './als.js';
import { publishPluginBusinessEvent } from './business-events.js';
import { integrationService } from './integration-runtime.js';
import { PluginIntegrationScope } from './integration-registry.js';
import { viewerAllows } from '../users/surfaces.js';
import { publicUserConnection, UserConnectionError, userConnectionService, type ConnectionActor } from './user-connections.js';
import { ownCreateSchema, ownIdSchema, ownUpdateSchema } from './user-connection-schemas.js';
import { dbApi } from '../db.js';
import { freeAccountAllowed } from '../users/free-access.js';
import type { PluginPermission } from './manifest.js';
import type {
  PluginBusinessEvent, PluginBusinessEventHandler, PluginJsonValue, PluginReceivedBusinessEvent, PluginBusinessEventDefinition, PluginBusinessEventInput, PluginConnectionInput, PluginConnectionPatch, PluginConnectionTypeDefinition, PluginUserConnection,
  PluginConnectionReceipts, PluginConnections, PluginMessagingConnection, PluginTransportDefinition, PluginWorkflowExecutorDefinition, PluginWorkflowTriggerDefinition,
} from './integration-types.js';

/** Internal binding owned by one plugin load; never returned to the plugin. */
export type PluginIntegrationSession = Pick<PluginConnections, 'createOwn' | 'updateOwn' | 'removeOwn'> & {
  dispose(): void;
  registerEvent(definition: PluginBusinessEventDefinition): () => void;
  publishEvent(owner: string, type: string, input: PluginBusinessEventInput, connectionId?: string, namedOwner?: true): Promise<string[]>;
  listenEvent(type: string, handler: PluginBusinessEventHandler): () => void;
  registerTrigger(definition: PluginWorkflowTriggerDefinition): () => void;
  registerExecutor(definition: PluginWorkflowExecutorDefinition): () => void;
  registerTransport(definition: PluginTransportDefinition): () => void;
  createConnection(owner: string, input: PluginConnectionInput): Promise<PluginMessagingConnection>;
  getConnection(owner: string, id: string): PluginMessagingConnection | undefined;
  listConnections(owner: string): PluginMessagingConnection[];
  connectionReceipts(owner: string, id: string, options: unknown): PluginConnectionReceipts;
  updateConnection(owner: string, id: string, patch: PluginConnectionPatch): Promise<PluginMessagingConnection>;
  registerConnectionType(definition: PluginConnectionTypeDefinition): () => void;
  listUserConnections(owner: string): PluginUserConnection[];
  userConnectionSecret(owner: string, id: string, name: string): string | undefined;
};

function deepFreeze(value: PluginJsonValue): PluginJsonValue {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

/**
 * The identity a listener's handler runs in, or `undefined` when the event must
 * not reach it. The account comes from the published event, which the host
 * stamped, never from its payload. It must still be an active account allowed
 * to use the publisher AND the listener: a plugin's own job identity is no
 * account, and an administrator gets no other account's events either, since
 * the identity is the event's account and never the one holding the listener.
 */
function listenerIdentity(listenerId: string, publisherId: string, event: PluginBusinessEvent): PluginRequestIdentity | undefined {
  const owner = event.identity.ownerUserId;
  if (typeof owner !== 'string' || owner.startsWith('plugin:')) return undefined;
  try {
    integrationRequestIdentity(publisherId, owner);
    return integrationRequestIdentity(listenerId, owner);
  } catch { return undefined; }
}

function eventOwnerIdentity(pluginId: string, owner: string, namedOwner?: true): PluginRequestIdentity {
  if (!namedOwner) return integrationRequestIdentity(pluginId, owner);
  try {
    const identity = integrationRequestIdentity(pluginId, owner);
    if (identity.user) return identity;
  } catch {
    // Refuse unknown, disabled and inaccessible accounts with the same message.
  }
  throw new Error('Business event owner is unavailable');
}

export type PluginIntegrationSessionOptions = {
  /** Full event names the manifest lists in `listens`. */
  listens?: readonly string[];
};

export function openIntegrationSession(
  pluginId: string, permissions: readonly PluginPermission[], options: PluginIntegrationSessionOptions = {},
): PluginIntegrationSession {
  const revoke = grantIntegrationPermissions(pluginId, permissions);
  const scope = new PluginIntegrationScope(pluginId);
  const grants = new Set(permissions);
  const listens = new Set(options.listens ?? []);
  const subscriptions = new Set<() => void>();
  const unloaded = new AbortController();
  let disposed = false;
  const assert = (permission: PluginPermission) => {
    if (disposed) throw new Error('Plugin integration session was unloaded');
    if (!grants.has(permission)) throw new Error(`Plugin ${pluginId} lacks ${permission}`);
  };
  const writeActor = (): ConnectionActor => {
    assert('connections:users:write');
    const owner = currentPluginOwnerUserId(pluginId);
    const viewer = currentPluginViewer(pluginId);
    const user = pluginCallBySession() && owner ? dbApi.getUserById(owner) : undefined;
    if (!user?.is_superadmin || user.status !== 'active' || !viewer?.isSuperadmin || viewer.id !== user.id || !freeAccountAllowed(user.id)) {
      throw new UserConnectionError(403, 'A superadmin browser session is required');
    }
    return { userId: user.id, isAdmin: true, pluginId };
  };
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const stop of [...subscriptions]) stop();
      unloaded.abort(new PluginIntegrationError('unloaded', `Plugin ${pluginId} was unloaded`));
      revoke(); scope.dispose();
    },
    registerEvent(definition) { assert('events:register'); return scope.register(integrationRegistries.events, definition).dispose; },
    listenEvent(type, handler) {
      assert('events:listen');
      // The same refusal whether or not the publisher is installed: it says nothing about it.
      if (typeof type !== 'string' || !listens.has(type)) throw new Error(`Plugin ${pluginId} does not list this event in \`listens\``);
      if (typeof handler !== 'function') throw new PluginIntegrationError('invalid', 'handler must be a function');
      const remove = integrationRegistries.listeners.subscribe({
        pluginId, type,
        async deliver(event, publisherId, publisherSignal) {
          if (disposed) return;
          assertIntegrationPermission(pluginId, 'events:listen');
          const identity = listenerIdentity(pluginId, publisherId, event);
          if (!identity) return;
          const received: PluginReceivedBusinessEvent = Object.freeze({
            id: event.id, type: event.type, occurredAt: event.occurredAt,
            // A copy per listener: one listener cannot change what the next one reads.
            payload: deepFreeze(structuredClone(event.payload)),
            identity: Object.freeze({ ownerUserId: identity.ownerUserId! }),
          });
          if (publisherSignal.aborted) return;
          // Bounded: a handler that never settles must not hold this plugin's queue forever.
          // A running handler finishes even if the publisher unloads; this plugin's unload cuts it.
          try { await callIntegration(() => runPluginRequest(identity, () => handler(received)), { signals: [unloaded.signal] }); }
          catch (error) { if (!unloaded.signal.aborted) throw error; }
        },
      });
      let active = true;
      const stop = () => {
        if (!active) return;
        active = false;
        subscriptions.delete(stop);
        remove();
      };
      subscriptions.add(stop);
      return stop;
    },
    async publishEvent(owner, type, input, connectionId, namedOwner) {
      const authorize = () => {
        assert('events:publish');
        if (namedOwner) assert('events:publish:users');
        const identity = eventOwnerIdentity(pluginId, owner, namedOwner);
        if (owner !== `plugin:${pluginId}` && !viewerAllows(identity.viewer, 'events:publish')) throw new Error('Owner lacks events:publish');
        if (connectionId !== undefined && !integrationService().get(pluginId, owner, connectionId)?.enabled) throw new Error('Connection unavailable for this owner');
        return identity;
      };
      return publishPluginBusinessEvent(pluginId, type, owner, input, connectionId, authorize);
    },
    registerTrigger(definition) { assert('workflows:triggers:register'); return scope.register(integrationRegistries.triggers, definition).dispose; },
    registerExecutor(definition) { assert('workflows:executors:register'); return scope.register(integrationRegistries.executors, definition).dispose; },
    registerTransport(definition) { assert('transports:register'); return scope.register(integrationRegistries.transports, definition).dispose; },
    async createConnection(owner, input) { assert('connections:write'); return integrationService().create(pluginId, owner, input); },
    getConnection(owner, id) { assert('connections:read'); return integrationService().get(pluginId, owner, id); },
    listConnections(owner) { assert('connections:read'); return integrationService().list(pluginId, owner); },
    connectionReceipts(owner, id, options) { assert('connections:read'); return integrationService().receipts(pluginId, owner, id, options); },
    async updateConnection(owner, id, patch) { assert('connections:write'); return integrationService().update(pluginId, owner, id, patch); },
    registerConnectionType(definition) { assert('connections:register'); return scope.register(integrationRegistries.connectionTypes, definition).dispose; },
    async createOwn(type, input) {
      const actor = writeActor();
      const result = ownCreateSchema.safeParse(integrationJson([type, input]));
      if (!result.success) throw new UserConnectionError(400, 'Invalid connection payload');
      const [qualified, { ownerUserId, ...body }] = result.data;
      if (ownerUserId !== undefined && ownerUserId !== actor.userId) throw new UserConnectionError(403, 'Connection owner mismatch');
      return publicUserConnection(await userConnectionService().create(actor, { ...body, type: qualified }));
    },
    async updateOwn(id, patch) {
      const actor = writeActor();
      const result = ownUpdateSchema.safeParse(integrationJson([id, patch]));
      if (!result.success) throw new UserConnectionError(400, 'Invalid connection payload');
      return publicUserConnection(await userConnectionService().update(actor, ...result.data));
    },
    async removeOwn(id) {
      const actor = writeActor();
      const result = ownIdSchema.safeParse(id);
      if (!result.success) throw new UserConnectionError(400, 'Invalid connection id');
      userConnectionService().remove(actor, result.data);
    },
    listUserConnections(owner) { assert('connections:users:read'); return userConnectionService().forUser(pluginId, owner); },
    userConnectionSecret(owner, id, name) { assert('connections:users:read'); return userConnectionService().secret(pluginId, owner, id, name); },
  };
}
