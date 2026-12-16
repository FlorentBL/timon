/**
 * Confirmations Google asks the person for during a plugin's `v1` call
 * (`elicitation/create`: send this mail? delete this event?).
 *
 * Invariants, each tested:
 *  - nobody to ask (an unattended call, or no handler to show it) → `decline`
 *    at once, Google never waits;
 *  - `accept` only comes from `answerPluginGoogleElicitation` with `person`
 *    set (a signed-in person's request, never a token, a job or a mission),
 *    naming THIS confirmation's id, by the account's owner. The plugin's
 *    handler only shows the request: what it returns is ignored;
 *  - a confirmation nobody answers is cancelled after the elicitation delay;
 *    an aborted call cancels its pending one.
 *
 * Kept in memory, like the daemon's other cards: a restart drops them, and
 * the call waiting on them dies with it.
 */
import { randomUUID } from 'node:crypto';
import { settingNum } from '../../settings.js';
import type { PluginGoogleElicitation, PluginGoogleElicitationAnswer, PluginGoogleService } from '../../plugins/sdk-contract/google.js';
import type { McpElicitAnswer, McpElicitRequest } from './mcp-call.js';

const DEFAULT_TIMEOUT_MS = 15 * 60_000;

/** The same delay as the daemon's own confirmation cards, set on the same settings line. */
function timeoutMs(): number {
  const v = settingNum('TIMON_ELICITATION_TIMEOUT_MS');
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_TIMEOUT_MS;
}

type Pending = {
  pluginId: string;
  /** Who may accept: the account's owner; null = an account connected before accounts existed. */
  ownerUserId: string | null;
  fields: ReadonlySet<string> | null;
  settle: (answer: McpElicitAnswer) => void;
};

const pending = new Map<string, Pending>();

export type OpenElicitation = {
  pluginId: string;
  account: string;
  server: PluginGoogleService;
  tool: string;
  ownerUserId: string | null;
  /** Someone can confirm: a person's request, or an attended mission. */
  attended: boolean;
  handler: ((request: PluginGoogleElicitation) => void | Promise<void>) | undefined;
  signal?: AbortSignal;
};

/** The property names a form asks for, or null when it is not a flat object schema. */
function fieldsOf(schema: Record<string, unknown> | null): ReadonlySet<string> | null {
  const props = schema?.properties;
  if (typeof props !== 'object' || props === null || Array.isArray(props)) return null;
  return new Set(Object.keys(props));
}

/** Waits for the person's answer to one confirmation, or declines it at once when nobody can give one. */
export function openPluginGoogleElicitation(input: OpenElicitation, request: McpElicitRequest): Promise<McpElicitAnswer> {
  if (!input.attended || !input.handler) return Promise.resolve({ action: 'decline' });
  if (input.signal?.aborted) return Promise.resolve({ action: 'cancel' });
  const id = randomUUID();
  const expiresAt = Date.now() + timeoutMs();
  return new Promise<McpElicitAnswer>((resolve) => {
    let done = false;
    const settle = (answer: McpElicitAnswer): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', onAbort);
      pending.delete(id);
      resolve(answer);
    };
    const onAbort = (): void => settle({ action: 'cancel' });
    const timer = setTimeout(() => settle({ action: 'cancel' }), expiresAt - Date.now());
    timer.unref?.();
    input.signal?.addEventListener('abort', onAbort, { once: true });
    pending.set(id, { pluginId: input.pluginId, ownerUserId: input.ownerUserId, fields: fieldsOf(request.requestedSchema), settle });
    const view: PluginGoogleElicitation = Object.freeze({
      id, account: input.account, server: input.server, tool: input.tool, message: request.message, mode: request.mode,
      requestedSchema: request.requestedSchema ? Object.freeze({ ...request.requestedSchema }) : null,
      url: request.url, expiresAt,
    });
    // The handler shows the request; its result, or its failure, decides nothing but a decline.
    Promise.resolve()
      .then(() => input.handler?.(view))
      .catch((err: unknown) => {
        console.warn(`[google-connector] plugin ${input.pluginId} could not show a confirmation (${(err as Error).name})`);
        settle({ action: 'decline' });
      });
  });
}

export type AnswerCaller = { pluginId: string; person: boolean; userId: string | null };

const VALUE_OK = (v: unknown): boolean => typeof v === 'string' || typeof v === 'boolean'
  || (typeof v === 'number' && Number.isFinite(v)) || (Array.isArray(v) && v.every((x) => typeof x === 'string'));

/**
 * The person's answer. `false` when the confirmation is closed, unknown,
 * another plugin's, or someone else's; an `accept` without a person behind
 * the request also answers `false` and leaves the confirmation open.
 */
export function answerPluginGoogleElicitation(id: string, answer: PluginGoogleElicitationAnswer, caller: AnswerCaller): boolean {
  const entry = pending.get(id);
  if (!entry || entry.pluginId !== caller.pluginId) return false;
  if (entry.ownerUserId !== null && entry.ownerUserId !== caller.userId) return false;
  if (answer.action !== 'accept') {
    entry.settle({ action: answer.action });
    return true;
  }
  if (!caller.person) return false;
  const content = answer.content ?? {};
  for (const [name, value] of Object.entries(content)) {
    if (!VALUE_OK(value) || (entry.fields && !entry.fields.has(name))) return false;
  }
  entry.settle({ action: 'accept', ...(answer.content ? { content: { ...content } } : {}) });
  return true;
}

/** Tests: the confirmations waiting. */
export function pendingPluginGoogleElicitationsForTests(): string[] {
  return [...pending.keys()];
}
