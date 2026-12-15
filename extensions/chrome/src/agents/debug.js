// What an agent may see of a page's console and network traffic, for debugging a site. Kept in memory only (a ring buffer per
// tab, never written anywhere), fed by the debugger events that agents/cdp.js forwards, and emptied when the tab closes, the
// debugger lets go of it, or the agent is stopped. Nothing here talks to Chrome.
//
// Privacy is the point of this module: a header, a query parameter or a value that looks like a credential is replaced by
// "[hidden]" BEFORE it is stored, so no later code path can leak it. Cookies and Authorization never even get past the
// filter, whatever they are called by the page.

export const CONSOLE_MAX = 300; // entries kept per tab
export const NETWORK_MAX = 500; // requests kept per tab
export const CONSOLE_TEXT_MAX = 1000; // characters of one console entry
export const BODY_MAX = 20_000; // characters of a response or request body
export const HIDDEN = '[hidden]';

const ALWAYS_HIDDEN_HEADERS = new Set(['cookie', 'set-cookie', 'set-cookie2', 'authorization', 'proxy-authorization', 'proxy-authenticate', 'www-authenticate']);
// Words (a name is split at -, _, . and camelCase) that mark a credential. The second set is too common in plain text ("status
// code", "key press") to hide in a sentence, but a parameter or header named exactly so is hidden.
const STRONG_WORD = /token|secret|passw|passcode|sessi|credential|bearer|signature|cookie|csrf|xsrf|apikey|accesskey|privatekey|secretkey|^(jwt|o?auth(?!or))/;
const WEAK_WORDS = new Set(['key', 'keys', 'code', 'sig', 'sign', 'sid', 'otp', 'pin', 'pwd', 'nonce', 'hmac']);

function words(name) {
  return String(name).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/** Whether a header, parameter or field NAME looks like it holds a credential. `strict`: only the unambiguous words (free text). */
export function looksSecret(name, { strict = false } = {}) {
  const parts = words(name);
  if (parts.some((w) => STRONG_WORD.test(w))) return true;
  // "api-key", "access_key", "x-secret": the pair matters, the word alone ("key") is weak.
  if (/(?:api|access|private|secret|client|signing)[^a-z0-9]?keys?\b/i.test(String(name))) return true;
  return !strict && parts.some((w) => WEAK_WORDS.has(w));
}

const JWT = /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g;
const BEARER = /\b(Bearer|Basic|Token)\s+[\w.~+/=-]{8,}/gi;
const URL_IN_TEXT = /\bhttps?:\/\/[^\s"'<>)\]}]+/gi;
// name=value, name: value, "name":"value", name='value'. Only the strong names: a sentence says "status code: 404".
const PAIR = /(["']?)([A-Za-z][A-Za-z0-9_.-]{1,40})\1(\s*[:=]\s*)(["']?)([^"'\s&,;<>}\]]+)/g;
// <input name="csrf_token" value="…">, in either order of attributes
const INPUT_VALUE = /(<input\b[^>]*\bname=["']?)([^"'\s>]+)(["']?[^>]*\bvalue=["'])[^"']*/gi;

/** A URL with the userinfo, the secret query parameters and the secret fragment parameters hidden. Anything else is returned as it is. */
export function redactUrl(raw) {
  const text = String(raw ?? '');
  if (/^(data|blob|javascript):/i.test(text)) return `${text.slice(0, text.indexOf(':') + 1)}${HIDDEN}`;
  const hide = (list) => list.split('&').map((pair) => {
    const eq = pair.indexOf('=');
    if (eq < 0) return pair;
    let name = pair.slice(0, eq);
    try { name = decodeURIComponent(name.replace(/\+/g, ' ')); } catch { /* keep it as it is */ }
    return looksSecret(name) ? `${pair.slice(0, eq)}=${HIDDEN}` : pair;
  }).join('&');
  const match = /^([a-z][a-z0-9+.-]*:\/\/)(?:[^/?#@]*@)?([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(text);
  if (!match) return text.replace(JWT, HIDDEN);
  const [, scheme, host, path, query = '', hash = ''] = match;
  const userinfo = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(text) ? `${HIDDEN}@` : '';
  // A fragment is a route ("#/inbox") unless it holds parameters ("#access_token=…"): those are hidden by name, a lone value entirely.
  const fragment = hash.length > 1 && hash.includes('=') ? `#${hide(hash.slice(1))}` : hash;
  const secretPath = path.replace(JWT, HIDDEN);
  return `${scheme}${userinfo}${host}${secretPath}${query ? `?${hide(query.slice(1))}` : ''}${fragment}`;
}

/** Free text (a console message, a body): URLs, credentials in "name=value" form and JWT-shaped strings are hidden. */
export function scrubText(value) {
  return String(value ?? '')
    .replace(URL_IN_TEXT, (u) => redactUrl(u))
    .replace(INPUT_VALUE, (all, head, name, mid) => (looksSecret(name, { strict: true }) ? `${head}${name}${mid}${HIDDEN}` : all))
    .replace(BEARER, (_, scheme) => `${scheme} ${HIDDEN}`) // before the pairs: "Authorization: Bearer abc" must not keep "abc"
    .replace(PAIR, (all, q, name, sep, q2) => (looksSecret(name, { strict: true }) ? `${q}${name}${q}${sep}${q2}${HIDDEN}` : all))
    .replace(JWT, HIDDEN);
}

/** Headers as { name: value } with the credentials hidden: the names are kept (they say what the page sends), the values are not. */
export function redactHeaders(headers = {}) {
  const out = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    const lower = name.toLowerCase();
    if (ALWAYS_HIDDEN_HEADERS.has(lower) || looksSecret(name)) out[lower] = HIDDEN;
    else if (lower === 'location' || lower === 'referer' || lower === 'origin' || lower === 'content-location') out[lower] = redactUrl(String(value));
    else out[lower] = scrubText(String(value)).slice(0, 500);
  }
  return out;
}

/** An address that looks like a sign-in: what is sent to it, and what it answers, may be a credential. */
export const looksLikeSignIn = (url) => {
  let path = String(url ?? '');
  try { const u = new URL(path); path = `${u.hostname}${u.pathname}`; } catch { /* a relative or odd address: use it whole */ }
  return /log[-_]?in|sign[-_]?in|sign[-_]?on|sign[-_]?up|auth|sso|token|password|passwd|credential|2fa|mfa|otp|session/i.test(path);
};

const LEVELS = { error: 3, warning: 2, info: 1 };
const consoleLevel = (type) => (type === 'error' || type === 'assert' ? 'error' : type === 'warning' ? 'warning' : 'info');
const logLevel = (level) => (level === 'error' ? 'error' : level === 'warning' ? 'warning' : 'info');

/** One console argument as text: a primitive by its value, anything else by Chrome's own description of it. */
function argText(arg) {
  if (!arg) return '';
  if ('value' in arg && arg.value !== undefined && typeof arg.value !== 'object') return String(arg.value);
  if (arg.type === 'undefined') return 'undefined';
  if (arg.unserializableValue) return String(arg.unserializableValue);
  if (arg.value === null) return 'null';
  if (arg.value && typeof arg.value === 'object') { try { return JSON.stringify(arg.value); } catch { return String(arg.description ?? arg.type); } }
  return String(arg.description ?? arg.className ?? arg.type ?? '');
}

const shortSource = (url, line) => {
  if (!url) return null;
  const safe = redactUrl(url);
  let name = safe;
  try { const u = new URL(safe); name = `${u.origin}${u.pathname}`; } catch { /* keep as is */ }
  return line === undefined || line === null || line < 0 ? name : `${name}:${line + 1}`;
};

const typeName = (t) => String(t ?? 'other').toLowerCase();

/** `now`: ms clock (a Date.now in the extension, scripted in tests). One instance serves every tab; state is keyed by tab. */
export function createDebugLog({ now = Date.now } = {}) {
  const consoles = new Map(); // tabId -> { entries: [], seq }
  const networks = new Map(); // tabId -> { on, entries: [], byKey: Map, seq }

  const consoleOf = (tabId) => { let c = consoles.get(tabId); if (!c) { c = { entries: [], seq: 0 }; consoles.set(tabId, c); } return c; };
  const networkOf = (tabId) => { let n = networks.get(tabId); if (!n) { n = { on: false, entries: [], byKey: new Map(), seq: 0 }; networks.set(tabId, n); } return n; };

  function addConsole(tabId, entry) {
    const c = consoleOf(tabId);
    c.seq += 1;
    c.entries.push({ n: c.seq, at: now(), ...entry });
    if (c.entries.length > CONSOLE_MAX) c.entries.splice(0, c.entries.length - CONSOLE_MAX);
  }

  function request(tabId, sessionId, p) {
    const net = networkOf(tabId);
    if (!net.on) return;
    const key = `${sessionId ?? ''}|${p.requestId}`;
    const before = net.byKey.get(key);
    // A redirect reuses the request id: the earlier hop ends with the redirect's answer, and a new entry starts.
    if (before && p.redirectResponse) { fillResponse(before, p.redirectResponse); before.done = true; before.endTs = p.timestamp; }
    net.seq += 1;
    const entry = {
      id: `r${net.seq}`, key, sessionId: sessionId ?? null, requestId: p.requestId,
      method: String(p.request?.method ?? 'GET').toUpperCase(),
      url: redactUrl(p.request?.url ?? '').slice(0, 600),
      signIn: looksLikeSignIn(p.request?.url),
      type: typeName(p.type),
      startTs: p.timestamp, endTs: null, wall: p.wallTime ? p.wallTime * 1000 : now(),
      requestHeaders: redactHeaders(p.request?.headers),
      postData: typeof p.request?.postData === 'string' ? p.request.postData.slice(0, BODY_MAX) : null,
      status: null, statusText: '', mime: null, protocol: null, size: null, fromCache: false, responseHeaders: null, error: null, done: false,
    };
    net.entries.push(entry);
    net.byKey.set(key, entry);
    if (net.entries.length > NETWORK_MAX) for (const old of net.entries.splice(0, net.entries.length - NETWORK_MAX)) if (net.byKey.get(old.key) === old) net.byKey.delete(old.key);
  }
  function fillResponse(entry, r) {
    entry.status = r.status ?? null;
    entry.statusText = r.statusText ?? '';
    entry.mime = r.mimeType ?? null;
    entry.protocol = r.protocol ?? null;
    entry.fromCache = Boolean(r.fromDiskCache || r.fromPrefetchCache || r.fromServiceWorker);
    entry.responseHeaders = redactHeaders(r.headers);
    if (Number.isFinite(r.encodedDataLength) && r.encodedDataLength > 0) entry.size = r.encodedDataLength;
  }
  const entryOf = (tabId, sessionId, requestId) => networks.get(tabId)?.byKey.get(`${sessionId ?? ''}|${requestId}`);

  /** An event of the debugger for a tab. Everything else than the events below is ignored. */
  function onEvent(tabId, sessionId, method, p = {}) {
    switch (method) {
      case 'Runtime.consoleAPICalled': {
        const text = scrubText((p.args ?? []).map(argText).join(' ')).slice(0, CONSOLE_TEXT_MAX);
        const frame = p.stackTrace?.callFrames?.[0];
        addConsole(tabId, { level: consoleLevel(p.type), source: `console.${p.type === 'warning' ? 'warn' : p.type}`, text, where: shortSource(frame?.url, frame?.lineNumber) });
        break;
      }
      case 'Runtime.exceptionThrown': {
        const d = p.exceptionDetails ?? {};
        const text = scrubText(d.exception?.description || d.text || 'Uncaught exception').slice(0, CONSOLE_TEXT_MAX);
        addConsole(tabId, { level: 'error', source: 'exception', text, where: shortSource(d.url ?? d.stackTrace?.callFrames?.[0]?.url, d.lineNumber) });
        break;
      }
      case 'Log.entryAdded': {
        const e = p.entry ?? {};
        // Console calls and uncaught errors already come from the Runtime domain.
        if (e.source === 'javascript' || e.source === 'worker') break;
        addConsole(tabId, { level: logLevel(e.level), source: e.source ?? 'browser', text: scrubText(e.text ?? '').slice(0, CONSOLE_TEXT_MAX), where: shortSource(e.url, e.lineNumber) });
        break;
      }
      case 'Network.requestWillBeSent': request(tabId, sessionId, p); break;
      case 'Network.responseReceived': {
        const entry = entryOf(tabId, sessionId, p.requestId);
        if (entry) { fillResponse(entry, p.response ?? {}); if (p.type) entry.type = typeName(p.type); }
        break;
      }
      case 'Network.loadingFinished': {
        const entry = entryOf(tabId, sessionId, p.requestId);
        if (entry) { entry.done = true; entry.endTs = p.timestamp; if (Number.isFinite(p.encodedDataLength)) entry.size = p.encodedDataLength; }
        break;
      }
      case 'Network.loadingFailed': {
        const entry = entryOf(tabId, sessionId, p.requestId);
        if (entry) {
          entry.done = true; entry.endTs = p.timestamp;
          entry.error = scrubText(p.blockedReason ? `blocked (${p.blockedReason})` : p.canceled ? `${p.errorText || 'canceled'} (canceled)` : p.errorText || 'failed');
          if (p.type) entry.type = typeName(p.type);
        }
        break;
      }
      default: break;
    }
  }

  /** The console of a tab, oldest first: at most `max` of the newest entries at `level` or above. */
  function consoleEntries(tabId, { level = 'all', max = 100 } = {}) {
    const floor = level === 'error' ? LEVELS.error : level === 'warning' ? LEVELS.warning : 0;
    const all = consoles.get(tabId)?.entries ?? [];
    const kept = all.filter((e) => LEVELS[e.level] >= floor);
    return { entries: kept.slice(-max), total: kept.length, held: all.length };
  }
  const clearConsole = (tabId) => { const c = consoles.get(tabId); if (c) c.entries = []; };

  function requestList(tabId, { filter, type, failedOnly = false, max = 50 } = {}) {
    const list = networks.get(tabId)?.entries ?? [];
    const needle = filter ? String(filter).toLowerCase() : null;
    const wanted = type ? typeName(type) : null;
    // The filter looks at the address as it is shown: a hidden value cannot be guessed by asking for it.
    const kept = list.filter((e) => (!needle || e.url.toLowerCase().includes(needle)) && (!wanted || e.type === wanted)
      && (!failedOnly || e.error || (e.status !== null && e.status >= 400)));
    return { entries: kept.slice(-max).reverse(), total: kept.length, held: list.length };
  }
  const requestById = (tabId, id) => networks.get(tabId)?.entries.find((e) => e.id === String(id).toLowerCase()) ?? null;

  const isRecording = (tabId) => networks.get(tabId)?.on === true;
  /** Marks the tab as recording; true when it was not (the caller then switches the Network domain on). */
  function startNetwork(tabId) { const n = networkOf(tabId); const was = n.on; n.on = true; return !was; }
  /** The debugger let go of the tab: nothing is recorded any more, what was seen stays until the tab goes. */
  function detached(tabId) { const n = networks.get(tabId); if (n) n.on = false; }
  /** A new attachment replays the page's own console buffer, so the old copy would show every entry twice. */
  const resetConsole = clearConsole;
  function forget(tabId) { consoles.delete(tabId); networks.delete(tabId); }
  function forgetAll() { consoles.clear(); networks.clear(); }

  return { onEvent, consoleEntries, clearConsole, resetConsole, requestList, requestById, isRecording, startNetwork, detached, forget, forgetAll };
}

// ── what the tools show ──

export const sizeOf = (n) => (!Number.isFinite(n) || n === null ? '?' : n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`);

const clock = (ms) => new Date(ms).toISOString().slice(11, 23);

export const describeConsole = (e) => `#${e.n} ${clock(e.at)} ${e.level} ${e.source}${e.where ? ` ${e.where}` : ''} — ${e.text.replace(/\s*\n\s*/g, ' ⏎ ')}`;

const durationOf = (e) => (e.endTs !== null && e.startTs !== undefined ? `${Math.max(0, Math.round((e.endTs - e.startTs) * 1000))} ms` : 'pending');

export function describeRequest(e) {
  const status = e.error ? 'FAILED' : e.status ?? '…';
  return `${e.id} ${e.method} ${status} ${e.type} ${e.size === null ? '' : `${sizeOf(e.size)} `}${durationOf(e)} ${e.url}${e.error ? ` — ${e.error}` : ''}`.replace(/\s{2,}/g, ' ');
}

const headerLines = (headers) => Object.entries(headers ?? {}).map(([k, v]) => `  ${k}: ${v}`).join('\n') || '  (none)';

/**
 * The detail of one request. `bodyHidden` says why the body of the request that was sent cannot be shown (a password field on
 * the page, a sign-in address), or null when it can.
 */
export function describeRequestDetail(e, { bodyHidden = null } = {}) {
  const lines = [
    `${e.id} ${e.method} ${e.url}`,
    `status: ${e.error ? `FAILED — ${e.error}` : e.status === null ? 'no answer yet' : `${e.status} ${e.statusText}`.trim()} · type: ${e.type}${e.mime ? ` (${e.mime})` : ''} · size: ${sizeOf(e.size)} · time: ${durationOf(e)}${e.protocol ? ` · ${e.protocol}` : ''}${e.fromCache ? ' · from cache' : ''}`,
    `request headers:\n${headerLines(e.requestHeaders)}`,
    `response headers:\n${headerLines(e.responseHeaders)}`,
  ];
  if (e.postData !== null) {
    lines.push(bodyHidden ? `request body: ${HIDDEN} (${bodyHidden})` : `request body:\n${scrubText(e.postData)}`);
  }
  return lines.join('\n');
}

/** A response body as text for the agent, with credentials in it hidden and the length capped. */
export function describeBody(body, base64Encoded) {
  if (base64Encoded) return '(binary body: not shown)';
  const clean = scrubText(body);
  return clean.length > BODY_MAX ? `${clean.slice(0, BODY_MAX)}\n… [truncated: ${clean.length - BODY_MAX} more characters]` : clean || '(empty body)';
}
