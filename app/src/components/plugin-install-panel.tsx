'use client';

/**
 * "Install a plugin" in the local gallery (TODO #332): pick a folder, a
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
import { Archive, Blocks, ChevronDown, FolderOpen, PackagePlus, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { PluginKindBadge } from '@/components/plugin-kind-badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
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
  const fileInput = useRef<HTMLInputElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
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
    // The menu item is gone by the time the sheet closes: its button is the way back.
    returnFocus.remember(menuButton.current);
    let path: string | null;
    try { path = await picker(kind); } catch {
      toast.error(t('pluginsPage.install.pickerFailed'));
      return;
    }
    if (path) await show(kind, () => stagePath(path), { operation: 'stage', inputs: { path } });
  };

  const pickOnDaemon = async (kind: 'folder' | 'archive'): Promise<void> => {
    returnFocus.remember(menuButton.current);
    const pick = kind === 'folder' ? await daemonPicker.pick('') : await daemonPicker.pickFile('', ARCHIVE_ENDINGS);
    if (pick.status === 'chosen') await show(kind, () => stagePath(pick.path), { operation: 'stage', inputs: { path: pick.path } });
    else reportDirectoryPick(pick);
  };

  const onFile = async (event: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    returnFocus.remember(menuButton.current);
    if (file) await stageFile(file);
  };

  return (
    <section className="mt-4 flex flex-col gap-3" aria-label={t('pluginsPage.install.sectionLabel')}>
      <div className="flex flex-wrap items-center gap-2">
        <input ref={fileInput} type="file" accept={ARCHIVE_ACCEPT} className="hidden" onChange={(e) => void onFile(e)} />
        {picker
          ? (
            // Non-modal: its items end up opening the review dialog (TIM-0035).
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button ref={menuButton} size="sm" disabled={staging !== null} className="gap-1.5">
                  <PackagePlus className="h-4 w-4" aria-hidden />
                  {staging ? t('pluginsPage.install.reading') : t('pluginsPage.install.button')}
                  <ChevronDown className="h-3.5 w-3.5 opacity-70" aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem onSelect={() => void pickNative('folder')} className="gap-2">
                  <FolderOpen className="h-4 w-4" aria-hidden />
                  {t('pluginsPage.install.pickFolder')}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void pickNative('archive')} className="gap-2">
                  <Archive className="h-4 w-4" aria-hidden />
                  {t('pluginsPage.install.pickArchive')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )
          : (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button ref={menuButton} size="sm" disabled={staging !== null} className="gap-1.5">
                  <PackagePlus className="h-4 w-4" aria-hidden />
                  {staging ? t('pluginsPage.install.reading') : t('pluginsPage.install.button')}
                  <ChevronDown className="h-3.5 w-3.5 opacity-70" aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem onSelect={() => void pickOnDaemon('folder')} className="gap-2">
                  <FolderOpen className="h-4 w-4" aria-hidden />
                  {t('pluginsPage.install.pickFolderRemote')}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void pickOnDaemon('archive')} className="gap-2">
                  <Archive className="h-4 w-4" aria-hidden />
                  {t('pluginsPage.install.pickArchiveRemote')}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => fileInput.current?.click()} className="gap-2">
                  <Upload className="h-4 w-4" aria-hidden />
                  {t('pluginsPage.install.uploadArchive')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        <p className="m-0 text-[12px] text-muted-foreground">
          {t(picker ? 'pluginsPage.install.hintDesktop' : 'pluginsPage.install.hintRemote')}
        </p>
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
