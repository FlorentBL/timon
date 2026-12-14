// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * What a model's thinking looks like: the kinds of control it can offer, how
 * one is declared by hand, and what is known of it.
 */
/** One way of setting a model's thinking. */
export type ReasoningControl = 
/** Graded levels, in the model's own vocabulary (`none` means off). */
{
    type: 'levels';
    values: string[];
}
/** A budget of thinking tokens, within bounds when known. */
 | {
    type: 'budget';
    min?: number;
    max?: number;
}
/** Thinking switched on or off. */
 | {
    type: 'toggle';
};
/** What is known of a model's thinking, and where it comes from. */
export type ModelReasoning = {
    source: 'declared' | 'agent' | 'catalog';
    /** False: the model does not think at all. True with no `controls`: it thinks
     *  and nothing sets it. */
    thinks: boolean;
    controls: ReasoningControl[];
    /** The models.dev entry that answered (`provider/model`), source `catalog` only. */
    catalogEntry?: string;
};
/**
 * A control declared by hand on a model, for what levels cannot say: a budget,
 * a switch, or a model that does not think. Levels are declared with
 * `supportedReasoningLevels`, which the agent editor and every dialect already
 * read, so they are not repeated here.
 */
export type DeclaredReasoningControl = {
    type: 'budget';
    min?: number;
    max?: number;
} | {
    type: 'toggle';
} | {
    type: 'none';
};
