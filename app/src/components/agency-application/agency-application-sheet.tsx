'use client';

/**
 * The partner program application, in a side panel: the same form as the
 * site's, opened from the onboarding's agency card and from the Settings row.
 * The daemon sends it to the site (`/api/partners/lead`), never the browser.
 *
 * Not a plugin slot on purpose: what it collects goes out under Timon's own
 * consent and privacy policy, which a replacement could not honour.
 *
 * The draft lives in this component, outside the panel's content, so closing
 * the panel by mistake keeps what was typed. The address starts as the
 * account's, the country as the one the language points to; the consent box
 * is never ticked for the person.
 */
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactElement, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import { BRAND } from '@/lib/brand';
import { countryOptions, guessCountry } from '@/lib/countries';
import { getLocale, t } from '@/lib/i18n';
import {
  APPLICATION_LIMITS, AgencyOfferRequestError, EMPTY_APPLICATION, applicationProblems, subscribeAgencyOffer,
  type AgencyApplicationDraft, type AgencyApplicationField, type AgencyOfferView, type ApplicationProblem,
} from '@/lib/agency-offer';

export const PRIVACY_URL = `https://${BRAND.domain}/privacy`;

type Problems = Partial<Record<AgencyApplicationField, ApplicationProblem>>;

function browserLanguages(): readonly string[] {
  return typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language];
}

export function AgencyApplicationSheet({ open, onOpenChange, accountEmail, onSent }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accountEmail: string;
  /** The daemon's answer once it took the application (sent, or waiting to be). */
  onSent: (view: AgencyOfferView) => void;
}): ReactElement {
  const locale = getLocale();
  const [draft, setDraft] = useState<AgencyApplicationDraft>(() => ({
    ...EMPTY_APPLICATION, email: accountEmail, country: guessCountry(locale, browserLanguages()) ?? '',
  }));
  const [problems, setProblems] = useState<Problems>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const emailTouched = useRef(false);
  const countries = useMemo(() => countryOptions(locale), [locale]);
  const formId = useId();

  // The account loads after the first render: its address, until the person types one.
  useEffect(() => {
    if (!emailTouched.current && accountEmail) setDraft((current) => ({ ...current, email: accountEmail }));
  }, [accountEmail]);

  const change = <K extends AgencyApplicationField>(field: K, value: AgencyApplicationDraft[K]): void => {
    if (field === 'email') emailTouched.current = true;
    setDraft((current) => ({ ...current, [field]: value }));
    setProblems((current) => {
      if (!current[field]) return current;
      const next = { ...current };
      delete next[field];
      return next;
    });
    setFailure(null);
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    const found = applicationProblems(draft);
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    setFailure(null);
    try {
      const view = await subscribeAgencyOffer(draft, locale);
      if (view.state === 'rejected') {
        setFailure(view.error === 'invalid' ? t('agencyApplication.rejected') : t('agencyApplication.failed'));
        return;
      }
      // Ticked for this application only: a later one asks again.
      setDraft((current) => ({ ...current, consent: false }));
      onSent(view);
    } catch (error) {
      setFailure(error instanceof AgencyOfferRequestError && error.status === 400 ? t('agencyApplication.rejected') : t('agencyApplication.failed'));
    } finally {
      setBusy(false);
    }
  };

  const id = (field: AgencyApplicationField): string => `${formId}-${field}`;
  const describe = (field: AgencyApplicationField): Record<string, string | boolean> => (problems[field]
    ? { 'aria-invalid': true, 'aria-describedby': `${id(field)}-problem` }
    : {});

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent data-agency-application className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        <SheetHeader className="px-6 pb-2 pt-6 pr-12">
          <SheetTitle>{t('agencyApplication.title')}</SheetTitle>
          <SheetDescription>{t('agencyApplication.description')}</SheetDescription>
        </SheetHeader>
        <form id={formId} noValidate onSubmit={(event) => { void submit(event); }} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
          <Field id={id('agencyName')} label={t('agencyApplication.agencyName')} problem={problems.agencyName}>
            <Input
              id={id('agencyName')} name="agencyName" autoComplete="organization" maxLength={APPLICATION_LIMITS.agencyName}
              value={draft.agencyName} onChange={(event) => change('agencyName', event.target.value)} {...describe('agencyName')}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id={id('firstName')} label={t('agencyApplication.firstName')} problem={problems.firstName}>
              <Input
                id={id('firstName')} name="firstName" autoComplete="given-name" maxLength={APPLICATION_LIMITS.firstName}
                value={draft.firstName} onChange={(event) => change('firstName', event.target.value)} {...describe('firstName')}
              />
            </Field>
            <Field id={id('lastName')} label={t('agencyApplication.lastName')} problem={problems.lastName}>
              <Input
                id={id('lastName')} name="lastName" autoComplete="family-name" maxLength={APPLICATION_LIMITS.lastName}
                value={draft.lastName} onChange={(event) => change('lastName', event.target.value)} {...describe('lastName')}
              />
            </Field>
          </div>
          <Field id={id('email')} label={t('agencyApplication.email')} problem={problems.email}>
            <Input
              id={id('email')} name="email" type="email" autoComplete="email" maxLength={APPLICATION_LIMITS.email}
              value={draft.email} onChange={(event) => change('email', event.target.value)} {...describe('email')}
            />
          </Field>
          <Field id={id('phone')} label={t('agencyApplication.phone')} optional problem={problems.phone}>
            <Input
              id={id('phone')} name="phone" type="tel" autoComplete="tel" maxLength={APPLICATION_LIMITS.phone}
              value={draft.phone} onChange={(event) => change('phone', event.target.value)} {...describe('phone')}
            />
          </Field>
          <Field id={id('country')} label={t('agencyApplication.country')} problem={problems.country}>
            <select
              id={id('country')} name="country" autoComplete="country"
              value={draft.country} onChange={(event) => change('country', event.target.value)} {...describe('country')}
              className="flex h-9 w-full rounded-md border border-input bg-muted/40 px-3 py-1 text-base focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring md:text-sm [@media_(pointer:coarse)]:text-[16px]"
            >
              <option value="">{t('agencyApplication.countryPlaceholder')}</option>
              {countries.map((country) => <option key={country.code} value={country.code}>{country.name}</option>)}
            </select>
          </Field>
          <Field id={id('message')} label={t('agencyApplication.message')} optional problem={problems.message}>
            <Textarea
              id={id('message')} name="message" rows={4} maxLength={APPLICATION_LIMITS.message}
              value={draft.message} onChange={(event) => change('message', event.target.value)} {...describe('message')}
            />
          </Field>
          <div>
            <div className="flex items-start gap-2.5 rounded-lg bg-muted/50 p-3">
              <input
                id={id('consent')} name="consent" type="checkbox" data-agency-consent
                checked={draft.consent} onChange={(event) => change('consent', event.target.checked)} {...describe('consent')}
                className="mt-0.5 size-4 shrink-0 accent-primary"
              />
              <label htmlFor={id('consent')} className="text-[13px] leading-snug">
                {t('agencyApplication.consent')}{' '}
                <a href={PRIVACY_URL} target="_blank" rel="noreferrer noopener" className="font-medium text-primary underline-offset-2 hover:underline">
                  {t('agencyApplication.privacyLink')}
                </a>
              </label>
            </div>
            <ProblemLine id={`${id('consent')}-problem`} problem={problems.consent} />
          </div>
          {failure && <p role="alert" className="text-[13px] text-destructive">{failure}</p>}
        </form>
        <SheetFooter className="gap-2 px-6 pb-6 pt-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('agencyApplication.cancel')}</Button>
          <Button type="submit" form={formId} disabled={busy} data-agency-submit>
            {busy ? t('agencyApplication.sending') : t('agencyApplication.submit')}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

function Field({ id, label, optional, problem, children }: {
  id: string;
  label: string;
  optional?: boolean;
  problem?: ApplicationProblem;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="flex items-baseline gap-1.5 text-[13px]">
        {label}
        {optional && <span className="text-[12px] font-normal text-muted-foreground">{t('agencyApplication.optional')}</span>}
      </Label>
      {children}
      <ProblemLine id={`${id}-problem`} problem={problem} />
    </div>
  );
}

function ProblemLine({ id, problem }: { id: string; problem?: ApplicationProblem }): ReactElement | null {
  if (!problem) return null;
  return <p id={id} className="text-[12px] text-destructive">{t(problem.key, problem.vars)}</p>;
}
