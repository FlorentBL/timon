'use client';

/**
 * Import a `.env`: paste it or pick the file, tick the variables to keep,
 * choose who receives them. Values are read in the browser and sent one by one
 * to the vault, like a new secret typed by hand; the dialog never shows them.
 */
import { useMemo, useRef, useState } from 'react';
import { FileUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { t } from '@/lib/i18n';
import { parseDotenv, type DotenvProblem } from '@/lib/dotenv-import';
import type { SecretWritePayload } from '@/lib/secrets';
import { createSecretRow } from './api';
import type { VaultEnv } from './env';
import { RecipientPicker, type Recipient } from './recipient-picker';
import type { useRun } from './use-run';

const PROBLEM_KEYS: Record<DotenvProblem, string> = {
  name: 'secretsPage.import.problem.name',
  empty: 'secretsPage.import.problem.empty',
  exists: 'secretsPage.import.problem.exists',
  repeated: 'secretsPage.import.problem.repeated',
};

export function ImportDialog({
  open,
  env,
  existing,
  run,
  onClose,
}: {
  open: boolean;
  env: VaultEnv;
  /** Names already in the vault. */
  existing: ReadonlySet<string>;
  run: ReturnType<typeof useRun>;
  onClose: () => void;
}): React.ReactElement {
  const [text, setText] = useState('');
  const [source, setSource] = useState('.env');
  const [skipped, setSkipped] = useState<Set<number>>(new Set());
  const [share, setShare] = useState(false);
  const [recipient, setRecipient] = useState<Recipient>({ kind: 'everyone', ref: '' });
  const file = useRef<HTMLInputElement>(null);

  const entries = useMemo(() => parseDotenv(text, existing), [text, existing]);
  const chosen = entries.filter((e) => e.problem === null && !skipped.has(e.line));
  const blocked = share && recipient.kind !== 'everyone' && !recipient.ref;

  function close(): void {
    setText('');
    setSource('.env');
    setSkipped(new Set());
    setShare(false);
    onClose();
  }

  async function pick(f: File | undefined): Promise<void> {
    if (!f) return;
    setText(await f.text());
    setSource(f.name);
    setSkipped(new Set());
  }

  function toggle(line: number): void {
    setSkipped((prev) => {
      const next = new Set(prev);
      if (next.has(line)) next.delete(line);
      else next.add(line);
      return next;
    });
  }

  async function submit(): Promise<void> {
    const grants: SecretWritePayload['grants'] = share
      ? [{ scope_kind: recipient.kind, scope_ref: recipient.kind === 'everyone' ? null : recipient.ref }]
      : [];
    const count = chosen.length;
    const ok = await run.run(async () => {
      const failed: string[] = [];
      for (const entry of chosen) {
        try {
          await createSecretRow({ name: entry.name, mode: 'inject', note: `imported from ${source}`, grants, value: entry.value });
        } catch {
          failed.push(entry.name);
        }
      }
      if (failed.length > 0) throw new Error(t('secretsPage.import.failed', { count: failed.length, names: failed.join(', ') }));
    }, t('secretsPage.import.done', { count }));
    if (ok) close();
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !run.busy) close(); }}>
      <DialogContent className="max-w-lg" data-secrets-import>
        <DialogHeader>
          <DialogTitle>{t('secretsPage.import.title')}</DialogTitle>
          <DialogDescription>{t('secretsPage.import.hint')}</DialogDescription>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => file.current?.click()}>
              <FileUp className="h-3.5 w-3.5" />
              {t('secretsPage.import.pickFile')}
            </Button>
            <span className="truncate text-[12px] text-muted-foreground">{t('secretsPage.import.orPaste')}</span>
            <input
              ref={file}
              type="file"
              className="hidden"
              onChange={(e) => {
                void pick(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>
          {entries.length === 0 ? (
            <Textarea
              rows={6}
              value={text}
              spellCheck={false}
              autoComplete="off"
              placeholder="GITHUB_TOKEN=…&#10;OPENAI_API_KEY=…" // i18n-exempt: sample variable names
              aria-label={t('secretsPage.import.paste')}
              onChange={(e) => {
                setText(e.target.value);
                setSource('.env');
              }}
              // code-font: the content of a .env file
              className="font-mono text-[12px] [@media_(pointer:coarse)]:text-[16px]"
            />
          ) : (
            <>
              <div className="flex items-center justify-between text-[12px] text-muted-foreground">
                <span>{t('secretsPage.import.found', { count: entries.length, file: source })}</span>
                <button type="button" className="hover:text-foreground" onClick={() => { setText(''); setSkipped(new Set()); }}>
                  {t('secretsPage.import.another')}
                </button>
              </div>
              <ul className="m-0 flex max-h-64 list-none flex-col gap-0.5 overflow-y-auto rounded-xl bg-muted/50 p-1.5">
                {entries.map((entry) => (
                  <li key={entry.line}>
                    <label className={`flex items-center gap-3 rounded-lg px-2.5 py-1.5 ${entry.problem ? 'opacity-60' : 'cursor-pointer hover:bg-background/60'}`}>
                      <input
                        type="checkbox"
                        disabled={entry.problem !== null}
                        checked={entry.problem === null && !skipped.has(entry.line)}
                        onChange={() => toggle(entry.line)}
                        data-import-entry={entry.name}
                      />
                      {/* code-font: an environment variable name */}
                      <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]">{entry.name}</span>
                      <span className="shrink-0 text-[11.5px] text-muted-foreground">
                        {entry.problem ? t(PROBLEM_KEYS[entry.problem]) : t('secretsPage.import.line', { line: entry.line })}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
                <legend className="mb-1 text-[12px] font-medium">{t('secretsPage.vault.whoCanUse')}</legend>
                <label className="flex items-center gap-2 text-[13px]">
                  <input type="radio" name="import-share" checked={!share} onChange={() => setShare(false)} />
                  {t('secretsPage.import.nobody')}
                </label>
                <label className="flex items-center gap-2 text-[13px]">
                  <input type="radio" name="import-share" checked={share} onChange={() => setShare(true)} />
                  {t('secretsPage.import.give')}
                </label>
                {share ? (
                  <div className="pl-6">
                    <RecipientPicker env={env} kinds={['everyone', 'project', 'agent']} value={recipient} onChange={setRecipient} />
                  </div>
                ) : null}
              </fieldset>
            </>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" disabled={run.busy} onClick={close}>{t('common.cancel')}</Button>
          <Button disabled={run.busy || chosen.length === 0 || blocked} onClick={() => void submit()}>
            {t('secretsPage.import.submit', { count: chosen.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
