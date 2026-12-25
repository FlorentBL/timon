/**
 * The user and an agent working in the same tabs of a lane. The user comes first: while they drive,
 * an agent's changes are refused, and afterwards the agent must look at the page again before it
 * changes anything, since what it last saw (element uids, scroll, active tab) may be gone.
 *
 * `commandActor` is set by the daemon from the caller's authentication: anything not marked human
 * is an agent's.
 */
import { BrowserCommandError } from './native-browser-protocol.js';

/** How long after the user's last gesture an agent's changes stay refused. */
export const HUMAN_HOLD_MS = 3_000;
/** A button the user holds down keeps the lane theirs; bounded, in case its release never arrives. */
export const HUMAN_PRESS_MAX_MS = 30_000;

/** The user's commands that change what an agent last saw, besides `input` and a clipboard cut. */
const DRIVING_COMMANDS = new Set(['navigate', 'back', 'forward', 'reload', 'newTab', 'activateTab', 'closeTab',
  'clipboardPaste', 'dialogRespond', 'fillCredential', 'fileUploadBegin', 'fileUploadChunk', 'fileUploadCommit', 'fileUploadCancel']);

/** What an agent may still send meanwhile: reads, and the lane's own lifecycle. */
const AGENT_UNHELD_COMMANDS = new Set(['start', 'status', 'screenshot', 'snapshot', 'wait', 'consoleList', 'consoleGet',
  'networkList', 'networkGet', 'downloadRead', 'recordStatus', 'laneOpen', 'laneClose', 'revokePresentation']);

function inputEventOf(body: Record<string, unknown>): { type?: unknown; buttons?: unknown } | null {
  return body.action === 'input' && body.event && typeof body.event === 'object' ? body.event : null;
}

function drives(body: Record<string, unknown>): boolean {
  const event = inputEventOf(body);
  // The panel sends a move as soon as the mouse passes over the page: watching is not driving.
  if (event) return event.type !== 'move' || Number(event.buttons ?? 0) > 0;
  if (body.action === 'clipboardRead') return body.cut === true;
  return DRIVING_COMMANDS.has(String(body.action));
}

export class LaneDriving {
  private humanAt = 0;
  /** How many commands of the user changed the page: an agent's view older than the last one is stale. */
  humanEpoch = 0;
  private seenEpoch = 0;
  /** A button held down between two separate commands. */
  private humanPressed = false;
  private agentPressed = false;

  /** An agent letting go of a button it holds: never held back, the page would keep it pressed. */
  private releases(body: Record<string, unknown>): boolean {
    return body.commandActor !== 'human' && this.agentPressed && inputEventOf(body)?.type === 'up';
  }

  /** The place of a command in the lane's queue: a release first, then the user, then agents. */
  rank(body: Record<string, unknown>): number {
    if (this.releases(body)) return 2;
    return body.commandActor === 'human' ? 1 : 0;
  }

  /** Called as an admitted command is about to run. */
  note(body: Record<string, unknown>): void {
    const human = body.commandActor === 'human';
    const type = inputEventOf(body)?.type;
    if (type === 'down' || type === 'up') {
      if (human) this.humanPressed = type === 'down';
      else this.agentPressed = type === 'down';
    }
    if (!human) return;
    // A move with no button, or a whole click, says the button is up even if its release was lost.
    if (type === 'click' || (type === 'move' && !drives(body))) this.humanPressed = false;
    if (!drives(body)) return;
    this.humanAt = Date.now();
    this.humanEpoch++;
  }

  /** A snapshot or screenshot the agent received: it saw the page as of `epoch`. */
  observed(epoch: number): void {
    this.seenEpoch = Math.max(this.seenEpoch, epoch);
  }

  assertAllows(body: Record<string, unknown>): void {
    const action = String(body.action);
    if (body.commandActor === 'human' || AGENT_UNHELD_COMMANDS.has(action) || this.releases(body)) return;
    const held = Date.now() - this.humanAt < (this.humanPressed ? HUMAN_PRESS_MAX_MS : HUMAN_HOLD_MS);
    // A dialog blocks every observation: once the user stops, answering it is the way to look again.
    const stale = action !== 'dialogRespond' && this.seenEpoch < this.humanEpoch;
    if (held || stale) {
      throw new BrowserCommandError('The user is driving this tab, or used it since you last looked. Take a new snapshot or screenshot'
        + ' and continue from what you see; do not repeat your last action blindly. If it is refused again, wait a few seconds.',
      409, 'browser_user_driving');
    }
  }
}
