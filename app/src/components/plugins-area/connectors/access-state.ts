'use client';

/**
 * What a window chooses before it writes: who gets the server it adds or
 * connects. All of Timon when the account may say so, chosen agents otherwise;
 * nothing to choose for one who does not manage agents.
 */
import { useCallback, useEffect, useState } from 'react';
import { useScopeRights, type ScopeRights } from './access';
import { assignServer, fetchAgents, setServerScope } from './api';
import { assignable, type AgentRef } from './model';

export type AccessChoice = {
  rights: ScopeRights;
  mode: 'all' | 'some';
  setMode: (mode: 'all' | 'some') => void;
  agents: AgentRef[] | null;
  failed: boolean;
  chosen: ReadonlySet<string>;
  choose: (names: string[], on: boolean) => void;
  /** Whether the choice is complete: chosen agents needs one, unless there is none to choose. */
  ready: boolean;
  /** Writes the choice on the server `id`; returns what was refused, worded. */
  apply: (id: string) => Promise<string[]>;
};

export function useAccessChoice(asked: boolean): AccessChoice {
  const rights = useScopeRights();
  const [picked, setPicked] = useState<'all' | 'some' | null>(null);
  const [agents, setAgents] = useState<AgentRef[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set());
  const listing = asked && rights.some;

  useEffect(() => {
    if (!listing) return;
    let alive = true;
    fetchAgents().then(
      (list) => { if (alive) setAgents(assignable(list)); },
      () => { if (alive) setFailed(true); },
    );
    return () => { alive = false; };
  }, [listing]);

  const mode = rights.all ? picked ?? 'all' : 'some';
  const choose = useCallback((names: string[], on: boolean): void => setChosen((current) => {
    const next = new Set(current);
    for (const name of names) if (on) next.add(name); else next.delete(name);
    return next;
  }), []);

  return {
    rights,
    mode,
    setMode: setPicked,
    agents,
    failed,
    chosen,
    choose,
    ready: !listing || mode === 'all' || chosen.size > 0 || failed || agents?.length === 0,
    apply: async (id) => {
      if (!listing) return [];
      if (mode === 'all') {
        await setServerScope(id, 'all');
        return [];
      }
      return agents ? assignServer(id, agents.map((agent) => agent.name), chosen) : [];
    },
  };
}
