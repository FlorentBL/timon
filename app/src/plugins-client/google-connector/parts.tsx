'use client';

/**
 * Pieces shared by the views of the Google connector's page: Google's mark,
 * the service icons, the level menu of a service, and the breadcrumb.
 */

import type { ReactElement, ReactNode } from 'react';
import { CalendarDays, Check, ChevronDown, ChevronRight, HardDrive, Mail } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { levelKey, serviceLevels, shownLevel, type GoogleLevel, type GoogleService } from './model';

/** Google's "G", in its own colours: the one logo a person recognises at Google's sign-in. */
export function GoogleMark({ className }: { className?: string }): ReactElement {
  return (
    <svg viewBox="0 0 48 48" aria-hidden className={className}>
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

const SERVICE_ICONS: Record<GoogleService, typeof Mail> = { gmail: Mail, calendar: CalendarDays, drive: HardDrive };

export function ServiceIcon({ service, className }: { service: GoogleService; className?: string }): ReactElement {
  const Icon = SERVICE_ICONS[service];
  return <Icon aria-hidden className={cn('size-4', className)} />;
}

export function serviceName(service: GoogleService): string {
  return t(`googleConnector.service.${service}`);
}

export function levelName(service: GoogleService, level: GoogleLevel): string {
  return t(levelKey(service, level));
}

/** What a level lets agents do, one short line under its name in the menu. */
function levelHint(service: GoogleService, level: GoogleLevel): string {
  const shown = shownLevel(service, level);
  return t(`googleConnector.levelHint.${service}.${shown}`);
}

/**
 * The level of one service, as a row's main action: the current level on the
 * button, every level in its menu. Choosing more than Google granted opens a
 * new consent; that is the caller's business.
 */
export function LevelMenu({ service, value, disabled, onChoose }: {
  service: GoogleService;
  value: GoogleLevel;
  disabled?: boolean;
  onChoose: (level: GoogleLevel) => void;
}): ReactElement {
  const current = shownLevel(service, value);
  const label = t('googleConnector.levelFor', { service: serviceName(service) });
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm" disabled={disabled} aria-label={label} title={label}
          data-level-menu={service} className="h-8 gap-1.5">
          {levelName(service, current)}
          <ChevronDown aria-hidden className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        {serviceLevels(service).map((level) => (
          <DropdownMenuItem key={level} data-level={level} onSelect={() => { if (level !== current) onChoose(level); }}
            className="items-start">
            {/* The mark and the hint follow the item's colour: readable under the highlight in both themes. */}
            <Check aria-hidden className={cn('mt-0.5', level === current ? 'opacity-100' : 'opacity-0')} />
            <span className="flex min-w-0 flex-col">
              <span>{levelName(service, level)}</span>
              <span className="text-xs opacity-70">{levelHint(service, level)}</span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** "Connectors › Google › <account>": the way back, as on a provider's page. */
export function GoogleBreadcrumb({ trail }: { trail: { label: string; onClick?: () => void }[] }): ReactElement {
  return (
    <nav aria-label={t('googleConnector.breadcrumb')} className="flex min-w-0 items-center gap-1 text-[13px]">
      {trail.map((step, i) => {
        const last = i === trail.length - 1;
        return (
          <span key={`${i}:${step.label}`} className="flex min-w-0 items-center gap-1">
            {i > 0 ? <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" /> : null}
            {last || !step.onClick
              ? <span aria-current={last ? 'page' : undefined} className={cn('min-w-0 truncate', last && 'font-medium')}>{step.label}</span>
              : (
                <button type="button" onClick={step.onClick}
                  className="rounded px-1 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
                  {step.label}
                </button>
              )}
          </span>
        );
      })}
    </nav>
  );
}

/** The header of a view: a mark, a title, one status line, one action. */
export function GoogleHeader({ mark, title, status, action }: {
  mark: ReactNode;
  title: string;
  status: ReactNode;
  action?: ReactNode;
}): ReactElement {
  return (
    <header className="flex items-center gap-4">
      <span className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-muted">{mark}</span>
      <div className="min-w-0 flex-1 space-y-1">
        <h3 className="m-0 truncate text-lg font-semibold">{title}</h3>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">{status}</div>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </header>
  );
}

/** The initial of an account, on the same plate as the page's marks. */
export function AccountInitial({ email }: { email: string }): ReactElement {
  return (
    <span aria-hidden className="flex size-8 items-center justify-center rounded-full bg-background text-[13px] font-semibold uppercase">
      {email.slice(0, 1)}
    </span>
  );
}
