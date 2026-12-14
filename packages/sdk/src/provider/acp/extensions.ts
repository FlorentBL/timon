// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * An ACP agent's OWN blocking requests: methods
 * outside the protocol that the agent sends and then waits on — Cursor's
 * `cursor/ask_question` and `cursor/create_plan`. Without a hook, the transport
 * answers "method not found" and what the agent does next is its own guess.
 *
 * The provider names each method it handles (`AcpAgentSpec.extensionRequests`)
 * and translates it, both ways, with the cards the daemon lends it: a question
 * card, or a plan put to the person for approval. Which card, which words, which
 * reply shape: the provider's. The card, its rules (an unattended mission never
 * asks a person), its life (retired when the agent stops waiting) and the reply
 * on the wire: the daemon's. Nothing here names an agent.
 *
 * Types, validation and the card adapter over `SessionHost.ask`, so the
 * conformance bench runs the same code a mission does.
 */
import type { SessionHost } from '../types.js';
import type { PLAN_APPROVE_LABEL, PLAN_REJECT_LABEL } from '../session-questions.js';
/** One question of a card, with the ids the agent uses for it and its options. */
export type AcpCardQuestion = {
    /** The agent's id of the question: the answer comes back under it. */
    readonly id: string;
    /** The text shown (line breaks kept). Distinct texts within a card. */
    readonly question: string;
    readonly header?: string;
    /** 2 to 4, distinct ids and labels; absent or empty = free text. */
    readonly options?: readonly AcpCardOption[];
    readonly multiSelect?: boolean;
    readonly placeholder?: string;
};
export type AcpCardOption = {
    /** The agent's id of the option: what `selected` holds. */
    readonly id: string;
    readonly label: string;
    readonly description?: string;
};
/** One question's answer: the ids of the options picked, and the text typed (`null` when none). */
export type AcpCardAnswer = {
    readonly selected: readonly string[];
    readonly text: string | null;
};
/** A plan put to the person: a title, the plan itself (plain text or Markdown, line breaks kept) and its steps. */
export type AcpPlanApproval = {
    readonly title: string;
    readonly plan: string;
    readonly steps?: readonly string[];
};
/** `note`: what the person typed beside their verdict, `null` when nothing. */
export type AcpPlanVerdict = {
    readonly approved: boolean;
    readonly note: string | null;
};
/**
 * How a card ended:
 *   - `answered`: the person answered;
 *   - `unanswered`: no answer — they closed it, nobody may be asked on this
 *     mission (an unattended one: `reason` says who to ask instead), the card
 *     could not be shown (`reason` names why) — a sentence written for the agent;
 *   - `cancelled`: the agent stopped waiting (its turn was cancelled, the
 *     session ended); whatever is returned now is not read.
 */
export type AcpCardOutcome<T> = {
    readonly outcome: 'answered';
    readonly value: T;
} | {
    readonly outcome: 'unanswered';
    readonly reason: string;
} | {
    readonly outcome: 'cancelled';
};
/** What a handler is lent: the cards, and the signal of the agent's wait. */
export type AcpExtensionCards = {
    /** Aborted when the agent no longer waits for this request. */
    readonly signal: AbortSignal;
    /** Opens a question card. `id` ties the card to the request (the agent's own call id, when it sends one). */
    ask(questions: readonly AcpCardQuestion[], options?: {
        readonly id?: string | null;
    }): Promise<AcpCardOutcome<Readonly<Record<string, AcpCardAnswer>>>>;
    /** Puts a plan to the person: a card with the plan and two choices, approve or reject, plus a remark. */
    approvePlan(plan: AcpPlanApproval, options?: {
        readonly id?: string | null;
    }): Promise<AcpCardOutcome<AcpPlanVerdict>>;
};
/**
 * Answers one request of the agent. `params` is what the agent sent, unchecked:
 * validate it. The value returned is the JSON-RPC `result`; a throw is answered
 * with a generic internal error (its message never reaches the agent). Return
 * promptly once `cards.signal` aborts: the agent is answered with an error a few
 * seconds later otherwise.
 */
export type AcpExtensionHandler = (params: unknown, cards: AcpExtensionCards) => Promise<unknown>;
export declare const ACP_EXTENSION_METHOD_MAX_CHARS = 120;
/** Why `method` cannot be an extension request a provider handles, or `null`. */
export declare function acpExtensionMethodProblem(method: string): string | null;
/** The labels the plan card offers. Kept as constants: the answer is read back by label (the webview translates them, cf. `askUserInput`). */
export type { PLAN_APPROVE_LABEL, PLAN_REJECT_LABEL };
/**
 * The cards lent to a handler. `ask` is the host's (absent on a host nobody can
 * answer); `signal` is the agent's wait. Never rejects.
 */
export declare function acpExtensionCards(ask: SessionHost['ask'], signal: AbortSignal): AcpExtensionCards;
