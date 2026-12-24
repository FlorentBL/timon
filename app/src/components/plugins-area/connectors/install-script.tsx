'use client';

/**
 * Under the paste field when the text is an install script (`curl … | sh`):
 * says so, and reads the script once asked. Nothing leaves before that click,
 * and then the script's address alone; its text comes back as plain data.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { CircleAlert } from 'lucide-react';
import { hasKey, t } from '@/lib/i18n';
import type { McpDraft } from '@/lib/mcp-draft';
import type { InstallScript } from '@/lib/mcp-paste';
import { readMcpScript } from '@/lib/mcp-script';
import { readScript } from './api';
import { Busy, McpButton } from './mcp-dialog';

function reasonOf(error: { code: string; message: string }): string {
  const key = `connectorsSpace.add.script.${error.code}`;
  return hasKey(key) ? t(key) : error.message;
}

/** Mount it with the address as its key: another script starts afresh. */
export function InstallScriptNotice({ install, onFound, onByHand }: {
  install: InstallScript;
  onFound: (drafts: McpDraft[]) => void;
  onByHand: () => void;
}): ReactElement {
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState<string | null>(install.blocked ? t(`connectorsSpace.add.script.${install.blocked}`) : null);
  /** The failure may pass: reading again is offered. */
  const [retry, setRetry] = useState(false);
  const running = useRef<AbortController | null>(null);
  // The arguments may still be edited while the script comes.
  const latest = useRef(install);
  latest.current = install;
  useEffect(() => () => running.current?.abort(), []);

  const read = async (): Promise<void> => {
    const controller = new AbortController();
    running.current = controller;
    setReading(true);
    setProblem(null);
    let failure: string;
    let again = true;
    try {
      const result = await readScript(install.url, controller.signal);
      if (controller.signal.aborted) return;
      const drafts = result.ok ? readMcpScript(result.text, latest.current) : [];
      if (drafts.length > 0) {
        onFound(drafts);
        return;
      }
      failure = result.ok ? t('connectorsSpace.add.script.nothing') : reasonOf(result.error);
      again = !result.ok && (result.error.code === 'timeout' || result.error.code === 'unreachable');
    } catch (err) {
      if (controller.signal.aborted) return;
      failure = (err as Error).message;
    }
    setReading(false);
    setRetry(again);
    setProblem(failure);
  };

  return (
    <div className="mt-2.5 text-[13.5px]" data-install-script>
      {problem ? (
        <>
          <p role="alert" className="m-0 flex gap-2 text-warning">
            <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 break-words">{problem}</span>
          </p>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
            {retry && (
              <button type="button" className="rounded-lg font-medium text-primary" onClick={() => void read()}>
                {t('connectorsSpace.add.script.retry')}
              </button>
            )}
            <button type="button" className="rounded-lg font-medium text-primary" onClick={onByHand}>
              {t('connectorsSpace.add.byHand')}
            </button>
          </div>
        </>
      ) : (
        <>
          <p role="status" className="m-0 break-words">{t('connectorsSpace.add.script.found', { host: install.host })}</p>
          <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
            <McpButton variant="secondary" disabled={reading} onClick={() => void read()}>
              {reading && <Busy />}
              {reading ? t('connectorsSpace.add.script.reading') : t('connectorsSpace.add.script.read')}
            </McpButton>
            <span className="min-w-0 text-[13px] text-muted-foreground">{t('connectorsSpace.add.script.notRun')}</span>
          </div>
        </>
      )}
    </div>
  );
}
