import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chatAttachmentsRoot, safeAttachmentName } from '../../chat-attachments.js';

/**
 * The thumbnails of the computer-use card in the thread: the capture an agent's `screenshot` returned, kept
 * on disk under the conversation's own folder, so they go with it (purge of the conversation, then the
 * attachments reaper). Nothing is sent anywhere. No image library here: the desktop, which has one, sends
 * beside the full capture a copy reduced to about 640 px (`thumbData`, JPEG); that copy is what is kept. An
 * answer without it (a capture already that small, an older desktop) keeps its own picture.
 */

/** Past this size a capture is not kept: a thumbnail must stay cheap. */
export const THUMB_MAX_BYTES = 600_000;
const THUMB_NAME = /^[0-9a-f-]{36}\.(jpg|png)$/;

function thumbsDir(missionId: string): string {
  return join(chatAttachmentsRoot(), safeAttachmentName(missionId), 'computer');
}

/** The extension an image type is stored under; null for anything that is not a plain JPEG or PNG. */
function extensionOf(mimeType: unknown): 'jpg' | 'png' | null {
  if (mimeType === undefined || mimeType === 'image/jpeg') return 'jpg';
  return mimeType === 'image/png' ? 'png' : null;
}

/**
 * Saves the capture an answer carries (`data`, base64) and returns its file name; null when the answer has
 * no picture, an unexpected one, or one too big. Called only for an answer the desktop gave: a refused
 * command (an application excluded, not allowed, the screen locked) throws before and leaves no capture.
 * A failing disk never blocks the command, like the journal itself.
 */
export function saveThumbnail(missionId: string, result: unknown): string | null {
  if (!result || typeof result !== 'object') return null;
  const { thumbData, data: full, mimeType: fullType } = result as { thumbData?: unknown; data?: unknown; mimeType?: unknown };
  const reduced = typeof thumbData === 'string' && thumbData.length > 0;
  const data = reduced ? thumbData : full;
  const mimeType = reduced ? 'image/jpeg' : fullType;
  const extension = extensionOf(mimeType);
  if (!extension || typeof data !== 'string' || data.length === 0 || data.length > THUMB_MAX_BYTES * 1.4) return null;
  try {
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length === 0 || bytes.length > THUMB_MAX_BYTES) return null;
    const dir = thumbsDir(missionId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const name = `${randomUUID()}.${extension}`;
    writeFileSync(join(dir, name), bytes, { mode: 0o600 });
    // An action's live thumbnail (no full capture beside it) is only the card's latest view: a long mission
    // keeps its newest few, so the folder stays bounded. A capture the agent asked for is never pruned here.
    if (typeof full !== 'string') pruneActionThumbs(missionId, dir, name);
    return name;
  } catch {
    return null;
  }
}

/** How many action thumbnails a conversation keeps on disk (the journal's older lines then show none). */
export const ACTION_THUMBS_KEPT = 20;
const actionThumbs = new Map<string, string[]>();

function pruneActionThumbs(missionId: string, dir: string, added: string): void {
  const names = actionThumbs.get(missionId) ?? [];
  names.push(added);
  while (names.length > ACTION_THUMBS_KEPT) {
    try { rmSync(join(dir, names.shift()!), { force: true }); } catch { /* a file already gone is the goal */ }
  }
  actionThumbs.set(missionId, names);
}

/** The answer as the agent reads it: without the reduced copy that only the thumbnail needs. */
export function withoutThumbData(result: unknown): unknown {
  if (!result || typeof result !== 'object' || !('thumbData' in result)) return result;
  const { thumbData: _dropped, ...rest } = result as Record<string, unknown>;
  return rest;
}

/** The capture a file name designates, read back; null when the name is not one we wrote or the file is gone. */
export function readThumbnail(missionId: string, name: string): { bytes: Buffer; mimeType: string } | null {
  if (!THUMB_NAME.test(name)) return null;
  try {
    return { bytes: readFileSync(join(thumbsDir(missionId), name)), mimeType: name.endsWith('.png') ? 'image/png' : 'image/jpeg' };
  } catch {
    return null;
  }
}

/** The application an answer says it acted on, for the card's title; null when it names none. */
export function appOfResult(command: string, result: unknown): string | null {
  if (!result || typeof result !== 'object') return null;
  const r = result as Record<string, unknown>;
  const window = r.window && typeof r.window === 'object' ? (r.window as Record<string, unknown>) : null;
  const candidate = window?.app ?? r.app ?? (command === 'open_app' ? r.name : undefined);
  return typeof candidate === 'string' && candidate.trim() && candidate.length <= 100 ? candidate.trim() : null;
}
