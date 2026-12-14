/**
 * The identifier an agent takes from the name a person typed for it.
 *
 * The typed name is the display name: free text. The identifier is the
 * agent's folder and what routes and messages use, so it follows the strict
 * rule (`agent-name-rule.ts`): `toAgentName` keeps the letters of every
 * script and turns the rest into `-`. Two agents cannot share an identifier,
 * not even by case or Unicode normalisation (one folder on Windows and
 * macOS), so a taken one gets `-2`, `-3`…
 */
import { AGENT_NAME_MAX_BYTES, agentNameBytes, agentNameKey, isValidAgentName, toAgentName } from './agent-name-rule';

/** Cuts `base` between code points so that `base + suffix` fits the byte limit. */
function withSuffix(base: string, suffix: string): string {
  let head = base;
  while (agentNameBytes(head) + agentNameBytes(suffix) > AGENT_NAME_MAX_BYTES) {
    head = [...head].slice(0, -1).join('');
  }
  return `${head.replace(/[-.]+$/, '')}${suffix}`;
}

export function deriveAgentIdentifier(displayName: string, taken: readonly string[]): string {
  const base = toAgentName(displayName);
  const used = new Set(taken.map(agentNameKey));
  if (!used.has(agentNameKey(base))) return base;
  for (let n = 2; ; n += 1) {
    const candidate = withSuffix(base, `-${n}`);
    if (isValidAgentName(candidate) && !used.has(agentNameKey(candidate))) return candidate;
  }
}
