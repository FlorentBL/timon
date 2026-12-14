// The only module that talks to the daemon. The contract is extensions/chrome/API.md:
//   POST /api/chrome-extension/pair           { code, name? }              -> { token, … }
//   POST /api/chrome-extension/autopair  { code, profile_key, name? }       -> { token, … }  (automatic pairing, API.md)
//   POST /api/chrome-extension/autopair/requests { profile_key, label? }    -> { id, secret }; POST …/requests/<id>/claim { secret } -> { status, token? }
//   GET/PUT /api/chrome-extension/agents-settings { settings }              -> { rev, settings }  (shared between profiles)
//   GET  /api/chrome-extension/projects                                    -> { projects: [{ slug, name, color, workspace }] }
//   POST /api/chrome-extension/tasks          { project, title, note?, type?, idea_only?, page?, screenshot?, annotations? } -> { kind, id, status, … }
//   GET  /api/chrome-extension/tasks?id=<id>                                -> { id, title, status, project, agent }
//   GET  /api/chrome-extension/agents                                      -> { agents: [{ name, project, role, emoji, color, icon_url }] }
//   GET  /api/chrome-extension/conversations?agent=<name>&limit=  (agent optional)               -> { conversations: [{ id, agent, title, preview, … }] }
//   GET  /api/chrome-extension/history?mission=<id>                        -> { messages: [{ role, text, page_attached? }] }
//   POST /api/chrome-extension/messages       { agent, message, mission_id?, page_context?, image?, annotations?, window_id? } -> { mission_id, spawned, page_attached, page_truncated }
//   POST /api/chrome-extension/messages/group { agents?, projects?, message, page_context?, image?, group_id?, missions? } -> { group_id, members: [{ agent, mission_id, spawned, lead, project?, error? }], … }
//   GET  /api/chrome-extension/stream?mission=<id>   (the app's SSE, narrowed to one conversation)
//   POST /api/chrome-extension/tabs/presence { mission_id, tabs: [{ tab_id, url, title }] }  (the tabs lent to a conversation)
//   POST /api/chrome-extension/tabs/result   { command_id, ok, error?, data? }               (answer to a `client-browser-command` frame)
//   GET  /api/chrome-extension/autonomous/stream                          (SSE: `autonomous-command` frames for the agents working in this Chrome)
//   POST /api/chrome-extension/autonomous/presence { label, account, enabled, paused, javascript, agents: [{ agent, window_id, site, tabs, since }] }
//   POST /api/chrome-extension/autonomous/result   { command_id, ok, error?, data? }               (answer to an `autonomous-command` frame)
//   GET  /api/chrome-extension/voice                                       -> { tts: boolean }   (can this install read aloud?)
//   POST /api/chrome-extension/tts            { text }                     -> audio/wav          (text <= 1000 characters)
//   GET/POST /api/chrome-extension/watches, PATCH/DELETE …/watches/:id, POST …/watches/:id/{check,reading,ack}, GET …/watches/:id/history  (page watches)
//   GET  /api/chrome-extension/control                                     -> { missions, tasks, notifications }  (the person's own)
//   GET  /api/chrome-extension/pending                                     -> { cards: [{ id, kind, agent, mission_id, … }] }  (questions, permissions, commands waiting for the person)
//   POST /api/chrome-extension/pending/<id>/answer { decision: 'allow'|'deny', answers? }  (answers: only the person's own cards)
//   GET  /api/chrome-extension/control/stream                              (SSE: `changed` = read again, no content)
//   POST /api/chrome-extension/clips         { title, url, excerpt?, note?, project? }       -> { clip }   (keep a page)
//   GET  /api/chrome-extension/clips?q=&project=&limit=                                       -> { clips: [{ id, title, url, excerpt, note, project, created_at }] }
//   DELETE /api/chrome-extension/clips/<id>                                                   -> { ok }
//   GET/POST /api/chrome-extension/skills   { name, start_url, agent, steps, variables?, routine? } -> { skill: { id, … } }  (journeys the person showed once)
// Authenticated calls send "Authorization: Bearer <token>".

import { createSseParser, interpretStreamEvent, phaseOfFrame } from './sse.js';
import { isRemoteBase } from './pairing.js';

const BASE = '/api/chrome-extension';

export class ApiError extends Error {
  constructor(kind, status, code, detail) {
    super(kind);
    // The daemon's own readable reason (params.detail or message), when the body carried one.
    this.detail = detail;
    // 'unreachable' | 'unauthorized' (token refused: re-pair) | 'gone' (conversation deleted) | 'http'
    this.kind = kind;
    this.status = status;
    this.code = code;
  }
}

const ERROR_LABELS = {
  spawn_not_allowed: 'errSpawnNotAllowed',
  mission_not_found: 'errMissionNotFound',
  conversation_start_failed: 'errConversationStartFailed',
  unauthorized: 'errUnauthorized',
  agent_not_found: 'errAgentNotFound',
  project_not_found: 'errProjectNotFound',
  project_without_orchestrator: 'errProjectNoOrchestrator',
  group_too_large: 'errGroupTooLarge',
  group_send_failed: 'errGroupSendFailed',
  tab_locked: 'errTabLocked',
};

/** The locale key of a known daemon error code, or undefined (the daemon's own text is shown then). */
export const errorLabel = (code) => (typeof code === 'string' && Object.hasOwn(ERROR_LABELS, code) ? ERROR_LABELS[code] : undefined);

/** The reason lines to show under the generic error: the translated label of a known code, then the daemon's detail when it adds something. */
export function failureReasons(err, translate) {
  const known = errorLabel(err?.code);
  const label = known ? translate(known) : undefined;
  const lines = [];
  if (label) lines.push(label);
  if (err?.detail && err.detail !== label) lines.push(err.detail);
  return lines;
}

const MAX_DETAIL = 300;

/** The daemon's human-readable reason from an error body: params.detail first, then message. Plain text, truncated. */
export function readableDetail(body) {
  const raw = [body?.params?.detail, body?.message].find((v) => typeof v === 'string' && v.trim());
  if (!raw) return undefined;
  const text = raw.replace(/\s+/g, ' ').trim();
  return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL - 1)}…` : text;
}

async function call(conn, path, { method = 'GET', body, signal } = {}) {
  let res;
  try {
    res = await fetch(conn.baseUrl + BASE + path, {
      method,
      signal,
      headers: {
        ...(conn.token ? { authorization: `Bearer ${conn.token}` } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError('unreachable');
  }
  if (res.ok) return res;
  const parsed = await res.json().catch(() => null);
  // `code` is the stable name; `error` is the English sentence on the routes that answer with apiError, and the name itself on older ones.
  const code = typeof parsed?.code === 'string' ? parsed.code : typeof parsed?.error === 'string' ? parsed.error : undefined;
  const detail = readableDetail(parsed);
  // A 403 with a code is a refusal of the action (spawn_not_allowed…), not of the token.
  if (res.status === 401 || (res.status === 403 && !code)) throw new ApiError('unauthorized', res.status, code, detail);
  if (res.status === 404 && code === 'mission_not_found') throw new ApiError('gone', 404, code, detail);
  const failure = new ApiError('http', res.status, code, detail);
  if (typeof parsed?.reason === 'string') failure.reason = parsed.reason;
  throw failure;
}

/** The daemon's answer to "is this token yours, for this extension?": resolves on 200, throws ApiError otherwise. */
export async function verifyToken(baseUrl, token) {
  return (await call({ baseUrl, token }, '/me')).json();
}

export async function pair(baseUrl, code, name = 'Chrome') {
  // A Timon on another computer is told so: it then keeps this Chrome apart from the profiles on its own disk, and lists the address.
  const res = await call({ baseUrl }, '/pair', { method: 'POST', body: { code, name, ...(isRemoteBase(baseUrl) ? { remote_origin: baseUrl } : {}) } });
  const { token } = await res.json();
  if (typeof token !== 'string' || !token) throw new ApiError('http', 200);
  return token;
}

/**
 * Automatic pairing (API.md). `redeemAutopair`: the one-time code the daemon put on its pairing page, with this profile's key;
 * the daemon answers 409 `profile_unverified` while it cannot yet read that key from the profile's folder: ask again.
 */
export async function redeemAutopair(baseUrl, code, profileKey, name = 'Chrome') {
  const res = await call({ baseUrl }, '/autopair', { method: 'POST', body: { code, profile_key: profileKey, name } });
  const { token } = await res.json();
  if (typeof token !== 'string' || !token) throw new ApiError('http', 200);
  return token;
}

/** Asks to be paired; a person approves in Timon. -> { id, secret, expires_at } */
export async function requestPairing(baseUrl, profileKey, label) {
  const res = await call({ baseUrl }, '/autopair/requests', { method: 'POST', body: { profile_key: profileKey, label } });
  return res.json();
}

/** Collects the answer: { status: 'pending' | 'denied' } or { status: 'approved', token }. The token comes once. */
export async function claimPairing(baseUrl, id, secret) {
  const res = await call({ baseUrl }, `/autopair/requests/${encodeURIComponent(id)}/claim`, { method: 'POST', body: { secret } });
  return res.json();
}

/** The agent settings the person shares across their profiles: { rev, settings | null }. */
export const getSharedAgentSettings = async (conn) => (await call(conn, '/agents-settings')).json();
export const putSharedAgentSettings = async (conn, settings) => (await call(conn, '/agents-settings', { method: 'PUT', body: { settings } })).json();

/** Projects with their agents: [{ id, name, agents: [{ name, emoji, color, iconUrl }] }]. */
export async function listAgents(conn) {
  const [projectsRes, agentsRes] = await Promise.all([call(conn, '/projects'), call(conn, '/agents')]);
  const projects = (await projectsRes.json())?.projects;
  const agents = (await agentsRes.json())?.agents;
  return groupAgents(Array.isArray(projects) ? projects : [], Array.isArray(agents) ? agents : []);
}

const validWorkspace = (w) => (w && typeof w.slug === 'string' && w.slug ? { slug: w.slug, name: String(w.name || w.slug), color: w.color ?? null } : null);

export function groupAgents(projects, agents) {
  const shape = (a) => ({ name: a.name, emoji: a.emoji ?? null, color: a.color ?? null, iconUrl: a.icon_url ?? null, role: a.role ?? null, look: a.look ?? null, avatar: a.avatar ?? null });
  const known = new Set(projects.map((p) => p.slug));
  const groups = projects.map((p) => ({ id: p.slug, name: p.name, workspace: validWorkspace(p.workspace), agents: agents.filter((a) => a.project === p.slug).map(shape) }));
  // An agent of no project (or of one this token cannot list) still has to be reachable.
  const loose = agents.filter((a) => !a.project || !known.has(a.project)).map(shape);
  if (loose.length) groups.push({ id: '', name: '', workspace: null, agents: loose });
  return groups.filter((g) => g.agents.length);
}

/** The projects a task can be made in: [{ slug, name, color }]. */
export async function listProjects(conn) {
  const projects = (await (await call(conn, '/projects')).json())?.projects;
  return Array.isArray(projects) ? projects.filter((p) => p && typeof p.slug === 'string') : [];
}

/** Creates a task (or an idea of the project's notebook with `ideaOnly`) from the page. */
export async function createTask(conn, { project, title, note, type, ideaOnly, page, screenshot, annotations }) {
  const body = { project, title, type, idea_only: ideaOnly === true };
  if (note) body.note = note;
  if (page) body.page = page;
  if (screenshot) body.screenshot = screenshot;
  // The points marked on the page (annotate.js): comments and elements, fenced by the daemon.
  if (annotations) body.annotations = annotations;
  const made = await (await call(conn, '/tasks', { method: 'POST', body })).json();
  if (typeof made?.id !== 'string') throw new ApiError('http', 200);
  return { kind: made.kind === 'idea' ? 'idea' : 'task', id: made.id, status: String(made.status ?? ''), screenshot: made.screenshot === true, appPath: typeof made.app_path === 'string' ? made.app_path : '/kanban' };
}

/** The status of a task made from the panel: { id, title, status, project, agent }, or null when it is gone. */
export async function getTask(conn, id) {
  try {
    return await (await call(conn, `/tasks?id=${encodeURIComponent(id)}`)).json();
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** An uploaded icon needs the token: fetched here, shown from a blob URL. */
export async function fetchIcon(conn, path) {
  if (typeof path !== 'string' || !path.startsWith('/')) return null;
  try {
    const res = await fetch(conn.baseUrl + path, { headers: { authorization: `Bearer ${conn.token}` } });
    return res.ok ? URL.createObjectURL(await res.blob()) : null;
  } catch {
    return null;
  }
}

export async function listConversations(conn, agent, limit) {
  const params = [];
  if (agent) params.push(`agent=${encodeURIComponent(agent)}`);
  if (limit) params.push(`limit=${limit}`);
  const query = params.length ? `?${params.join('&')}` : '';
  const data = await (await call(conn, `/conversations${query}`)).json();
  return Array.isArray(data?.conversations) ? data.conversations : [];
}

/** What a conversation already says: [{ role: 'user'|'assistant', text, page_attached? }]. */
export async function getHistory(conn, mission) {
  const data = await (await call(conn, `/history?mission=${encodeURIComponent(mission)}`)).json();
  return Array.isArray(data?.messages) ? data.messages : [];
}

// The window this panel sits in, set by the side panel at start: the daemon tells the agent, which opens its tabs there.
let panelWindowId = null;
export const setPanelWindow = (id) => { panelWindowId = Number.isInteger(id) ? id : null; };

/** Resolves to { mission, pageTruncated }. `conversation` absent starts a new one. */
export async function sendMessage(conn, { agent, text, conversation, pageContext, image, annotations }) {
  const body = { agent, message: text };
  if (conversation) body.mission_id = conversation;
  if (pageContext) body.page_context = pageContext;
  // The zone the person drew: { media_type: 'image/png' | 'image/jpeg', data: base64 }.
  if (image) body.image = image;
  if (annotations) body.annotations = annotations;
  if (panelWindowId !== null) body.window_id = panelWindowId;
  const sent = await (await call(conn, '/messages', { method: 'POST', body })).json();
  if (typeof sent?.mission_id !== 'string') throw new ApiError('http', 200);
  return { mission: sent.mission_id, pageTruncated: sent.page_truncated === true };
}

/**
 * One text to several agents and/or projects (a project is reached through its orchestrator). `missions` ({ agent: id })
 * continues the conversations of an earlier group message; `groupId` keeps the group. Resolves to
 * { groupId, members: [{ agent, mission, spawned, lead, project?, error? }], pageTruncated }. An agent that failed carries `error`
 * ({ code, message }) and no mission; the others are delivered anyway. Rejects when nobody was reached.
 */
export async function sendGroup(conn, { agents = [], projects = [], text, groupId, missions, pageContext, image }) {
  const body = { agents, projects, message: text };
  if (groupId) body.group_id = groupId;
  if (missions && Object.keys(missions).length) body.missions = missions;
  if (pageContext) body.page_context = pageContext;
  if (image) body.image = image;
  if (panelWindowId !== null) body.window_id = panelWindowId;
  const sent = await (await call(conn, '/messages/group', { method: 'POST', body })).json();
  if (typeof sent?.group_id !== 'string' || !Array.isArray(sent.members)) throw new ApiError('http', 200);
  const members = sent.members.filter((m) => typeof m?.agent === 'string').map((m) => ({
    agent: m.agent, mission: typeof m.mission_id === 'string' ? m.mission_id : null, spawned: m.spawned === true, lead: m.lead === true,
    project: typeof m.project === 'string' ? m.project : null,
    error: m.error && typeof m.error === 'object' ? { code: String(m.error.code ?? ''), message: String(m.error.message ?? '') } : null,
  }));
  return { groupId: sent.group_id, members, pageTruncated: sent.page_truncated === true };
}

/**
 * Streams a conversation's reply; resolves when the turn ends, rejects on error.
 * Callbacks: onDelta(text, mode) for live fragments, onText(text) for a complete block,
 * onPhase(phase) for what the agent is doing (see sse.js phaseOfFrame; 'acting' when it drives the lent tab).
 */
export async function streamMission(conn, mission, { onDelta, onText, onCommand, onPhase, signal, since = Date.now() }) {
  const res = await call(conn, `/stream?mission=${encodeURIComponent(mission)}`, { signal });
  const decoder = new TextDecoder();
  let finished = false;
  let failure = null;
  const parser = createSseParser((evt) => {
    if (evt.event === 'client-browser-command') {
      // A command for a tab the person lent: handled apart from the answer, never touching the thread.
      try { onCommand?.(JSON.parse(evt.data)); onPhase?.('acting'); } catch { /* a malformed frame is dropped */ }
      return;
    }
    if (finished || failure) return; // the rest of the chunk belongs to what comes after the turn
    const phase = phaseOfFrame(evt, since);
    if (phase) onPhase?.(phase);
    const action = interpretStreamEvent(evt, since);
    if (action.kind === 'delta') onDelta?.(action.text, action.mode);
    else if (action.kind === 'assistant') onText?.(action.text);
    else if (action.kind === 'done') finished = true;
    else if (action.kind === 'error') failure = new ApiError('http', 500);
  });
  for await (const chunk of res.body) {
    parser.push(decoder.decode(chunk, { stream: true }));
    if (finished || failure) break;
  }
  if (failure) throw failure;
}

/** The person's control room: { missions, tasks, notifications }. */
export async function getControl(conn) {
  const data = await (await call(conn, '/control')).json();
  const list = (v) => (Array.isArray(v) ? v : []);
  return { missions: list(data?.missions), tasks: list(data?.tasks), notifications: list(data?.notifications) };
}

/** The cards waiting for the person: questions, tool permissions, commands. */
export async function getPending(conn) {
  const data = await (await call(conn, '/pending')).json();
  return Array.isArray(data?.cards) ? data.cards : [];
}

/** Answers one card: `decision` 'allow' or 'deny', and `answers` (keyed by question text) for a question. */
export const answerCard = (conn, id, body) => call(conn, `/pending/${encodeURIComponent(id)}/answer`, { method: 'POST', body });

/** Keeps the hint stream open and calls `onChanged` each time something concerning the person changed; resolves when the stream ends. */
export async function streamControl(conn, { onChanged, signal }) {
  const res = await call(conn, '/control/stream', { signal });
  const decoder = new TextDecoder();
  const parser = createSseParser((evt) => { if (evt.event === 'changed') onChanged(); });
  for await (const chunk of res.body) parser.push(decoder.decode(chunk, { stream: true }));
}
/** Keeps a page (see clips.js buildClip for the body); resolves to the stored clip. */
export async function addClip(conn, body) {
  const data = await (await call(conn, '/clips', { method: 'POST', body })).json();
  if (typeof data?.clip?.id !== 'string') throw new ApiError('http', 200);
  return data.clip;
}

/** What was kept, newest first; `query` keeps the clips where every word appears (best matches first). */
export async function listClips(conn, { query, project, limit } = {}) {
  const params = new URLSearchParams();
  if (query?.trim()) params.set('q', query.trim());
  if (project) params.set('project', project);
  if (limit) params.set('limit', String(limit));
  const suffix = params.size ? `?${params}` : '';
  const data = await (await call(conn, `/clips${suffix}`)).json();
  return Array.isArray(data?.clips) ? data.clips : [];
}

export const deleteClip = (conn, id) => call(conn, `/clips/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const postPresence = (conn, body) => call(conn, '/tabs/presence', { method: 'POST', body });
export const postResult = (conn, body) => call(conn, '/tabs/result', { method: 'POST', body });

// Autonomous agents: how this Chrome stands, the commands for the agents working in it, and the answers.
export const postAutonomousPresence = (conn, body) => call(conn, '/autonomous/presence', { method: 'POST', body });
export const postAutonomousResult = (conn, body) => call(conn, '/autonomous/result', { method: 'POST', body });

/** Follows the stream of commands until it ends. `onCommand` gets each `autonomous-command` frame, already parsed. */
export async function streamAutonomous(conn, { onCommand, signal }) {
  const res = await call(conn, '/autonomous/stream', { signal });
  const decoder = new TextDecoder();
  const parser = createSseParser((evt) => {
    if (evt.event !== 'autonomous-command') return;
    try { onCommand(JSON.parse(evt.data)); } catch { /* a malformed frame is dropped */ }
  });
  for await (const chunk of res.body) parser.push(decoder.decode(chunk, { stream: true }));
}

/** Whether the daemon can read aloud (it has a local speech service). A failure counts as no. */
export async function voiceAvailable(conn) {
  try {
    return (await (await call(conn, '/voice')).json())?.tts === true;
  } catch (err) {
    if (err?.kind === 'unauthorized') throw err;
    return false;
  }
}

/** The text spoken by the daemon's local voice, as an audio blob. */
export async function speak(conn, text, signal) {
  return (await call(conn, '/tts', { method: 'POST', body: { text }, signal })).blob();
}
// Page watches. A refusal to create one carries the reason the daemon could not read the page (`err.reason`).
export async function listWatches(conn) {
  const data = await (await call(conn, '/watches')).json();
  return Array.isArray(data?.watches) ? data.watches : [];
}
export async function createWatch(conn, body) {
  return (await (await call(conn, '/watches', { method: 'POST', body })).json()).watch;
}
export async function setWatchPaused(conn, id, paused) {
  return (await (await call(conn, `/watches/${encodeURIComponent(id)}`, { method: 'PATCH', body: { paused } })).json()).watch;
}
export const deleteWatch = (conn, id) => call(conn, `/watches/${encodeURIComponent(id)}`, { method: 'DELETE' });
export async function checkWatch(conn, id) {
  return (await (await call(conn, `/watches/${encodeURIComponent(id)}/check`, { method: 'POST' })).json()).watch;
}
export const postWatchReading = (conn, id, body) => call(conn, `/watches/${encodeURIComponent(id)}/reading`, { method: 'POST', body });
export const ackWatch = (conn, id, seq) => call(conn, `/watches/${encodeURIComponent(id)}/ack`, { method: 'POST', body: { seq } });

// Journeys shown once. A refusal of a skill carries the daemon's `code` (skill_exists, secret_in_steps, permission_denied).
export async function listTaughtSkills(conn) {
  const data = await (await call(conn, '/skills')).json();
  return Array.isArray(data?.skills) ? data.skills : [];
}
export async function createTaughtSkill(conn, body) {
  return (await (await call(conn, '/skills', { method: 'POST', body })).json()).skill;
}

/** The look the person chose in Timon: 'light' | 'dark', or null when the daemon does not say (an older one). */
export async function getScheme(conn) {
  const scheme = (await (await call(conn, '/me')).json())?.appearance?.scheme;
  return scheme === 'light' || scheme === 'dark' ? scheme : null;
}

/** Cheap reachability and token probe used by the offscreen document. */
export async function ping(conn) {
  try {
    await call(conn, '/me');
    return 'ok';
  } catch (err) {
    return err instanceof ApiError ? err.kind : 'unreachable';
  }
}
