'use client';

/** The small pieces a plugin's page is made of, on its own page and on the one of a file about to be installed. */
import type { ReactElement, ReactNode } from 'react';
import { CloudOff, ExternalLink, TriangleAlert } from 'lucide-react';
import { cn } from '@/lib/utils';

export function Note({ children, tone = 'amber', testId, ...data }: {
  children: ReactNode;
  tone?: 'amber' | 'red' | 'plain';
  testId?: string;
  title?: string;
  role?: 'status' | 'alert';
  'data-code'?: string;
}): ReactElement {
  const Icon = testId === 'page-stale' ? CloudOff : TriangleAlert;
  return (
    <p
      className={cn(
        'm-0 flex gap-2.5 rounded-2xl px-3.5 py-3 text-[13.5px]',
        tone === 'red' ? 'bg-destructive/10 text-destructive' : tone === 'amber' ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400' : 'bg-card text-muted-foreground',
      )}
      role="status"
      data-testid={testId}
      {...data}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

export function Island({ label, children, testId }: { label: string; children: ReactNode; testId?: string }): ReactElement {
  return (
    <section className="flex flex-col gap-2" data-testid={testId}>
      <h2 className="m-0 text-[12px] font-medium text-muted-foreground">{label}</h2>
      <div className="rounded-xl bg-card px-4 py-3">{children}</div>
    </section>
  );
}

export function Fact({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1 text-[12.5px]">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 break-words text-right tabular-nums">{children}</span>
    </div>
  );
}

export function OutLink({ href, children }: { href: string; children: ReactNode }): ReactElement {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[12.5px] text-primary underline-offset-4 hover:underline">
      {children}
      <ExternalLink className="h-3 w-3" aria-hidden />
    </a>
  );
}

/** Manifest words: slot names, places a plugin declares. */
export function Identifiers({ values }: { values: readonly string[] }): ReactElement {
  return (
    <span className="flex flex-wrap justify-end gap-1">
      {values.map((value) => (
        <span /* code-font: manifest identifier */ key={value} className="break-all rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">{value}</span>
      ))}
    </span>
  );
}
