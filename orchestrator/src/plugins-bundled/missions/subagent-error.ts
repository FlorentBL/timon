/** A refusal or failure of a subagent call: its HTTP status, a stable code and a message safe to return. */
export class SubagentError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
