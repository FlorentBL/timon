/**
 * The voice calls in progress. A call is one `codex app-server` process held
 * from the SDP exchange to its end: hang-up, a page that stopped asking, the
 * maximum duration, the process dying or the daemon stopping the module. Audio
 * flows browser ↔ OpenAI; the process only holds the server side of the
 * session, where the answers of the mission are pushed and the delegations read.
 */
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ApiErrorBody } from '../../../api-error.js';
import { BackendAccountError } from '../../../backends/account-launch.js';
import { getHost } from '../../../host/index.js';
import { systemEnv } from '../../../secrets/env.js';
import { AppServer, RpcError } from './app-server.js';
import {
  callNotFound, cliMissing, cliOutdated, expired, failed, incompatible, maxDuration, noAccount, refused, signedOut,
  stopped, usageLimit, VoiceError,
} from './errors.js';
import { createVoiceHome, isChatGptSignIn, removeVoiceHome, returnRefreshedAuth, sweepVoiceHomes, type VoiceHome } from './home.js';
import { classifyFailure, readNotice } from './notices.js';

/** The oldest version a voice call was seen to work with. */
export const MIN_CODEX_VERSION = '0.179.0';

/** An unknown name stops the CLI at launch: never a call with one of these left on. */
const DISABLED_FEATURES = ['shell_tool', 'unified_exec', 'view_image', 'apps', 'plugins', 'image_generation'];
export const APP_SERVER_ARGS = ['app-server', ...DISABLED_FEATURES.flatMap((feature) => ['--disable', feature])];

const DEVELOPER_INSTRUCTIONS = 'This thread only hosts a voice conversation. Never do any work: no tool, no command, no file. The client does the work elsewhere.';

/** The service takes 128 items and 8,192 tokens at the start of a session. */
const MAX_INITIAL_ITEMS = 128;
/** Bytes, not characters: a CJK character costs about a token. */
const MAX_INITIAL_BYTES = 24_000;

export type VoiceLimits = {
  /** How long a poll is held. Under the 8 s a relay to another machine allows. */
  pollWaitMs: number;
  /** A call whose page stopped polling for this long is ended. */
  idleMs: number;
  /** The same for a page that said it went to the background: a phone slows or freezes it. */
  hiddenIdleMs: number;
  maxCallMs: number;
  sweepMs: number;
  rpcMs: number;
  /** For the SDP answer, after the start request. */
  answerMs: number;
  /** How long an ended call still tells its page why. */
  retainMs: number;
};

const DEFAULT_LIMITS: VoiceLimits = {
  pollWaitMs: 5_000,
  idleMs: 45_000,
  hiddenIdleMs: 10 * 60_000,
  maxCallMs: 30 * 60_000,
  sweepMs: 5_000,
  rpcMs: 20_000,
  answerMs: 30_000,
  retainMs: 60_000,
};

/** Delegations waiting for their answer, per call, at most. */
const MAX_EXPECTED = 20;
/** The message of a delegation is not older than this before the daemon heard of it. */
const EXPECTED_SLACK_MS = 5_000;

/** A delegation whose answer the daemon hands to the voice itself. */
export type Expected = {
  missionId: string;
  /** Said when the agent wrote nothing, in the page's language. */
  fallback: string;
  /** What the mission holds for it, `null` while it does not (or may no longer be read). */
  read: (since: number) => { text: string; over: boolean } | null;
};

export type CodexLauncher = {
  /** What `codex --version` prints, or `null` when there is no CLI to run. */
  version: () => Promise<string | null>;
  spawn: (args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => ChildProcess;
};

/** The system variables alone: no token, no key, no Codex setting of the daemon's. */
export function voiceEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = systemEnv(source);
  for (const key of Object.keys(env)) if (/^(TIMON|OPENAI|ANTHROPIC|CODEX)_/i.test(key)) delete env[key];
  return env;
}

export function hostCodexLauncher(): CodexLauncher {
  return {
    async version() {
      try {
        const answer = await getHost().execAsync('codex', ['--version'], { env: voiceEnv(), timeout: 5_000 });
        return answer.code === 0 ? answer.stdout : null;
      } catch {
        return null;
      }
    },
    // A group of its own on POSIX, so ending a call ends what the CLI started.
    spawn: (args, options) => getHost().spawn('codex', args, {
      ...options, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32',
    }),
  };
}

export type CodexVoiceState =
  | { state: 'cli_missing' }
  | { state: 'cli_outdated'; version: string }
  | { state: 'no_account' }
  | { state: 'signed_out' }
  | { state: 'ready'; version: string };

export type CallEvent = { seq: number; type: 'delegation'; id: string; request: string };
/** `error` is `null` when the call was hung up, else why it ended. */
export type CallEnd = { error: ApiErrorBody | null };
export type CallPoll = { events: CallEvent[]; ended: CallEnd | null };
export type StartInput = { sdp: string; prompt: string; history: ReadonlyArray<{ role: 'user' | 'assistant'; text: string }> };

/** Newest messages kept whole within the budget, oldest first. */
export function toInitialItems(history: StartInput['history']): Array<{ role: 'user' | 'assistant'; text: string }> {
  const kept: Array<{ role: 'user' | 'assistant'; text: string }> = [];
  let budget = MAX_INITIAL_BYTES;
  for (let i = history.length - 1; i >= 0 && kept.length < MAX_INITIAL_ITEMS; i -= 1) {
    const { role, text } = history[i]!;
    budget -= Buffer.byteLength(text, 'utf8');
    if (budget < 0) break;
    kept.unshift({ role, text });
  }
  return kept;
}

/** `codex-cli 0.179.0` → `0.179.0`. */
export function parseCodexVersion(printed: string): string | null {
  return /(\d+\.\d+\.\d+)/.exec(printed)?.[1] ?? null;
}

export function olderThan(version: string, floor: string): boolean {
  const a = version.split('.').map(Number);
  const b = floor.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  }
  return false;
}

const AccountAnswer = z.object({ account: z.object({ type: z.string() }).nullable() });
const ThreadAnswer = z.object({ thread: z.object({ id: z.string().min(1).max(200) }) });

type Call = {
  id: string;
  userId: string;
  server: AppServer | null;
  home: VoiceHome | null;
  threadId: string | null;
  /** Set once the SDP answer is out: from then on the page must keep polling. */
  live: boolean;
  ended: CallEnd | null;
  events: CallEvent[];
  /** When each delegation was heard of. */
  delegated: Map<string, number>;
  expected: Map<string, Expected & { since: number }>;
  /** Delegations whose answer went to the voice: never twice. */
  answered: Set<string>;
  /** The page said it is in the background. */
  hidden: boolean;
  waiters: Set<() => void>;
  unknown: Set<string>;
  lastSeen: number;
  startedAt: number;
  answer: { resolve: (sdp: string) => void; reject: (error: Error) => void } | null;
  /** Resolves when the process is gone and its folder removed. */
  done: Promise<void>;
};

const FAILURES = { usage_limit: usageLimit, refused, incompatible, failed } as const;

function toVoiceError(error: unknown): VoiceError {
  if (error instanceof VoiceError) return error;
  const message = error instanceof Error ? error.message : '';
  const kind = classifyFailure(message, error instanceof RpcError ? error.rpcCode : null);
  // First line only, and never one that carries an SDP.
  const said = message.split('\n')[0]!.slice(0, 200);
  console.warn(`[gpt-live] codex call failed (${kind})${said && !said.includes('v=0') ? `: ${said}` : ''}`);
  return FAILURES[kind]();
}

export type CodexVoiceDeps = {
  launcher: CodexLauncher;
  /** `auth.json` of the caller's subscription; throws `BackendAccountError`. */
  authFile: (userId: string) => string;
  /** Where the private `CODEX_HOME` of each call is made. */
  homeRoot: string;
  limits?: Partial<VoiceLimits>;
};

export type CodexVoice = ReturnType<typeof createCodexVoice>;

export function createCodexVoice(deps: CodexVoiceDeps) {
  const limits: VoiceLimits = { ...DEFAULT_LIMITS, ...deps.limits };
  const calls = new Map<string, Call>();
  const byUser = new Map<string, Call>();
  const ending = new Set<Promise<void>>();

  sweepVoiceHomes(deps.homeRoot);

  async function status(userId: string): Promise<CodexVoiceState> {
    const printed = await deps.launcher.version();
    const version = printed === null ? null : parseCodexVersion(printed);
    if (version === null) return { state: 'cli_missing' };
    if (olderThan(version, MIN_CODEX_VERSION)) return { state: 'cli_outdated', version };
    let authFile: string;
    try {
      authFile = deps.authFile(userId);
    } catch (error) {
      if (error instanceof BackendAccountError) return { state: 'no_account' };
      throw error;
    }
    return isChatGptSignIn(authFile) ? { state: 'ready', version } : { state: 'signed_out' };
  }

  function wake(call: Call): void {
    for (const resolve of [...call.waiters]) resolve();
  }

  /** Ends a call once, whoever asks first. */
  function end(call: Call, reason: VoiceError | null): void {
    if (call.ended) return;
    call.ended = { error: reason?.body ?? null };
    if (byUser.get(call.userId) === call) byUser.delete(call.userId);
    call.answer?.reject(new Error('the call ended before the session answered'));
    call.answer = null;
    wake(call);
    const { server, home, threadId } = call;
    const finished = (async () => {
      if (server) {
        // Asked to hang up first: a killed process leaves the session open server side.
        if (threadId) await server.request('thread/realtime/stop', { threadId }, 2_000).catch(() => {});
        server.close();
        await server.exited;
      }
      if (home) removeVoiceHome(home.dir);
    })();
    ending.add(finished);
    call.done = finished;
    void finished.finally(() => ending.delete(finished));
    setTimeout(() => calls.delete(call.id), limits.retainMs).unref();
  }

  function onNotification(call: Call, method: string, params: unknown): void {
    const notice = readNotice(method, params);
    if (!notice) return;
    if (notice.kind === 'unknown') {
      if (!call.unknown.has(notice.type)) console.info(`[gpt-live] unknown codex event type ${notice.type}`);
      call.unknown.add(notice.type);
      return;
    }
    if (notice.threadId !== call.threadId || call.ended) return;
    switch (notice.kind) {
      case 'sdp':
        call.answer?.resolve(notice.sdp);
        call.answer = null;
        return;
      case 'turn':
        // The voice must not work: the mission's agent does.
        void call.server?.request('turn/interrupt', { threadId: notice.threadId, turnId: notice.turnId }, limits.rpcMs)
          .catch(() => console.warn('[gpt-live] a codex turn could not be interrupted'));
        return;
      case 'delegation': {
        if (call.delegated.has(notice.id)) return;
        call.delegated.set(notice.id, Date.now());
        call.events.push({ seq: call.events.length + 1, type: 'delegation', id: notice.id, request: notice.request });
        wake(call);
        return;
      }
      case 'failed':
      case 'closed': {
        const said = notice.kind === 'failed' ? notice.message : notice.reason ?? '';
        if (call.answer) {
          call.answer.reject(new Error(said || 'the realtime session closed'));
          call.answer = null;
          return;
        }
        const kind = classifyFailure(said);
        end(call, kind === 'failed' && notice.kind === 'closed' ? stopped() : FAILURES[kind]());
      }
    }
  }

  async function open(call: Call, input: StartInput): Promise<string> {
    const state = await status(call.userId);
    switch (state.state) {
      case 'cli_missing':
        throw cliMissing();
      case 'cli_outdated':
        throw cliOutdated(MIN_CODEX_VERSION);
      case 'no_account':
        throw noAccount();
      case 'signed_out':
        throw signedOut();
      case 'ready':
        break;
    }
    const abortIfEnded = (): void => {
      if (call.ended) throw failed();
    };
    abortIfEnded();
    call.home = createVoiceHome(deps.homeRoot, deps.authFile(call.userId));
    const server = new AppServer(
      deps.launcher.spawn(APP_SERVER_ARGS, { cwd: call.home.work, env: { ...voiceEnv(), CODEX_HOME: call.home.dir } }),
      {
        notification: (method, params) => onNotification(call, method, params),
        exit: () => end(call, stopped()),
      },
    );
    call.server = server;
    const rpc = async (method: string, params: unknown): Promise<unknown> => {
      const answer = await server.request(method, params, limits.rpcMs);
      abortIfEnded();
      return answer;
    };

    await rpc('initialize', {
      clientInfo: { name: 'timon', title: 'Timon', version: '1' },
      capabilities: { experimentalApi: true },
    });
    server.notify('initialized');
    const account = AccountAnswer.safeParse(await rpc('account/read', {}));
    if (!account.success) throw new RpcError(-32602, 'account/read answered an unknown shape');
    if (account.data.account?.type !== 'chatgpt') throw signedOut();
    const thread = ThreadAnswer.safeParse(await rpc('thread/start', {
      cwd: call.home.work,
      ephemeral: true,
      sandbox: 'read-only',
      approvalPolicy: 'never',
      environments: [],
      dynamicTools: [],
      developerInstructions: DEVELOPER_INSTRUCTIONS,
    }));
    if (!thread.success) throw new RpcError(-32602, 'thread/start answered an unknown shape');
    call.threadId = thread.data.thread.id;

    const answer = new Promise<string>((resolve, reject) => { call.answer = { resolve, reject }; });
    // Rejected by `end` or by an error notice, possibly before it is awaited.
    answer.catch(() => {});
    await rpc('thread/realtime/start', {
      threadId: call.threadId,
      outputModality: 'audio',
      version: 'v3',
      clientManagedHandoffs: true,
      includeStartupContext: false,
      initialItems: toInitialItems(input.history),
      prompt: input.prompt,
      transport: { type: 'webrtc', sdp: input.sdp },
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        answer,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('no SDP answer in time')), limits.answerMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** One call per user: a new one ends the previous one. */
  async function start(userId: string, input: StartInput): Promise<{ callId: string; sdp: string }> {
    const previous = byUser.get(userId);
    if (previous) end(previous, null);
    const call: Call = {
      id: randomUUID(), userId, server: null, home: null, threadId: null, live: false, ended: null,
      events: [], delegated: new Map(), expected: new Map(), answered: new Set(), hidden: false,
      waiters: new Set(), unknown: new Set(), lastSeen: 0, startedAt: 0, answer: null, done: Promise.resolve(),
    };
    // Taken before the first await, so two starts cannot both keep a process.
    calls.set(call.id, call);
    byUser.set(userId, call);
    try {
      const sdp = await open(call, input);
      if (call.ended) throw new Error('the call ended while it was starting');
      call.live = true;
      call.startedAt = call.lastSeen = Date.now();
      return { callId: call.id, sdp };
    } catch (error) {
      end(call, failed());
      calls.delete(call.id);
      throw toVoiceError(error);
    }
  }

  /** The call, for its owner alone: another user's looks like none. */
  function owned(userId: string, callId: string): Call {
    const call = calls.get(callId);
    if (!call || call.userId !== userId) throw callNotFound();
    return call;
  }

  /** What happened since `after`, held a moment when nothing did. Also the heartbeat. */
  async function poll(userId: string, callId: string, after: number): Promise<CallPoll> {
    const call = owned(userId, callId);
    call.lastSeen = Date.now();
    const fresh = (): CallEvent[] => call.events.filter((event) => event.seq > after);
    if (!call.ended && fresh().length === 0) {
      await new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(timer);
          call.waiters.delete(done);
          resolve();
        };
        const timer = setTimeout(done, limits.pollWaitMs);
        call.waiters.add(done);
      });
    }
    return { events: fresh(), ended: call.ended };
  }

  function liveCall(userId: string, callId: string): Call {
    const call = owned(userId, callId);
    if (call.ended) throw callNotFound();
    return call;
  }

  async function push(call: Call, text: string, kind: 'answer' | 'note'): Promise<void> {
    if (call.ended || !call.server || !call.threadId) throw callNotFound();
    try {
      if (kind === 'answer') {
        await call.server.request('thread/realtime/appendSpeech', { threadId: call.threadId, text }, limits.rpcMs);
      } else {
        await call.server.request('thread/realtime/appendText', { threadId: call.threadId, text, role: 'developer' }, limits.rpcMs);
      }
    } catch (error) {
      throw toVoiceError(error);
    }
  }

  /** The answer of one delegation, said once: whoever brings it first. */
  async function answerOnce(call: Call, delegationId: string, text: string): Promise<void> {
    if (call.answered.has(delegationId)) return;
    call.answered.add(delegationId);
    call.expected.delete(delegationId);
    try {
      await push(call, text, 'answer');
    } catch (error) {
      // Not said: the other side may still bring it.
      call.answered.delete(delegationId);
      throw error;
    }
  }

  /** `answer` is said aloud; `note` only informs the voice. */
  async function speak(userId: string, callId: string, text: string, kind: 'answer' | 'note', delegationId?: string): Promise<void> {
    const call = owned(userId, callId);
    if (kind === 'answer' && delegationId !== undefined) await answerOnce(call, delegationId, text);
    else await push(call, text, kind);
  }

  function deliver(call: Call, delegationId: string, expected: Expected, text: string): void {
    console.info(`[gpt-live] answer sent to the voice by the daemon (page ${call.hidden ? 'hidden' : 'visible'})`);
    void answerOnce(call, delegationId, text || expected.fallback)
      .catch(() => console.warn('[gpt-live] the voice did not take an answer'));
  }

  /** The page names the mission working on a delegation: the daemon answers it. */
  function expect(userId: string, callId: string, delegationId: string, expected: Expected): void {
    const call = liveCall(userId, callId);
    if (call.answered.has(delegationId)) return;
    const now = Date.now();
    const since = Math.min(call.delegated.get(delegationId) ?? now, now) - EXPECTED_SLACK_MS;
    if (!call.expected.has(delegationId) && call.expected.size >= MAX_EXPECTED) {
      call.expected.delete(call.expected.keys().next().value!);
    }
    call.expected.set(delegationId, { ...expected, since });
    // A turn already over when the page names it: no end of turn is coming.
    const answer = expected.read(since);
    if (answer?.over) deliver(call, delegationId, expected, answer.text);
  }

  /** A turn of `missionId` ended: the oldest delegation it answers, one per turn as in the page. */
  function turnEnded(missionId: string): void {
    for (const call of byUser.values()) {
      if (!call.live || call.ended) continue;
      for (const [delegationId, expected] of call.expected) {
        if (expected.missionId !== missionId) continue;
        const answer = expected.read(expected.since);
        if (!answer) continue;
        deliver(call, delegationId, expected, answer.text);
        break;
      }
    }
  }

  /** The page says it leaves the screen, or comes back. */
  function setHidden(userId: string, callId: string, hidden: boolean): void {
    const call = liveCall(userId, callId);
    call.hidden = hidden;
    call.lastSeen = Date.now();
  }

  function stop(userId: string, callId: string): void {
    end(owned(userId, callId), null);
  }

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const call of byUser.values()) {
      if (!call.live) continue;
      if (now - call.lastSeen > (call.hidden ? limits.hiddenIdleMs : limits.idleMs)) end(call, expired());
      else if (now - call.startedAt > limits.maxCallMs) end(call, maxDuration());
      // A sign-in refreshed during a long call reaches the account at once.
      else if (call.home) returnRefreshedAuth(call.home.dir);
    }
  }, limits.sweepMs);
  sweep.unref();

  /** A daemon that exits cannot wait for a hang-up: the processes are ended. */
  const onProcessExit = (): void => {
    for (const call of calls.values()) call.server?.close();
  };
  process.once('exit', onProcessExit);

  /** Ends every call and waits for their processes. */
  async function dispose(): Promise<void> {
    clearInterval(sweep);
    process.off('exit', onProcessExit);
    for (const call of [...byUser.values()]) end(call, stopped());
    await settled();
  }

  /** Resolves once no ended call still holds a process. */
  async function settled(): Promise<void> {
    await Promise.all([...ending]);
  }

  return { status, start, poll, speak, expect, turnEnded, setHidden, stop, dispose, settled };
}
