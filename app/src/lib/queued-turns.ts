/**
 * The chat's queue of turns written while the agent was busy: a pure list
 * (every function returns a new array, none touches the page) so the panel
 * above the composer, the flush at the end of a turn and the browser storage
 * all read the same rules. The page keeps the array in a ref and in state;
 * every change goes through here.
 */
import type { PendingImage } from '@/components/chat/chat-types';
import type { ComposerReply } from '@/components/chat/message-actions';
import type { PendingFile } from '@/lib/attachments';

export type QueuedTurn = {
  /** Stable key for the panel and for edits; never sent to the daemon. */
  id: string;
  txt: string;
  imgs: PendingImage[];
  files: PendingFile[];
  reply?: ComposerReply | null;
};

export type QueuedTurnInput = Omit<QueuedTurn, 'id'> & { id?: string };

let counter = 0;
function newId(): string {
  counter += 1;
  return `q${Date.now().toString(36)}-${counter}`;
}

export function enqueue(queue: readonly QueuedTurn[], turn: QueuedTurnInput): QueuedTurn[] {
  return [...queue, { ...turn, id: turn.id ?? newId() }];
}

/** Changes the text of one turn. An empty text is refused (the turn is kept
 *  as it was) unless it still carries a file or an image. */
export function editText(queue: readonly QueuedTurn[], id: string, txt: string): QueuedTurn[] {
  return queue.map((turn) => {
    if (turn.id !== id) return turn;
    if (txt.trim() === '' && turn.imgs.length === 0 && turn.files.length === 0) return turn;
    return { ...turn, txt };
  });
}

export function remove(queue: readonly QueuedTurn[], id: string): QueuedTurn[] {
  return queue.filter((turn) => turn.id !== id);
}

export function moveUp(queue: readonly QueuedTurn[], id: string): QueuedTurn[] {
  return shift(queue, id, -1);
}

export function moveDown(queue: readonly QueuedTurn[], id: string): QueuedTurn[] {
  return shift(queue, id, 1);
}

function shift(queue: readonly QueuedTurn[], id: string, by: -1 | 1): QueuedTurn[] {
  const from = queue.findIndex((turn) => turn.id === id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= queue.length) return [...queue];
  const next = [...queue];
  const moved = next[from];
  const other = next[to];
  if (!moved || !other) return next;
  next[from] = other;
  next[to] = moved;
  return next;
}

export function clear(): QueuedTurn[] {
  return [];
}

/** The head, and the queue without it. */
export function takeHead(queue: readonly QueuedTurn[]): { head: QueuedTurn | null; rest: QueuedTurn[] } {
  const [head, ...rest] = queue;
  return { head: head ?? null, rest };
}

/** Puts a turn back at the head (a refused send must not lose it). */
export function putBack(queue: readonly QueuedTurn[], turn: QueuedTurn): QueuedTurn[] {
  return [turn, ...queue];
}

// ── Persistence (per conversation, in the browser's local storage) ──────────

const STORAGE_PREFIX = 'timon.queuedTurns.';
/** Above this many base64 characters an attachment is not kept: the storage
 *  holds a few megabytes for the whole origin. */
export const MAX_PERSISTED_ATTACHMENT_CHARS = 512 * 1024;
export const MAX_PERSISTED_TOTAL_CHARS = 2 * 1024 * 1024;

type StoredTurn = {
  id: string;
  txt: string;
  reply?: ComposerReply | null;
  imgs: Array<{ id: string; mediaType: string; base64: string; size: number }>;
  files: PendingFile[];
};

export type PersistResult = {
  /** Attachments that did not fit and will be missing after a reload. */
  droppedAttachments: number;
};

export function storageKey(missionId: string): string {
  return STORAGE_PREFIX + missionId;
}

/** What is kept of the queue: text and reply always, attachments while they
 *  are small enough. Pure: no storage access. */
export function serialize(queue: readonly QueuedTurn[]): { json: string; droppedAttachments: number } {
  let dropped = 0;
  let budget = MAX_PERSISTED_TOTAL_CHARS;
  const stored: StoredTurn[] = queue.map((turn) => {
    const imgs: StoredTurn['imgs'] = [];
    for (const img of turn.imgs) {
      if (img.base64.length <= MAX_PERSISTED_ATTACHMENT_CHARS && img.base64.length <= budget) {
        budget -= img.base64.length;
        imgs.push({ id: img.id, mediaType: img.mediaType, base64: img.base64, size: img.size });
      } else dropped += 1;
    }
    const files: PendingFile[] = [];
    for (const file of turn.files) {
      const weight = (file.base64?.length ?? 0) + (file.text?.length ?? 0);
      if (weight <= MAX_PERSISTED_ATTACHMENT_CHARS && weight <= budget) {
        budget -= weight;
        files.push(file);
      } else dropped += 1;
    }
    return { id: turn.id, txt: turn.txt, reply: turn.reply ?? null, imgs, files };
  });
  return { json: JSON.stringify(stored), droppedAttachments: dropped };
}

/** Reads a stored queue back; anything malformed yields an empty queue. */
export function deserialize(json: string | null): QueuedTurn[] {
  if (!json) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: QueuedTurn[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    if (typeof o.txt !== 'string') continue;
    const imgs: PendingImage[] = [];
    for (const i of Array.isArray(o.imgs) ? o.imgs : []) {
      const r = i as Record<string, unknown> | null;
      if (r && typeof r.base64 === 'string' && typeof r.mediaType === 'string') {
        // The blob preview does not survive a reload: rebuilt as a data URL.
        imgs.push({
          id: typeof r.id === 'string' ? r.id : newId(),
          mediaType: r.mediaType,
          base64: r.base64,
          previewUrl: `data:${r.mediaType};base64,${r.base64}`,
          size: typeof r.size === 'number' ? r.size : 0,
        });
      }
    }
    const files = (Array.isArray(o.files) ? o.files : []).filter(
      (f): f is PendingFile => !!f && typeof f === 'object' && typeof (f as PendingFile).name === 'string',
    );
    const reply = o.reply && typeof o.reply === 'object' ? (o.reply as ComposerReply) : null;
    out.push({ id: typeof o.id === 'string' ? o.id : newId(), txt: o.txt, imgs, files, reply });
  }
  return out;
}

export function saveQueue(storage: Pick<Storage, 'setItem' | 'removeItem'>, missionId: string, queue: readonly QueuedTurn[]): PersistResult {
  try {
    if (queue.length === 0) {
      storage.removeItem(storageKey(missionId));
      return { droppedAttachments: 0 };
    }
    const { json, droppedAttachments } = serialize(queue);
    storage.setItem(storageKey(missionId), json);
    return { droppedAttachments };
  } catch {
    // Quota or private mode: the queue still lives in memory.
    return { droppedAttachments: queue.reduce((n, t) => n + t.imgs.length + t.files.length, 0) };
  }
}

export function loadQueue(storage: Pick<Storage, 'getItem'>, missionId: string): QueuedTurn[] {
  try {
    return deserialize(storage.getItem(storageKey(missionId)));
  } catch {
    return [];
  }
}

/** A short one-line excerpt of a turn's text for the panel. */
export function excerpt(txt: string, max = 120): string {
  const line = txt.replace(/\s+/g, ' ').trim();
  return line.length > max ? line.slice(0, max - 1) + '…' : line;
}
