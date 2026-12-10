import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chatAttachmentsRoot, safeAttachmentName } from '../../chat-attachments.js';

/**
 * The thumbnails of the computer-use card in the thread: the capture an agent's `screenshot` returned, kept
 * on disk under the conversation's own folder, so they go with it (purge of the conversation, then the
 * attachments reaper). Nothing is sent anywhere. No image library here: the capture is kept as the desktop
 * produced it (a JPEG of the width the agent asked for, 1024 px by default) and the card shows it small.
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
  const { data, mimeType } = result as { data?: unknown; mimeType?: unknown };
  const extension = extensionOf(mimeType);
  if (!extension || typeof data !== 'string' || data.length === 0 || data.length > THUMB_MAX_BYTES * 1.4) return null;
  try {
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length === 0 || bytes.length > THUMB_MAX_BYTES) return null;
    const dir = thumbsDir(missionId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const name = `${randomUUID()}.${extension}`;
    writeFileSync(join(dir, name), bytes, { mode: 0o600 });
    return name;
  } catch {
    return null;
  }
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
