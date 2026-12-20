// @ts-check
/**
 * Account usage of the `antigravity` backend: the weekly quota of each model group of the Google
 * account `agy` is signed in to, as `agy` itself reports it.
 *
 * Why this path. Google's quota endpoint refuses any client but Antigravity's own (403 on a direct
 * call with the account's token), and the token sits in the OS keychain (or in `agy`'s own folder,
 * `agents.js`). `agy acp` starts a local
 * language server at `session/new`, in its own process, and that server answers
 * `RetrieveUserQuotaSummary` (Connect protocol, JSON over HTTP) with the figures it fetched under ITS
 * identity. So Timon reads no token, calls no Google host, and only asks the program the operator
 * installed. Verified on agy 1.5.9 with a Pro account; the method is internal to agy and versioned
 * with it, so every field is checked and an answer we cannot read is an error, never a zero.
 *
 * Security. Before agy 1.6.0 that local server had NO authentication (any local process that knows the
 * port may call it); since 1.6.0 it enforces a CSRF token, which each probe sets itself (a fresh random
 * `ANTIGRAVITY_SERVER_CSRF_TOKEN` for its own agy, sent as `x-codeium-csrf-token`), so only the probe
 * can call it. Older agy ignores both, hence the other precautions stay:
 *  - a throwaway process per probe, started through the daemon (`binary.converse`: declared program,
 *    system whitelist plus the backend's own variables, a deadline, stopped with its tree, and with the
 *    plugin), stopped in `finally` on every path; never a mission's process, never a resident one;
 *  - the port is read ONLY from the log file of the process this probe started (`--log-file`, in a
 *    private folder made for it and removed after): a port found elsewhere could be another user's;
 *  - `127.0.0.1`, never `localhost`; one method, `RetrieveUserQuotaSummary`. `GetUserStatus` (it returns
 *    the account's name and e-mail) is never called;
 *  - neither the log nor the raw answer is logged or echoed in an error: only the kind of failure is.
 *  - the environment is a mission's own (`profile.env`, then the row's `env`: the two switches that would
 *    move `agy` to per-token billing, emptied; the keychain's bus kept, since the reading runs unfenced and
 *    `agy` finds the sign-in the person made in a terminal), nothing more;
 *  - no server outlives the probe, even when `agy` exited first and `stop()` had nothing left to kill:
 *    the port is tried once `agy` is gone, a server still listening is killed by the pid the same log
 *    gives (`Starting language server process with pid N`), and one that cannot be killed fails the
 *    reading and stops the automatic ones (`endLeftoverServer`).
 *
 * The session. `session/new` makes agy save a conversation (a SQLite file in its `conversations` folder,
 * a row in its history), and `session/close` does not remove it: a reading every 15 minutes used to
 * leave one empty conversation each time (TODO #1324). The probe keeps the id agy gave its own session,
 * closes it, and once agy is gone asks agy to delete that one id (`agy conversations clean --yes <id>`):
 * agy removes its own files, on every system, and refuses an id it does not know. Timon deletes no file
 * of agy's itself. The conversations earlier versions left are found once per daemon run under a strict
 * rule (`probeLeftovers`) and handed to the same command; anything in doubt is left alone.
 *
 * `docs/SECURITY.md` and `public-docs/docs/usage/antigravity.md` describe the same mechanism.
 */
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdtempSync, openSync, readdirSync, readSync, rmSync, statSync, chmodSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join, posix, resolve, win32 } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { agyStartFailure } from './antigravity-start.js';

/** The one method this probe calls on agy's language server. */
export const QUOTA_METHOD_PATH = '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary';

/** The line agy 1.5.9 writes to its log once the language server listens. */
const PORT_LINE = /Language server listening on random port at (\d{1,5}) for HTTP\b/;
/** The line agy 1.5.9 writes before it: the process the server runs in (agy's own, in that version). */
const SERVER_PID_LINE = /Starting language server process with pid (\d{1,10})\b/;

/** Whole probe, start to kill. Measured: port after ~0.1 s, quota after ~1.1 s. */
const PROBE_TIMEOUT_MS = 10_000;
/**
 * agy >= 1.6.0 refuses a Connect call that lacks its CSRF token (HTTP 401 "missing CSRF token"). The
 * server reads the token it accepts from this variable at start; the same value goes in the header.
 * agy 1.5.x knows neither and ignores both.
 */
const CSRF_ENV = 'ANTIGRAVITY_SERVER_CSRF_TOKEN';
const CSRF_HEADER = 'x-codeium-csrf-token';
/** The daemon's own deadline on the process, should this module's never fire. */
const CONVERSATION_BACKSTOP_MS = 15_000;
/** Each ACP request; the whole probe stays under `PROBE_TIMEOUT_MS`. */
const REQUEST_TIMEOUT_MS = 8_000;
/** Polling of the log for the port, and of the server while it loads the account's quota. */
const LOG_POLL_MS = 100;
const QUOTA_RETRY_MS = 200;
/** Each HTTP request to the local server. */
const HTTP_TIMEOUT_MS = 3_000;
/** What is read of the log and of an answer: both are small, a larger one is not what we expect. */
const MAX_LOG_BYTES = 1024 * 1024;
const MAX_ANSWER_BYTES = 256 * 1024;
/** A connection attempt to the port once agy is gone: on loopback a closed port refuses at once. */
const PORT_CHECK_MS = 500;
/** How long a killed server has to let go of its port. */
const LEFTOVER_WAIT_MS = 2_000;
const LEFTOVER_POLL_MS = 50;

/**
 * A weekly quota moves slowly, and each reading is an `agy` process and a session: one every 15 minutes
 * at most keeps the probe's footprint close to a person's use. A person's ↻ still reads at once.
 */
const CACHE_TTL_MS = 15 * 60_000;
/** A failure is asked again sooner, but never at the gauge's polling rate. */
const ERROR_TTL_MS = 60_000;
/** Not signed in changes only when the person signs in, and then presses ↻: no need to ask every minute. */
const SIGNED_OUT_TTL_MS = CACHE_TTL_MS;
/** A probe folder older than this was left by a daemon that died mid-probe. */
const STALE_DIR_MS = 60_000;

/** `session/close`, when agy announces it: a courtesy before the stop, never worth a longer wait. */
const CLOSE_TIMEOUT_MS = 1_000;
/** One `agy conversations clean`: a few files and a row, measured well under a second. */
const CLEAN_TIMEOUT_MS = 10_000;
/** Ids per `clean`: agy refuses the whole call when one of them is unknown, then each is asked alone. */
const CLEAN_BATCH = 25;
/** A conversation touched more recently than this may belong to a run still going: never a leftover. */
const LEFTOVER_MIN_AGE_MS = 60 * 60_000;
/** Leftovers handed to agy in one daemon run; the rest waits for the next one. */
const LEFTOVER_MAX = 2_000;
/** The only shape of id the probe passes to `agy conversations clean`: never a flag, never empty. */
const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DIR_PREFIX = 'timon-agy-usage-';
const MAX_GROUPS = 32;
const MAX_BUCKETS = 16;
const MAX_LABEL_CHARS = 60;

/** @param {unknown} v @returns {Record<string, unknown> | null} */
function asRecord(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? /** @type {Record<string, unknown>} */ (v) : null;
}

/** A label the gauge can show: the server's own words, without control characters, bounded. */
function label(/** @type {unknown} */ value) {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL_CHARS);
}

const MAX_GROUP_MODELS = 64;
const MAX_MODEL_NAME_CHARS = 80;
const MAX_SESSION_MODELS = 256;

/** A name to compare, not to show: `Claude Sonnet 4.6` and `claude-sonnet-4-6` are the same model. */
function comparable(/** @type {string} */ name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/**
 * The model names a quota group lists in its own description ("Models within this group: A, B, C"):
 * display names, never ids. Nothing is read from a description that has no colon.
 *
 * @param {unknown} description
 * @returns {string[]}
 */
function groupModelNames(description) {
  if (typeof description !== 'string') return [];
  const colon = description.indexOf(':');
  if (colon < 0) return [];
  return description.slice(colon + 1).split(',')
    .map((part) => label(part).slice(0, MAX_MODEL_NAME_CHARS))
    .filter((part) => comparable(part) !== '')
    .slice(0, MAX_GROUP_MODELS);
}

/**
 * The models a `session/new` answer offers, as the id a turn is launched with and the name agy shows
 * for it: `models.availableModels[]` (`modelId`, `name`), or the `model` select of `configOptions`
 * (`value`, `name`).
 *
 * @param {unknown} result
 * @returns {{ id: string; name: string }[]}
 */
export function sessionModels(result) {
  const root = asRecord(result);
  /** @type {{ id: string; name: string }[]} */
  const found = [];
  /** @param {unknown} id @param {unknown} name */
  const add = (id, name) => {
    if (typeof id === 'string' && id.length > 0 && found.length < MAX_SESSION_MODELS) {
      found.push({ id, name: typeof name === 'string' ? label(name) : '' });
    }
  };
  const available = asRecord(root?.models)?.availableModels;
  if (Array.isArray(available)) {
    for (const entry of available) {
      const model = asRecord(entry);
      add(model?.modelId, model?.name);
    }
  }
  if (found.length === 0 && Array.isArray(root?.configOptions)) {
    for (const rawOption of root.configOptions) {
      const option = asRecord(rawOption);
      if (!option || (option.category !== 'model' && option.id !== 'model')) continue;
      /** @param {unknown} choices @param {number} depth */
      const walk = (choices, depth) => {
        for (const rawChoice of Array.isArray(choices) ? choices : []) {
          const choice = asRecord(rawChoice);
          if (!choice) continue;
          if (typeof choice.value === 'string') add(choice.value, choice.name);
          else if (depth === 0) walk(choice.options, 1);
        }
      };
      walk(option.options, 0);
    }
  }
  return found;
}

/**
 * Which group each of the session's models belongs to: a model is placed when its id or its name is
 * one of the names a SINGLE group lists. A model no group lists, or two groups list, is left out: its
 * limit then blocks the whole backend, which is today's behaviour, never a guess.
 *
 * @param {ReadonlyMap<string, string[]>} namesByGroup
 * @param {readonly { id: string; name: string }[]} models
 * @returns {Record<string, string>}
 */
function placeModels(namesByGroup, models) {
  /** @type {Record<string, string>} */
  const placed = {};
  for (const model of models) {
    const keys = new Set([comparable(model.id), comparable(model.name)].filter((key) => key !== ''));
    /** @type {string[]} */
    const owners = [];
    for (const [group, names] of namesByGroup) {
      if (names.some((name) => keys.has(comparable(name)))) owners.push(group);
    }
    if (owners.length === 1) placed[model.id] = owners[0];
  }
  return placed;
}

/**
 * @typedef {{ utilization: number; resets_at: string; group?: string }} UsageWindow
 * @typedef {{ windows: Record<string, UsageWindow | null>; extra: null; modelGroups?: Record<string, string> }} AccountUsage
 * @typedef {{ state: 'ok'; usage: AccountUsage } | { state: 'pending' } | { state: 'invalid'; reason: string }} QuotaReading
 */

/** @type {Readonly<Record<string, number>>} */
const UNIT_SECONDS = {
  s: 1, sec: 1, secs: 1, second: 1, seconds: 1,
  m: 60, min: 60, mins: 60, minute: 60, minutes: 60,
  h: 3_600, hr: 3_600, hrs: 3_600, hour: 3_600, hours: 3_600,
  d: 86_400, day: 86_400, days: 86_400,
  w: 7 * 86_400, wk: 7 * 86_400, wks: 7 * 86_400, week: 7 * 86_400, weeks: 7 * 86_400,
  mo: 30 * 86_400, mos: 30 * 86_400, month: 30 * 86_400, months: 30 * 86_400,
};

/** @type {Readonly<Record<string, number>>} */
const NAMED_WINDOW_SECONDS = {
  hourly: 3_600,
  five_hour: 5 * 3_600,
  daily: 86_400,
  weekly: 7 * 86_400,
  seven_day: 7 * 86_400,
  monthly: 30 * 86_400,
};

/**
 * Duration of a quota window label in seconds, for shortest-first ordering (matching Claude and
 * Codex, which display their 5-hour window above their 7-day window). Unknown labels return
 * Infinity so they sort after recognized durations and fall back to reset time / server order.
 *
 * @param {string} text
 * @returns {number}
 */
function windowDurationSeconds(text) {
  const normalized = text.trim().toLowerCase();
  if (!normalized) return Number.POSITIVE_INFINITY;
  if (Object.hasOwn(NAMED_WINDOW_SECONDS, normalized)) return NAMED_WINDOW_SECONDS[normalized];
  const compact = normalized.replace(/[\s-]+/g, '_');
  if (Object.hasOwn(NAMED_WINDOW_SECONDS, compact)) return NAMED_WINDOW_SECONDS[compact];
  const explicit = /(?:^|[\s_-])(\d+)\s*(months?|mos?|weeks?|wks?|w|days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?:$|[\s_-])/i.exec(normalized);
  if (explicit) {
    const count = Number(explicit[1]);
    const unit = UNIT_SECONDS[explicit[2].toLowerCase()];
    if (count > 0 && unit) return count * unit;
  }
  for (const [name, seconds] of Object.entries(NAMED_WINDOW_SECONDS)) {
    if (new RegExp(`(?:^|[\\s_-])${name}(?:$|[\\s_-])`).test(compact)) return seconds;
  }
  return Number.POSITIVE_INFINITY;
}

/**
 * `RetrieveUserQuotaSummary` → one window per model group (per bucket when a group has several,
 * ordered shortest-to-longest window), keyed by the group's own name:
 * `utilization = (1 − remainingFraction) × 100`, `resets_at = resetTime`.
 *
 * `pending`: the server answered before it loaded the account (no group, or a group with no bucket
 * yet): asked again. `invalid`: a field is there with the wrong type: the shape changed, and the
 * probe fails rather than guess.
 *
 * `remainingFraction` absent from a bucket that has a reset time is read as 0 (exhausted): the
 * server speaks proto3 JSON, which leaves out a field at its zero value.
 *
 * Every window carries its group (`group`: the group's own name), and `models`, what `session/new`
 * offered, puts each model it can in its group (`modelGroups`). The two meet on the model names the
 * group's description lists; see `placeModels` for what is left out.
 *
 * @param {unknown} payload
 * @param {readonly { id: string; name: string }[]} [models]
 * @returns {QuotaReading}
 */
export function parseQuotaSummary(payload, models = []) {
  const root = asRecord(payload);
  if (!root) return { state: 'invalid', reason: 'the answer is not an object' };
  if (root.response === undefined) return { state: 'pending' };
  const response = asRecord(root.response);
  if (!response) return { state: 'invalid', reason: '`response` is not an object' };
  if (response.groups === undefined) return { state: 'pending' };
  if (!Array.isArray(response.groups)) return { state: 'invalid', reason: '`groups` is not a list' };
  if (response.groups.length === 0) return { state: 'pending' };
  if (response.groups.length > MAX_GROUPS) return { state: 'invalid', reason: 'too many groups' };

  /** @type {Record<string, UsageWindow | null>} */
  const windows = {};
  /** The model names each group lists, by group id. @type {Map<string, string[]>} */
  const namesByGroup = new Map();
  const unique = (/** @type {string} */ name) => {
    let key = name;
    for (let n = 2; Object.hasOwn(windows, key); n += 1) key = `${name} ${n}`;
    return key;
  };
  for (const [index, rawGroup] of response.groups.entries()) {
    const group = asRecord(rawGroup);
    if (!group) return { state: 'invalid', reason: 'a group is not an object' };
    if (group.displayName !== undefined && typeof group.displayName !== 'string') return { state: 'invalid', reason: 'a group name is not text' };
    if (group.buckets === undefined) return { state: 'pending' };
    if (!Array.isArray(group.buckets)) return { state: 'invalid', reason: '`buckets` is not a list' };
    if (group.buckets.length === 0) return { state: 'pending' };
    if (group.buckets.length > MAX_BUCKETS) return { state: 'invalid', reason: 'too many buckets' };
    const groupName = label(group.displayName) || `Model group ${index + 1}`;
    /** @type {{ own: string; duration: number; reset: number; window: UsageWindow | null }[]} */
    const parsedBuckets = [];
    for (const rawBucket of group.buckets) {
      const bucket = asRecord(rawBucket);
      if (!bucket) return { state: 'invalid', reason: 'a bucket is not an object' };
      const { remainingFraction, resetTime } = bucket;
      if (remainingFraction !== undefined
        && (typeof remainingFraction !== 'number' || !Number.isFinite(remainingFraction) || remainingFraction < 0 || remainingFraction > 1)) {
        return { state: 'invalid', reason: '`remainingFraction` is not a fraction' };
      }
      if (resetTime !== undefined && typeof resetTime !== 'string') return { state: 'invalid', reason: '`resetTime` is not text' };
      const windowLabel = label(bucket.window);
      const idLabel = label(bucket.bucketId);
      const own = windowLabel || idLabel;
      const windowDuration = windowDurationSeconds(windowLabel);
      const duration = windowDuration !== Number.POSITIVE_INFINITY ? windowDuration : windowDurationSeconds(idLabel);
      const reset = typeof resetTime === 'string' ? Date.parse(resetTime) : Number.NaN;
      // No reset time: neither the window nor the fraction can be stated, so the window shows as unavailable.
      const win = Number.isFinite(reset)
        ? {
            utilization: Math.round(Math.max(0, Math.min(100, (1 - (typeof remainingFraction === 'number' ? remainingFraction : 0)) * 100)) * 10) / 10,
            resets_at: new Date(reset).toISOString(),
          }
        : null;
      parsedBuckets.push({ own, duration, reset, window: win });
    }
    if (parsedBuckets.length > 1) {
      parsedBuckets.sort((a, b) => {
        if (a.duration !== b.duration) return a.duration - b.duration;
        const aReset = Number.isFinite(a.reset) ? a.reset : Number.POSITIVE_INFINITY;
        const bReset = Number.isFinite(b.reset) ? b.reset : Number.POSITIVE_INFINITY;
        return aReset - bReset;
      });
    }
    // Two groups with one name stay two groups.
    let groupId = groupName;
    for (let n = 2; namesByGroup.has(groupId); n += 1) groupId = `${groupName} ${n}`;
    namesByGroup.set(groupId, groupModelNames(group.description));
    for (const item of parsedBuckets) {
      const key = unique(parsedBuckets.length > 1 && item.own ? `${groupName} (${item.own})` : groupName);
      windows[key] = item.window ? { ...item.window, group: groupId } : null;
    }
  }
  const modelGroups = placeModels(namesByGroup, models);
  return {
    state: 'ok',
    usage: { windows, extra: null, ...(Object.keys(modelGroups).length > 0 ? { modelGroups } : {}) },
  };
}

/**
 * What the log the probe's own process writes says of its language server: the HTTP port, and the pid
 * of the process it runs in; each null until its line is there. Only the first `MAX_LOG_BYTES` are read.
 *
 * @param {string} file
 * @returns {{ port: number | null; serverPid: number | null }}
 */
export function serverFromLog(file) {
  let fd;
  try { fd = openSync(file, 'r'); } catch { return { port: null, serverPid: null }; }
  try {
    const buffer = Buffer.alloc(MAX_LOG_BYTES);
    const read = readSync(fd, buffer, 0, MAX_LOG_BYTES, 0);
    const text = buffer.subarray(0, read).toString('utf8');
    const port = Number(PORT_LINE.exec(text)?.[1]);
    const pid = Number(SERVER_PID_LINE.exec(text)?.[1]);
    return {
      port: Number.isInteger(port) && port > 0 && port < 65536 ? port : null,
      // Never 0, 1 or a negative number: `process.kill` reads those as a group or as every process.
      serverPid: Number.isInteger(pid) && pid > 1 && pid <= 0x7fffffff ? pid : null,
    };
  } finally {
    closeSync(fd);
  }
}

/**
 * The HTTP port of the language server, from the log the probe's own process writes; null until the
 * line is there.
 *
 * @param {string} file
 * @returns {number | null}
 */
export function portFromLog(file) {
  return serverFromLog(file).port;
}

/**
 * Whether something still accepts a connection on `127.0.0.1:port`. A bare TCP connection, closed at
 * once: no request reaches the server. No answer in time counts as listening, so a doubt is never
 * read as "gone".
 *
 * @param {number} port
 * @returns {Promise<boolean>}
 */
export function portListening(port) {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    const done = (/** @type {boolean} */ listening) => { clearTimeout(timer); socket.destroy(); resolve(listening); };
    const timer = setTimeout(() => done(true), PORT_CHECK_MS);
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/**
 * Run once agy is gone, whichever way it went. agy 1.5.9 runs its server in its own process, so
 * stopping agy closes the port; a version (or an OS) where the server is a process of its own could
 * leave it behind, reparented, listening without authentication, out of reach of `stop()`. Such a
 * server is killed by the pid its log gave, and only while its port still answers: that is what
 * tells the server still lives, and not a process that took its pid after it died. The pid of agy
 * itself is never signalled here: once agy has exited, its pid may already be someone else's.
 *
 * Resolves true when nothing listens any more, false when a server is left that could not be killed.
 *
 * @param {{ port: number | null; serverPid: number | null }} server
 * @param {number | null} agyPid
 * @returns {Promise<boolean>}
 */
export async function endLeftoverServer(server, agyPid) {
  const { port, serverPid } = server;
  if (port === null || !(await portListening(port))) return true;
  if (serverPid === null || serverPid === agyPid || serverPid === process.pid) return false;
  try { process.kill(serverPid, 'SIGKILL'); } catch { /* gone, or not ours to signal: the port says which */ }
  const stopAt = Date.now() + LEFTOVER_WAIT_MS;
  while (Date.now() < stopAt) {
    if (!(await portListening(port))) return true;
    // Held, unlike `sleep`: the probe's caller is waiting on this, and it is bounded.
    await new Promise((resolve) => { setTimeout(resolve, LEFTOVER_POLL_MS); });
  }
  return false;
}

/** A folder only the daemon's account may read (POSIX 0700; on Windows the user's own temp folder). */
function privateDir() {
  const dir = mkdtempSync(join(tmpdir(), DIR_PREFIX));
  if (process.platform !== 'win32') chmodSync(dir, 0o700);
  return dir;
}

/** Folders a daemon killed mid-probe left behind: their process is gone, the log goes with them. */
function sweepStaleDirs(now = Date.now()) {
  let names;
  try { names = readdirSync(tmpdir()); } catch { return; }
  for (const name of names) {
    if (!name.startsWith(DIR_PREFIX)) continue;
    const dir = join(tmpdir(), name);
    try {
      if (now - statSync(dir).mtimeMs > STALE_DIR_MS) rmSync(dir, { recursive: true, force: true });
    } catch { /* another account's, or already gone */ }
  }
}

/**
 * The body as text, read chunk by chunk and abandoned past `max` bytes (null): `response.text()` would
 * hold a runaway answer in memory before its size could be checked.
 *
 * @param {Response} response
 * @param {number} max
 * @returns {Promise<string | null>}
 */
export async function readCapped(response, max) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size).toString('utf8');
}

/**
 * agy's own folder, for the environment its process gets: the home that environment names when it
 * names one (a profile may move it), else the daemon's. On Windows that home is `USERPROFILE`
 * (`C:\Users\<user>\.gemini\antigravity-cli`, where agy writes `cli.log`), read with Windows path rules
 * so that a drive path counts as absolute whatever system runs the check.
 *
 * @param {Readonly<Record<string, string>>} [env]
 * @param {NodeJS.Platform} [platform]
 * @returns {string}
 */
export function agyDataDir(env = {}, platform = process.platform) {
  const paths = platform === 'win32' ? win32 : posix;
  const own = platform === 'win32' ? env.USERPROFILE : env.HOME;
  const home = typeof own === 'string' && own !== '' && paths.isAbsolute(own) ? own : homedir();
  return paths.join(home, '.gemini', 'antigravity-cli');
}

/**
 * Whether a workspace agy recorded (a `file:` URI) is `folder`. Anything that does not read as a local
 * folder of this system is "no".
 *
 * @param {unknown} uri
 * @param {string} folder
 * @returns {boolean}
 */
export function uriNamesFolder(uri, folder) {
  if (typeof uri !== 'string' || !uri.startsWith('file:')) return false;
  let path;
  try { path = fileURLToPath(uri); } catch { return false; }
  const recorded = resolve(path);
  const wanted = resolve(folder);
  // Windows paths are compared without case: agy may write the drive letter either way.
  return process.platform === 'win32' ? recorded.toLowerCase() === wanted.toLowerCase() : recorded === wanted;
}

/**
 * @typedef {new (path: string | URL, options?: { readOnly?: boolean }) => {
 *   prepare(sql: string): { all(): Record<string, unknown>[]; get(): Record<string, unknown> | undefined };
 *   close(): void;
 * }} SqliteDatabase
 */

/** `node:sqlite`, or null on a runtime without it: then no leftover is looked for. */
async function loadSqlite() {
  try {
    const mod = await import('node:sqlite');
    return typeof mod.DatabaseSync === 'function' ? /** @type {SqliteDatabase} */ (/** @type {unknown} */ (mod.DatabaseSync)) : null;
  } catch {
    return null;
  }
}

/**
 * Whether the conversation file of `id` is one a probe left: a plain file untouched for an hour, no
 * write-ahead log still holding data, and, opened read-only and immutable (no lock taken, nothing
 * written next to it), no step, no model call, and one trajectory, its own.
 *
 * @param {SqliteDatabase} DatabaseSync
 * @param {string} file
 * @param {string} id
 * @param {number} now
 * @returns {boolean}
 */
function emptyProbeConversation(DatabaseSync, file, id, now) {
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || now - stat.mtimeMs < LEFTOVER_MIN_AGE_MS) return false;
    try {
      // Writes not yet folded into the file: what the file says may not be the whole conversation.
      if (lstatSync(`${file}-wal`).size > 0) return false;
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'ENOENT') return false;
    }
    const url = pathToFileURL(file);
    url.searchParams.set('immutable', '1');
    const db = new DatabaseSync(url, { readOnly: true });
    try {
      const count = (/** @type {string} */ table) => {
        const n = db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n;
        return typeof n === 'number' ? n : -1;
      };
      if (count('steps') !== 0 || count('gen_metadata') !== 0) return false;
      const meta = db.prepare('SELECT cascade_id FROM trajectory_meta').all();
      return meta.length === 1 && meta[0]?.cascade_id === id;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

/**
 * The conversations earlier probes left, by a rule strict enough that none of the person's is among
 * them. Every point must hold, else the conversation is left alone:
 *  - agy's history row: no step, no title, no preview, no parent, and ONE workspace, the folder the
 *    probe's agy runs in (the daemon's home, `ProviderConversation.cwd`), not a folder a person works in;
 *  - its file `conversations/<uuid>.db` passes `emptyProbeConversation` (empty `steps` and
 *    `gen_metadata`: nothing was ever said in it, no model was called).
 * A missing table or column, a file that does not open, a value of another type: doubt, left alone.
 * Nothing is written: the history is read, the files are opened immutable.
 *
 * @param {string} dataDir agy's folder (`agyDataDir`)
 * @param {string} workspace the folder the probe's agy runs in
 * @param {number} [now]
 * @returns {Promise<string[]>}
 */
export async function probeLeftovers(dataDir, workspace, now = Date.now()) {
  const index = join(dataDir, 'conversation_summaries.db');
  if (!existsSync(index)) return [];
  const DatabaseSync = await loadSqlite();
  if (!DatabaseSync) return [];
  /** @type {string[]} */
  const candidates = [];
  try {
    const db = new DatabaseSync(index, { readOnly: true });
    try {
      const rows = db.prepare(
        'SELECT conversation_id, workspace_uris FROM conversation_summaries '
        + "WHERE step_count = 0 AND title = '' AND preview = '' AND parent_conversation_id = ''",
      ).all();
      for (const row of rows) {
        const id = row.conversation_id;
        if (typeof id !== 'string' || !CONVERSATION_ID.test(id) || typeof row.workspace_uris !== 'string') continue;
        /** @type {unknown} */
        let uris;
        try { uris = JSON.parse(row.workspace_uris); } catch { continue; }
        if (Array.isArray(uris) && uris.length === 1 && uriNamesFolder(uris[0], workspace)) candidates.push(id);
      }
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
  const folder = join(dataDir, 'conversations');
  /** @type {string[]} */
  const found = [];
  for (const id of candidates) {
    if (found.length >= LEFTOVER_MAX) break;
    if (emptyProbeConversation(DatabaseSync, join(folder, `${id}.db`), id, now)) found.push(id);
  }
  return found;
}

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); });

/**
 * @typedef {import('@timon-ai/sdk/provider').ProviderServices} ProviderServices
 * @typedef {{ cmd?: string; env?: Readonly<Record<string, string>> } | undefined} ProbeProfile
 * @typedef {{
 *   services: Pick<ProviderServices, 'binary' | 'runtime'>;
 *   names: readonly string[];
 *   env: Readonly<Record<string, string>>;
 *   signIn: string;
 *   timeoutMs?: number;
 *   fetchImpl?: typeof fetch;
 *   dataDir?: string;
 * }} AntigravityUsageOptions
 */

/**
 * The probe, with its cache and the one probe that may run at a time.
 *
 * @param {AntigravityUsageOptions} opts
 */
export function createAntigravityUsage(opts) {
  const { binary, runtime } = opts.services;
  const { UsageNotSignedInError, isUsageNotSignedInError, accountUsageProblems } = runtime.usage;
  const { transportOver, AcpRpcError, AcpTransportError, RPC_AUTH_REQUIRED } = runtime.acp;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? PROBE_TIMEOUT_MS;

  /** `held`: a failure the automatic readings do not retry, only a person's ↻. */
  /** @type {{ at: number; usage?: AccountUsage; error?: Error; held?: boolean } | null} */
  let cache = null;
  /** @type {Promise<AccountUsage> | null} */
  let inFlight = null;
  /** The one search for the leftovers of earlier versions, started after the first session of this run. */
  /** @type {Promise<number> | null} */
  let leftovers = null;
  /**
   * What the last reading learnt of the sign-in, at `session/new`: agy opened the session (true) or answered
   * `auth_required` (false); null before any reading got that far. Kept apart from the quota: a reading that
   * fails afterwards (an agy version without the quota method) still proved the sign-in.
   *
   * @type {boolean | null}
   */
  let signIn = null;

  /** agy's language server is still listening after the probe, and could not be killed. */
  class LeftoverServerError extends Error {
    constructor() {
      super('agy left its local language server running and Timon could not stop it: end the remaining agy process, then press ↻');
      this.name = 'LeftoverServerError';
    }
  }

  const notSignedIn = () => new UsageNotSignedInError(`Antigravity is not signed in: ${opts.signIn}`);

  /**
   * `session/new`. `auth_required`: not signed in. Never `authenticate`: `agy` loads a saved sign-in on
   * its own, and with none saved that call opens the Google sign-in page in the person's browser, for a
   * process this probe stops seconds later (`ANTIGRAVITY_AUTH_METHOD`, `agents.js`).
   *
   * @param {InstanceType<ProviderServices['runtime']['acp']['AcpTransport']>} transport
   * @param {string} cwd
   * @returns {Promise<{ sessionId: string; models: { id: string; name: string }[] }>} the id agy gave the
   *   session, and the models it offered in the same answer
   */
  async function openSession(transport, cwd) {
    try {
      const { sessionId, result } = await transport.newSession({ cwd, mcpServers: [] });
      signIn = true;
      return { sessionId, models: sessionModels(result) };
    } catch (err) {
      if (!(err instanceof AcpRpcError)) throw err;
      const failure = agyStartFailure(err);
      if (failure) throw failure;
      if (err.code === RPC_AUTH_REQUIRED) {
        signIn = false;
        throw notSignedIn();
      }
      throw err;
    }
  }

  /**
   * Asks agy to delete these conversations, its own way (`agy conversations clean --yes <id>…`): its files
   * and its history row, on every system. Only well-formed ids, never an empty list (agy would read the
   * flags alone), never another flag. agy refuses the whole call for one unknown id: the batch is then
   * asked id by id. Never throws: a conversation left is a nuisance, not a failed reading.
   *
   * @param {string} name
   * @param {Readonly<Record<string, string>>} env
   * @param {readonly string[]} ids
   * @returns {Promise<number>} how many agy deleted
   */
  async function forgetConversations(name, env, ids) {
    const valid = ids.filter((id) => CONVERSATION_ID.test(id));
    const clean = async (/** @type {string[]} */ batch) => {
      if (batch.length === 0) return false;
      try {
        const result = await binary.probe(name, ['conversations', 'clean', '--yes', ...batch], { env, timeoutMs: CLEAN_TIMEOUT_MS });
        return result.code === 0 && !result.timedOut;
      } catch {
        return false;
      }
    };
    let deleted = 0;
    for (let start = 0; start < valid.length; start += CLEAN_BATCH) {
      const batch = valid.slice(start, start + CLEAN_BATCH);
      if (await clean(batch)) { deleted += batch.length; continue; }
      if (batch.length === 1) continue;
      for (const id of batch) if (await clean([id])) deleted += 1;
    }
    return deleted;
  }

  /**
   * Once per run, after a session proved agy works: the conversations earlier versions of this probe
   * left (`probeLeftovers`), handed to `forgetConversations`. Not awaited by the reading.
   *
   * @param {string} name
   * @param {Readonly<Record<string, string>>} env
   * @param {string} workspace
   */
  function sweepLeftovers(name, env, workspace) {
    if (leftovers) return;
    const dataDir = opts.dataDir ?? agyDataDir(env);
    leftovers = probeLeftovers(dataDir, workspace)
      .then((ids) => forgetConversations(name, env, ids))
      .catch(() => 0);
  }

  /**
   * @param {string} logFile
   * @param {() => boolean} gone
   * @param {number} stopAt
   */
  async function waitForPort(logFile, gone, stopAt) {
    for (;;) {
      const port = portFromLog(logFile);
      if (port !== null) return port;
      if (gone()) throw new Error('agy stopped before its language server started');
      if (Date.now() >= stopAt) throw new Error('agy did not report its language server port in time');
      await sleep(LOG_POLL_MS);
    }
  }

  /**
   * @param {number} port
   * @param {number} stopAt
   * @param {readonly { id: string; name: string }[]} models what `session/new` offered
   * @param {string} csrfToken the token this probe gave its own agy; never logged, never in a URL
   * @returns {Promise<AccountUsage>}
   */
  async function readQuota(port, stopAt, models, csrfToken) {
    const url = `http://127.0.0.1:${port}${QUOTA_METHOD_PATH}`;
    for (;;) {
      const left = stopAt - Date.now();
      if (left <= 0) throw new Error('agy did not report its quota in time');
      /** @type {Response} */
      let response;
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', [CSRF_HEADER]: csrfToken },
          body: '{}',
          redirect: 'error',
          signal: AbortSignal.timeout(Math.min(left, HTTP_TIMEOUT_MS)),
        });
      } catch {
        throw new Error('agy\'s language server did not answer');
      }
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error('this agy version does not report its quota; update agy and retry');
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`agy's language server refused the quota request (HTTP ${response.status})`);
      }
      const text = await readCapped(response, MAX_ANSWER_BYTES);
      if (text === null) throw new Error('agy returned a quota answer of an unexpected size');
      /** @type {unknown} */
      let payload;
      try { payload = JSON.parse(text); } catch { throw new Error('agy returned a quota answer that is not JSON'); }
      const reading = parseQuotaSummary(payload, models);
      if (reading.state === 'invalid') throw new Error(`agy returned a quota answer Timon does not recognise (${reading.reason})`);
      if (reading.state === 'ok') {
        const problems = accountUsageProblems(reading.usage);
        if (problems.length > 0) throw new Error('agy returned a quota answer Timon does not recognise');
        return reading.usage;
      }
      await sleep(QUOTA_RETRY_MS);
    }
  }

  /**
   * One reading: a throwaway `agy acp`, its session, its port, one HTTP request; the process and its
   * log are gone when this returns, whichever way it returns.
   *
   * @param {ProbeProfile} profile
   * @returns {Promise<AccountUsage>}
   */
  async function probeOnce(profile) {
    const names = opts.names;
    const name = profile?.cmd && names.includes(profile.cmd) ? profile.cmd : names[0];
    if (!name) throw new Error('the antigravity backend declares no program');
    sweepStaleDirs();
    const dir = privateDir();
    const logFile = join(dir, 'agy.log');
    /** @type {ReturnType<typeof transportOver> | null} */
    let channel = null;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let deadline;
    /** @type {number | null} */
    let agyPid = null;
    // The mission's environment: the profile's, then the row's own (the billed switches, emptied).
    const env = { ...(profile?.env ?? {}), ...opts.env };
    // A fresh secret per probe, known to this process and its own agy only: the server then answers
    // nobody else on the port. Kept out of `env`, which also feeds the `conversations clean` calls.
    const csrfToken = randomUUID();
    /** The probe's own session, the only conversation it may delete; null until agy names it. */
    /** @type {string | null} */
    let sessionId = null;
    let canClose = false;
    /** @type {string | null} */
    let workspace = null;
    try {
      let conversation;
      try {
        conversation = await binary.converse(name, ['--log-file', logFile, 'acp'], {
          env: { ...env, [CSRF_ENV]: csrfToken },
          timeoutMs: CONVERSATION_BACKSTOP_MS,
        });
      } catch {
        throw new Error('agy could not be started: is it installed and on the PATH?');
      }
      agyPid = conversation.pid;
      let exited = false;
      void conversation.exited.then(() => { exited = true; });
      const open = transportOver(conversation, { requestTimeoutMs: REQUEST_TIMEOUT_MS });
      channel = open;
      workspace = open.cwd;
      const stopAt = Date.now() + timeoutMs;
      /** @type {Promise<never>} */
      const timedOut = new Promise((_, reject) => {
        deadline = setTimeout(() => reject(new Error('agy did not report its quota in time')), timeoutMs);
      });
      timedOut.catch(() => undefined);
      const run = (async () => {
        const init = await open.transport.initialize();
        canClose = asRecord(asRecord(init.agentCapabilities)?.sessionCapabilities)?.close !== undefined;
        const opened = await openSession(open.transport, open.cwd);
        sessionId = opened.sessionId;
        const port = await waitForPort(logFile, () => exited, stopAt);
        return readQuota(port, stopAt, opened.models, csrfToken);
      })();
      run.catch(() => undefined);
      try {
        return await Promise.race([run, timedOut]);
      } catch (err) {
        if (isUsageNotSignedInError(err)) throw err;
        if (err instanceof AcpTransportError) {
          throw new Error(err.kind === 'timeout' ? 'agy did not answer in time' : 'agy stopped before it reported its quota');
        }
        if (err instanceof AcpRpcError) throw new Error(`agy refused the session (code ${err.code})`);
        throw err instanceof Error ? err : new Error('Antigravity quota unavailable');
      }
    } finally {
      clearTimeout(deadline);
      // Read before the folder goes: the port and the server's pid, wherever the probe stopped.
      const server = serverFromLog(logFile);
      if (sessionId !== null && canClose && channel?.transport.alive) {
        await channel.transport.request('session/close', { sessionId }, CLOSE_TIMEOUT_MS).catch(() => undefined);
      }
      await channel?.stop().catch(() => undefined);
      const ended = await endLeftoverServer(server, agyPid).catch(() => false);
      rmSync(dir, { recursive: true, force: true });
      // agy is gone: its conversation file is closed, and the one id is the session this probe opened.
      if (sessionId !== null) {
        await forgetConversations(name, env, [sessionId]);
        if (workspace !== null) sweepLeftovers(name, env, workspace);
      }
      // Over any other outcome, the quota included: this one asks the person to act.
      if (!ended) throw new LeftoverServerError();
    }
  }

  /**
   * The quota, from the cache when it is fresh. `force` (a person's ↻, already spaced by the daemon's
   * floor) skips the cache, a cached failure included; it never starts a second process while one runs.
   * A server that could not be stopped holds the failure until that ↻.
   *
   * @param {ProbeProfile} profile
   * @param {{ force?: boolean; now?: number }} [options]
   * @returns {Promise<AccountUsage>}
   */
  async function getUsage(profile, options = {}) {
    const now = options.now ?? Date.now();
    if (options.force !== true && cache) {
      const ttl = cache.usage ? CACHE_TTL_MS : isUsageNotSignedInError(cache.error) ? SIGNED_OUT_TTL_MS : ERROR_TTL_MS;
      // A server left behind: each new reading could leave one more, so only the person decides when to retry.
      if (cache.held || now - cache.at < ttl) {
        if (cache.usage) return cache.usage;
        throw cache.error ?? new Error('Antigravity quota unavailable');
      }
    }
    if (inFlight) return inFlight;
    const request = (async () => {
      try {
        const usage = await probeOnce(profile);
        cache = { at: Date.now(), usage };
        return usage;
      } catch (error) {
        const err = error instanceof Error ? error : new Error('Antigravity quota unavailable');
        cache = { at: Date.now(), error: err, held: err instanceof LeftoverServerError };
        throw err;
      } finally {
        inFlight = null;
      }
    })();
    inFlight = request;
    return request;
  }

  /**
   * Whether agy is signed in, as a reading proved it: through the cache of `getUsage` (one `agy` every 15
   * minutes at most, whoever asks), or, with `read` false, only what an earlier reading learnt. `null`: no
   * reading got as far as `session/new` (agy missing, too slow, no reading allowed).
   *
   * @param {ProbeProfile} profile
   * @param {{ read?: boolean }} [options]
   * @returns {Promise<boolean | null>}
   */
  async function signedIn(profile, options = {}) {
    if (options.read !== false) await getUsage(profile).catch(() => undefined);
    return signIn;
  }

  /** Forgets the cache: for tests. */
  function forget() { cache = null; signIn = null; }

  /** The search for earlier leftovers, once started (how many agy deleted): for tests. */
  function leftoverSweep() { return leftovers; }

  return { getUsage, signedIn, forget, leftoverSweep };
}
