// What an agent downloads. chrome.downloads reports every download of the browser, the person's included, and says nothing
// of the tab it came from: an agent may only be told about its own, so a download is attributed to an agent when
//  - the agent asked for it (downloads with a url or ref): certain; or
//  - it started while the agent was acting on a tab (a click, a typed key, a navigation: the tab was "touched" at most
//    ACTION_WINDOW_MS ago) AND it comes from that tab's page: its referrer is the page (or its site), or its address is on
//    the page's site. The best match wins; two agents matching equally means nobody is told (a download is never given
//    to the wrong agent, and never to one that did nothing).
// Limits, said in the docs: a download the person starts on the same site within the same seconds as an agent's click is
// the agent's too; one that starts more than ACTION_WINDOW_MS after the last action (a slow export), or comes from a page
// that hides its referrer on another site, is not seen: the agent is told so by an empty list, and can wait_for then act again.
// The state lives in chrome.storage.session (the service worker sleeps), and ends with the agent's session.

export const DOWNLOADS_KEY = 'timon.agents.downloads';
export const ACTION_WINDOW_MS = 30_000;
const PERSIST_EVERY_MS = 1000;
const KEEP_PER_AGENT = 200;
const SAFE = new Set(['safe', 'accepted', 'allowlistedByPolicy', 'deepScannedSafe']);

const originOf = (u) => { try { return new URL(u).origin; } catch { return null; } };
const withoutHash = (u) => { try { const x = new URL(u); x.hash = ''; return x.href; } catch { return null; } };
const sizeText = (n) => (!Number.isFinite(n) || n < 0 ? 'size unknown' : n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(1)} GB`);
/** An address without its query: a signed link carries a secret that the agent does not need to read back. */
export const plainUrl = (u) => { try { const x = new URL(u); return `${x.origin}${x.pathname}`.slice(0, 200); } catch { return String(u ?? '').slice(0, 200); } };
const baseName = (path) => String(path ?? '').split(/[\\/]/).pop();
const urlName = (u) => { try { return decodeURIComponent(baseName(new URL(u).pathname)); } catch { return ''; } };

/** How close a download is to a page: 3 its referrer is the page, 2 the referrer is on the page's site, 1 the file is, 0 nothing. */
export function matchScore(item, pageUrl) {
  const page = originOf(pageUrl);
  if (!page) return 0;
  if (item.referrer && withoutHash(item.referrer) === withoutHash(pageUrl)) return 3;
  if (item.referrer && originOf(item.referrer) === page) return 2;
  if (originOf(item.finalUrl) === page || originOf(item.url) === page) return 1;
  return 0;
}

const WHY = [
  [/^USER_CANCELED/, 'canceled'], [/^NETWORK_/, 'the connection failed or dropped'], [/^SERVER_(UNAUTHORIZED|FORBIDDEN)/, 'the server refused access (sign in first?)'],
  [/^SERVER_/, 'the server failed or had nothing to send'], [/^FILE_/, 'the file could not be written to the disk'],
];
/** One line for an agent: name, state, size, final path, and where it came from. */
export function describeDownload(d) {
  const name = baseName(d.filename) || urlName(d.url) || '(name pending)';
  const flagged = d.state === 'in_progress' && d.danger && !SAFE.has(d.danger);
  const why = d.state === 'interrupted' ? WHY.find(([re]) => re.test(d.error ?? ''))?.[1] : null;
  const state = d.state === 'complete' ? 'complete'
    : d.state === 'interrupted' ? `interrupted: ${d.error ?? 'unknown'}${why ? ` (${why})` : ''}`
      : flagged ? `waiting for the person to confirm in Chrome (flagged: ${d.danger})`
        : d.paused ? 'paused' : 'in progress';
  const size = d.state === 'complete' ? sizeText(d.total ?? d.bytes) : d.total ? `${sizeText(d.bytes)} of ${sizeText(d.total)}` : sizeText(d.bytes);
  return `- id ${d.id} · ${name} · ${state} · ${size}${d.filename ? ` · ${d.filename}` : ''} · ${d.via === 'fetch' ? 'asked for by you' : 'started by the page'} on tab ${d.tabId} (${plainUrl(d.url)})`;
}

/** `deps`: { chromeApi, now }. Listens to chrome.downloads and chrome.tabs from the moment it is made. */
export function createDownloads({ chromeApi = chrome, now = Date.now } = {}) {
  const { downloads, tabs, storage } = chromeApi;
  let state = null;
  let persistedAt = 0;
  let chain = Promise.resolve();
  const load = async () => { if (!state) { const saved = (await storage.session.get(DOWNLOADS_KEY))[DOWNLOADS_KEY] ?? {}; state = { touches: saved.touches ?? {}, items: saved.items ?? {} }; } return state; };
  const save = () => { persistedAt = now(); return storage.session.set({ [DOWNLOADS_KEY]: state }); };
  /** One thing at a time: a download event and a tool call both read and write the same state. */
  const serial = (fn) => { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; };

  const fromItem = (item, agent, tabId, via) => ({
    id: item.id, agent, tabId, via, url: item.finalUrl || item.url || '', startedAt: Date.parse(item.startTime) || now(), filename: item.filename || '',
    state: item.state ?? 'in_progress', error: item.error ?? null, bytes: item.bytesReceived ?? 0, total: item.totalBytes > 0 ? item.totalBytes : null,
    danger: item.danger ?? null, paused: Boolean(item.paused),
  });
  const refresh = (record, item) => Object.assign(record, {
    url: item.finalUrl || item.url || record.url, filename: item.filename || record.filename, state: item.state ?? record.state, error: item.error ?? null,
    bytes: item.bytesReceived ?? record.bytes, total: item.totalBytes > 0 ? item.totalBytes : record.total, danger: item.danger ?? null, paused: Boolean(item.paused),
  });
  const prune = (agent) => {
    const mine = Object.values(state.items).filter((d) => d.agent === agent).sort((a, b) => b.startedAt - a.startedAt);
    for (const old of mine.slice(KEEP_PER_AGENT)) delete state.items[old.id];
  };

  /** The agent acts on this tab now: a download that starts from it in the next moments is the agent's. */
  const touch = (agent, tab) => serial(async () => {
    await load();
    const before = state.touches[tab.id];
    state.touches[tab.id] = { agent, at: now(), url: tab.url };
    if (!before || before.agent !== agent || now() - persistedAt >= PERSIST_EVERY_MS) await save();
  });

  async function onCreated(item) {
    await load();
    if (state.items[item.id]) return; // a fetch by the agent already claimed it
    const t = now();
    let best = [];
    let top = 0;
    for (const [tabId, touched] of Object.entries(state.touches)) {
      if (t - touched.at > ACTION_WINDOW_MS) { delete state.touches[tabId]; continue; }
      const url = (await tabs.get(Number(tabId)).catch(() => null))?.url ?? touched.url; // the click may have navigated the tab
      const score = Math.max(matchScore(item, url), matchScore(item, touched.url));
      if (score > top) { top = score; best = []; }
      if (score && score === top) best.push({ tabId: Number(tabId), agent: touched.agent, at: touched.at });
    }
    if (!best.length || new Set(best.map((c) => c.agent)).size > 1) return; // nobody, or not sure whose: nobody is told
    const winner = best.sort((a, b) => b.at - a.at)[0];
    state.items[item.id] = fromItem(item, winner.agent, winner.tabId, 'click');
    prune(winner.agent);
    await save();
  }
  async function onChanged(delta) {
    await load();
    const record = state.items[delta.id];
    if (!record) return;
    for (const [key, field] of [['state', 'state'], ['filename', 'filename'], ['error', 'error'], ['danger', 'danger'], ['paused', 'paused'], ['finalUrl', 'url']]) {
      if (delta[key]?.current !== undefined) record[field] = delta[key].current;
    }
    if (delta.totalBytes?.current > 0) record.total = delta.totalBytes.current;
    if (delta.state?.current && delta.state.current !== 'in_progress') await save();
  }
  downloads?.onCreated?.addListener((item) => { serial(() => onCreated(item)).catch(() => {}); });
  downloads?.onChanged?.addListener((delta) => { serial(() => onChanged(delta)).catch(() => {}); });
  tabs?.onRemoved?.addListener((tabId) => { serial(async () => { await load(); delete state.touches[tabId]; }).catch(() => {}); });

  /** Starts a download for the agent (a fetch by url or ref): it is the agent's whatever the page or the other agents did around it. */
  async function start(agent, tabId, url) {
    const id = await downloads.download({ url, saveAs: false, conflictAction: 'uniquify' });
    await serial(async () => {
      await load();
      const [item] = await downloads.search({ id });
      state.items[id] = fromItem(item ?? { id, url }, agent, tabId, 'fetch');
      prune(agent);
      await save();
    });
    return id;
  }
  /** The download as the browser knows it now, kept in the record. Null for one that is not the agent's. */
  const current = (agent, id) => serial(async () => {
    await load();
    const record = state.items[id];
    if (!record || record.agent !== agent) return null;
    const [item] = await downloads.search({ id });
    if (item) refresh(record, item);
    return { ...record, finalUrl: item?.finalUrl || null, gone: !item };
  });
  /** Gives the download up: stopped, and neither the file nor the entry stays. */
  async function discard(id) {
    await downloads.cancel(id).catch(() => {});
    await downloads.removeFile?.(id)?.catch?.(() => {});
    await downloads.erase({ id }).catch(() => {});
    await serial(async () => { await load(); delete state.items[id]; await save(); });
  }
  /** Every download of the agent since its session began (or those of one tab), the browser asked again about those still running. */
  const list = (agent, { tabId } = {}) => serial(async () => {
    await load();
    const mine = Object.values(state.items).filter((d) => d.agent === agent && (tabId === undefined || d.tabId === tabId));
    await Promise.all(mine.filter((d) => d.state === 'in_progress').map(async (d) => { const [item] = await downloads.search({ id: d.id }).catch(() => []); if (item) refresh(d, item); }));
    await save();
    return mine.sort((a, b) => a.startedAt - b.startedAt).map((d) => ({ ...d }));
  });
  /** The agent's session is over: what it downloaded is no longer its business here (the files stay where they are). */
  const forget = (agent) => serial(async () => {
    await load();
    for (const [id, d] of Object.entries(state.items)) if (d.agent === agent) delete state.items[id];
    for (const [tabId, t] of Object.entries(state.touches)) if (t.agent === agent) delete state.touches[tabId];
    await save();
  });

  return { touch, start, current, discard, list, forget };
}
