'use client';

/**
 * How an agent is named on screen: its display name, else its identifier.
 *
 * `agentLabel(agent)` is for a row that carries `display_name` (anything read
 * from `/api/ui/agents`). Many screens only hold an identifier (a mission's
 * agent, a task's assignee, a message's sender): `useAgentLabels()` gives them
 * the same answer from one shared read of the agent list, refreshed when the
 * list changes. No screen writes its own `display_name ?? name`.
 */
import { useSyncExternalStore } from 'react';
import { agentLabel, readAgentDisplayName } from './agent-display-name-rule';
import { AGENTS_CHANGED_EVENT } from './agents-changed';
import { sharedGet } from './shared-read';

export { agentLabel };

export type AgentLabelOf = (name: string) => string;

/** identifier → display name, for the agents that have one. */
let labels: ReadonlyMap<string, string> = new Map();
let labelOf: AgentLabelOf = (name) => name;
const listeners = new Set<() => void>();
let loading = false;
let again = false;
let listening = false;

function publish(next: ReadonlyMap<string, string>): void {
  if (next.size === labels.size && [...next].every(([name, shown]) => labels.get(name) === shown)) return;
  labels = next;
  // A new function per change: it is the snapshot, a memo that depends on it recomputes.
  labelOf = (name) => labels.get(name) ?? name;
  for (const listener of listeners) listener();
}

/** The labels of a list of agent rows: what the store keeps, and what a test builds one from. */
export function agentLabelsOf(agents: readonly { name?: unknown; display_name?: unknown }[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const agent of agents) {
    if (typeof agent?.name !== 'string') continue;
    const shown = readAgentDisplayName(agent.display_name);
    if (shown) out.set(agent.name, shown);
  }
  return out;
}

async function load(): Promise<void> {
  if (loading) { again = true; return; }
  loading = true;
  try {
    const response = await sharedGet('/api/ui/agents');
    if (response.ok) {
      const body = (await response.json()) as { agents?: unknown };
      if (Array.isArray(body.agents)) publish(agentLabelsOf(body.agents as { name?: unknown; display_name?: unknown }[]));
    }
  } catch {
    // Daemon unreachable: every agent shows its identifier, as before it had a display name.
  } finally {
    loading = false;
    if (again) { again = false; void load(); }
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!listening && typeof window !== 'undefined') {
    listening = true;
    window.addEventListener(AGENTS_CHANGED_EVENT, () => void load());
    void load();
  }
  return () => { listeners.delete(listener); };
}

const serverLabelOf: AgentLabelOf = (name) => name;

/** `labelOf(identifier)`: the agent's display name, else the identifier itself (unknown or pseudo senders included). */
export function useAgentLabels(): AgentLabelOf {
  return useSyncExternalStore(subscribe, () => labelOf, () => serverLabelOf);
}

/** The label of one agent known by its identifier. */
export function useAgentLabel(name: string): string {
  return useAgentLabels()(name);
}

/** A screen that just read the agent list hands it over, so its rows and the labels never disagree. */
export function rememberAgentLabels(agents: readonly { name?: unknown; display_name?: unknown }[]): void {
  publish(agentLabelsOf(agents));
}

/** Test seam: back to an empty store. */
export function resetAgentLabelsForTests(): void {
  labels = new Map();
  labelOf = (name) => name;
  loading = false;
  again = false;
}
