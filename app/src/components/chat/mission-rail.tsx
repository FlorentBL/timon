'use client';

import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { AlertCircle, AppWindow, Archive, ArchiveRestore, Check, ChevronDown, Copy, Filter, GitFork, PanelLeft, PanelRight, Pencil, PictureInPicture2, Pin, PinOff, Search, Share2, Square, SquarePen, TerminalSquare, Trash2, X, type LucideIcon } from 'lucide-react';
import * as Dropdown from '@radix-ui/react-dropdown-menu';
import { toast } from 'sonner';

import { cn } from '@/lib/utils';
import { t as i18n } from '@/lib/i18n';
import { formatDateTime, formatRelativeTime } from '@/lib/intl';
import { WIDGET_TOOLBAR, WidgetButton, widgetButtonClass } from '@/components/widget-toolbar';
import { RoleBadge } from '@/components/role-badge';
import { ActiveAgentAvatar, useAgentIdentities } from '@/components/agent-avatar';
import { useWidgetEditing } from '@/components/widget-host/widget-host';
import { useStoredLayout } from '@/hooks/use-stored-layout';
import { MISSION_RAIL_DISPLAY_SCOPE, missionRailDisplayChanged, readMissionRailDisplay, writeMissionRailDisplay, type MissionRailDisplay } from '@/lib/mission-rail-display';
import { buildMissionRail } from '@/lib/mission-rail-groups';
import { STATE_VISUALS, type ActiveState } from '@/lib/agent-state';
import { agentRoleKey, resolveRole } from '@/lib/roles';
import { Slot } from '@/lib/plugin-host/render';
import { isMissionOrigin } from '@/lib/mission-origin';
import { MissionOriginIcon } from '@/components/mission-origin-icon';
import { FileContextMenu, type FileMenuItem } from './file-context-menu';
import { NewMissionMenu, type NewMissionOptions } from './new-mission-menu';
import { openInIsland, useIslandBus } from '@/lib/island-bus';
import { chatIslandContent } from '@/lib/chat-island-params';
import { QUICK_OPEN_EDGES, canDragToIsland, chatSplitActions, startChatIslandDrag } from '@/lib/chat-island-drag';
import { missionDisplayTitle } from '@/lib/mission-title';
import { shortSessionId } from '@/lib/mission-session-id';
import { useMe } from '@/hooks/use-me';
import { actingUser } from '@/lib/auth';
import { HumanFace, humanSpeaker } from './human-speaker';
import type { MissionSummary } from './chat-types';
import { NativeViewCover } from '@/lib/native-view-cover';
import { confirmAction } from '@/components/confirm-dialog/confirm-dialog-context';
import { missionSearchQuery, type MissionSearchResult } from '@/lib/mission-rail-search';
import { MissionSearchResults, useMissionSearch } from './mission-search-results';
import { MissionRemovalDialog } from './mission-removal-dialog';
import { MissionArchivedBadge, MissionPinnedMark } from './mission-marks';
import { archiveExplainerSkipped, archivedMissionsQuery, setMissionArchived, skipArchiveExplainer } from '@/lib/mission-archive';
import { mayPurgeMission, purgeMission } from '@/lib/mission-purge';
import { setMissionPinned } from '@/lib/mission-pin';
import { forkMission, forkSourceOf } from '@/lib/mission-fork';
import { useLicense } from '@/lib/license';
import { sharingAvailable } from '@/lib/mission-sharing';
import { MissionShareSlot } from './mission-share';

/** Picto of each button of the menu's "Open" row; `center` is the single choice below 768 px. */
const OPEN_ICONS: Partial<Record<string, LucideIcon>> = {
  float: PictureInPicture2,
  right: PanelRight,
  left: PanelLeft,
  center: AppWindow,
};

/** Role of a mission whose agent declares none. */
const OTHER_ROLE = 'other';

/** A child row's slice of its group's island: indent, theme-following tint,
 *  and the timeline spine on a pseudo-element (AGENTS.md rule 16 bans a
 *  border or a one-pixel element as a vertical line). `pb-px` replaces the
 *  rows' `mb-px` so the tint and the spine run unbroken. */
const CHILD_ROW = 'ml-3 pb-px pl-3 pr-1 bg-foreground/[0.04] before:absolute before:bottom-0 before:left-1.5 before:top-0 before:w-px before:bg-foreground/15';
/** The open child's fill: opaque card under the island tint. */
const OPEN_CHILD_FILL = 'bg-card bg-[linear-gradient(hsl(var(--foreground)/0.04),hsl(var(--foreground)/0.04))]';

/**
 * The project's missions, as a panel the client half of `@timon/missions`
 * places in a widget zone (§10.12). A toolbar says the filter in effect and
 * opens it (role, automated missions, grouping by orchestrator, avatar); the
 * rows come from `lib/mission-rail-groups.ts`.
 *
 * Memoised: the page around it renders for every fragment of a voice call and
 * every step of a turn, and its hundreds of rows only follow its own props.
 */
export const MissionRail = memo(function MissionRail({
  agentId,
  missions,
  ancestors,
  pinned,
  currentMissionId,
  thinking,
  onPick,
  onNew,
  newMission,
  onKill,
  archiveScope,
  onMissionsChanged,
  loading = false,
}: {
  agentId: string;
  missions: MissionSummary[];
  /** `missions` holds only the list's first rows, the rest on its way: no
   *  count is given and no filter says "none" until it is whole. */
  loading?: boolean;
  /** Parents of `missions` outside the list (`?ancestors=1`): grouped, they head their children. */
  ancestors?: MissionSummary[];
  /** The person's pins older than `missions` (`?pinned=1`): rows of the current view, at its head. */
  pinned?: MissionSummary[];
  currentMissionId: string | null;
  thinking?: boolean;
  onPick: (id: string, permId?: string | null) => void;
  onNew: () => void;
  newMission?: NewMissionOptions | null;
  onKill?: (id: string) => Promise<void>;
  /** Where the Archives view reads (the chat's own list scope); absent = no archive gestures. */
  archiveScope?: { project: string | null };
  /** Asks the chat to read its list again, after an archive or a restore. */
  onMissionsChanged?: () => void;
}) {
  const editing = useWidgetEditing();
  const { identityOf } = useAgentIdentities();
  const me = useMe();
  // Missions of the active machine are owned by the account acting there.
  const viewer = actingUser(me);
  const displayStore = useStoredLayout(MISSION_RAIL_DISPLAY_SCOPE);
  const display = readMissionRailDisplay(displayStore.raw);
  const { showAvatar, mineOnly, groupByOrchestrator, expandSubagents } = display;
  // A patch on the row as it stands when written: replayed after another
  // window's write (TODO #647), it keeps that window's other setting.
  const setDisplay = (patch: Partial<MissionRailDisplay>) => {
    void displayStore.update((raw) => writeMissionRailDisplay({ ...readMissionRailDisplay(raw), ...patch }));
  };
  const [killing, setKilling] = useState<string | null>(null);
  /** Right-click menu on a row, and the row being renamed inline. */
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  /** Names just typed, shown until the next poll brings the stored one. */
  const [renamed, setRenamed] = useState<Record<string, string | null>>({});
  /** Role filter, client-side and per window: the roles present vary from one
   *  project to the next, so a stored "coder" would empty another project's
   *  list behind a filter nobody remembers setting. */
  const [roleFilter, setRoleFilter] = useState<string>('all');
  /** Groups the user flipped away from the stored default (`expandSubagents`):
   *  per window, not stored. A new default starts from a clean slate, or a
   *  group opened by hand would fold once the default opens them all. */
  const [toggled, setToggled] = useState<ReadonlySet<string>>(() => new Set());
  /** The current missions or the person's archive (TODO #1228); per window, like the role. */
  const [view, setView] = useState<'current' | 'archives'>('current');
  /** The Archives view's own list, read when it opens; `null` while it loads. */
  const [archived, setArchived] = useState<MissionSummary[] | null>(null);
  /** Archives (`true`) and restores (`false`) made here, shown until the chat's next read brings them. */
  const [justArchived, setJustArchived] = useState<Readonly<Record<string, boolean>>>({});
  /** The same gestures as the search results see them: their answer is not read again until the query changes. */
  const [searchArchived, setSearchArchived] = useState<Readonly<Record<string, boolean>>>({});
  /** Right-click menu on a search result, which is not a row of the list. */
  const [searchMenu, setSearchMenu] = useState<{ result: MissionSearchResult; x: number; y: number } | null>(null);
  /** The mission whose archive explanation is open. */
  const [archiveAsk, setArchiveAsk] = useState<{ id: string; title: string } | null>(null);
  /** The conversation whose share dialog is open (`mission.share`). */
  const [shareAsk, setShareAsk] = useState<{ id: string; title: string } | null>(null);
  const closeShare = useCallback(() => setShareAsk(null), []);
  const sharingOffered = sharingAvailable(useLicense());
  /** Missions deleted here, kept out of the list until the chat's next read drops them. */
  const [justDeleted, setJustDeleted] = useState<ReadonlySet<string>>(() => new Set());
  /** The mission whose "delete for good" warning is open. */
  const [purgeAsk, setPurgeAsk] = useState<{ id: string; title: string } | null>(null);
  /** Pins and unpins made here (stamp, or `null`), shown until the chat's next read brings them. */
  const [justPinned, setJustPinned] = useState<Readonly<Record<string, number | null>>>({});
  // A new read drops the gestures it already carries; one it does not carry
  // yet (a poll that left before the click) stays shown.
  const [pinsReadFrom, setPinsReadFrom] = useState({ missions, pinned, ancestors });
  if (pinsReadFrom.missions !== missions || pinsReadFrom.pinned !== pinned || pinsReadFrom.ancestors !== ancestors) {
    setPinsReadFrom({ missions, pinned, ancestors });
    if (Object.keys(justPinned).length) {
      const stored = new Map([...(ancestors ?? []), ...missions, ...(pinned ?? [])].map((m) => [m.id, m.pinned_at != null]));
      setJustPinned((prev) => Object.fromEntries(Object.entries(prev).filter(([id, at]) => (stored.get(id) ?? false) !== (at != null))));
    }
    if (Object.keys(justArchived).length) {
      // A read that no longer carries the mission agrees too: an archived one
      // left the page, a restored one is back in it or out of reach.
      const stored = new Map([...(ancestors ?? []), ...missions, ...(pinned ?? [])].map((m) => [m.id, m.archived === true]));
      setJustArchived((prev) => Object.fromEntries(Object.entries(prev).filter(([id, on]) => {
        const read = stored.get(id);
        return read !== undefined && read !== on;
      })));
    }
  }
  const archives = view === 'archives' && archiveScope !== undefined;
  /** The current view still waits for the rest of its list. */
  const filling = loading && !archives;
  const archiveProject = archiveScope?.project ?? null;
  const loadArchived = useCallback(async () => {
    try {
      const r = await fetch(archivedMissionsQuery({ project: archiveProject, agent: agentId }), { cache: 'no-store' });
      const j = r.ok ? await r.json() as { missions?: MissionSummary[] } : {};
      setArchived(j.missions ?? []);
    } catch {
      setArchived([]);
    }
  }, [archiveProject, agentId]);
  useEffect(() => {
    if (!archives) return;
    setArchived(null);
    void loadArchived();
  }, [archives, loadArchived]);
  /** The gestures made here, on rows the chat's next read has not brought yet. */
  const withLocalGestures = useCallback((rows: MissionSummary[]) => {
    let current = rows;
    if (Object.keys(justPinned).length) {
      current = current.map((m) => (m.id in justPinned ? { ...m, pinned: justPinned[m.id] != null, pinned_at: justPinned[m.id] } : m));
    }
    if (Object.keys(justArchived).length) {
      current = current.map((m) => (m.id in justArchived ? { ...m, archived: justArchived[m.id] } : m));
    }
    return justDeleted.size ? current.filter((m) => !justDeleted.has(m.id)) : current;
  }, [justPinned, justArchived, justDeleted]);
  /** The current view's rows (page and pins) with the gestures made here; `null` in the Archives view. */
  const current = useMemo(() => {
    if (archives) return null;
    let rows = missions;
    if (pinned?.length) {
      const ids = new Set(missions.map((m) => m.id));
      rows = [...missions, ...pinned.filter((m) => !ids.has(m.id))];
    }
    return withLocalGestures(rows);
  }, [archives, missions, pinned, withLocalGestures]);
  const listed = useMemo(() => {
    if (!current) return justDeleted.size ? (archived ?? []).filter((m) => !justDeleted.has(m.id)) : archived ?? [];
    return current.filter((m) => !m.archived);
  }, [current, archived, justDeleted]);
  // A head older than the page comes from here. A row archived here joins
  // them: the next read drops it from the page and returns it as an archived
  // ancestor, so it keeps heading its children, as it will after a reload.
  const shownAncestors = useMemo(() => {
    if (!current) return undefined;
    const fromPage = current.filter((m) => m.archived);
    const shown = ancestors?.length ? withLocalGestures(ancestors) : [];
    return fromPage.length || shown.length ? [...shown, ...fromPage] : undefined;
  }, [current, ancestors, withLocalGestures]);
  const [toggledFor, setToggledFor] = useState(expandSubagents);
  if (toggledFor !== expandSubagents) {
    setToggledFor(expandSubagents);
    setToggled(new Set());
  }
  /** The search field (TODO #1049): per window, never stored. Empty = the normal list. */
  const [searchText, setSearchText] = useState('');
  /** The field hides behind the magnifier until asked for; it only closes empty,
   *  so a query never keeps filtering behind a field nobody sees. */
  const [searchOpen, setSearchOpen] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const searchToggle = useRef<HTMLButtonElement>(null);
  const searchShown = searchOpen || searchText !== '';
  // The field mounts on the click that opens it: focus it once it is there.
  useEffect(() => {
    if (searchOpen) searchInput.current?.focus();
  }, [searchOpen]);
  const closeSearch = () => {
    setSearchOpen(false);
    searchToggle.current?.focus();
  };
  const searchQ = missionSearchQuery(searchText);
  const search = useMissionSearch(searchQ);
  // A new query reads the archive state afresh: the gestures made on the
  // previous answer are in it by then.
  const [searchArchivedFor, setSearchArchivedFor] = useState(searchQ);
  if (searchArchivedFor !== searchQ) {
    setSearchArchivedFor(searchQ);
    setSearchArchived({});
    setSearchMenu(null);
  }

  // The role is the agent's field, never its name's suffix (AGENTS.md): the
  // identity's role once the agents are read, the row's own copy until then.
  const roleOf = useCallback(
    (m: MissionSummary) => identityOf(m.agent_name ?? agentId).roleKey ?? agentRoleKey(m.agent_role) ?? OTHER_ROLE,
    [identityOf, agentId],
  );
  // "Automated missions" off = the historical `mineOnly` (TODO #284): an origin
  // filter, not an owner one (TIM-0118).
  const rail = useMemo(
    () => buildMissionRail(listed, {
      group: groupByOrchestrator,
      hideAutomated: mineOnly,
      openMissionId: currentMissionId,
      roleOf,
      role: roleFilter,
      // The current list's parents; the Archives view groups only what it lists.
      ancestors: shownAncestors,
    }),
    [listed, shownAncestors, groupByOrchestrator, mineOnly, currentMissionId, roleOf, roleFilter],
  );
  /** Every row drawn, whatever list it came from (page, pins, ancestors): what a row's menu acts on. */
  const shownById = useMemo(
    () => new Map(rail.entries.flatMap((e) => [e.mission, ...e.children]).map((m) => [m.id, m])),
    [rail],
  );
  const { activeRole } = rail;
  const roleLabel = (role: string) => (role === OTHER_ROLE ? i18n('missionRail.otherRole') : resolveRole(role)?.label ?? role);
  const filterChanged = activeRole !== 'all' || missionRailDisplayChanged(display) || view !== 'current';

  function toggleGroup(id: string) {
    setToggled((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  /** The standard confirmation of a destructive gesture in the product. */
  function confirmKill(id: string) {
    void confirmAction({ title: i18n('missionRail.killConfirm'), confirmLabel: i18n('confirmDialog.stop'), destructive: true })
      .then((yes) => { if (yes) void doKill(id); });
  }

  async function doKill(id: string) {
    setKilling(id);
    try { await onKill?.(id); } finally { setKilling(null); }
  }

  /** Archives at once when the person asked not to be told again, else explains first. */
  async function askArchive(id: string, title: string) {
    if (await archiveExplainerSkipped()) void doArchive(id, true);
    else setArchiveAsk({ id, title });
  }

  async function doArchive(id: string, archive: boolean) {
    setJustArchived((prev) => ({ ...prev, [id]: archive }));
    setSearchArchived((prev) => ({ ...prev, [id]: archive }));
    if (!archive) setArchived((prev) => prev?.filter((m) => m.id !== id) ?? prev);
    const ok = await setMissionArchived(id, archive);
    if (!ok) {
      setJustArchived((prev) => { const { [id]: _dropped, ...rest } = prev; return rest; });
      setSearchArchived((prev) => { const { [id]: _dropped, ...rest } = prev; return rest; });
      if (!archive) void loadArchived();
      toast.error(i18n(archive ? 'missionRail.archiveFailed' : 'missionRail.restoreFailed'));
      return;
    }
    toast.success(i18n(archive ? 'missionRail.archived' : 'missionRail.restored'));
    onMissionsChanged?.();
  }

  /** Pins or unpins at once; the row moves back on a refusal. */
  async function doPin(id: string, pin: boolean) {
    setJustPinned((prev) => ({ ...prev, [id]: pin ? Date.now() : null }));
    const ok = await setMissionPinned(id, pin);
    if (!ok) {
      setJustPinned((prev) => { const { [id]: _dropped, ...rest } = prev; return rest; });
      toast.error(i18n(pin ? 'missionRail.pinFailed' : 'missionRail.unpinFailed'));
      return;
    }
    onMissionsChanged?.();
  }

  /** Deletes for good once the warning was answered; the row leaves at once and comes back on a refusal. */
  async function doPurge(id: string) {
    setJustDeleted((prev) => new Set(prev).add(id));
    const outcome = await purgeMission(id);
    if (outcome !== 'deleted') {
      setJustDeleted((prev) => { const next = new Set(prev); next.delete(id); return next; });
      toast.error(i18n(outcome === 'running' ? 'missionRail.deleteRunning' : 'missionRail.deleteFailed'));
      return;
    }
    setArchived((prev) => prev?.filter((m) => m.id !== id) ?? prev);
    toast.success(i18n('missionRail.deleted'));
    // The open chat would keep showing a conversation that no longer exists.
    if (id === currentMissionId) onNew();
    onMissionsChanged?.();
  }

  /** Forks on the source's agent, then opens the fork beside the list, in an
   *  island to the right; with no workspace on screen, the chat takes it. The
   *  daemon summarises the source first, so the toast waits with the person. */
  async function doFork(m: MissionSummary) {
    const toastId = toast.loading(i18n('missionRail.forking', { title: titleOf(m) }));
    const forkId = await forkMission(m.id);
    if (!forkId) {
      toast.error(i18n('missionRail.forkFailed'), { id: toastId });
      return;
    }
    toast.success(i18n('missionRail.forked'), { id: toastId });
    onMissionsChanged?.();
    const content = chatIslandContent(m.agent_name ?? agentId, forkId);
    const opened = bus.present && openInIsland(content, { edge: bus.narrow ? 'center' : 'right' });
    if (!opened) onPick(forkId);
  }

  async function commitRename(id: string, value: string) {
    setRenaming(null);
    const title = value.replace(/\s+/g, ' ').trim() || null;
    setRenamed((prev) => ({ ...prev, [id]: title }));
    try {
      // A name typed here is `manual`: the daemon never overwrites it with a
      // generated one. Once stored, the list reads it from the row itself.
      const r = await fetch(`/api/ui/missions/${encodeURIComponent(id)}/title`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title }),
      });
      if (r.ok) setRenamed((prev) => { const { [id]: _done, ...rest } = prev; return rest; });
    } catch {
      // The next poll restores the stored name.
    }
  }

  /** Name shown for a mission (`lib/mission-title.ts`): the stored title —
   *  typed here, set by the launcher or generated —, else the Kanban task
   *  title, else the prompt without its `TASK_ID: <uuid>` preamble. A name just
   *  typed shows at once, until the stream or the poll brings the stored one. */
  function titleOf(m: MissionSummary): string {
    return missionDisplayTitle({ ...m, title: m.id in renamed ? renamed[m.id] : m.title }, i18n('missionRail.emptyTitle'));
  }

  // A mission opens next to the page on screen (ISLAND-WORKSPACE.md §6, §11);
  // not while the layout is edited, where the card itself is what moves.
  const bus = useIslandBus();
  const draggableRows = canDragToIsland(bus) && !editing;
  const menuMission = menu ? shownById.get(menu.id) : undefined;
  // Absent until the CLI has reported its session (or from an older daemon).
  const menuSessionId = menuMission?.session_id ?? null;
  // The menu reads in sections, with no line between them (AGENTS.md rule 7):
  // open, edit (Fork joins Rename), copy, end of life (Archive and Delete
  // join Stop, last, where a slip of the pointer reaches them least).
  const openActions = menuMission ? chatSplitActions(bus, menuMission.agent_name ?? agentId, menuMission.id, undefined, QUICK_OPEN_EDGES) : [];
  const openSection: FileMenuItem[] = openActions.length > 0
    ? [{
        key: 'open',
        label: i18n('missionRail.open'),
        icon: <span aria-hidden className="size-3.5 shrink-0" />,
        onSelect: () => {},
        actions: openActions.map((a) => {
          const Icon = OPEN_ICONS[a.edge] ?? AppWindow;
          return { key: a.key, label: a.label, icon: <Icon className="size-3.5" />, onSelect: a.onSelect };
        }),
      }]
    : [];
  const editSection: FileMenuItem[] = menuMission
    ? [
        {
          key: 'rename',
          label: i18n('chatPage.renameMission'),
          icon: <Pencil className="size-3.5" />,
          onSelect: () => setRenaming({ id: menuMission.id, value: titleOf(menuMission) }),
        },
        {
          key: 'fork',
          label: i18n('missionRail.fork'),
          icon: <GitFork className="size-3.5" />,
          onSelect: () => { void doFork(menuMission); },
        },
        // Pro: only the owner shares, and only where several accounts exist.
        // The routes check both again; this keeps an entry that could only
        // be refused out of the menu.
        ...(sharingOffered && viewer && menuMission.owner?.id === viewer.id
          ? [{
              key: 'share',
              label: i18n('missionSharing.menu'),
              icon: <Share2 className="size-3.5" />,
              onSelect: () => setShareAsk({ id: menuMission.id, title: titleOf(menuMission) }),
            }]
          : []),
      ]
    : [];
  const copySection: FileMenuItem[] = menuMission
    ? [
        {
          key: 'copy-id',
          label: i18n('chatPage.copyMissionId'),
          icon: <Copy className="size-3.5" />,
          onSelect: () => { void navigator.clipboard?.writeText(menuMission.id).then(() => toast.success(menuMission.id), () => {}); },
        },
        ...(menuSessionId
          ? [{
              key: 'copy-session-id',
              label: i18n('chatPage.copyCliSessionId'),
              detail: shortSessionId(menuSessionId),
              title: menuSessionId,
              icon: <TerminalSquare className="size-3.5" />,
              onSelect: () => { void navigator.clipboard?.writeText(menuSessionId).then(() => toast.success(menuSessionId), () => {}); },
            }]
          : []),
      ]
    : [];
  // Next to Archive: the two per-account gestures sit together. Not in the
  // Archives view, whose missions are not in the list a pin would head.
  const pinItems: FileMenuItem[] = menuMission && archiveScope && !archives
    ? [menuMission.pinned_at != null
        ? {
            key: 'unpin',
            label: i18n('missionRail.unpin'),
            icon: <PinOff className="size-3.5" />,
            onSelect: () => { void doPin(menuMission.id, false); },
          }
        : {
            key: 'pin',
            label: i18n('missionRail.pin'),
            icon: <Pin className="size-3.5" />,
            onSelect: () => { void doPin(menuMission.id, true); },
          }]
    : [];
  // An archived group head stays in the current view to hold its children:
  // it offers its restore, as in the Archives view.
  const archiveItems: FileMenuItem[] = menuMission && archiveScope
    ? [archives || menuMission.archived
        ? {
            key: 'restore',
            label: i18n('missionRail.restore'),
            icon: <ArchiveRestore className="size-3.5" />,
            onSelect: () => { void doArchive(menuMission.id, false); },
          }
        : {
            key: 'archive',
            label: i18n('missionRail.archive'),
            icon: <Archive className="size-3.5" />,
            onSelect: () => { void askArchive(menuMission.id, titleOf(menuMission)); },
          }]
    : [];
  const deleteItems: FileMenuItem[] = menuMission && mayPurgeMission(menuMission, viewer)
    ? [{
        key: 'delete',
        label: i18n('missionRail.delete'),
        icon: <Trash2 className="size-3.5" />,
        danger: true,
        onSelect: () => setPurgeAsk({ id: menuMission.id, title: titleOf(menuMission) }),
      }]
    : [];
  const endSection: FileMenuItem[] = [
    ...pinItems,
    ...archiveItems,
    ...deleteItems,
    ...(menuMission && onKill && menuMission.running
      ? [{
          key: 'stop',
          label: i18n('chatPage.stopMission'),
          icon: <Square className="size-3.5 fill-current" />,
          danger: true,
          onSelect: () => confirmKill(menuMission.id),
        }]
      : []),
  ];
  const menuItems: FileMenuItem[] = menuMission ? [...openSection, ...editSection, ...copySection, ...endSection] : [];

  // A search result is often not in the list at all (an archived mission never
  // is): its menu holds what a result carries — open, copy, archive or restore.
  const searchHit = searchMenu?.result;
  const searchHitArchived = searchHit ? (searchArchived[searchHit.mission_id] ?? searchHit.archived === true) : false;
  const searchHitTitle = searchHit
    ? missionDisplayTitle({ id: searchHit.mission_id, title: searchHit.title, task_title: searchHit.task_title, mission: searchHit.mission }, i18n('missionRail.emptyTitle'))
    : '';
  const searchMenuItems: FileMenuItem[] = searchHit
    ? [
        {
          key: 'open',
          label: i18n('missionRail.open'),
          icon: <AppWindow className="size-3.5" />,
          onSelect: () => onPick(searchHit.mission_id, null),
        },
        {
          key: 'copy-id',
          label: i18n('chatPage.copyMissionId'),
          icon: <Copy className="size-3.5" />,
          onSelect: () => { void navigator.clipboard?.writeText(searchHit.mission_id).then(() => toast.success(searchHit.mission_id), () => {}); },
        },
        ...(archiveScope
          ? [searchHitArchived
              ? {
                  key: 'restore',
                  label: i18n('missionRail.restore'),
                  icon: <ArchiveRestore className="size-3.5" />,
                  onSelect: () => { void doArchive(searchHit.mission_id, false); },
                }
              : {
                  key: 'archive',
                  label: i18n('missionRail.archive'),
                  icon: <Archive className="size-3.5" />,
                  onSelect: () => { void askArchive(searchHit.mission_id, searchHitTitle); },
                }]
          : []),
      ]
    : [];

  /** One row of the rail. A group head gets its fold toggle and pulses while
   *  one of its children works. Unfolded children sit on a tinted island
   *  hung under their head, threaded by a timeline spine; each child row
   *  paints its own slice of the island (the first and last round its
   *  corners), so the group itself stays a box-less `contents`. A context
   *  head (another role than the filter's, kept to place its children) is
   *  dimmed, and says so to a screen reader. */
  function renderRow(
    m: MissionSummary,
    group?: { count: number; folded: boolean; forced: boolean; childWorking: boolean; context: boolean },
    child?: { first: boolean; last: boolean },
  ) {
    const on = m.id === currentMissionId;
    const needsAction = Boolean(m.pending_action_at);
    const isChat = !m.task_id;
    const isPinned = m.pinned_at != null;
    // Only a group head is drawn archived outside the Archives view: it stays
    // to hold its children, as the search shows an archived result.
    const shownArchived = !archives && m.archived === true;
    // Prefer the Kanban task title when this mission was spawned
    // by the dispatcher; fall back to the prompt with the
    // `TASK_ID: <uuid>` preamble peeled off so the rail never
    // shows raw uuids as titles.
    const title = titleOf(m);
    const missionAgent = m.agent_name ?? agentId;
    // On the open mission, `thinking` (local SSE stream) is
    // fresher than the list's poll: it flips on the first delta.
    // On the others, we fall back to the turn state returned by
    // the server — otherwise only one mission showed the
    // indicator, the chat's.
    const isCurrentThinking = on ? thinking : !!m.turn_active;
    const state: ActiveState = isCurrentThinking || group?.childWorking ? 'thinking' : 'idle';
    const lastTs = m.last_event_at ?? m.started_at;
    const shortTaskId = m.task_id ? m.task_id.slice(0, 8) : null;
    // Someone else's mission (a superadmin's view, TIM-0118): its
    // owner's face, so the rail no longer reads as all the viewer's.
    const foreignOwner = m.owner && viewer && m.owner.id !== viewer.id ? humanSpeaker(m.owner, viewer) : null;
    const forkSource = forkSourceOf(m);
    const forkLabel = forkSource
      ? forkSource.title ? i18n('missionRail.forkedFrom', { title: forkSource.title }) : i18n('missionRail.forkedFromHidden')
      : null;
    return (
      <div
        key={m.id}
        data-mission-row={m.id}
        data-mission-context={group?.context ? '' : undefined}
        data-mission-archived={shownArchived ? '' : undefined}
        // The open mission stays in view: it sticks to the top or the
        // bottom edge when its real place is scrolled out. The opaque
        // fill keeps the rows it overlaps from showing through. Each row
        // is its own stacking context (`isolate`): the avatar lifts its
        // face with a z-index, which would otherwise climb over the
        // sticky row as the others scroll beneath it.
        // A child's island slice: the tint follows the theme (darker on a
        // light one, lighter on a dark one), the spine is a `before:` hairline,
        // not a border. The open child keeps an opaque fill under the same
        // tint, so it still hides the rows it overlaps while stuck.
        className={cn(
          'group relative isolate',
          child ? CHILD_ROW : 'mb-px',
          child?.first && 'rounded-t-md pt-1',
          child?.last && 'mb-1 rounded-b-md pb-1 before:bottom-2',
          on && 'sticky bottom-0 top-0 z-10',
          on && (child ? OPEN_CHILD_FILL : 'rounded-md bg-card'),
        )}
        onContextMenu={(e) => { e.preventDefault(); setMenu({ id: m.id, x: e.clientX, y: e.clientY }); }}
        draggable={draggableRows && renaming?.id !== m.id}
        onDragStart={draggableRows ? (e) => startChatIslandDrag(e, missionAgent, m.id, { label: title }) : undefined}
      >
        {renaming?.id === m.id ? (
          <input
            autoFocus
            value={renaming.value}
            maxLength={200}
            placeholder={i18n('chatPage.missionNamePlaceholder')}
            aria-label={i18n('chatPage.renameMission')}
            onChange={(e) => setRenaming({ id: m.id, value: e.target.value })}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={() => void commitRename(m.id, renaming.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void commitRename(m.id, renaming.value);
              if (e.key === 'Escape') setRenaming(null);
            }}
            className="w-full rounded-md border border-primary/35 bg-field-page px-2 py-2 text-[12.5px] font-medium outline-none [@media_(pointer:coarse)]:text-[16px]"
          />
        ) : (
        <button
          type="button"
          onClick={() =>
            onPick(m.id, needsAction ? (m.pending_action_id ?? null) : null)
          }
          // `items-stretch` spelled out: the desktop client's Chromium
          // gives `<button>` `align-items: flex-start`, which sized the
          // rows to their title and let it overflow the card.
          className={cn(
            'flex w-full flex-col items-stretch gap-1.5 rounded-md px-2 py-2 text-left transition-colors',
            'hover:bg-muted/60',
            // Selected is a fill, not a frame: an outline here was the
            // loudest edge of the whole rail.
            on && 'bg-primary/[0.08]',
            needsAction && !on
              && 'border border-[hsl(var(--warning)/0.45)] bg-[hsl(var(--warning)/0.07)]',
          )}
        >
          <div
            className={cn('flex items-start gap-2', group ? 'pr-10' : 'pr-6', (group?.context || shownArchived) && 'opacity-60')}
            title={group?.context ? i18n('missionRail.contextHead', { role: roleLabel(activeRole) }) : undefined}
          >
            {showAvatar && (
              <ActiveAgentAvatar
                identity={identityOf(missionAgent)}
                state={state}
                size="sm"
                label={state === 'thinking' ? i18n('missionRail.working') : undefined}
              />
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              {/* `items-start` + the dot's own top margin keep the working dot
                  on the first line when the title wraps to a second one. */}
              <div className="flex items-start gap-1.5">
                {!showAvatar && state === 'thinking' && <span className="mt-[5px] inline-flex shrink-0"><WorkingDot /></span>}
                <span className="line-clamp-2 min-w-0 break-words text-[12.5px] font-medium leading-snug" title={group?.context ? undefined : title}>
                  {title.slice(0, 120)}
                </span>
                {shownArchived && <MissionArchivedBadge className="mt-px" />}
              </div>
              <div className="flex items-center gap-1.5 text-[10px] tabular-nums text-muted-foreground/75">
                {isPinned && <MissionPinnedMark />}
                {foreignOwner && (
                  <span className="inline-flex min-w-0 items-center gap-1" title={i18n('missionOrigin.ownedBy', { name: foreignOwner.name })} data-mission-owner={m.owner?.id}>
                    <HumanFace speaker={foreignOwner} className="size-3.5 shrink-0 rounded-full bg-primary/15 text-[7px] font-semibold text-primary" />
                    <span className="truncate">{foreignOwner.name}</span>
                  </span>
                )}
                {isMissionOrigin(m.origin) && m.origin !== 'user' && <MissionOriginIcon origin={m.origin} />}
                {forkSource && forkLabel && (
                  <span role="img" aria-label={forkLabel} title={forkLabel} data-forked-from={forkSource.id} className="inline-flex shrink-0">
                    <GitFork aria-hidden className="size-3" />
                  </span>
                )}
                {/* Kanban task-type chip (code/review/…) — canonical visual. */}
                {!showAvatar && !isChat && <RoleBadge role={m.task_type} size="xs" />}
                {(() => {
                  const role = agentRoleKey(m.agent_role);
                  const roleVisual = resolveRole(role);
                  // The avatar already carries the role as its sub-badge.
                  if (showAvatar || !roleVisual) return null;
                  // Dedup: if the task-type chip above already shows the
                  // same canonical role, don't repeat it.
                  if (!isChat && resolveRole(m.task_type)?.key === roleVisual.key) return null;
                  return <RoleBadge role={role} size="xs" />;
                })()}
                {shortTaskId && (
                  <span
                    className="truncate text-muted-foreground/60"
                    title={m.task_id ?? undefined}
                  >
                    #{shortTaskId}
                  </span>
                )}
                <span className="shrink-0 whitespace-nowrap" title={formatDateTime(lastTs)} suppressHydrationWarning>
                  {formatRelativeTime(lastTs)}
                </span>
              </div>
            </div>
          </div>
          {needsAction && (
            <div
              className="inline-flex items-center gap-1 self-start rounded border border-[hsl(var(--warning)/0.45)] bg-[hsl(var(--warning)/0.12)] px-1.5 py-0.5 text-[9.5px] uppercase tracking-wide text-[hsl(var(--warning))]"
              title={i18n('chatPage.agentAwaitingAuth')}
            >
              <AlertCircle className="size-3" />
              {i18n('chatPage.actionRequired')}
            </div>
          )}
          {group?.context && <span className="sr-only">{i18n('missionRail.contextHead', { role: roleLabel(activeRole) })}</span>}
        </button>
        )}
        <div className="absolute bottom-1.5 right-1.5 flex items-center gap-1">
          {group && (
            <button
              type="button"
              aria-expanded={!group.folded}
              aria-label={i18n(group.folded ? 'missionRail.expandGroup' : 'missionRail.collapseGroup', { count: group.count })}
              title={i18n(group.folded ? 'missionRail.expandGroup' : 'missionRail.collapseGroup', { count: group.count })}
              // The group of the open mission stays unfolded: folding it
              // would hide the row the chat is showing.
              disabled={group.forced}
              onClick={(e) => { e.stopPropagation(); toggleGroup(m.id); }}
              className="inline-flex h-4 items-center gap-0.5 rounded px-1 text-[10px] font-medium tabular-nums text-muted-foreground outline-none transition-colors enabled:hover:bg-muted enabled:hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
            >
              {group.count}
              <ChevronDown className={cn('size-3 transition-transform', group.folded && '-rotate-90')} />
            </button>
          )}
          <Slot name="mission.card.action" />
        </div>
        {onKill && m.running && (
          <button
            type="button"
            title={i18n('missionRail.kill')}
            aria-label={i18n('missionRail.kill')}
            disabled={killing === m.id}
            onClick={(e) => { e.stopPropagation(); confirmKill(m.id); }}
            className="absolute right-1.5 top-1.5 grid size-5 place-items-center rounded text-destructive opacity-0 transition-opacity hover:bg-destructive/15 group-hover:opacity-100 focus-visible:opacity-100 disabled:opacity-40"
          >
            {killing === m.id ? <span className="size-3 animate-spin rounded-full border border-destructive/60 border-t-transparent" /> : <Square className="size-3 fill-current" />}
          </button>
        )}
      </div>
    );
  }

  const CHECK_ITEM = 'flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 outline-none focus:bg-muted data-[disabled]:opacity-50';
  const displayItems: { key: keyof MissionRailDisplay; label: string; checked: boolean; set: (v: boolean) => Partial<MissionRailDisplay>; disabled?: boolean }[] = [
    { key: 'mineOnly', label: i18n('missionRail.automated'), checked: !mineOnly, set: (v) => ({ mineOnly: !v }) },
    { key: 'groupByOrchestrator', label: i18n('missionRail.groupByOrchestrator'), checked: groupByOrchestrator, set: (v) => ({ groupByOrchestrator: v }) },
    // Only groups fold: without them the choice has nothing to act on.
    { key: 'expandSubagents', label: i18n('missionRail.expandSubagents'), checked: expandSubagents, set: (v) => ({ expandSubagents: v }), disabled: !groupByOrchestrator },
    { key: 'showAvatar', label: i18n('missionRail.avatar'), checked: showAvatar, set: (v) => ({ showAvatar: v }) },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* The filter in effect, in words, then the two actions. */}
      {/* The open field takes the summary's place in the same row, at the
          buttons' height: opening or closing it moves nothing below. */}
      <div className={WIDGET_TOOLBAR}>
        {searchShown ? (
          <MissionSearchField
            inputRef={searchInput}
            value={searchText}
            onChange={setSearchText}
            onClose={closeSearch}
            onSubmit={() => {
              const first = search.phase === 'done' ? search.answer.results[0] : undefined;
              if (first) onPick(first.mission_id);
            }}
          />
        ) : (
          <span className="min-w-0 flex-1 truncate text-[11px] tabular-nums text-muted-foreground" title={agentId}>
            {i18n('missionRail.summary', {
              filter: [archives ? i18n('missionRail.archives') : null, activeRole === 'all' ? (archives ? null : i18n('missionRail.all')) : roleLabel(activeRole)]
                .filter(Boolean).join(' · '),
              count: filling ? '…' : rail.count,
            })}
          </span>
        )}
        <button
          ref={searchToggle}
          type="button"
          data-mission-search-toggle
          aria-pressed={searchShown}
          title={i18n('missionSearch.show')}
          aria-label={i18n('missionSearch.show')}
          onClick={() => {
            // A field holding a query stays open: the click brings the cursor back to it.
            if (!searchShown) setSearchOpen(true);
            else if (searchText) searchInput.current?.focus();
            else closeSearch();
          }}
          className={cn(widgetButtonClass({ iconOnly: true }), searchShown && 'bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary')}
        >
          <Search className="size-3.5" />
        </button>
        <Dropdown.Root>
          <Dropdown.Trigger asChild>
            <button type="button" title={i18n('missionRail.filter')} aria-label={i18n('missionRail.filter')} className={cn(widgetButtonClass({ iconOnly: true }), 'relative')}>
              <Filter className="size-3.5" />
              {filterChanged && <span aria-hidden data-filter-dot className="absolute right-1 top-1 size-1.5 rounded-full bg-primary" />}
            </button>
          </Dropdown.Trigger>
          <Dropdown.Portal>
            <Dropdown.Content sideOffset={6} align="end" className="z-50 flex min-w-48 flex-col gap-2 rounded-lg border border-border bg-popover p-1 text-xs text-popover-foreground shadow-elev-2">
              <NativeViewCover />
              {archiveScope && (
                <Dropdown.Group>
                  <Dropdown.Label className="px-2 py-1 text-[10.5px] font-medium text-muted-foreground">{i18n('missionRail.view')}</Dropdown.Label>
                  <Dropdown.RadioGroup value={view} onValueChange={(v) => setView(v === 'archives' ? 'archives' : 'current')}>
                    {(['current', 'archives'] as const).map((v) => (
                      <Dropdown.RadioItem key={v} value={v} data-mission-view={v} onSelect={(e) => e.preventDefault()} className={CHECK_ITEM}>
                        <span className="grid w-3 place-items-center">
                          <Dropdown.ItemIndicator><Check className="size-3" /></Dropdown.ItemIndicator>
                        </span>
                        <span className="min-w-0 flex-1 truncate">{i18n(v === 'archives' ? 'missionRail.viewArchives' : 'missionRail.viewCurrent')}</span>
                      </Dropdown.RadioItem>
                    ))}
                  </Dropdown.RadioGroup>
                </Dropdown.Group>
              )}
              {rail.roles.length > 1 && (
                <Dropdown.Group>
                  <Dropdown.Label className="px-2 py-1 text-[10.5px] font-medium text-muted-foreground">{i18n('missionRail.role')}</Dropdown.Label>
                  <Dropdown.RadioGroup value={activeRole} onValueChange={setRoleFilter}>
                    {[{ role: 'all', count: rail.total }, ...rail.roles].map((r) => (
                      <Dropdown.RadioItem key={r.role} value={r.role} onSelect={(e) => e.preventDefault()} className={CHECK_ITEM}>
                        <span className="grid w-3 place-items-center">
                          <Dropdown.ItemIndicator><Check className="size-3" /></Dropdown.ItemIndicator>
                        </span>
                        <span className="min-w-0 flex-1 truncate">{r.role === 'all' ? i18n('missionRail.all') : roleLabel(r.role)}</span>
                        {!filling && <span className="tabular-nums text-muted-foreground">{r.count}</span>}
                      </Dropdown.RadioItem>
                    ))}
                  </Dropdown.RadioGroup>
                </Dropdown.Group>
              )}
              <Dropdown.Group>
                <Dropdown.Label className="px-2 py-1 text-[10.5px] font-medium text-muted-foreground">{i18n('missionRail.display')}</Dropdown.Label>
                {displayItems.map((item) => (
                  <Dropdown.CheckboxItem
                    key={item.key}
                    checked={item.checked}
                    disabled={!displayStore.ready || item.disabled}
                    onSelect={(e) => e.preventDefault()}
                    onCheckedChange={(v) => setDisplay(item.set(v === true))}
                    className={CHECK_ITEM}
                  >
                    <span className="grid w-3 place-items-center">
                      <Dropdown.ItemIndicator><Check className="size-3" /></Dropdown.ItemIndicator>
                    </span>
                    {item.label}
                  </Dropdown.CheckboxItem>
                ))}
              </Dropdown.Group>
            </Dropdown.Content>
          </Dropdown.Portal>
        </Dropdown.Root>
        <NewMissionMenu current={agentId} options={newMission} onNew={onNew}>
          <WidgetButton
            title={i18n('missionRail.newMission')}
            aria-label={i18n('missionRail.newMission')}
            icon={<SquarePen className="size-3.5" />}
          />
        </NewMissionMenu>
      </div>
      {menu && menuItems.length > 0 && (
        <FileContextMenu x={menu.x} y={menu.y} label={menuMission ? titleOf(menuMission) : ''} items={menuItems} onClose={() => setMenu(null)} />
      )}
      {searchMenu && (
        <FileContextMenu x={searchMenu.x} y={searchMenu.y} label={searchHitTitle} items={searchMenuItems} onClose={() => setSearchMenu(null)} />
      )}
      {shareAsk && <MissionShareSlot missionId={shareAsk.id} title={shareAsk.title} onClose={closeShare} />}
      {archiveAsk && (
        <MissionRemovalDialog
          open
          title={i18n('missionRemoval.archiveTitle')}
          missionTitle={archiveAsk.title}
          description={i18n('missionRemoval.archiveBody')}
          kept={[
            i18n('missionRemoval.keptDatabase'),
            i18n('missionRemoval.keptMemory'),
            i18n('missionRemoval.keptSearch'),
            i18n('missionRemoval.keptRun'),
          ]}
          dontShowAgain
          actions={[{
            key: 'archive',
            label: i18n('missionRemoval.archiveAction'),
            onSelect: (skip) => {
              const { id } = archiveAsk;
              setArchiveAsk(null);
              if (skip) skipArchiveExplainer();
              void doArchive(id, true);
            },
          }]}
          onCancel={() => setArchiveAsk(null)}
        />
      )}
      {purgeAsk && (
        <MissionRemovalDialog
          open
          danger
          title={i18n('missionRemoval.deleteTitle')}
          missionTitle={purgeAsk.title}
          description={i18n('missionRemoval.deleteBody')}
          lost={[
            i18n('missionRemoval.lostConversation'),
            i18n('missionRemoval.lostSearch'),
            i18n('missionRemoval.lostFiles'),
            i18n('missionRemoval.lostCliHistory'),
          ]}
          kept={[
            i18n('missionRemoval.keptTasks'),
            i18n('missionRemoval.keptChildren'),
            i18n('missionRemoval.keptLearnings'),
          ]}
          actions={[
            // Archiving keeps everything: offered beside the gesture that keeps nothing.
            ...(archiveScope && !archives
              ? [{
                  key: 'archive',
                  label: i18n('missionRemoval.archiveAction'),
                  variant: 'outline' as const,
                  onSelect: () => {
                    const { id } = purgeAsk;
                    setPurgeAsk(null);
                    void doArchive(id, true);
                  },
                }]
              : []),
            {
              key: 'delete',
              label: i18n('missionRemoval.deleteAction'),
              variant: 'destructive' as const,
              onSelect: () => {
                const { id } = purgeAsk;
                setPurgeAsk(null);
                void doPurge(id);
              },
            },
          ]}
          onCancel={() => setPurgeAsk(null)}
        />
      )}
      <div className="flex-1 overflow-auto px-1.5 py-1.5">
        {search.phase !== 'idle' ? (
          <MissionSearchResults
            state={search}
            currentMissionId={currentMissionId}
            identityOf={identityOf}
            onPick={(id) => onPick(id, null)}
            onMenu={(result, x, y) => { setMenu(null); setSearchMenu({ result, x, y }); }}
            archivedNow={searchArchived}
          />
        ) : rail.entries.length === 0 ? (
          <div className="px-2 py-3 text-[11.5px] text-muted-foreground/70">
            {archives && !archived?.length
              ? i18n(archived === null ? 'missionRail.archivesLoading' : 'missionRail.noArchives')
              : filling
              ? i18n('missionRail.listLoading')
              : listed.length === 0
              ? i18n('missionRail.noMissions')
              : rail.total === 0
                ? i18n('missionOrigin.noneByHand')
                : i18n('chatPage.noMissionForRole', { role: roleLabel(activeRole) })}
          </div>
        ) : (
          rail.entries.map(({ mission: head, children, context }) => {
            if (children.length === 0) return renderRow(head);
            const forced = children.some((c) => c.id === currentMissionId);
            const folded = !forced && expandSubagents === toggled.has(head.id);
            const childWorking = children.some((c) => (c.id === currentMissionId ? thinking : c.turn_active));
            // `contents`: the group draws no box of its own, so a sticky
            // child is bound by the scrolling list, not by its group's box.
            // The island is painted by the child rows themselves.
            return (
              <div key={head.id} data-mission-group={head.id} className="contents">
                {renderRow(head, { count: children.length, folded, forced, childWorking: !!childWorking, context })}
                {!folded && children.map((c, i) => renderRow(c, undefined, { first: i === 0, last: i === children.length - 1 }))}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
});

/**
 * The search field, in the toolbar row while open: Escape clears it, Escape on
 * an empty field closes it, Enter opens the first result.
 */
function MissionSearchField({ inputRef, value, onChange, onClose, onSubmit }: {
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (v: string) => void;
  onClose: () => void;
  onSubmit: () => void;
}) {
  return (
    <div className="relative flex h-7 min-w-0 flex-1 items-center rounded-md bg-muted/60 text-muted-foreground transition-colors focus-within:bg-muted focus-within:text-foreground hover:bg-muted">
      <input
        ref={inputRef}
        type="search"
        value={value}
        maxLength={500}
        placeholder={i18n('missionSearch.placeholder')}
        aria-label={i18n('missionSearch.label')}
        title={i18n('missionSearch.label')}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            // Handled here, so a surrounding panel does not close on the same key.
            e.preventDefault();
            e.stopPropagation();
            if (value) onChange('');
            else onClose();
          }
          if (e.key === 'Enter') { e.preventDefault(); onSubmit(); }
        }}
        className="h-full w-full min-w-0 rounded-md bg-transparent pl-2 pr-7 text-[11.5px] text-foreground outline-none placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-search-cancel-button]:hidden [@media_(pointer:coarse)]:text-[16px]"
      />
      {value && (
        <button
          type="button"
          title={i18n('missionSearch.clear')}
          aria-label={i18n('missionSearch.clear')}
          onClick={() => { onChange(''); inputRef.current?.focus(); }}
          className="absolute right-1 grid size-5 place-items-center rounded text-muted-foreground outline-none hover:bg-background/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-3" />
        </button>
      )}
    </div>
  );
}

/** The working cue when the avatar is hidden: the avatar ring's colour and pulse, on a dot. */
function WorkingDot() {
  const vis = STATE_VISUALS.thinking;
  return (
    <span className="relative inline-grid size-2 shrink-0" role="img" aria-label={i18n('missionRail.working')}>
      <span aria-hidden className="absolute inset-0 rounded-full opacity-70 motion-safe:animate-[ping_1.6s_ease-out_infinite] motion-reduce:hidden" style={{ background: vis.colorVar }} />
      <span aria-hidden className="relative size-2 rounded-full" style={{ background: vis.colorVar }} />
    </span>
  );
}
