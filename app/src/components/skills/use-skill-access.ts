'use client';

/**
 * What giving a skill reads: every attachment (the tools other skills already
 * bring included), the agents, and the two grants a write needs. Read again
 * when a skill or an attachment changes.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useMe } from '@/hooks/use-me';
import { actingUser, fetchMe, meCan } from '@/lib/auth';
import type { AttachmentGrants, SkillAttachment } from '@/lib/skill-attachments';
import { attachmentsBySkill, readHolderAgents, type HolderAgent } from '@/lib/skill-holders';
import { onSkillsChanged } from '@/lib/skill-island-content';

export type SkillAccess = {
  status: 'loading' | 'ready' | 'forbidden' | 'failed';
  agents: HolderAgent[];
  bySkill: Map<string, SkillAttachment[]>;
  grants: AttachmentGrants;
  reload: () => Promise<void>;
};

/** `null` for a refusal: the account may not see who holds what. */
async function read(url: string, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(url, { cache: 'no-store', signal });
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new Error(`GET ${url} → ${response.status}`);
  return response.json();
}

export type Attachments = { agents: HolderAgent[]; bySkill: Map<string, SkillAttachment[]> };

/** The agents and every attachment; `null` when this account may not read them. */
export async function loadAttachments(signal?: AbortSignal): Promise<Attachments | null> {
  const [attachments, agents] = await Promise.all([
    read('/api/ui/skill-attachments', signal),
    read('/api/ui/agents', signal),
  ]);
  const rows = (attachments as { attachments?: unknown } | null)?.attachments;
  if (!Array.isArray(rows) || agents === null) return null;
  return { agents: readHolderAgents(agents), bySkill: attachmentsBySkill(rows as SkillAttachment[]) };
}

const NONE: Attachments = { agents: [], bySkill: new Map() };

/** A superadmin session: the operator, alone to change the skills the product ships. */
export function useIsOperator(): boolean {
  return actingUser(useMe())?.is_superadmin === true;
}

/** `wanted` false reads nothing: a skill that cannot be attached has no holders. */
export function useSkillAccess(wanted: boolean): SkillAccess {
  const [state, setState] = useState<{ status: SkillAccess['status']; data: Attachments }>({ status: 'loading', data: NONE });
  const [grants, setGrants] = useState<AttachmentGrants>({ manage: null, privileged: null });

  const reload = useCallback(async () => {
    try {
      const data = await loadAttachments();
      setState(data ? { status: 'ready', data } : { status: 'forbidden', data: NONE });
    } catch {
      setState((current) => ({ ...current, status: 'failed' }));
    }
  }, []);

  useEffect(() => {
    if (!wanted) return undefined;
    let alive = true;
    void reload();
    void fetchMe().then(
      (me) => { if (alive) setGrants({ manage: meCan(me, 'agents:manage'), privileged: meCan(me, 'agents:privileged-config') }); },
      // Unreadable: grey the writes, the route still decides.
      () => { if (alive) setGrants({ manage: false, privileged: false }); },
    );
    const stop = onSkillsChanged(() => { void reload(); });
    return () => { alive = false; stop(); };
  }, [wanted, reload]);

  return useMemo(
    () => ({ status: state.status, agents: state.data.agents, bySkill: state.data.bySkill, grants, reload }),
    [state, grants, reload],
  );
}
