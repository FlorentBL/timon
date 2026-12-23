/**
 * The global switch over the claude.ai account connectors (`TIMON_ACCOUNT_CONNECTORS`):
 * the connectors the Claude account brings on its own, which Timon neither declared
 * nor can sign in.
 *
 * `blocked` (the default) and `removed`: no agent loads them, whatever its own
 * settings and whatever Timon has discovered so far. `removed` also takes them out
 * of every list. `allowed` leaves the per-agent settings in charge, and they are
 * never rewritten, so going back to it restores what each agent had.
 */
import { resolve, settingStr } from './settings.js';

export const ACCOUNT_CONNECTORS_SETTING = 'TIMON_ACCOUNT_CONNECTORS';
export const ACCOUNT_CONNECTORS_POLICIES = ['blocked', 'allowed', 'removed'] as const;
export type AccountConnectorsPolicy = (typeof ACCOUNT_CONNECTORS_POLICIES)[number];

export function accountConnectorsPolicy(): AccountConnectorsPolicy {
  const value = settingStr(ACCOUNT_CONNECTORS_SETTING);
  return ACCOUNT_CONNECTORS_POLICIES.find((policy) => policy === value) ?? 'blocked';
}

export function accountConnectorsBlocked(): boolean {
  return accountConnectorsPolicy() !== 'allowed';
}

/** Whether the environment or the config file decides: the screens cannot change it then. */
export function accountConnectorsLocked(): boolean {
  const source = resolve(ACCOUNT_CONNECTORS_SETTING)?.source;
  return source === 'env' || source === 'config';
}

/** Whether a stored server must not be shown anywhere. Only the account's own, only once removed. */
export function isHiddenAccountConnector(server: { source?: string }): boolean {
  return server.source === 'claude_ai' && accountConnectorsPolicy() === 'removed';
}

/**
 * What every launch adds to its environment. Claude Code reads it before it loads
 * the account's connectors; the launches that go through `--settings` also carry
 * `disableClaudeAiConnectors`, but a CLI reached otherwise (an ACP adapter, a
 * `claude` the agent starts from its shell) only reads this.
 */
export function accountConnectorsEnv(): Record<string, string> {
  return accountConnectorsBlocked() ? { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } : {};
}
