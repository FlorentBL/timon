'use client';

/**
 * A section of the project's panel made of some of its state lines
 * (`project.signal`, mode `panel`): the lines and their gestures, as their
 * plugins paint them, on the section's card.
 *
 * The panel cannot know whether a line has something to say (a folder that
 * is not a repository, a project without containers, a CI with no build):
 * only the line does, by painting or not. So the lines stay mounted, and say
 * whether any of them painted; the panel hides the section while none did.
 */

import { useEffect, useRef, type ReactElement } from 'react';
import { ProjectSignalSlot } from '@/components/project-signal/project-signal';
import type { SlotEntry } from '@/lib/plugin-host/slots';

export function SignalLines({ slug, lines, asleep, onPainted }: {
  slug: string;
  lines: (entry: SlotEntry) => boolean;
  asleep: boolean;
  /** Called with `true` once a line paints, `false` once none does any more. */
  onPainted: (painted: boolean) => void;
}): ReactElement {
  const box = useRef<HTMLDivElement>(null);
  const report = useRef(onPainted);
  report.current = onPainted;

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    // A line loads on demand and paints once its state is read: watch rather than read once.
    const check = () => report.current((element.querySelector('[data-project-signals]')?.childElementCount ?? 0) > 0);
    check();
    const observer = new MutationObserver(check);
    observer.observe(element, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={box} data-project-signal-lines="">
      <ProjectSignalSlot project={slug} mode="panel" asleep={asleep} only={lines} />
    </div>
  );
}
