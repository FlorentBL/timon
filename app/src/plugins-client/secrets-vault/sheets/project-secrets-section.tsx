'use client';

/**
 * The "Secrets" section of a project's panel: one line per secret that
 * concerns the project, with who receives it in a sentence. A secret an agent
 * of the project created and nobody receives yet comes first, with the accent
 * and a button that opens it to the project (superadmin: a refusal says why).
 */

import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import {
  concernsProject,
  fetchAudiences,
  fetchCreator,
  hasNoRecipient,
  openSecretTo,
  recipientsPhrase,
  withoutShadowedByProject,
  type AudienceSecret,
} from '@/lib/secrets-effective';
import { ReadState, SecretList, SecretRow, SheetNote, tr, untilLabel, useSecretsRead } from './sheet-parts';

/** The creators read at most this many orphans for: each is one journal read. */
const MAX_ORPHANS_READ = 20;

/** One shared empty list: a fresh `[]` per render would change `orphans` every time and loop the effect below. */
const NO_SECRETS: readonly AudienceSecret[] = [];

export function ProjectSecretsSection({ slug, agents }: { slug: string; agents: readonly string[] }): ReactElement {
  const { loaded, reload } = useSecretsRead((signal) => fetchAudiences(signal), [slug]);
  const [creators, setCreators] = useState<Record<string, string | null>>({});
  const [refusal, setRefusal] = useState<{ id: string; message: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const agentKey = agents.join('\n');

  const secrets: readonly AudienceSecret[] = loaded.state === 'ready' ? loaded.data.secrets : NO_SECRETS;
  const orphans = useMemo(() => secrets.filter(hasNoRecipient).slice(0, MAX_ORPHANS_READ), [secrets]);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all(orphans.map(async (s) => [s.id, await fetchCreator(s.id, controller.signal)] as const)).then((pairs) => {
      if (!controller.signal.aborted) setCreators(Object.fromEntries(pairs));
    }).catch(() => { /* aborted */ });
    return () => controller.abort();
  }, [orphans]);

  const toTreat = orphans.filter((s) => {
    const by = creators[s.id];
    return by !== undefined && by !== null && agents.includes(by);
  });
  const treatIds = new Set(toTreat.map((s) => s.id));
  const rest = withoutShadowedByProject(secrets, slug)
    .filter((s) => !treatIds.has(s.id) && concernsProject(s, slug, agents))
    .sort((a, b) => a.name.localeCompare(b.name));

  async function open(secret: AudienceSecret): Promise<void> {
    setBusy(secret.id);
    setRefusal(null);
    const result = await openSecretTo(secret.id, `project:${slug}`);
    setBusy(null);
    if (result.ok) reload();
    else setRefusal({ id: secret.id, message: result.message });
  }

  return (
    <div className="flex flex-col gap-1.5" data-project-secrets="" data-agents={agentKey}>
      <ReadState loaded={loaded} />
      {loaded.state === 'ready' && toTreat.length === 0 && rest.length === 0 ? <SheetNote>{t('secretsViews.sheet.project.none')}</SheetNote> : null}
      {loaded.state === 'ready' && toTreat.length + rest.length > 0 ? (
        <SecretList label={t('secretsViews.sheet.project.list')}>
          {toTreat.map((s) => (
            <SecretRow
              key={s.id}
              name={s.name}
              attention
              line={refusal?.id === s.id ? refusal.message : t('secretsViews.sheet.project.created', { agent: creators[s.id] ?? '' })}
              action={(
                <Button type="button" size="sm" variant="outline" disabled={busy === s.id} onClick={() => { void open(s); }} data-project-secret-open="">
                  {t('secretsViews.sheet.project.open')}
                </Button>
              )}
            />
          ))}
          {rest.map((s) => {
            const until = untilLabel(s.expires_at);
            const sentence = tr(recipientsPhrase(s, slug, agents));
            return <SecretRow key={s.id} name={s.name} line={until ? `${sentence} · ${until}` : sentence} />;
          })}
        </SecretList>
      ) : null}
    </div>
  );
}
