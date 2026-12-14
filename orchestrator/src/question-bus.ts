/**
 * Lifecycle of the questions an agent asks the human (`question`, `kanban_plan`
 * — the `ask_user` cards of `permissions.ts` — and the MCP elicitations of
 * `elicitations.ts`), for the readers that are not the conversation: the plugin
 * events `question_pending` / `question_resolved` (forms only).
 *
 * The mission transcript carries `permission_*` events whose payloads are not
 * enough to rebuild a card once it is gone (the resolved one has no questions),
 * and `event` bus kinds are never relayed to a plugin. `permissions.ts` hands
 * this emitter a SNAPSHOT of the card at the moment of the write instead, so a
 * subscriber sees exactly what that write saw — the same reason the TO DO and
 * document events are translated synchronously.
 */
import { EventEmitter } from 'node:events';
import type { DecisionOrigin } from './permissions.js';
import type { ElicitationView } from './elicitations.js';

/** A form the agent opened itself (`ask_user`). */
export type FormQuestionKind = 'question' | 'series_plan';
/** `elicitation`: an MCP server asks the user to confirm or fill in (`elicitations.ts`). */
export type QuestionKind = FormQuestionKind | 'elicitation';

type SnapshotBase = {
  id: string;
  missionId: string;
  agent: string;
  createdAt: number;
  /** When it will be closed for nobody answered; `null` = never. */
  expiresAt: number | null;
};

/** The card as it was when the event happened. `input` is the `ask_user` payload. */
export type FormQuestionSnapshot = Readonly<SnapshotBase & { kind: FormQuestionKind; input: unknown }>;

/** An elicitation as the user sees it: `input` is its `ElicitationView`. Never a
 *  plugin's to answer — a confirmation the MCP server asked of the person. */
export type ElicitationSnapshot = Readonly<SnapshotBase & { kind: 'elicitation'; input: ElicitationView }>;

export type QuestionSnapshot = FormQuestionSnapshot | ElicitationSnapshot;

/** Who closed the card: `user` (account id when known), `plugin` (plugin id), `system`. */
export type QuestionActor = Readonly<{ kind: 'user' | 'plugin' | 'system' | 'unknown'; id: string | null }>;

export type QuestionBusEvent =
  | Readonly<{ type: 'pending'; question: QuestionSnapshot }>
  | Readonly<{
    type: 'resolved';
    question: QuestionSnapshot;
    /** `answered` (the form was sent), `cancelled` (denied or closed), `expired` (nobody answered in time, or nobody waits any more). */
    status: 'answered' | 'cancelled' | 'expired';
    decisionOrigin: DecisionOrigin;
    resolvedBy: QuestionActor;
  }>;

const emitter = new EventEmitter();
emitter.setMaxListeners(0);

export function emitQuestionEvent(ev: QuestionBusEvent): void {
  for (const listener of emitter.listeners('question') as Array<(ev: QuestionBusEvent) => void>) {
    // A subscriber that throws must not break the resolution of the card.
    try { listener(ev); } catch (err) { console.error('[questions] listener failed:', (err as Error).message); }
  }
}

export function onQuestionEvent(listener: (ev: QuestionBusEvent) => void): () => void {
  emitter.on('question', listener);
  return () => { emitter.off('question', listener); };
}
