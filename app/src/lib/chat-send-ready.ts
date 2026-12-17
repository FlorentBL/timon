/**
 * When a chat may send. The composer takes keys from its first paint (the
 * early draft), but a message sent before the conversation is resolved used
 * to start a NEW mission: the bound one was not known yet, so `send` spawned
 * one instead of writing into the conversation the URL names.
 *
 * Ready means both:
 *  - the opening bind of this chat has settled (bound, fresh, or nothing to
 *    bind), for the conversation it was opened on;
 *  - the agent who would answer has been read back from the active machine
 *    (`/api/ui/agents/:id`, relayed with that machine's account): the spawn
 *    takes its backend and model from there.
 */
export type ChatSendState = {
  /** The conversation the chat was opened on: host agent and requested mission. */
  opening: string;
  /** The opening whose bind settled last, `null` before the first. */
  settled: string | null;
  /** The agent the next turn goes to. */
  agentId: string;
  /** The agent whose details were read last, `null` before the first read. */
  agentReadFor: string | null;
};

export function chatSendReady(state: ChatSendState): boolean {
  return state.settled === state.opening && state.agentId !== '' && state.agentReadFor === state.agentId;
}

/** The opening a chat binds: its host agent and the mission it asks for. */
export function chatOpening(hostAgentId: string, missionParam: string | null): string {
  return `${hostAgentId}\u0000${missionParam ?? ''}`;
}
