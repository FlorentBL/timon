/**
 * `ctx.google` on the plugin host's side (API 22): the error a plugin
 * receives, the caller scope the host computes, and the seam between the
 * host and the `@timon/google-connector` module that implements it.
 *
 * The module registers its implementation while it runs: switched off (or
 * absent from a composition), every member answers `unavailable` and no
 * plugin reaches a Google account. Events go the other way: the module hands
 * each one with its audience (the plugins granted the account at that
 * moment), the host delivers it, serially per plugin, as the plugin itself.
 */
import type {
  PluginGoogle, PluginGoogleErrorCode, PluginGoogleErrorDetails, PluginGoogleEventKind, PluginGoogleEventMap,
  PluginGoogleScope,
} from './sdk-contract/google.js';
import type { Assert, Equals } from '../type-equality.js';

export type {
  PluginGoogle, PluginGoogleAccount, PluginGoogleAccountChange, PluginGoogleAccountChangedEvent, PluginGoogleConsent,
  PluginGoogleElicitation, PluginGoogleElicitationAnswer, PluginGoogleEndpoint, PluginGoogleErrorCode,
  PluginGoogleErrorDetails, PluginGoogleEventKind, PluginGoogleEventMap, PluginGoogleRetentionDueEvent,
  PluginGoogleScope, PluginGoogleScopeRequest, PluginGoogleService, PluginGoogleToolCall, PluginGoogleToolResult,
} from './sdk-contract/google.js';

/** What `ctx.google` throws: a stable `code`, an English sentence, and `details` for the codes that carry some. */
export class PluginGoogleError extends Error {
  readonly details: PluginGoogleErrorDetails;
  constructor(readonly code: PluginGoogleErrorCode, message: string, details: PluginGoogleErrorDetails = {}) {
    super(message);
    this.name = 'PluginGoogleError';
    this.details = Object.freeze({ ...details });
  }
}

/** Who calls, computed by the host per call: never from the plugin's arguments. */
export type GoogleCallerScope = {
  pluginId: string;
  /** The name a person reads on Timon's consent page: the manifest's `label`, or its id. */
  pluginLabel: string;
  /** The manifest's `google.scopes`. */
  declared: readonly PluginGoogleScope[];
  /**
   * The account the request serves; `null` for the plugin itself (a job, an
   * event handler), which may use every account granted to it.
   */
  ownerUserId: string | null;
  /** A signed-in person made the request (a session or a paired device), not a token. */
  person: boolean;
};

/** The Google kinds of `ctx.events.on`; `PluginGoogleEventKind` spells this list out in the public contract. */
export const PLUGIN_GOOGLE_EVENT_KINDS = Object.freeze(['google.account.changed', 'google.retention.due'] as const);
type _PluginGoogleEventKindsMatchContract = Assert<Equals<(typeof PLUGIN_GOOGLE_EVENT_KINDS)[number], PluginGoogleEventKind>>;

export function isPluginGoogleEventKind(kind: unknown): kind is PluginGoogleEventKind {
  return typeof kind === 'string' && (PLUGIN_GOOGLE_EVENT_KINDS as readonly string[]).includes(kind);
}

export type GooglePluginApi = { open(scope: GoogleCallerScope): PluginGoogle };

let implementation: GooglePluginApi | null = null;

/** The module's implementation, while it runs. Returns the function that withdraws it. */
export function registerGooglePluginApi(api: GooglePluginApi): () => void {
  implementation = api;
  return () => { if (implementation === api) implementation = null; };
}

function unavailable(): never {
  throw new PluginGoogleError('unavailable', 'The Google connector is not running on this Timon.');
}

/**
 * `ctx.google` with the connector off: every member answers `unavailable`.
 * The module hands it out too while the install has no Google client at all.
 */
export function googleOff(): PluginGoogle {
  return {
    accounts: async () => unavailable(),
    account: async () => unavailable(),
    requestScopes: async () => unavailable(),
    callTool: async () => unavailable(),
    answerElicitation: async () => unavailable(),
  };
}

export function googleFor(scope: GoogleCallerScope): PluginGoogle {
  const api = implementation;
  return api ? api.open(scope) : googleOff();
}

type GoogleEvent = PluginGoogleEventMap[PluginGoogleEventKind];
type Handler = (ev: GoogleEvent) => void | Promise<void>;

type Hub = { handlers: Map<PluginGoogleEventKind, Set<Handler>>; queue: GoogleEvent[]; draining: boolean };
const hubs = new Map<string, Hub>();

/**
 * Subscribes a plugin to a Google event kind. Delivery is deferred and serial
 * per plugin; a handler that throws is logged and the next one still runs.
 */
export function subscribePluginGoogleEvent<K extends PluginGoogleEventKind>(
  pluginId: string, kind: K, handler: (ev: PluginGoogleEventMap[K]) => void | Promise<void>,
): () => void {
  let hub = hubs.get(pluginId);
  if (!hub) { hub = { handlers: new Map(), queue: [], draining: false }; hubs.set(pluginId, hub); }
  let set = hub.handlers.get(kind);
  if (!set) { set = new Set(); hub.handlers.set(kind, set); }
  const entry: Handler = (ev) => handler(ev as PluginGoogleEventMap[K]);
  set.add(entry);
  const owned = hub;
  return () => {
    set.delete(entry);
    if ([...owned.handlers.values()].some((s) => s.size) || owned.draining) return;
    if (hubs.get(pluginId) === owned) hubs.delete(pluginId);
  };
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

/** Hands a Google event to the plugins of its audience that listen to its kind. */
export function deliverPluginGoogleEvent(audience: readonly string[], ev: GoogleEvent): void {
  const frozen = Object.freeze({ ...ev });
  for (const pluginId of new Set(audience)) {
    const hub = hubs.get(pluginId);
    if (!hub?.handlers.get(frozen.kind)?.size) continue;
    hub.queue.push(frozen);
    if (!hub.draining) {
      hub.draining = true;
      setImmediate(() => { void drain(pluginId, hub); });
    }
  }
}

/** Tests: no subscriber, no implementation. */
export function resetGooglePluginHostForTests(): void {
  hubs.clear();
  implementation = null;
}
