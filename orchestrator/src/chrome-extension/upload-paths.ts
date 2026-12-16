/**
 * The files an agent may attach to a page with `upload_file`. Checked by the daemon BEFORE anything is sent to
 * Chrome: the extension only receives real paths of ordinary files, and the daemon is the one that knows this
 * computer's disk. Each refusal is a sentence the model can act on.
 */
import { realpath, stat, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, isAbsolute, parse, sep } from 'node:path';
import { TIMON_HOME } from '../paths.js';

export const UPLOAD_MAX_FILES = 10;
/** Per file. Large enough for a video, small enough to refuse a disk image by mistake. */
export const UPLOAD_MAX_BYTES = 4 * 1024 ** 3;

export class UploadPathError extends Error {}

export type UploadFiles = { paths: string[]; sizes: number[] };

const same = (a: string, b: string): boolean => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

/** Whether `path` is `root` or inside it. */
function within(path: string, root: string): boolean {
  if (same(path, root)) return true;
  const prefix = root.endsWith(sep) ? root : root + sep;
  return process.platform === 'win32' ? path.toLowerCase().startsWith(prefix.toLowerCase()) : path.startsWith(prefix);
}

/** A component starting with a dot (.ssh, .timon, .env…): where credentials and configuration live. */
function hiddenComponent(path: string): string | null {
  const rest = path.slice(parse(path).root.length);
  return rest.split(sep).find((part) => part.startsWith('.') && part !== '.' && part !== '..') ?? null;
}

export async function validateUploadPaths(input: readonly string[]): Promise<UploadFiles> {
  if (input.length < 1 || input.length > UPLOAD_MAX_FILES) throw new UploadPathError(`paths must hold 1 to ${UPLOAD_MAX_FILES} files (got ${input.length}).`);
  let home: string;
  try { home = await realpath(TIMON_HOME); } catch { home = TIMON_HOME; }
  const paths: string[] = [];
  const sizes: number[] = [];
  for (const given of input) {
    if (!given || given.includes('\0')) throw new UploadPathError('Each path must be a non-empty absolute file path.');
    if (!isAbsolute(given)) throw new UploadPathError(`"${given}" is not an absolute path: give the full path of the file on this computer.`);
    const hiddenGiven = hiddenComponent(given);
    if (hiddenGiven) throw new UploadPathError(`"${given}" goes through the hidden folder or file "${hiddenGiven}": Timon does not attach files from hidden locations. Copy the file to an ordinary folder and give that path.`);
    let real: string;
    try { real = await realpath(given); } catch { throw new UploadPathError(`"${given}" does not exist on this computer. Chrome must run on the same machine as Timon, and the path must be the one of a file that is there.`); }
    const hiddenReal = hiddenComponent(real);
    if (hiddenReal) throw new UploadPathError(`"${given}" resolves into the hidden location "${hiddenReal}": Timon does not attach files from there.`);
    if (within(real, home)) throw new UploadPathError(`"${given}" is in Timon's own data folder: it is never attached to a page.`);
    const info = await stat(real);
    if (!info.isFile()) throw new UploadPathError(`"${given}" is not an ordinary file${info.isDirectory() ? ' (it is a folder: list the files you want, one path each)' : ''}.`);
    try { await access(real, constants.R_OK); } catch { throw new UploadPathError(`"${given}" cannot be read: its permissions refuse Timon.`); }
    if (info.size > UPLOAD_MAX_BYTES) throw new UploadPathError(`"${basename(real)}" is ${info.size} bytes: the limit is ${UPLOAD_MAX_BYTES} bytes (4 GiB) per file.`);
    paths.push(real);
    sizes.push(info.size);
  }
  return { paths, sizes };
}
