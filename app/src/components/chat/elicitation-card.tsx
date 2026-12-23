'use client';

/**
 * An MCP elicitation, as a card in the mission's conversation: an MCP server
 * the agent calls asks the person to confirm an action or fill in a few fields
 * (Google's Workspace servers confirm every sensitive action this way), and the
 * agent's turn waits for the answer. Accept (with the values), Decline, Cancel;
 * with no answer before the deadline, the daemon cancels it.
 *
 * The thread paints the SLOT `chat.elicitation`, not this card: the product
 * occupies it by default (`fallback`, client half of `@timon/missions`). The
 * host (`ChatElicitationSlot`) owns the request's state and the three answers;
 * the occupant reads them with `useElicitation()` and only draws. The slot is
 * the product's alone: an accept is the person's own confirmation sent to the
 * MCP server, so the loader refuses it to a third-party plugin, which could
 * otherwise answer in the person's place (the daemon hides elicitations from
 * plugins for the same reason).
 */

import { createContext, useCallback, useContext, useEffect, useId, useMemo, useState, type FormEvent, type ReactElement } from 'react';
import { Check, CircleSlash, Clock, ExternalLink, ShieldQuestion, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { formatCountdown } from '@/lib/countdown';
import {
  answerElicitationRequest,
  controlOf,
  elicitationExpired,
  initialDraft,
  readForm,
  type DraftValue,
  type ElicitationAction,
  type ElicitationAnswerOutcome,
  type ElicitationDraft,
  type ElicitationField,
  type ElicitationStatus,
  type ElicitationValue,
  type ElicitationView,
  type FieldError,
} from '@/lib/elicitations';
import { t } from '@/lib/i18n';
import { SlotSingle } from '@/lib/plugin-host/render';
import { CHAT_ELICITATION_SLOT } from '@/lib/plugin-host/slots';
import { cn } from '@/lib/utils';

/** What a `chat.elicitation` occupant is rendered for, and the only three gestures it has. */
export type ElicitationValueContext = {
  request: ElicitationView;
  /** True once the deadline passed while the request was still pending. */
  expired: boolean;
  busy: boolean;
  highlighted: boolean;
  /** Sends the values (form mode) or the bare accept (url mode). Resolves true when the daemon took it. */
  accept: (content?: Record<string, ElicitationValue>) => Promise<boolean>;
  decline: () => Promise<boolean>;
  cancel: () => Promise<boolean>;
};

const ElicitationContext = createContext<ElicitationValueContext | null>(null);

/** `null` outside an elicitation card. */
export function useElicitation(): ElicitationValueContext | null {
  return useContext(ElicitationContext);
}

/** Ticks every second while the card waits, so the time left and the expiry stay current. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

export function ChatElicitationSlot({ request, highlighted = false }: { request: ElicitationView; highlighted?: boolean }): ReactElement {
  // The answer given here: the resolution event catches up a moment later.
  const [fresh, setFresh] = useState<{ id: string; status: ElicitationStatus } | null>(null);
  const [busy, setBusy] = useState(false);
  const shown = useMemo<ElicitationView>(
    () => (fresh && fresh.id === request.id && request.status === 'pending' ? { ...request, status: fresh.status } : request),
    [fresh, request],
  );
  const now = useNow(shown.status === 'pending');
  const expired = elicitationExpired(shown, now);

  const settle = useCallback((outcome: ElicitationAnswerOutcome): boolean => {
    if (outcome.ok) { setFresh({ id: shown.id, status: outcome.status }); return true; }
    if (outcome.error === 'gone' || outcome.error === 'withdrawn') setFresh({ id: shown.id, status: outcome.error });
    toast.error(outcome.error === 'invalid' && outcome.message
      ? t('elicitation.errors.invalidWith', { message: outcome.message })
      : t(`elicitation.errors.${outcome.error}`));
    return false;
  }, [shown.id]);

  const answer = useCallback(async (action: ElicitationAction, content?: Record<string, ElicitationValue>): Promise<boolean> => {
    if (busy || shown.status !== 'pending') return false;
    setBusy(true);
    try { return settle(await answerElicitationRequest(shown.id, action, content)); } finally { setBusy(false); }
  }, [busy, shown.id, shown.status, settle]);

  const value = useMemo<ElicitationValueContext>(() => ({
    request: shown,
    expired,
    busy,
    highlighted,
    accept: (content) => answer('accept', shown.mode === 'form' ? content ?? {} : undefined),
    decline: () => answer('decline'),
    cancel: () => answer('cancel'),
  }), [shown, expired, busy, highlighted, answer]);

  return (
    <ElicitationContext.Provider value={value}>
      {/* One occupant per request: its draft never carries over to the next card. */}
      <SlotSingle key={shown.id} name={CHAT_ELICITATION_SLOT} />
    </ElicitationContext.Provider>
  );
}

const PILL_ICON: Readonly<Record<Exclude<ElicitationStatus, 'pending'>, typeof Check>> = {
  accepted: Check, declined: X, cancelled: X, expired: Clock, closed: CircleSlash, withdrawn: CircleSlash, gone: Clock,
};

function StatePill({ status }: { status: Exclude<ElicitationStatus, 'pending'> }): ReactElement {
  const Icon = PILL_ICON[status];
  return (
    <span
      className={cn(
        'flex w-fit items-center gap-1 rounded px-2 py-0.5 text-[11px]',
        status === 'accepted' ? 'bg-[hsl(var(--success)/0.08)] text-[hsl(var(--success))]' : 'bg-muted text-muted-foreground',
      )}
      data-elicitation-state={status}
    >
      <Icon className="size-3" aria-hidden />
      {t(`elicitation.state.${status}`)}
    </span>
  );
}

function Countdown({ expiresAt, now }: { expiresAt: number; now: number }): ReactElement {
  const left = expiresAt - now;
  return (
    <span
      data-testid="elicitation-countdown"
      title={t('elicitation.expiresHint')}
      className={cn('text-[10.5px] tabular-nums', left < 60_000 ? 'text-[hsl(var(--warning))]' : 'text-muted-foreground')}
    >
      {left > 0 ? t('elicitation.expiresIn', { time: formatCountdown(left) }) : t('elicitation.expiring')}
    </span>
  );
}

function errorText(error: FieldError): string {
  return 'limit' in error ? t(`elicitation.fieldErrors.${error.key}`, { limit: error.limit }) : t(`elicitation.fieldErrors.${error.key}`);
}

const INPUT_CLASS = 'h-8 w-full min-w-0 rounded-md border border-input bg-field-page px-2.5 text-[13px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 [color-scheme:light] dark:[color-scheme:dark] [@media_(pointer:coarse)]:text-[16px]';

const INPUT_TYPE: Readonly<Record<string, string>> = {
  text: 'text', email: 'email', url: 'url', date: 'date', datetime: 'datetime-local', number: 'number',
};

function optionLabel(field: ElicitationField, index: number): string {
  return field.optionLabels?.[index] ?? field.options?.[index] ?? '';
}

type FieldProps = {
  field: ElicitationField;
  value: DraftValue | undefined;
  error: FieldError | null;
  disabled: boolean;
  onChange: (value: DraftValue) => void;
  onBlur: () => void;
};

function FieldControl({ field, value, error, disabled, onChange, onBlur }: FieldProps): ReactElement {
  const id = useId();
  const control = controlOf(field);
  const label = field.title ?? field.name;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [field.description ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined;
  const heading = (
    <span className="flex min-w-0 items-baseline gap-1 text-[12px] font-medium text-foreground [overflow-wrap:anywhere]">
      {label}
      {field.required ? <span className="text-[hsl(var(--warning))]" title={t('elicitation.required')} aria-hidden>*</span> : null}
    </span>
  );
  const hint = field.description
    ? <span id={hintId} className="text-[11.5px] text-muted-foreground [overflow-wrap:anywhere]">{field.description}</span>
    : null;
  const problem = error
    ? <span id={errorId} className="text-[11.5px] text-destructive" role="alert" data-field-error={error.key}>{errorText(error)}</span>
    : null;

  if (control === 'checkbox') {
    return (
      <div className="flex flex-col gap-0.5" data-elicitation-field={field.name} data-control={control}>
        <label className="flex min-w-0 cursor-pointer items-start gap-2">
          <input
            type="checkbox"
            checked={value === true}
            onChange={(e) => onChange(e.target.checked)}
            onBlur={onBlur}
            disabled={disabled}
            aria-describedby={describedBy}
            className="mt-0.5 size-3.5 shrink-0 accent-[hsl(var(--primary))]"
          />
          {heading}
        </label>
        {hint}
        {problem}
      </div>
    );
  }

  if (control === 'radio' || control === 'multi') {
    const selected = control === 'multi' ? (Array.isArray(value) ? value : []) : typeof value === 'string' ? [value] : [];
    const toggle = (option: string): void => {
      if (control === 'multi') {
        onChange(selected.includes(option) ? selected.filter((v) => v !== option) : [...selected, option]);
      } else {
        // An optional choice may be left empty again.
        onChange(selected.includes(option) && !field.required ? '' : option);
      }
      onBlur();
    };
    return (
      <div className="flex flex-col gap-1" data-elicitation-field={field.name} data-control={control}>
        <span id={`${id}-label`}>{heading}</span>
        {hint}
        <div
          role={control === 'radio' ? 'radiogroup' : 'group'}
          aria-labelledby={`${id}-label`}
          aria-describedby={describedBy}
          aria-required={field.required || undefined}
          className="flex flex-wrap gap-1.5"
        >
          {(field.options ?? []).map((option, index) => {
            const on = selected.includes(option);
            return (
              <button
                key={option}
                type="button"
                role={control === 'radio' ? 'radio' : 'checkbox'}
                aria-checked={on}
                disabled={disabled}
                onClick={() => toggle(option)}
                data-option={option}
                className={cn(
                  'flex max-w-full items-center gap-1 rounded-md px-2.5 py-1 text-[12px] transition-colors [overflow-wrap:anywhere] disabled:opacity-60',
                  on ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground hover:bg-accent hover:text-accent-foreground dark:bg-background dark:hover:bg-accent',
                )}
              >
                {on && control === 'multi' ? <Check className="size-3 shrink-0" aria-hidden /> : null}
                {optionLabel(field, index)}
              </button>
            );
          })}
        </div>
        {problem}
      </div>
    );
  }

  const text = typeof value === 'string' ? value : '';
  return (
    <div className="flex flex-col gap-1" data-elicitation-field={field.name} data-control={control}>
      <label htmlFor={id}>{heading}</label>
      {hint}
      {control === 'select' ? (
        <select
          id={id}
          value={text}
          onChange={(e) => { onChange(e.target.value); onBlur(); }}
          disabled={disabled}
          required={field.required}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={INPUT_CLASS}
        >
          <option value="">{t('elicitation.choose')}</option>
          {(field.options ?? []).map((option, index) => <option key={option} value={option}>{optionLabel(field, index)}</option>)}
        </select>
      ) : (
        <input
          id={id}
          type={INPUT_TYPE[control] ?? 'text'}
          value={text}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          disabled={disabled}
          required={field.required}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          autoComplete="off"
          {...(control === 'number' ? {
            inputMode: field.type === 'integer' ? 'numeric' as const : 'decimal' as const,
            step: field.type === 'integer' ? 1 : 'any',
            ...(field.minimum !== null ? { min: field.minimum } : {}),
            ...(field.maximum !== null ? { max: field.maximum } : {}),
          } : {})}
          {...(field.maxLength !== null && control !== 'number' && control !== 'date' && control !== 'datetime' ? { maxLength: field.maxLength } : {})}
          className={INPUT_CLASS}
        />
      )}
      {problem}
    </div>
  );
}

function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

/** The product's occupant of `chat.elicitation`. Takes no props: everything comes from `useElicitation()`. */
export function ElicitationCard(): ReactElement | null {
  const ctx = useElicitation();
  const fields = ctx?.request.fields;
  const [draft, setDraft] = useState<ElicitationDraft>(() => initialDraft(fields ?? []));
  // A field shows its error once the person left it: an empty form is not "wrong" yet.
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const form = useMemo(() => readForm(fields ?? [], draft), [fields, draft]);
  const now = useNow(ctx?.request.status === 'pending');
  if (!ctx) return null;
  const { request, expired, busy, highlighted, accept, decline, cancel } = ctx;
  const open = request.status === 'pending' && !expired;
  const canAccept = open && !busy && request.acceptable && (request.mode === 'url' || form.valid);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!canAccept) return;
    void accept(request.mode === 'form' ? form.content : undefined);
  };

  return (
    <div
      className={cn(
        'flex flex-col gap-2.5 rounded-xl rounded-tl-sm border bg-card px-3.5 py-3 text-[13px] shadow-elev-1 transition-[border-color,box-shadow] duration-200 dark:bg-surface-2',
        open ? 'border-[hsl(var(--warning)/0.5)]' : request.status === 'accepted' ? 'border-[hsl(var(--success)/0.5)]' : 'border-border',
        highlighted && 'ring-2 ring-[hsl(var(--warning))] shadow-[0_0_28px_hsl(var(--warning)/0.55)]',
      )}
      data-elicitation={request.status}
      data-elicitation-mode={request.mode}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-2 font-medium [overflow-wrap:anywhere]">
          <ShieldQuestion className="size-3.5 shrink-0 text-[hsl(var(--warning))]" aria-hidden />
          <span>{t('elicitation.title', { server: request.serverName })}</span>
        </div>
        <span className="text-[11.5px] text-muted-foreground [overflow-wrap:anywhere]">{t('elicitation.subtitle', { agent: request.agent })}</span>
      </div>
      {request.message ? (
        <p className="whitespace-pre-wrap text-[12.5px] text-foreground/90 [overflow-wrap:anywhere]" data-elicitation-message>{request.message}</p>
      ) : null}
      {request.mode === 'url' && request.url ? (
        <a
          href={request.url}
          target="_blank"
          rel="noopener noreferrer"
          title={request.url}
          className="flex w-fit max-w-full items-center gap-1.5 rounded-md bg-muted px-2.5 py-1.5 text-[12.5px] text-foreground hover:bg-accent hover:text-accent-foreground dark:bg-background dark:hover:bg-accent"
          data-elicitation-link
        >
          <ExternalLink className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{t('elicitation.openLink', { host: hostOf(request.url) })}</span>
        </a>
      ) : null}
      {!request.acceptable && open ? (
        <p className="text-[11.5px] text-muted-foreground" data-elicitation-unacceptable>
          {t(request.mode === 'url' ? 'elicitation.unusableUrl' : 'elicitation.unacceptable')}
        </p>
      ) : null}
      {open ? (
        <form className="flex flex-col gap-3" onSubmit={submit} autoComplete="off" noValidate>
          {request.mode === 'form' && request.acceptable && request.fields.length > 0 ? (
            <div className="flex flex-col gap-3">
              {request.fields.map((field) => (
                <FieldControl
                  key={field.name}
                  field={field}
                  value={draft[field.name]}
                  error={touched.has(field.name) ? form.errors[field.name] ?? null : null}
                  disabled={busy}
                  onChange={(value) => setDraft((d) => ({ ...d, [field.name]: value }))}
                  onBlur={() => setTouched((s) => (s.has(field.name) ? s : new Set(s).add(field.name)))}
                />
              ))}
            </div>
          ) : null}
          {request.mode === 'url' && request.acceptable ? (
            <span className="text-[11.5px] text-muted-foreground">{t(request.completedAt !== null ? 'elicitation.urlDone' : 'elicitation.urlHint')}</span>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" className="h-7 gap-1.5" disabled={!canAccept} data-decision="accept">
              <Check className="size-3" aria-hidden />
              {t('elicitation.accept')}
            </Button>
            <Button type="button" size="sm" variant="outline" className="h-7 gap-1.5 text-muted-foreground" disabled={busy} onClick={() => void decline()} data-decision="decline">
              <X className="size-3" aria-hidden />
              {t('elicitation.decline')}
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-7 text-muted-foreground" disabled={busy} onClick={() => void cancel()} data-decision="cancel">
              {t('elicitation.cancel')}
            </Button>
            {request.expiresAt > 0 ? <span className="ml-auto"><Countdown expiresAt={request.expiresAt} now={now} /></span> : null}
          </div>
        </form>
      ) : (
        <StatePill status={request.status === 'pending' ? 'expired' : request.status} />
      )}
    </div>
  );
}
