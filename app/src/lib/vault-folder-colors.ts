// ---------------------------------------------------------------------------
// Folder colours of a vault, shared by the Brain disc and the 3D graph so that
// one folder has one colour in both.
//
// The disc (vendor/vault-graph/page.js) does its own assignment; this module
// restates its rule for the views it does not draw. The test beside it keeps the
// palette equal to the disc's stylesheet.
// ---------------------------------------------------------------------------
import { machineScopedStorage } from '@/lib/machines/machine-storage';

/** Where the Brain page keeps the person's "Folder colours" picks. */
export const VAULT_FOLDER_COLORS_KEY = 'timon-brain-disc-colors';

/** The disc's own group for notes nothing links to, whatever their folder. */
export const UNLINKED_GROUP = '(unlinked)';

/** The twelve slots of the disc (`--g1` to `--g12` in page.css). */
export const VAULT_SLOT_HEX = {
  light: [
    '#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#008300', '#d3006e',
    '#4a3aa7', '#e34948', '#00aecb', '#9412ad', '#6f6e67', '#45443f',
  ],
  dark: [
    '#3987e5', '#d95926', '#199e70', '#c98500', '#008300', '#eb1580',
    '#9085e9', '#e66767', '#009fbb', '#b429d1', '#8d8c84', '#bdbcb2',
  ],
} as const;

/** The grey the disc keeps for `_` folders (archives), as an index. */
const ARCHIVE_SLOT = 10;

export type FolderColorPicks = Readonly<Record<string, string>>;

export function readFolderColorPicks(): Record<string, string> {
  try {
    const raw = machineScopedStorage(localStorage).getItem(VAULT_FOLDER_COLORS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as Record<string, string>;
  } catch {
    return {};
  }
}

function pickedSlot(picks: FolderColorPicks, group: string): number | null {
  const key = Object.hasOwn(picks, group) ? picks[group] : undefined;
  const match = /^g([1-9]|1[0-2])$/.exec(typeof key === 'string' ? key : '');
  return match ? Number(match[1]) - 1 : null;
}

/** Archives first, then the pseudo folders, then the vault's own by name. */
function rank(group: string): number {
  return group.startsWith('_') ? 0 : group.startsWith('(') ? 1 : 2;
}

/**
 * Slot index (0 to 11) of every group, in the disc's order. Position decides:
 * the n-th folder takes slot n and the thirteenth starts over. A `_` folder
 * takes grey without using up a position; a pick replaces one folder's colour
 * and moves no other.
 */
export function assignFolderSlots(groups: Iterable<string>, picks: FolderColorPicks = {}): Map<string, number> {
  const names = [...new Set(groups)].sort(
    (a, b) => rank(a) - rank(b) || a.localeCompare(b, undefined, { numeric: true }),
  );
  const slots = new Map<string, number>();
  let position = 0;
  for (const name of names) {
    const automatic = name.startsWith('_')
      ? ARCHIVE_SLOT
      : position++ % VAULT_SLOT_HEX.light.length;
    slots.set(name, pickedSlot(picks, name) ?? automatic);
  }
  return slots;
}

interface GraphNote {
  id: string;
  folder: string;
  degree: number;
}

interface DiscNote {
  id: string;
  folder: string;
  deg: number;
}

export interface FolderColoring {
  /** Group of each graph note, by note id. Absent = no group the disc knows. */
  groupOfNote: Map<string, string>;
  /** Slot of every group, in the disc's order. */
  slots: Map<string, number>;
}

/** Graph ids carry the OS separator and no extension; disc ids are `a/b.md`. */
function noteKey(id: string): string {
  return id.split('\\').join('/').replace(/\.md$/i, '');
}

function directoryOf(key: string): string {
  return key.slice(0, key.lastIndexOf('/') + 1);
}

/**
 * Colours the notes of the 3D graph as the disc of the same vault groups them:
 * the disc promotes some subfolders to groups and gathers unlinked notes, so the
 * graph's own first-level folder is not enough. Without the disc (request
 * failed), the graph's folders are grouped by the same rule.
 */
export function colorVaultNotes(
  notes: readonly GraphNote[],
  disc: readonly DiscNote[] | null,
  picks: FolderColorPicks = {},
): FolderColoring {
  const source: readonly DiscNote[] = disc?.length
    ? disc
    : notes.map((n) => ({ id: n.id, folder: n.folder || '(vault root)', deg: n.degree }));

  const groups = new Set<string>();
  const byKey = new Map<string, string>();
  const byDirectory = new Map<string, string>();
  for (const note of source) {
    const group = note.deg === 0 ? UNLINKED_GROUP : note.folder;
    const key = noteKey(note.id);
    groups.add(group);
    byKey.set(key, group);
    byDirectory.set(directoryOf(key), note.folder);
  }

  const groupOfNote = new Map<string, string>();
  for (const note of notes) {
    const key = noteKey(note.id);
    // The disc leaves templates and README files out: such a note follows its
    // neighbours, and never adds a group, which would shift every colour.
    const group = byKey.get(key) ?? byDirectory.get(directoryOf(key)) ?? note.folder;
    if (groups.has(group)) groupOfNote.set(note.id, group);
  }

  return { groupOfNote, slots: assignFolderSlots(groups, picks) };
}

export function folderColorOf(coloring: FolderColoring, noteId: string, scheme: 'light' | 'dark'): string {
  const group = coloring.groupOfNote.get(noteId);
  const slot = group === undefined ? undefined : coloring.slots.get(group);
  return VAULT_SLOT_HEX[scheme][slot ?? ARCHIVE_SLOT]!;
}
