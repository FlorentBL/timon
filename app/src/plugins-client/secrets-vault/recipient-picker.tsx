'use client';

/** A recipient picked from what exists: a project, an agent, a plugin, or everyone. */
import { useEffect, useMemo } from 'react';
import { t } from '@/lib/i18n';
import { RECIPIENT_LABEL_KEYS, type RecipientKind } from '@/lib/secrets';
import type { VaultEnv } from './env';

export const SELECT_CLASS =
  'h-9 rounded-md border border-input bg-background px-2 text-[13px] [@media_(pointer:coarse)]:text-[16px]';

export type Recipient = { kind: RecipientKind; ref: string };

export function RecipientPicker({
  env,
  kinds,
  value,
  onChange,
}: {
  env: VaultEnv;
  kinds: RecipientKind[];
  value: Recipient;
  onChange: (next: Recipient) => void;
}): React.ReactElement {
  const options = useMemo<{ value: string; label: string }[]>(
    () =>
      value.kind === 'project'
        ? env.projects.map((p) => ({ value: p.slug, label: p.slug }))
        : value.kind === 'agent'
          ? env.agents.map((a) => ({ value: a.name, label: a.name }))
          : value.kind === 'plugin'
            ? env.plugins.map((p) => ({ value: p.id, label: p.label && p.label !== p.id ? `${p.label} (${p.id})` : p.id }))
            : [],
    [value.kind, env],
  );
  // A new kind starts on its first option, never on a reference of another kind.
  useEffect(() => {
    if (value.kind !== 'everyone' && !options.some((o) => o.value === value.ref)) {
      onChange({ kind: value.kind, ref: options[0]?.value ?? '' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a change of options may reset the reference
  }, [options]);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        className={SELECT_CLASS}
        aria-label={t('secretsPage.recipient.kindLabel')}
        value={value.kind}
        onChange={(e) => onChange({ kind: e.target.value as RecipientKind, ref: '' })}
      >
        {kinds.map((k) => (
          <option key={k} value={k}>{t(RECIPIENT_LABEL_KEYS[k])}</option>
        ))}
      </select>
      {value.kind === 'everyone' ? null : (
        <select
          className={`${SELECT_CLASS} min-w-[10rem]`}
          aria-label={t('secretsPage.recipient.refLabel')}
          value={value.ref}
          onChange={(e) => onChange({ kind: value.kind, ref: e.target.value })}
        >
          {options.length === 0 ? <option value="">{t('secretsPage.recipient.none')}</option> : null}
          {options.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      )}
    </div>
  );
}
