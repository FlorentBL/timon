'use client';

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { FileEdit } from '@/lib/file-link-targets';
import { t } from '@/lib/i18n';
import { lineDiff, type DiffLine } from '@/lib/md';
import { cn } from '@/lib/utils';

/** `lineDiff` keeps a cell per pair of lines: past this, the two sides are listed whole. */
const MAX_DIFF_CELLS = 2_000_000;

export function diffLines({ before, after }: FileEdit): DiffLine[] {
  const removed = before ? before.split('\n') : [];
  const added = after ? after.split('\n') : [];
  if (removed.length && added.length && removed.length * added.length <= MAX_DIFF_CELLS) return lineDiff(before, after);
  return [...removed.map((l): DiffLine => ({ k: 'rem', t: l })), ...added.map((l): DiffLine => ({ k: 'add', t: l }))];
}

const SIGN = { ctx: ' ', add: '+', rem: '-' } as const;

/** The edits the conversation made to one file, one block per edit. */
export function FileDiffDialog({ diff, onClose }: {
  diff: { path: string; edits: FileEdit[] } | null;
  onClose: () => void;
}) {
  return (
    <Dialog open={diff !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-[760px]">
        <DialogHeader>
          <DialogTitle>{t('fileLink.diffTitle')}</DialogTitle>
          <DialogDescription className="break-all">{diff?.path}</DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] space-y-3 overflow-auto">
          {diff?.edits.map((edit, i) => (
            // code-font: the lines of a file
            <pre key={i} className="min-w-full overflow-x-auto rounded-md bg-muted/50 py-2 font-mono text-[12px] leading-snug">
              {diffLines(edit).map((line, j) => (
                <div key={j} data-diff={line.k} className={cn('px-3', line.k === 'add' && 'bg-success/15', line.k === 'rem' && 'bg-destructive/15')}>
                  {SIGN[line.k]} {line.t}
                </div>
              ))}
            </pre>
          ))}
        </div>
        <p className="text-[11px] text-muted-foreground">{t('fileLink.diffNote')}</p>
      </DialogContent>
    </Dialog>
  );
}
