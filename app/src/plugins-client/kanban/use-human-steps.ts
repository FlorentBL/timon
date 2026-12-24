'use client';

/**
 * The person's steps waiting for the signed-in person, for the board. Their own
 * way in: a step names its assignee, who may hold no right on the chain's
 * tasks, so the task routes may never show them their step. Read through the
 * session-only step routes, which show a step to its assignee or a superadmin
 * alone.
 */
import { useCallback, useEffect, useState } from 'react';
import { listHumanSteps, type HumanStepView } from './human-step-api';

/** How often the list is read again: a step opens when a chain reaches it. */
const POLL_MS = 15_000;

/**
 * The steps assigned to the viewer and still open. A superadmin, who may answer
 * any, reaches the others from their tasks' cards.
 */
export function inboxSteps(steps: readonly HumanStepView[], userId: string | null): HumanStepView[] {
  if (!userId) return [];
  return steps.filter((s) => s.open && s.assignee_user_id === userId);
}

export function useHumanSteps(): { steps: HumanStepView[]; reread: () => Promise<void> } {
  const [steps, setSteps] = useState<HumanStepView[]>([]);
  const reread = useCallback(async () => {
    const listed = await listHumanSteps();
    if (listed) setSteps(listed);
  }, []);
  useEffect(() => {
    void reread();
    const id = setInterval(() => { void reread(); }, POLL_MS);
    return () => clearInterval(id);
  }, [reread]);
  return { steps, reread };
}
