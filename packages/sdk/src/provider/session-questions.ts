// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * `SessionHost.ask` in and out of the `question` card: what a driver may ask,
 * the form the card is opened with, and the answer read back per question.
 *
 * The conformance bench checks a provider's cards with the same rules the
 * daemon applies. A card refused here does not count towards closing the
 * mission's question channel, a sanction meant for an agent that writes the
 * form itself, not for a provider's translation of it.
 */
import type { SessionAnswer, SessionAskRequest, SessionQuestion } from './types.js';
export declare const SESSION_ASK_MAX_QUESTIONS = 4;
export declare const SESSION_ASK_MIN_OPTIONS = 2;
export declare const SESSION_ASK_MAX_OPTIONS = 4;
/** A plan an agent submits for approval rides in the question's text. */
export declare const SESSION_QUESTION_MAX_CHARS = 8000;
export declare const SESSION_LABEL_MAX_CHARS = 200;
/** Why the card cannot be shown, or `null`. Read by the agent: names the field. */
export declare function askRequestProblem(req: SessionAskRequest): string | null;
/** The plan card's own words (`cards.approvePlan`). The answer is read back by label: they never change with the locale. */
export declare const PLAN_CARD_HEADER = "Plan";
export declare const PLAN_APPROVE_LABEL = "Approve the plan";
export declare const PLAN_APPROVE_DESCRIPTION = "The agent carries it out.";
export declare const PLAN_REJECT_LABEL = "Reject the plan";
export declare const PLAN_REJECT_DESCRIPTION = "The agent does not; say why in the field below.";
/** The `question` card's payload (`ask_user`), fields the card does not know left out. */
export declare function askUserInput(req: SessionAskRequest): {
    questions: Array<Record<string, unknown>>;
};
/** The answers of an allowed card (`updatedInput.answers`), one per question asked, keyed by its text. */
export declare function readSessionAnswers(questions: readonly SessionQuestion[], updatedInput: unknown): Record<string, SessionAnswer>;
