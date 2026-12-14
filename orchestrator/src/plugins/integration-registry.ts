import { redactDeep } from '../secrets/redact.js';
import { callIntegration, integrationId, integrationTimeout, PluginIntegrationError } from './integration-primitives.js';
import type {
  PluginBusinessEvent, PluginBusinessEventDefinition, PluginConnectionField, PluginConnectionSecretField, PluginConnectionTypeDefinition, PluginIntegrationDefinition, PluginIntegrationSchema,
  PluginTransportDefinition, PluginWorkflowExecutorDefinition, PluginWorkflowTriggerDefinition,
} from './integration-types.js';

function schemaSnapshot(schema: PluginIntegrationSchema): PluginIntegrationSchema {
  if (!schema || typeof schema.parse !== 'function') throw new PluginIntegrationError('invalid', 'A parse function is required');
  return Object.freeze({ parse: schema.parse.bind(schema) });
}

function requireFunction(value: unknown, name: string): void {
  if (typeof value !== 'function') throw new PluginIntegrationError('invalid', `${name} must be a function`);
}

/** Host-only lease. Plugins will receive a disposer through the permission facade. */
export type IntegrationRegistration<T> = {
  readonly id: string;
  readonly pluginId: string;
  readonly definition: Readonly<T>;
  readonly signal: AbortSignal;
  invoke<R>(operation: (definition: Readonly<T>, signal: AbortSignal) => R | Promise<R>, options?: {
    signal?: AbortSignal;
    timeoutMs?: number;
    onLateResult?: (value: R) => void | Promise<void>;
    onCleanupError?: (error: unknown) => void;
  }): Promise<R>;
  dispose(): void;
};

/** Each instance is a separate capability; an event cannot replace an executor. */
export class IntegrationRegistry<T extends PluginIntegrationDefinition> {
  readonly #entries = new Map<string, IntegrationRegistration<T>>();
  readonly #listeners = new Set<() => void>();

  constructor(private readonly normalize: (definition: T) => T) {}

  register(pluginId: string, definition: T): IntegrationRegistration<T> {
    if (!definition || typeof definition !== 'object') throw new PluginIntegrationError('invalid', 'Integration definition is required');
    const id = integrationId(pluginId, definition.name, definition.version);
    if (this.#entries.has(id)) throw new PluginIntegrationError('conflict', `Integration ${id} is already registered`);
    const snapshot = Object.freeze(this.normalize(definition));
    const controller = new AbortController();
    const defaultTimeout = integrationTimeout('timeoutMs' in snapshot ? snapshot.timeoutMs as number | undefined : undefined);
    const registration: IntegrationRegistration<T> = Object.freeze({
      id, pluginId, definition: snapshot, signal: controller.signal,
      invoke: <R>(operation: (definition: Readonly<T>, signal: AbortSignal) => R | Promise<R>, options: {
        signal?: AbortSignal; timeoutMs?: number; onLateResult?: (value: R) => void | Promise<void>; onCleanupError?: (error: unknown) => void;
      } = {}) => callIntegration((signal) => operation(snapshot, signal), {
        timeoutMs: options.timeoutMs === undefined ? defaultTimeout : Math.min(defaultTimeout, integrationTimeout(options.timeoutMs)),
        signals: options.signal ? [controller.signal, options.signal] : [controller.signal],
        onLateResult: options.onLateResult,
        onCleanupError: options.onCleanupError,
      }),
      dispose: () => {
        // A disposer retained across reloads must never remove the replacement.
        if (this.#entries.get(id) !== registration) return;
        this.#entries.delete(id);
        controller.abort(new PluginIntegrationError('unloaded', `Integration ${id} was unloaded`));
        this.changed();
      },
    });
    this.#entries.set(id, registration);
    this.changed();
    return registration;
  }

  get(id: string): IntegrationRegistration<T> | undefined { return this.#entries.get(id); }
  list(): readonly IntegrationRegistration<T>[] { return [...this.#entries.values()]; }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  private changed(): void {
    for (const listener of this.#listeners) {
      try { listener(); }
      catch (error) { console.error('[plugins] integration registry listener failed', error); }
    }
  }
}

/** One scope per load generation. Bind dispose to the plugin's Cordis effect. */
export class PluginIntegrationScope {
  readonly #resources = new Set<() => void>();
  #disposed = false;

  constructor(readonly pluginId: string) {
    integrationId(pluginId, 'scope', 1);
  }

  register<T extends PluginIntegrationDefinition>(registry: IntegrationRegistry<T>, definition: T): IntegrationRegistration<T> {
    if (this.#disposed) throw new PluginIntegrationError('unloaded', `Plugin ${this.pluginId} was unloaded`);
    const registration = registry.register(this.pluginId, definition);
    const dispose = () => {
      this.#resources.delete(dispose);
      registration.dispose();
    };
    this.#resources.add(dispose);
    return Object.freeze({ ...registration, dispose });
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const dispose of [...this.#resources].reverse()) dispose();
  }
}

/**
 * What the host knows of a publication beyond the event itself. Never read from
 * the payload: the publisher's call context gives it.
 */
export type BusinessEventOrigin = {
  /** The native trigger whose actions led to this publication, when known: the loop guard of the trigger source. */
  readonly triggerId: string | null;
};

/**
 * One plugin listening to one event name. `deliver` is built by the listener's
 * integration session: it applies the account rules and runs the handler.
 * A host module (the native triggers) may listen to every event with
 * `type: null`; its `pluginId` is then a module name, which no plugin id can be.
 */
export type BusinessEventSubscription = {
  readonly pluginId: string;
  readonly type: string | null;
  deliver(event: PluginBusinessEvent, publisherId: string, signal: AbortSignal, origin: BusinessEventOrigin): Promise<void>;
};

/** Pending deliveries per listening plugin: past this, a slow listener loses events instead of the daemon's memory. */
export const LISTENER_QUEUE_LIMIT = 1000;

type ListenerQueue = { tail: Promise<void>; pending: number };

/**
 * Who listens to which business event. Not a registry of definitions: a
 * subscription names an event that may not be registered yet (the publisher
 * loads later), so nothing here tells a listener whether the publisher exists.
 * Deliveries run one at a time per listening plugin, in publication order, and
 * a failure stays the listener's own.
 */
export class BusinessEventListeners {
  readonly #subscriptions = new Set<BusinessEventSubscription>();
  readonly #queues = new Map<string, ListenerQueue>();

  subscribe(subscription: BusinessEventSubscription): () => void {
    const entry = Object.freeze({ ...subscription });
    this.#subscriptions.add(entry);
    return () => { this.#subscriptions.delete(entry); };
  }

  list(): readonly BusinessEventSubscription[] { return [...this.#subscriptions]; }

  /** Queues the event for every subscription to its name; never throws, never waits for a handler. */
  dispatch(event: PluginBusinessEvent, publisherId: string, publisherSignal: AbortSignal, origin: BusinessEventOrigin = { triggerId: null }): void {
    for (const subscription of this.#subscriptions) {
      if (subscription.type !== null && subscription.type !== event.type) continue;
      const queue = this.#queues.get(subscription.pluginId) ?? { tail: Promise.resolve(), pending: 0 };
      if (queue.pending >= LISTENER_QUEUE_LIMIT) {
        console.error(`[plugin:${subscription.pluginId}] business event listener is behind; dropped ${event.type}`);
        continue;
      }
      queue.pending++;
      this.#queues.set(subscription.pluginId, queue);
      queue.tail = queue.tail.then(async () => {
        // Stopped listening, or the publisher was unloaded, while the event waited.
        if (!this.#subscriptions.has(subscription) || publisherSignal.aborted) return;
        await subscription.deliver(event, publisherId, publisherSignal, origin);
      }).catch((error: unknown) => {
        console.error(`[plugin:${subscription.pluginId}] business event listener failed on ${event.type}:`, redactDeep(error instanceof Error ? error.message : String(error)));
      }).finally(() => {
        if (--queue.pending === 0 && this.#queues.get(subscription.pluginId) === queue) this.#queues.delete(subscription.pluginId);
      });
    }
  }

  /** Resolves once every delivery queued so far has settled. */
  async idle(): Promise<void> {
    while (this.#queues.size) await Promise.all([...this.#queues.values()].map((queue) => queue.tail));
  }
}

const PAYLOAD_FIELD = /^[A-Za-z0-9_-]{1,64}$/;
const payloadFields = new WeakMap<object, readonly string[]>();

/**
 * Top-level payload field names, read once at registration from a schema that
 * exposes them (a Zod object's `shape`). Only the names: what an editor offers
 * as `payload.<field>`, never a validation rule.
 */
function readPayloadFields(schema: unknown): readonly string[] | undefined {
  try {
    const shape = (schema as { shape?: unknown } | null | undefined)?.shape;
    if (!shape || typeof shape !== 'object' || Array.isArray(shape)) return undefined;
    return Object.freeze(Object.keys(shape).filter((key) => PAYLOAD_FIELD.test(key)).slice(0, 64));
  } catch { return undefined; }
}

/** The payload field names of a registered business event, or null when its schema does not tell them. */
export function businessEventPayloadFields(definition: Readonly<PluginBusinessEventDefinition>): readonly string[] | null {
  return payloadFields.get(definition) ?? null;
}

/** Instantiated by the host in S2/S3. Importing the SDK does not create global state. */
export function createIntegrationRegistries() {
  return {
    events: new IntegrationRegistry<PluginBusinessEventDefinition>((definition) => {
      const snapshot = { name: definition.name, version: definition.version, payloadSchema: schemaSnapshot(definition.payloadSchema) };
      const fields = readPayloadFields(definition.payloadSchema);
      if (fields) payloadFields.set(snapshot, fields);
      return snapshot;
    }),
    triggers: new IntegrationRegistry<PluginWorkflowTriggerDefinition>((definition) => {
      requireFunction(definition.start, 'start');
      return {
        name: definition.name, version: definition.version, configSchema: schemaSnapshot(definition.configSchema),
        timeoutMs: integrationTimeout(definition.timeoutMs), start: definition.start.bind(definition),
      };
    }),
    executors: new IntegrationRegistry<PluginWorkflowExecutorDefinition>((definition) => {
      requireFunction(definition.execute, 'execute');
      const ports = definition.outputPorts;
      if (!Array.isArray(ports) || ports.length < 1 || ports.length > 32 || new Set(ports).size !== ports.length
        || ports.some((port) => typeof port !== 'string' || port.length > 80 || !/^[a-z][a-z0-9-]*$/.test(port))) {
        throw new PluginIntegrationError('invalid', 'Executor requires 1 to 32 distinct named output ports');
      }
      return {
        name: definition.name, version: definition.version, configSchema: schemaSnapshot(definition.configSchema),
        timeoutMs: integrationTimeout(definition.timeoutMs), outputPorts: Object.freeze([...ports]),
        execute: definition.execute.bind(definition),
      };
    }),
    transports: new IntegrationRegistry<PluginTransportDefinition>((definition) => {
      requireFunction(definition.receive, 'receive');
      requireFunction(definition.send, 'send');
      return {
        name: definition.name, version: definition.version, configSchema: schemaSnapshot(definition.configSchema),
        timeoutMs: integrationTimeout(definition.timeoutMs),
        receive: definition.receive.bind(definition), send: definition.send.bind(definition),
      };
    }),
    connectionTypes: new IntegrationRegistry<PluginConnectionTypeDefinition>(normalizeConnectionType),
    listeners: new BusinessEventListeners(),
  };
}

const FIELD_KEY = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
function text(value: unknown, max: number, name: string, optional = false): string | undefined {
  if (optional && value === undefined) return undefined;
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new PluginIntegrationError('invalid', `${name} must be a non-empty string of at most ${max} characters`);
  return value;
}
function fieldList<T extends { required?: boolean }>(value: unknown, key: 'key' | 'name', max: number): T[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) throw new PluginIntegrationError('invalid', `At most ${max} connection fields`);
  const seen = new Set<string>();
  return value.map((entry: Record<string, unknown>) => {
    const id = entry?.[key];
    if (typeof id !== 'string' || !FIELD_KEY.test(id) || seen.has(id)) throw new PluginIntegrationError('invalid', 'Invalid or duplicate connection field');
    seen.add(id);
    if (entry.required !== undefined && typeof entry.required !== 'boolean') throw new PluginIntegrationError('invalid', 'Invalid required flag');
    return Object.freeze({
      [key]: id, label: text(entry.label, 80, 'label'), required: entry.required === true,
      ...(key === 'key' && entry.placeholder !== undefined ? { placeholder: text(entry.placeholder, 200, 'placeholder') } : {}),
    }) as unknown as T;
  });
}
function normalizeConnectionType(definition: PluginConnectionTypeDefinition): PluginConnectionTypeDefinition {
  if (definition.test !== undefined) requireFunction(definition.test, 'test');
  return {
    name: definition.name, version: definition.version, configSchema: schemaSnapshot(definition.configSchema),
    label: text(definition.label, 80, 'label')!, description: text(definition.description, 500, 'description', true),
    fields: Object.freeze(fieldList<PluginConnectionField>(definition.fields, 'key', 16)),
    secrets: Object.freeze(fieldList<PluginConnectionSecretField>(definition.secrets, 'name', 8)),
    timeoutMs: integrationTimeout(definition.timeoutMs),
    ...(definition.test ? { test: definition.test.bind(definition) } : {}),
  };
}
