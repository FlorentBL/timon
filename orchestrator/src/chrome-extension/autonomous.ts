/**
 * Autonomous agents in Chrome: the registry of the paired Chrome profiles and the routing of an agent's
 * browser commands to one of them.
 *
 * Same mechanics as the lent tabs (`tab-lease.ts`): the extension announces itself (presence), keeps one
 * stream open on its own token, and answers each command with a POST. What differs is the grant. A lent tab
 * is the person's gesture, one tab at a time; autonomous mode is a standing setting the person switches on
 * in the extension, ON by default (an explicit choice to switch it off is kept), so everything here refuses once the extension says it is off.
 *
 * Everything lives in memory on purpose (a connection must not survive a daemon restart, and a stale one
 * must never act), except two small facts worth keeping: the last label of each profile, so a closed profile
 * can still be named, and the profile each agent chose.
 */
import { randomUUID } from 'node:crypto';
import { db } from '../db.js';
import { ensureExtensionSchema } from './store.js';
import { listChromeProfiles, findProfileOfKey, openChromeProfile, profileHasExtension, type ChromeProfile } from '../host/chrome-profiles.js';
import { autopairIsAbsent, issueAutopairCode } from './autopair.js';
import { daemonReachableUrl } from './daemon-url.js';
import { knownExtensionIds, webStoreUrl } from './extension-id.js';
import { getSharedSettings } from './shared-settings.js';

/** The daemon forgets a connection this long after its last presence (the extension repeats every 30 s). */
export const AUTONOMOUS_TTL_MS = 75_000;
/** Longest wait for an answer; the extension stops acting AUTONOMOUS_MARGIN_MS before it. */
export const AUTONOMOUS_TIMEOUT_MS = 120_000;
export const AUTONOMOUS_MARGIN_MS = 10_000;
/** Longest wait for a profile the daemon just opened to connect (the browser starts, loads the extension, opens its stream). */
export const PROFILE_OPEN_WAIT_MS = 30_000;
/** Longest wait, after opening the install page, for the person to add the extension: it is then paired without a second call. */
export const EXTENSION_INSTALL_WAIT_MS = 60_000;
/** A profile whose folder could not be found is searched again no sooner than this (the scan reads the profiles' storage). */
const RESOLVE_RETRY_MS = 20_000;

/** Tools the extension executes. `list_profiles` and `switch_profile` are answered here, from the registry. */
export const EXTENSION_TOOLS = [
  'tabs_context', 'tabs_create', 'tabs_close', 'navigate', 'get_page_text', 'read_page', 'find', 'computer', 'form_input', 'upload_file', 'handle_dialog', 'wait_for', 'downloads_list', 'download_file', 'console_messages', 'network_requests', 'network_request', 'javascript_exec',
] as const;
export const LOCAL_TOOLS = ['list_profiles', 'switch_profile'] as const;
export const AUTONOMOUS_TOOLS = [...LOCAL_TOOLS, ...EXTENSION_TOOLS] as const;
export type ExtensionTool = (typeof EXTENSION_TOOLS)[number];
export function isExtensionTool(value: unknown): value is ExtensionTool {
  return typeof value === 'string' && (EXTENSION_TOOLS as readonly string[]).includes(value);
}

export type AutonomousAgent = { agent: string; windowId: number | null; site: string | null; tabs: number; since: number };
export type PresenceInput = {
  /** The random key the extension keeps in its own storage: how the daemon finds this profile's folder on disk. */
  profileKey?: string | null;
  label: string; account: string | null; enabled: boolean; paused: boolean; javascript: boolean; agents: AutonomousAgent[];
};
/** `panel_window_id`: set when the turn behind the command was typed in the side panel of that browser window. */
export type AutonomousCommand = { id: string; agent: string; tool: ExtensionTool; args: Record<string, unknown>; deadline: number; panel_window_id?: number };
export type AutonomousResult = { ok: boolean; error?: string; data?: unknown };

export type AutonomousErrorCode =
  | 'not_connected' | 'profile_not_connected' | 'profile_not_paired' | 'profile_open_failed' | 'profile_open_timeout' | 'autonomous_off' | 'paused' | 'javascript_off' | 'upload_remote' | 'timeout' | 'disconnected' | 'unknown_profile' | 'ambiguous_profile';

export class AutonomousError extends Error {
  constructor(readonly code: AutonomousErrorCode, message: string) {
    super(message);
  }
}

type Connection = PresenceInput & { tokenId: string; userId: string; connectedAt: number; seenAt: number; remoteOrigin: string | null };
type Pending = { tokenId: string; resolve: (r: AutonomousResult) => void; reject: (e: AutonomousError) => void; timer: ReturnType<typeof setTimeout> };
type Push = (command: AutonomousCommand) => void;

const connections = new Map<string, Connection>();
const pending = new Map<string, Pending>();
const listeners = new Map<string, Set<Push>>();

// ── Persistent facts ────────────────────────────────────────────────────────

let schemaReady = false;
function ensureSchema(): void {
  if (schemaReady) return;
  ensureExtensionSchema(); // the join below reads the tokens table
  db.exec(`
CREATE TABLE IF NOT EXISTS chrome_autonomous_profiles (
  token_id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  account TEXT,
  seen_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chrome_autonomous_choice (
  user_id TEXT NOT NULL,
  agent TEXT NOT NULL,
  token_id TEXT NOT NULL,
  PRIMARY KEY (user_id, agent)
);
`);
  // Added later: the key the extension reports and the folder it was found in (null until found).
  const columns = (db.prepare(`PRAGMA table_info(chrome_autonomous_profiles)`).all() as Array<{ name: string }>).map((c) => c.name);
  for (const [name, type] of [['profile_key', 'TEXT'], ['browser_key', 'TEXT'], ['profile_dir', 'TEXT']] as const) {
    if (!columns.includes(name)) db.exec(`ALTER TABLE chrome_autonomous_profiles ADD COLUMN ${name} ${type}`);
  }
  schemaReady = true;
}

type Known = {
  tokenId: string; label: string; account: string | null; seenAt: number; profileKey: string | null; browserKey: string | null; profileDir: string | null;
  /** The HTTPS origin of a Chrome on another computer; null for a Chrome on this machine. */
  remoteOrigin: string | null;
};

/** The profiles of one person that were ever paired and seen: live or not. Revoked tokens are gone. */
function knownProfiles(userId: string): Known[] {
  ensureSchema();
  const rows = db.prepare(`
    SELECT p.token_id AS tokenId, p.label AS label, p.account AS account, p.seen_at AS seenAt,
      p.profile_key AS profileKey, p.browser_key AS browserKey, p.profile_dir AS profileDir, t.remote_origin AS remoteOrigin
    FROM chrome_autonomous_profiles p JOIN chrome_extension_tokens t ON t.id = p.token_id
    WHERE t.user_id = ? AND t.revoked_at IS NULL ORDER BY p.seen_at DESC`).all(userId) as Known[];
  return rows;
}

export function chosenProfile(userId: string, agent: string): string | null {
  ensureSchema();
  const row = db.prepare(`SELECT token_id FROM chrome_autonomous_choice WHERE user_id = ? AND agent = ?`).get(userId, agent) as { token_id: string } | undefined;
  return row?.token_id ?? null;
}

function rememberChoice(userId: string, agent: string, tokenId: string): void {
  ensureSchema();
  db.prepare(`INSERT INTO chrome_autonomous_choice (user_id, agent, token_id) VALUES (?, ?, ?)
    ON CONFLICT(user_id, agent) DO UPDATE SET token_id = excluded.token_id`).run(userId, agent, tokenId);
}

// ── Presence ────────────────────────────────────────────────────────────────

/** The extension says who it is and how its settings stand. Repeated every 30 s; a connection is as fresh as its last one. */
export function announceConnection(tokenId: string, userId: string, reported: PresenceInput, now = Date.now()): void {
  ensureSchema();
  const before = connections.get(tokenId);
  const remoteOrigin = remoteOriginOfToken(tokenId);
  // A Chrome on another computer has no folder on this machine: whatever key it reports is never looked up on this disk.
  const input = remoteOrigin ? { ...reported, profileKey: null } : reported;
  connections.set(tokenId, { ...input, tokenId, userId, connectedAt: before?.connectedAt ?? now, seenAt: now, remoteOrigin });
  db.prepare(`INSERT INTO chrome_autonomous_profiles (token_id, label, account, seen_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(token_id) DO UPDATE SET label = excluded.label, account = excluded.account, seen_at = excluded.seen_at`)
    .run(tokenId, input.label, input.account, now);
  if (input.profileKey) locateProfile(tokenId, input.profileKey, now);
  // Switching the mode off, or pausing, is felt at once: what is waiting for an answer is not worth waiting for.
  if (!input.enabled || input.paused) failPending(tokenId, input.paused ? 'paused' : 'autonomous_off', input.paused ? 'Timon is paused in Chrome.' : 'Autonomous agents were switched off in Chrome.');
}

/** Where the token's Chrome pairs from when it is on another computer (set once, at pairing), else null. */
function remoteOriginOfToken(tokenId: string): string | null {
  const row = db.prepare(`SELECT remote_origin AS origin FROM chrome_extension_tokens WHERE id = ?`).get(tokenId) as { origin: string | null } | undefined;
  return row?.origin ?? null;
}

function liveOf(tokenId: string, now: number): Connection | null {
  const c = connections.get(tokenId);
  if (!c) return null;
  if (now - c.seenAt > AUTONOMOUS_TTL_MS) {
    connections.delete(tokenId);
    failPending(tokenId, 'disconnected', 'Chrome stopped answering.');
    return null;
  }
  // A presence without an open stream cannot receive a command: not connected.
  return (listeners.get(tokenId)?.size ?? 0) > 0 ? c : null;
}

/** The live connections of one person, most recently connected first. */
export function liveConnections(userId: string, now = Date.now()): Connection[] {
  return [...connections.values()].filter((c) => c.userId === userId && liveOf(c.tokenId, now)).sort((a, b) => b.connectedAt - a.connectedAt);
}

/** Whether any Chrome profile is paired for anyone: the daemon only offers the `chrome` tools where one is. */
export function anyProfilePaired(): boolean {
  ensureSchema();
  return db.prepare(`SELECT 1 FROM chrome_autonomous_profiles p JOIN chrome_extension_tokens t ON t.id = p.token_id WHERE t.revoked_at IS NULL LIMIT 1`).get() !== undefined;
}

/**
 * Whether an agent can use the person's Chrome now, for the hint the built-in browser's refusal carries:
 * `none` = no profile paired (the `chrome` server is not injected), `off` = a connected profile has autonomous
 * mode switched off or Timon paused, `ready` = a connected profile accepts commands, `closed` = paired but no
 * profile connected (`switch_profile` opens one).
 */
export function chromeAvailability(now = Date.now()): 'none' | 'off' | 'ready' | 'closed' {
  if (!anyProfilePaired()) return 'none';
  const live = [...connections.values()].filter((c) => liveOf(c.tokenId, now));
  if (live.length === 0) return 'closed';
  return live.some((c) => c.enabled && !c.paused) ? 'ready' : 'off';
}

/**
 * The refusal of `chrome_tabs` / `chrome_tab_act` outside a turn typed in the Chrome side panel. The agent that hits it
 * often wanted "Chrome" in general: it is pointed at the `chrome` server when usable, or told how to switch it on.
 * The `chrome` server is chosen when a conversation's process starts, so a conversation opened before the pairing or
 * the activation does not have it: the message says so, for the agent to relay.
 */
export function lentTabRefusal(state: ReturnType<typeof chromeAvailability> = chromeAvailability()): string {
  const base = 'No tab is lent for this turn (lent tabs exist only for turns typed in the Chrome side panel).';
  if (state === 'ready' || state === 'closed') {
    return `${base} Chrome is available: use mcp__chrome__navigate (the \`chrome\` MCP tools; switch_profile opens a closed Chrome profile) instead. If you have no such tool, this conversation started before Chrome was paired or autonomous agents were switched on: tell the person to open a new conversation to use Chrome.`;
  }
  if (state === 'off') {
    return `${base} Chrome is paired but autonomous agents are switched off in Timon → Settings → Chrome extension (one switch for all profiles), or Timon is paused in the extension: tell the person to switch them on there (or resume Timon), then to open a new conversation.`;
  }
  return `${base} To work in Chrome, the person lends a tab from the Timon side panel, or pairs the extension and switches on "Autonomous agents" in Timon → Settings → Chrome extension (one switch for all profiles).`;
}

/** The autonomous agents of one person's Chrome profiles that are working right now (for the control room). */
export function runningAgents(userId: string, now = Date.now()): Array<{ agent: string; profile: string; windowId: number | null; site: string | null; tabs: number; since: number }> {
  return liveConnections(userId, now).flatMap((c) => c.agents.map((a) => ({ ...a, profile: c.label })));
}

// ── The browser's own profiles (the OS layer) ──────────────────────────────

/** What the daemon needs from the machine's browsers; replaced in the tests, which never read a real profile or start a browser. */
export type ProfileHost = {
  list(): ChromeProfile[];
  find(key: string): ChromeProfile | null;
  /** `url`: the page the browser starts on (the pairing page). */
  open(profile: ChromeProfile, url?: string): Promise<void>;
  /** Whether the Timon extension is installed in that profile, read from its folder. Absent: unknown, treated as installed. */
  installed?(profile: ChromeProfile): boolean;
};
const realHost: ProfileHost = {
  list: () => listChromeProfiles(),
  find: (key) => findProfileOfKey(key),
  open: async (profile, url) => { await openChromeProfile(profile, {}, url); },
  installed: (profile) => profileHasExtension(profile, knownExtensionIds()),
};
let profileHost: ProfileHost = realHost;
/** Test seam. `null` restores the real one. */
export function setProfileHost(host: ProfileHost | null): void { profileHost = host ?? realHost; }

const lastLocateTry = new Map<string, number>();

/** The folder an extension key lives in, as the daemon finds it on disk: how the automatic pairing checks WHICH profile redeems a code. */
export function folderOfProfileKey(key: string): { browserKey: string; profileDir: string } | null {
  let found: ChromeProfile | null = null;
  try { found = profileHost.find(key); } catch { /* unreadable: not found */ }
  return found ? { browserKey: found.browser.key, profileDir: found.dir } : null;
}

/**
 * A token was just granted to the extension of a known profile folder (automatic pairing): remember the folder and the key
 * at once, so the daemon can open this profile again without waiting for the extension's first presence.
 */
export function rememberPairedProfile(tokenId: string, browserKey: string, profileDir: string, profileKey: string, label: string, now = Date.now()): void {
  ensureSchema();
  db.prepare(`INSERT INTO chrome_autonomous_profiles (token_id, label, account, seen_at, profile_key, browser_key, profile_dir) VALUES (?, ?, NULL, ?, ?, ?, ?)
    ON CONFLICT(token_id) DO UPDATE SET profile_key = excluded.profile_key, browser_key = excluded.browser_key, profile_dir = excluded.profile_dir`)
    .run(tokenId, label.trim().slice(0, 100) || 'Chrome', now, profileKey, browserKey, profileDir);
}

/**
 * Finds which folder of which browser a paired extension lives in, from the key it reports, and remembers it:
 * that is what lets the daemon open the profile later, when it is closed. Retried while unknown, not too often.
 */
function locateProfile(tokenId: string, key: string, now: number): void {
  const row = db.prepare(`SELECT profile_key AS key, profile_dir AS dir FROM chrome_autonomous_profiles WHERE token_id = ?`).get(tokenId) as { key: string | null; dir: string | null } | undefined;
  if (row?.key === key && row.dir) return;
  if (row?.key !== key) {
    db.prepare(`UPDATE chrome_autonomous_profiles SET profile_key = ?, browser_key = NULL, profile_dir = NULL WHERE token_id = ?`).run(key, tokenId);
  } else if (now - (lastLocateTry.get(tokenId) ?? 0) < RESOLVE_RETRY_MS) return;
  lastLocateTry.set(tokenId, now);
  let found: ChromeProfile | null = null;
  try { found = profileHost.find(key); } catch { /* an unreadable folder is "not found" */ }
  if (found) {
    db.prepare(`UPDATE chrome_autonomous_profiles SET browser_key = ?, profile_dir = ? WHERE token_id = ?`).run(found.browser.key, found.dir, tokenId);
  }
}

/** The browser's profile a paired connection stands for, read afresh (a profile the person deleted is gone). */
function diskProfileOf(k: Known): ChromeProfile | null {
  if (!k.browserKey || !k.profileDir) return null;
  return profileHost.list().find((p) => p.browser.key === k.browserKey && p.dir === k.profileDir) ?? null;
}

const opening = new Map<string, Promise<Connection>>();

/**
 * Opens a closed profile in the person's session and waits for its extension to connect. One opening per profile at a
 * time: two agents asking for the same closed profile start one browser, not two.
 */
async function openAndWait(userId: string, k: Known, waitMs: number): Promise<Connection> {
  const running = opening.get(k.tokenId);
  if (running) return running;
  const job = (async (): Promise<Connection> => {
    if (k.remoteOrigin) throw new AutonomousError('profile_not_connected', remoteClosedMessage(k));
    const disk = diskProfileOf(k);
    if (!disk) {
      throw new AutonomousError('profile_not_connected',
        `Your Chrome profile "${label(k)}" is not connected and Timon does not know where it lives on this computer (the extension has not reported it yet, or the profile was deleted). Use switch_profile for another profile, or ask the user to open Chrome in that profile. Timon does not fall back to another profile.`);
    }
    if (autonomyOff(userId)) throw new AutonomousError('autonomous_off', AUTONOMY_OFF_MESSAGE);
    if (extensionRemoved(disk)) {
      throw new AutonomousError('profile_not_paired', `The Timon extension was removed from the Chrome profile "${label(k)}", so it cannot connect. Use switch_profile for another profile, or ask the user to add the extension to that profile again (Timon → Settings → Chrome extension).`);
    }
    try { await profileHost.open(disk); } catch (err) {
      throw new AutonomousError('profile_open_failed', `Timon could not open the Chrome profile "${label(k)}" (${(err as Error).message.slice(0, 200)}). Ask the user to open Chrome in that profile.`);
    }
    const end = Date.now() + waitMs;
    for (;;) {
      const live = connections.get(k.tokenId);
      if (live && live.userId === userId && liveOf(k.tokenId, Date.now())) return live;
      if (Date.now() >= end) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new AutonomousError('profile_open_timeout',
      `Timon opened the Chrome profile "${label(k)}" but its Timon extension did not connect within ${Math.round(waitMs / 1000)} s: the extension may have been removed or disabled in it, or the profile may never have been paired. Ask the user to check the extension in that profile.`);
  })();
  opening.set(k.tokenId, job);
  try { return await job; } finally { opening.delete(k.tokenId); }
}

// ── Streams ─────────────────────────────────────────────────────────────────

/** The extension's stream registers here to receive its commands. Returns the unsubscribe. */
export function subscribeConnection(tokenId: string, push: Push): () => void {
  let set = listeners.get(tokenId);
  if (!set) { set = new Set(); listeners.set(tokenId, set); }
  set.add(push);
  return () => {
    set!.delete(push);
    if (set!.size === 0) {
      listeners.delete(tokenId);
      failPending(tokenId, 'disconnected', 'The Chrome profile disconnected.');
    }
  };
}

function failPending(tokenId: string, code: AutonomousErrorCode, message: string): void {
  for (const [id, p] of pending) {
    if (p.tokenId !== tokenId) continue;
    clearTimeout(p.timer);
    pending.delete(id);
    p.reject(new AutonomousError(code, message));
  }
}

/** A revoked extension token ends its connection. */
export function endTokenConnection(tokenId: string): void {
  connections.delete(tokenId);
  failPending(tokenId, 'disconnected', 'The Chrome profile was unpaired.');
}

/** The extension's answer. Only the token the command was sent to may answer it. */
export function completeCommand(tokenId: string, commandId: string, result: AutonomousResult): boolean {
  const p = pending.get(commandId);
  if (!p || p.tokenId !== tokenId) return false;
  clearTimeout(p.timer);
  pending.delete(commandId);
  p.resolve(result);
  return true;
}

// ── Routing ─────────────────────────────────────────────────────────────────

/**
 * Said when the person's shared settings show autonomous agents switched off: an extension then does not announce itself,
 * so a profile looks "closed" or "not connected" for a reason the agent would otherwise misreport.
 */
export const AUTONOMY_OFF_MESSAGE = 'Autonomous agents are switched off: the person turns them on in Timon → Settings → Chrome extension. Until then no Chrome profile accepts commands; do not try switch_profile or another route.';
function autonomyOff(userId: string): boolean {
  try { return getSharedSettings(userId)?.settings.enabled === false; } catch { return false; }
}

/** The extension was removed from the profile's folder after it was paired: the pairing is stale, nothing will connect. */
function extensionRemoved(disk: ChromeProfile | null): boolean {
  return disk !== null && profileHost.installed?.(disk) === false;
}

/** A Chrome on another computer cannot be opened from here: only the person at that computer can. */
const remoteClosedMessage = (k: Known): string =>
  `The Chrome profile "${label(k)}" is on another computer (${k.remoteOrigin ?? 'remote'}), not connected right now, and Timon cannot open a browser there. Ask the user to open this profile on that computer (Chrome running, Timon extension on); use another connected profile meanwhile, see list_profiles. Timon does not fall back to another profile.`;

const label = (k: { label: string; account: string | null }) => `${k.label}${k.account ? ` <${k.account}>` : ''}`;

/**
 * The connection an agent works through. A profile the agent chose is the only one it may use: when it is
 * not connected the answer is an error, never another profile (that would act with the wrong account).
 * Without a choice, the profile connected most recently.
 */
async function connectionFor(userId: string, agent: string, now: number, waitMs: number): Promise<Connection> {
  const choice = chosenProfile(userId, agent);
  if (choice) {
    const known = knownProfiles(userId).find((k) => k.tokenId === choice);
    const live = connections.get(choice);
    if (live && live.userId === userId && liveOf(choice, now)) return live;
    // The profile the agent chose is closed: the daemon opens it, in the person's session, and waits for its extension.
    if (known) return openAndWait(userId, known, waitMs);
    throw new AutonomousError('profile_not_connected',
      'Your Chrome profile is no longer paired. Use switch_profile for another profile. Timon does not fall back to another profile.');
  }
  const [first] = liveConnections(userId, now);
  if (!first) {
    if (autonomyOff(userId)) throw new AutonomousError('autonomous_off', AUTONOMY_OFF_MESSAGE);
    throw new AutonomousError('not_connected', 'No Chrome is connected to Timon. Use switch_profile to open a Chrome profile (list_profiles shows them), or ask the user to open Chrome with the Timon extension and to switch on "Autonomous agents" in Timon → Settings → Chrome extension (one switch for all profiles).');
  }
  return first;
}

/**
 * Sends one command to the Chrome profile of the agent and waits for its answer.
 * Refused, never queued, when autonomous mode is off, Timon is paused, or no stream is open.
 */
export async function dispatchAgentCommand(
  userId: string, agent: string, tool: ExtensionTool, args: Record<string, unknown>,
  opts: { now?: number; timeoutMs?: number; openWaitMs?: number; panelWindowId?: number | null } = {},
): Promise<AutonomousResult> {
  const conn = await connectionFor(userId, agent, opts.now ?? Date.now(), opts.openWaitMs ?? PROFILE_OPEN_WAIT_MS);
  const now = opts.now ?? Date.now();
  if (!conn.enabled) {
    throw new AutonomousError('autonomous_off', 'Autonomous agents are switched off in Chrome. Ask the user to switch them on in Timon → Settings → Chrome extension (one switch for all profiles); do not try another route.');
  }
  if (conn.paused) {
    throw new AutonomousError('paused', 'Timon is paused in Chrome. Ask the user to resume it from the extension.');
  }
  if (tool === 'javascript_exec' && !conn.javascript) {
    throw new AutonomousError('javascript_off', 'javascript_exec is switched off in the Timon extension settings. Use get_page_text, read_page or find instead.');
  }
  if (tool === 'upload_file' && conn.remoteOrigin) {
    throw new AutonomousError('upload_remote', `upload_file only works when Chrome runs on the same computer as Timon: this profile is on ${conn.remoteOrigin}, which cannot read the files of this one.`);
  }
  const targets = [...(listeners.get(conn.tokenId) ?? [])];
  const timeoutMs = opts.timeoutMs ?? AUTONOMOUS_TIMEOUT_MS;
  const id = randomUUID();
  const command: AutonomousCommand = { id, agent, tool, args, deadline: now + timeoutMs, ...(typeof opts.panelWindowId === 'number' ? { panel_window_id: opts.panelWindowId } : {}) };
  return new Promise<AutonomousResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new AutonomousError('timeout', 'Chrome did not answer in time.'));
    }, timeoutMs);
    timer.unref?.();
    pending.set(id, { tokenId: conn.tokenId, resolve, reject, timer });
    for (const push of targets) push(command);
  });
}

// ── The two tools answered here ─────────────────────────────────────────────

/** One profile as the agent sees it: what the browser says it is, joined with what Timon paired. */
type ProfileRow = { name: string; email: string; browserName: string; dir: string | null; paired: Known | null; disk: ChromeProfile | null; remote: string | null };

/** The browsers' profiles on disk, each joined with its pairing when there is one, then the pairings the daemon cannot place. */
function profileRows(userId: string): ProfileRow[] {
  const paired = knownProfiles(userId);
  const used = new Set<string>();
  let disk: ChromeProfile[] = [];
  try { disk = profileHost.list(); } catch { /* no readable browser: the pairings alone are listed */ }
  const rows: ProfileRow[] = disk.map((d) => {
    // A profile paired twice (the person paired again) keeps the connected pairing, else the most recent one.
    const same = paired.filter((p) => p.browserKey === d.browser.key && p.profileDir === d.dir);
    const k = same.find((p) => liveOf(p.tokenId, Date.now()) !== null) ?? same[0] ?? null;
    for (const p of same) used.add(p.tokenId);
    return { name: d.name, email: d.email, browserName: d.browser.name, dir: d.dir, paired: k, disk: d, remote: null };
  });
  for (const k of paired) if (!used.has(k.tokenId)) rows.push({ name: k.label, email: k.account ?? '', browserName: '', dir: null, paired: k, disk: null, remote: k.remoteOrigin });
  return rows;
}

const rowLabel = (r: ProfileRow) => `${r.name}${r.email ? ` <${r.email}>` : ''}${r.browserName ? ` (${r.browserName})` : ''}${r.remote ? ` [on another computer: ${r.remote}]` : ''}`;

/** The profiles of the person, with the one the agent uses marked. Closed ones are listed, and switch_profile opens them. */
export function listProfilesText(userId: string, agent: string, now = Date.now()): string {
  const rows = profileRows(userId);
  if (!rows.length) return 'No Chrome profile was found on this computer. Ask the user to install the Timon extension in Chrome and pair it.';
  const choice = chosenProfile(userId, agent);
  const current = choice ?? liveConnections(userId, now)[0]?.tokenId ?? null;
  const lines = rows.map((r) => {
    return `${r.paired && r.paired.tokenId === current ? '*' : ' '} ${rowLabel(r)} — ${profileStatus(r, now)}`;
  });
  const off = autonomyOff(userId) ? `${AUTONOMY_OFF_MESSAGE}\n\n` : '';
  const remote = rows.some((r) => r.remote) ? 'Profiles marked "on another computer" belong to a Chrome that is not on this machine: only the ones that are connected can be used, and a closed one cannot be opened from here. ' : '';
  return `${off}${lines.join('\n')}\n\n${remote}* = profile you use. Whatever the status, call switch_profile with the profile the person names: it opens a closed profile, pairs the extension by itself where it is installed, and opens the install page where it is not. Never tell the person a profile is "not paired" without having called switch_profile.`;
}

/** What the daemon knows of one profile, worded for the agent: the next step is always switch_profile. */
function profileStatus(r: ProfileRow, now: number): string {
  if (r.paired && liveOf(r.paired.tokenId, now) !== null) return 'connected';
  if (r.remote) return 'not connected: this Chrome is on another computer, so Timon cannot open it; the user has to open this profile there';
  if (r.paired && extensionRemoved(r.disk)) {
    return 'Timon extension not installed (it was removed from this profile; switch_profile opens the install page, the person adds the extension again)';
  }
  if (r.paired) return 'closed (switch_profile opens it)';
  if (r.disk && profileHost.installed?.(r.disk) === false) {
    return 'Timon extension not installed (switch_profile opens the install page in this profile; the person adds the extension once, then it pairs itself)';
  }
  return 'Timon extension installed, not paired yet (switch_profile pairs it automatically)';
}

/**
 * A profile where the extension is not paired: Timon opens it on its pairing page with a one-time code bound to that
 * profile's folder, and waits for the extension to redeem it and connect. When the page finds no extension it tells the
 * daemon, which stops waiting: the page itself shows the installation steps, and the error asks the agent to relay them.
 */
async function autopair(userId: string, disk: ChromeProfile, waitMs: number, installWaitMs: number): Promise<Known> {
  const name = `${disk.name}${disk.email ? ` <${disk.email}>` : ''} (${disk.browser.name})`;
  const openPage = async (): Promise<string> => {
    const { code } = issueAutopairCode(userId, disk.browser.key, disk.dir);
    try { await profileHost.open(disk, `${daemonReachableUrl()}/api/chrome-extension/pages/autopair#c=${code}`); } catch (err) {
      throw new AutonomousError('profile_open_failed', `Timon could not open the Chrome profile ${name} (${(err as Error).message.slice(0, 200)}). Ask the user to open Chrome in that profile.`);
    }
    return code;
  };
  const connected = () => knownProfiles(userId).find((p) => p.browserKey === disk.browser.key && p.profileDir === disk.dir && liveOf(p.tokenId, Date.now()) !== null);
  const sleep = () => new Promise((r) => setTimeout(r, 200));
  let code = await openPage();
  let end = Date.now() + waitMs;
  let installEnd: number | null = null;
  // One reopen after an install is detected, never more: an extension the folder shows but the browser does not load
  // (disabled, blocked) would otherwise reopen the page for ever.
  let reopened = false;
  for (;;) {
    const k = connected();
    if (k) return k;
    if (installEnd === null && autopairIsAbsent(code)) {
      if (reopened || profileHost.installed?.(disk)) throw notLoading(name);
      // The page showed the installation steps. Where the daemon can read the profile's folder it waits for the person to
      // add the extension, then pairs it without a second call; elsewhere it stops and the agent relays the steps.
      if (!profileHost.installed) throw notInstalled(name);
      installEnd = Date.now() + installWaitMs;
    }
    if (installEnd !== null) {
      if (profileHost.installed?.(disk)) {
        installEnd = null;
        reopened = true;
        code = await openPage();
        end = Date.now() + waitMs;
        continue;
      }
      if (Date.now() >= installEnd) throw notInstalled(name);
    } else if (Date.now() >= end) break;
    await sleep();
  }
  throw new AutonomousError('profile_not_paired', `Timon opened ${name} to pair the Timon extension there, but it did not connect within ${Math.round(waitMs / 1000)} s. In one sentence, tell the user to check that the Timon extension is installed and enabled in that profile, or to pair it from its panel.`);
}

function notLoading(name: string): AutonomousError {
  return new AutonomousError('profile_not_paired', `The Timon extension seems installed in ${name} but is not loading there. In one sentence, ask the user to enable it at chrome://extensions in that profile, then ask you again.`);
}

function notInstalled(name: string): AutonomousError {
  return new AutonomousError('profile_not_paired', `The Timon extension is not installed in ${name}. Timon opened that profile on a page that shows how to install it: in one sentence, tell the user to install the extension in that window (Timon › Settings › Chrome extension has the steps), then ask you again.`);
}

export type ProfileSummary = { browser: string; name: string; email: string; connected: boolean; paired: boolean; remote: string | null };

/** The browsers' profiles with whether Timon is paired in each: what the "install everywhere" settings show. */
export function profileSummaries(userId: string, now = Date.now()): ProfileSummary[] {
  return profileRows(userId).map((r) => ({
    browser: r.browserName, name: r.name, email: r.email, remote: r.remote, paired: r.paired !== null, connected: r.paired !== null && liveOf(r.paired.tokenId, now) !== null,
  }));
}

/** Most profiles opened by one "connect my profiles": each is a window on the person's screen. */
export const CONNECT_PROFILES_MAX = 10;

/**
 * Opens each profile where Timon is not paired on the pairing page (it pairs the extension where it is installed, and shows how
 * to install it where it is not). The person asked for this; nothing waits here: the pairing happens as each browser starts.
 */
export async function openPairingPages(userId: string): Promise<{ opened: string[]; failed: string[]; skipped: number }> {
  const todo = profileRows(userId).filter((r) => r.paired === null && r.disk !== null);
  const opened: string[] = [];
  const failed: string[] = [];
  for (const row of todo.slice(0, CONNECT_PROFILES_MAX)) {
    const { code } = issueAutopairCode(userId, row.disk!.browser.key, row.disk!.dir);
    try {
      await profileHost.open(row.disk!, `${daemonReachableUrl()}/api/chrome-extension/pages/autopair#c=${code}`);
      opened.push(rowLabel(row));
    } catch { failed.push(rowLabel(row)); }
  }
  return { opened, failed, skipped: Math.max(0, todo.length - CONNECT_PROFILES_MAX) };
}

/** Chooses the profile an agent works in from now on, remembered across its conversations. Opens it when it is closed. */
export async function switchProfile(userId: string, agent: string, query: string, opts: { browser?: string; now?: number; openWaitMs?: number; installWaitMs?: number } = {}): Promise<string> {
  const q = query.trim().toLowerCase();
  const b = opts.browser?.trim().toLowerCase();
  const matches = profileRows(userId).filter((r) => (!b || r.browserName.toLowerCase() === b)
    && [r.name, r.email, r.dir].some((v) => v && v.toLowerCase() === q));
  if (matches.length === 0) throw new AutonomousError('unknown_profile', `No profile named "${query}". See list_profiles.`);
  if (matches.length > 1) throw new AutonomousError('ambiguous_profile', `Several profiles match: ${matches.map(rowLabel).join('; ')}. Use the account email, the profile folder, or pass browser.`);
  const [row] = matches;
  if (row!.remote && !(row!.paired && liveOf(row!.paired.tokenId, opts.now ?? Date.now()) !== null)) throw new AutonomousError('profile_not_connected', remoteClosedMessage(row!.paired!));
  let k = row!.paired;
  const live = k !== null && liveOf(k.tokenId, opts.now ?? Date.now()) !== null;
  if (!live && autonomyOff(userId)) throw new AutonomousError('autonomous_off', AUTONOMY_OFF_MESSAGE);
  // A pairing whose extension was removed from the folder is stale: treat the profile as not paired (install page, then pairing).
  if (k && !live && extensionRemoved(row!.disk)) k = null;
  if (!k) {
    if (!row!.disk) throw new AutonomousError('profile_not_paired', `The Timon extension is not paired in ${rowLabel(row!)} and Timon cannot find that profile on this computer.`);
    k = await autopair(userId, row!.disk, opts.openWaitMs ?? PROFILE_OPEN_WAIT_MS, opts.installWaitMs ?? EXTENSION_INSTALL_WAIT_MS);
  }
  if (liveOf(k.tokenId, opts.now ?? Date.now()) === null) await openAndWait(userId, k, opts.openWaitMs ?? PROFILE_OPEN_WAIT_MS);
  rememberChoice(userId, agent, k.tokenId);
  return `Now using ${rowLabel(row!)}. Tabs from your previous profile stay there.`;
}

/** Test seam: forget everything in memory. */
export function resetAutonomous(): void {
  for (const p of pending.values()) clearTimeout(p.timer);
  pending.clear();
  connections.clear();
  listeners.clear();
  opening.clear();
  lastLocateTry.clear();
  adding.clear();
}

// ── One screen for every profile: state, and one action each ────────────────

/**
 * `connected`: the extension is paired and answering. `paired`: paired, but its browser window is closed (an agent opens
 * it when needed). `installed`: the extension is in the profile and not paired yet (it pairs by itself once the profile is
 * opened on the pairing page). `not_installed`: the extension is not in the profile.
 */
export type SetupState = 'connected' | 'paired' | 'installed' | 'not_installed';
export type SetupProfile = {
  /** `<browser key>|<profile folder>`: what the app sends back to say which profile. */
  id: string;
  browser: string;
  name: string;
  email: string;
  state: SetupState;
  /** Paired once, but the extension is no longer in this profile (the state is `not_installed`). */
  removed: boolean;
  /** Timon is waiting for the extension of this profile (the person is adding it) or pairing it. */
  adding: boolean;
  /** The last attempt ended without the extension connecting. */
  failed: 'open' | 'timeout' | null;
  /** Whether autonomous agents are on in this profile, as the connected extension reports it; null when not connected. */
  autonomy: boolean | null;
  /** The HTTPS address a Chrome on ANOTHER computer pairs through; null for a profile of this machine. It cannot be opened or added from here. */
  remote: string | null;
};

/** How long Timon waits for the person to add the extension in a profile it opened on the install page. */
export const SETUP_INSTALL_WAIT_MS = 10 * 60 * 1000;
const SETUP_POLL_MS = 2_000;

type Adding = { failed: 'open' | 'timeout' | null; running: boolean };
const adding = new Map<string, Adding>();

const setupId = (p: ChromeProfile): string => `${p.browser.key}|${p.dir}`;

/** Every browser profile on the machine, with where its Timon extension stands. */
export function profileSetupList(userId: string, now = Date.now()): SetupProfile[] {
  return profileRows(userId).filter((r) => r.disk !== null || r.remote !== null).map((r) => {
    const live = r.paired ? liveOf(r.paired.tokenId, now) : null;
    const autonomy = live ? live.enabled === true && !live.paused : null;
    // A Chrome on another computer: no folder here, so only "connected" or "paired" (closed over there), never an install or an add.
    if (!r.disk) {
      return { id: `remote|${r.paired!.tokenId}`, browser: '', name: r.name, email: r.email, state: live ? 'connected' : 'paired', removed: false, adding: false, failed: null, autonomy, remote: r.remote } satisfies SetupProfile;
    }
    const disk = r.disk;
    const removed = !live && r.paired !== null && extensionRemoved(disk);
    const state: SetupState = live ? 'connected' : removed ? 'not_installed' : r.paired ? 'paired' : profileHost.installed?.(disk) === false ? 'not_installed' : 'installed';
    const job = adding.get(setupId(disk));
    return {
      id: setupId(disk), browser: r.browserName, name: r.name, email: r.email, state, removed,
      adding: job?.running === true && state !== 'connected', failed: state === 'connected' ? null : job?.failed ?? null,
      autonomy, remote: null,
    };
  });
}

/** Where "Add to this profile" sends the person: the Chrome Web Store once the extension is listed, else the developer-mode help. */
export function installPageUrl(): { url: string; store: boolean } {
  const store = webStoreUrl();
  return store ? { url: store, store: true } : { url: `${daemonReachableUrl()}/api/chrome-extension/pages/install`, store: false };
}

export type AddOptions = {
  installWaitMs?: number; pollMs?: number; openWaitMs?: number;
  /** `false`: the browser was already offered the extension (external extension entry), so no install page is opened; the profile is only watched. */
  openInstallPage?: boolean;
};

/**
 * "Add to this profile". Opens the profile on the install page where the extension is missing, then waits (in the
 * background: the app polls the list) until the profile's folder shows the extension, and pairs it with no click through
 * the same one-time code as an agent's switch. Where the extension is already there, it only pairs. Returns at once; `done`
 * settles when the attempt ends, for the tests. Unknown profile: `null`.
 */
export function addExtensionToProfile(userId: string, id: string, opts: AddOptions = {}): { started: boolean; done: Promise<void> } | null {
  const row = profileRows(userId).find((r) => r.disk && setupId(r.disk) === id);
  if (!row?.disk) return null;
  const disk = row.disk;
  if (row.paired && liveOf(row.paired.tokenId, Date.now())) return { started: false, done: Promise.resolve() };
  if (adding.get(id)?.running) return { started: false, done: Promise.resolve() };
  const job: Adding = { failed: null, running: true };
  adding.set(id, job);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const connected = () => knownProfiles(userId).some((p) => p.browserKey === disk.browser.key && p.profileDir === disk.dir && liveOf(p.tokenId, Date.now()) !== null);
  const openPairing = async (): Promise<string> => {
    const { code } = issueAutopairCode(userId, disk.browser.key, disk.dir);
    await profileHost.open(disk, `${daemonReachableUrl()}/api/chrome-extension/pages/autopair#c=${code}`);
    return code;
  };
  const done = (async () => {
    try {
      if (profileHost.installed?.(disk) === false) {
        if (opts.openInstallPage !== false) await profileHost.open(disk, installPageUrl().url);
        const end = Date.now() + (opts.installWaitMs ?? SETUP_INSTALL_WAIT_MS);
        while (profileHost.installed?.(disk) === false) {
          if (Date.now() >= end) { job.failed = 'timeout'; return; }
          await sleep(opts.pollMs ?? SETUP_POLL_MS);
        }
        // Chrome loads a freshly added extension a moment after writing it: give it a little time before the pairing page.
        await sleep(Math.min(opts.pollMs ?? SETUP_POLL_MS, 1_000));
      }
      let code = await openPairing();
      const end = Date.now() + (opts.openWaitMs ?? PROFILE_OPEN_WAIT_MS);
      // The page found no extension yet (Chrome had not loaded it): it asks again, a few times, never for ever.
      let reopened = 0;
      while (!connected()) {
        if (Date.now() >= end) { job.failed = 'timeout'; return; }
        if (autopairIsAbsent(code) && reopened < 3) {
          reopened += 1;
          await sleep(opts.pollMs ?? SETUP_POLL_MS);
          code = await openPairing();
        }
        await sleep(200);
      }
    } catch { job.failed = 'open'; } finally { job.running = false; }
  })();
  return { started: true, done };
}
