/**
 * What a file link of the chat stands for: the full path it names, and the
 * edits the conversation made to that file.
 */
import type { FileLink } from '@/lib/file-links';

const WINDOWS_PATH = /^[a-z]:|\\/i;
const DRIVE = /^[a-z]:\//i;

/** The path on the daemon's machine, spelled with that machine's separator. */
export function fullPathOf(cwd: string, link: FileLink): string {
  if (link.kind === 'outside') return /^[a-z]:/i.test(link.path) ? link.path.replace(/\//g, '\\') : link.path;
  const separator = WINDOWS_PATH.test(cwd) ? '\\' : '/';
  return cwd.replace(/[\\/]+$/, '') + separator + link.path.split('/').join(separator);
}

/** A tool call of the thread, as the chat keeps it. */
export type EditCall = {
  name?: string;
  input?: Record<string, unknown>;
  result?: { isError: boolean };
};

/** One replacement of a file's text; `before` is empty for a file written whole. */
export type FileEdit = { before: string; after: string };

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Windows ignores the case of a path; the other systems do not. */
function comparable(path: string): string {
  const slashed = path.replace(/\\/g, '/').replace(/\/\.\//g, '/');
  return DRIVE.test(slashed) ? slashed.toLowerCase() : slashed;
}

function editsOfCall(name: string, input: Record<string, unknown>): FileEdit[] {
  if (name === 'Write') return [{ before: '', after: text(input.content) }];
  if (name === 'NotebookEdit') return [{ before: '', after: text(input.new_source) }];
  if (name === 'Edit') return [{ before: text(input.old_string), after: text(input.new_string) }];
  if (name === 'MultiEdit' && Array.isArray(input.edits)) {
    return input.edits.map((edit: unknown) => {
      const e = (edit ?? {}) as Record<string, unknown>;
      return { before: text(e.old_string), after: text(e.new_string) };
    });
  }
  return [];
}

/**
 * The changes the calls made to the file at `fullPath`, in order. Only a call
 * that succeeded changed anything; a file a shell command rewrote leaves no trace
 * here.
 */
export function editsOfFile(calls: readonly EditCall[], cwd: string, fullPath: string): FileEdit[] {
  const wanted = comparable(fullPath);
  const edits: FileEdit[] = [];
  for (const call of calls) {
    if (!call.name || !call.input || !call.result || call.result.isError) continue;
    const path = text(call.input.file_path) || text(call.input.notebook_path);
    if (!path) continue;
    const absolute = path.startsWith('/') || /^[a-z]:[\\/]/i.test(path) ? path : `${cwd.replace(/[\\/]+$/, '')}/${path.replace(/^\.\//, '')}`;
    if (comparable(absolute) === wanted) edits.push(...editsOfCall(call.name, call.input));
  }
  return edits;
}
