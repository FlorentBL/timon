/**
 * How the system readers reach the macOS helper ("Timon Computer Use.app", see
 * desktop/native/macos-computer-use/PROTOCOL.md) without knowing how it is started or spoken to.
 *
 * The executor of the computer-native service may carry a `macHelper`: each darwin reader asks it
 * first, and runs its JXA script only when the helper answers `null` (not installed, could not start).
 * Pure: no socket, no file, so the window, input and accessibility modules stay testable with a fake.
 */
import type { SystemCommand } from './computer-use-input.js';

/** The display name of the helper: the entry a person ticks in System Settings. */
export const MAC_HELPER_NAME = 'Timon Computer Use';
/** Its bundle identifier: what `tccutil reset` clears. */
export const MAC_HELPER_BUNDLE_ID = 'com.timon.desktop.computer-use';

export interface MacHelperPort {
  /**
   * One request. Resolves with the helper's `result`, or `null` when the helper is not there (the caller
   * falls back to its script). Rejects with `MacHelperError` when the helper answered an error, and with
   * `MacHelperLost` when it was asked but never answered (the action may have happened: no fallback).
   */
  call(cmd: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown> | null>;
}

/** The helper's own error answer: `code` is one of PROTOCOL.md's, `details` the extra fields it may carry. */
export class MacHelperError extends Error {
  constructor(readonly code: string, message: string, readonly details: Readonly<Record<string, unknown>> = {}) {
    super(message);
  }
}

/**
 * A request sent and never answered: it ran out of time (`ETIMEDOUT`, `killed`, as a timed-out
 * command reads) or the helper went away (`ECONNRESET`).
 */
export class MacHelperLost extends Error {
  readonly killed: boolean;
  constructor(readonly code: 'ETIMEDOUT' | 'ECONNRESET') {
    super(code === 'ETIMEDOUT' ? 'The computer use helper did not answer in time.' : 'The computer use helper went away.');
    this.killed = code === 'ETIMEDOUT';
  }
}

/** The executor every system reader receives: a one-shot command runner, and on macOS the helper beside it. */
export interface Exec {
  (command: SystemCommand): Promise<{ stdout: string }>;
  macHelper?: MacHelperPort;
}

/** `exec` with `helper` attached: the readers ask it first. */
export function withMacHelper(exec: Exec, helper: MacHelperPort): Exec {
  const routed: Exec = (command) => exec(command);
  routed.macHelper = helper;
  return routed;
}

/** The helper's answer to `cmd`, or null when there is no helper: the caller runs its script. */
export async function helperCall(exec: Exec, cmd: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown> | null> {
  const helper = exec.macHelper;
  return helper ? helper.call(cmd, args, timeoutMs) : null;
}
