'use client';

/**
 * "Install a plugin" in the local gallery (TODO #332): drop or pick a folder, a
 * `.tgz` or a `.zip` (TODO #345) on this computer, or one of the packages dropped in the plugins
 * folder and not installed yet. Every route opens the same sheet
 * (`usePluginInstall`), and only its Install button installs.
 *
 * Shown to a superadmin only — the daemon refuses everyone else anyway, this
 * just avoids a button that can only fail. The native pickers exist in the
 * desktop client (`window.timonDesktop.selectPluginSource`), on this
 * computer's own daemon only. Elsewhere (another machine, a web browser) the
 * folder or the archive is picked on the daemon's disk through its browser
 * (`directory.picker`, file mode for the archive — TODO #791), or an archive
 * of this computer is sent with the file input.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Archive, Blocks, FolderOpen, PackagePlus, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { PluginKindBadge } from '@/components/plugin-kind-badge';
import { Button } from '@/components/ui/button';
import { usePluginInstall } from '@/components/use-plugin-install';
import {
  ARCHIVE_ACCEPT,
  fetchCandidates,
  stageDetected,
  stagePath,
  type PluginCandidate,
} from '@/lib/plugin-install';
import { reportDirectoryPick, useDirectoryPicker } from '@/components/directory-browser';
import { nativePickerReachesDaemon } from '@/lib/directory-pick';
import { activeMachineId } from '@/lib/machines/machine-storage';
import { sseOn } from '@/lib/sse-stream';
import { t } from '@/lib/i18n';
import { carriesFiles, pluginDropRefusal, readPluginDrop } from '@/lib/plugin-drop';
import { cn } from '@/lib/utils';

type NativePicker = (kind: 'folder' | 'archive') => Promise<string | null>;

/** What the daemon's file browser lists for an archive: what `stagePath` accepts. */
const ARCHIVE_ENDINGS = ['.tgz', '.tar.gz', '.zip'] as const;

function nativePicker(): NativePicker | null {
  if (typeof window === 'undefined') return null;
  // On another machine the daemon would read a path of THIS disk (TIM-0136):
  // the upload sends the archive itself, whatever machine is driven.
  if (!nativePickerReachesDaemon(activeMachineId())) return null;
  const pick = window.timonDesktop?.selectPluginSource;
  return typeof pick === 'function' ? pick : null;
}

export function PluginInstallPanel({ onInstalled }: { onInstalled: () => Promise<void> }): React.ReactElement {
  const [candidates, setCandidates] = useState<PluginCandidate[]>([]);
  const [picker, setPicker] = useState<NativePicker | null>(null);
  const [over, setOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const daemonPicker = useDirectoryPicker();

  const loadCandidates = useCallback(async () => {
    try { setCandidates(await fetchCandidates()); } catch { setCandidates([]); }
  }, []);

  useEffect(() => {
    // Read after mount: `window` does not exist on the server render.
    setPicker(() => nativePicker());
    void loadCandidates();
    return sseOn('plugins_changed', () => { void loadCandidates(); });
  }, [loadCandidates]);

  const { staging, show, stageFile, returnFocus, dialogs } = usePluginInstall({
    onInstalled: () => Promise.all([onInstalled().catch(() => {}), loadCandidates()]),
  });

  const pickNative = async (kind: 'folder' | 'archive'): Promise<void> => {
    if (!picker) return;
    returnFocus.remember();
    let path: string | null;
    try { path = await picker(kind); } catch {
      toast.error(t('pluginsPage.install.pickerFailed'));
      return;
    }
    if (path) await show(kind, () => stagePath(path), { operation: 'stage', inputs: { path } });
  };

  const pickOnDaemon = async (kind: 'folder' | 'archive'): Promise<void> => {
    returnFocus.remember();
    const pick = kind === 'folder' ? await daemonPicker.pick('') : await daemonPicker.pickFile('', ARCHIVE_ENDINGS);
    if (pick.status === 'chosen') await show(kind, () => stagePath(pick.path), { operation: 'stage', inputs: { path: pick.path } });
    else reportDirectoryPick(pick);
  };

  const onFile = async (event: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) await stageFile(file);
  };

  const onDragOver = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!carriesFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = staging === null ? 'copy' : 'none';
    setOver(staging === null);
  };

  const onDrop = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!carriesFiles(event.dataTransfer)) return;
    event.preventDefault();
    setOver(false);
    if (staging !== null) return;
    const drop = readPluginDrop(event.dataTransfer);
    if (!drop) return;
    if (!drop.ok) {
      toast.error(pluginDropRefusal(drop.reason));
      return;
    }
    returnFocus.remember();
    void stageFile(drop.file);
  };

  const reading = staging !== null && !staging.startsWith('detected:');

  return (
    <section className="flex flex-col gap-4" aria-label={t('pluginsPage.install.sectionLabel')}>
      <input ref={fileInput} type="file" accept={ARCHIVE_ACCEPT} className="hidden" onChange={(e) => void onFile(e)} />
      <div
        onDragEnter={onDragOver}
        onDragOver={onDragOver}
        // Moving onto a button of the zone is not leaving it.
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
        onDrop={onDrop}
        data-plugin-drop=""
        className={cn(
          'flex flex-col items-center gap-4 rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors',
          over ? 'border-primary bg-primary/10' : 'border-muted-foreground/30 bg-muted/30',
        )}
      >
        <span className={cn('flex h-14 w-14 items-center justify-center rounded-full', over ? 'bg-primary/20 text-primary' : 'bg-muted text-muted-foreground')}>
          <PackagePlus className="h-7 w-7" aria-hidden />
        </span>
        <div className="flex flex-col gap-1">
          <p className="m-0 text-[15px] font-semibold" aria-live="polite">
            {reading ? t('pluginsPage.install.reading') : t('pluginsPage.install.drop.title')}
          </p>
          <p className="m-0 text-[12px] text-muted-foreground">{t('pluginsPage.install.drop.formats')}</p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={staging !== null}
            onClick={() => void (picker ? pickNative('folder') : pickOnDaemon('folder'))}
            className="gap-1.5"
            title={t(picker ? 'pluginsPage.install.pickFolder' : 'pluginsPage.install.pickFolderRemote')}
          >
            <FolderOpen className="h-4 w-4" aria-hidden />
            {t('pluginsPage.install.drop.chooseFolder')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={staging !== null}
            onClick={() => void (picker ? pickNative('archive') : pickOnDaemon('archive'))}
            className="gap-1.5"
            title={t(picker ? 'pluginsPage.install.pickArchive' : 'pluginsPage.install.pickArchiveRemote')}
          >
            <Archive className="h-4 w-4" aria-hidden />
            {t('pluginsPage.install.drop.chooseArchive')}
          </Button>
          {/* Another machine or a browser: an archive of this computer is sent. */}
          {!picker && (
            <Button
              size="sm"
              variant="outline"
              disabled={staging !== null}
              onClick={() => { returnFocus.remember(); fileInput.current?.click(); }}
              className="gap-1.5"
              title={t('pluginsPage.install.uploadArchive')}
            >
              <Upload className="h-4 w-4" aria-hidden />
              {t('pluginsPage.install.drop.sendArchive')}
            </Button>
          )}
        </div>
        <p className="m-0 text-[12px] text-muted-foreground">{t('pluginsPage.install.drop.reminder')}</p>
      </div>

      {candidates.length > 0 && (
        <div className="flex flex-col gap-2">
          <h2 className="m-0 text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            {t('pluginsPage.install.available', { count: candidates.length })}
          </h2>
          <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-2 p-0">
            {candidates.map((candidate) => (
              <li key={candidate.name}>
                <button
                  type="button"
                  disabled={staging !== null}
                  onClick={(event) => {
                    returnFocus.remember(event.currentTarget);
                    void show(`detected:${candidate.name}`, () => stageDetected(candidate.name), { operation: 'stage', inputs: { name: candidate.name } });
                  }}
                  className="flex w-full items-center gap-3 rounded-md bg-muted/30 px-3 py-2 text-left transition-colors hover:bg-muted/60 disabled:opacity-60"
                  aria-label={t('pluginsPage.openDetails', { name: candidate.label ?? candidate.pkg })}
                >
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded bg-muted/70">
                    {candidate.format === 'archive'
                      ? <Archive className="h-4 w-4 text-muted-foreground" aria-hidden />
                      : <Blocks className="h-4 w-4 text-muted-foreground" aria-hidden />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="m-0 truncate text-[13px] font-medium">{candidate.label ?? candidate.pkg}</p>
                    <p className="m-0 truncate text-[11px] tabular-nums text-muted-foreground">
                      {candidate.pkg} · {candidate.version}
                      {staging === `detected:${candidate.name}` ? ` · ${t('pluginsPage.install.reading')}` : ''}
                    </p>
                    {candidate.kind.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {candidate.kind.map((kind) => <PluginKindBadge key={kind} kind={kind} />)}
                      </div>
                    )}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {daemonPicker.dialog}

      {dialogs}
    </section>
  );
}
