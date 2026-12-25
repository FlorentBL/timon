'use client';

/**
 * What the address asks the board to open: a person's step
 * (`?human-step=<id>`, where its notification leads: `lib/notification-href.ts`)
 * or a task (`?task=<id>`). The parameter is taken out once handed over, so a
 * reload or the back button leaves the board as it was.
 */
import { useEffect } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

export const HUMAN_STEP_PARAM = 'human-step';
export const TASK_PARAM = 'task';

const ID = /^[0-9a-f-]{36}$/i;

export function BoardLinks({ onStep, onTask }: { onStep: (stepId: string) => void; onTask: (taskId: string) => void }): null {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  // Null outside a page's router (a board mounted on its own, its tests).
  const step = params?.get(HUMAN_STEP_PARAM) ?? null;
  const task = params?.get(TASK_PARAM) ?? null;
  useEffect(() => {
    if (step === null && task === null) return;
    if (step && ID.test(step)) onStep(step);
    if (task && ID.test(task)) onTask(task);
    const next = new URLSearchParams(params?.toString() ?? '');
    next.delete(HUMAN_STEP_PARAM);
    next.delete(TASK_PARAM);
    const query = next.toString();
    router.replace(query ? `${pathname}?${query}` : pathname);
    // The address is what is followed: the callbacks change at every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, task]);
  return null;
}
