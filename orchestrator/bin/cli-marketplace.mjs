/**
 * `timon plugin search|info|install|outdated|update|rollback` — the plugin
 * catalog from a terminal (`docs/MARKETPLACE-CDC.md` §6.7).
 *
 * Unlike `timon plugin add|remove`, which write the plugins folder themselves,
 * these commands only talk to the daemon: it holds the signed index, downloads
 * the archive the index names, checks it and stages it on the gallery's own
 * install path. The CLI shows the same facts as the app's consent sheet, asks,
 * and confirms the staged preview on the gallery's confirmation route. There
 * is no second implementation, and nothing here reaches the catalog's site.
 *
 * The routes decide who may act (`plugins-bundled/marketplace/routes.ts`):
 * reading answers any authenticated caller, a change the daemon token (the
 * operator at their terminal) or a superadmin signed in to the app. Inside a
 * mission the CLI holds the mission's token, so an agent is refused: it sends
 * the person to the plugin's page instead.
 */

export const CATALOG_SUBCOMMANDS = new Set(['search', 'info', 'install', 'outdated', 'update', 'rollback']);

const USAGE = {
  search: 'usage: timon plugin search [<text>] [--channel stable|beta] [--limit N] [--json]\n',
  info: 'usage: timon plugin info <id> [--json]\n',
  install: 'usage: timon plugin install <id>[@<version>] [--channel stable|beta] [--yes] [--accept-unreviewed] [--json]\n',
  outdated: 'usage: timon plugin outdated [--json]\n',
  update: 'usage: timon plugin update <id> | --all [--yes] [--json]\n',
  rollback: 'usage: timon plugin rollback <id> [--yes] [--json]\n',
};

/** Same grammar as the catalog's ids (`plugins/marketplace/client.ts`): checked before any request. */
const PLUGIN_ID = /^[a-z0-9-]{3,40}$/;

/** Thrown to stop with a message and an exit code; `run` turns it into both. */
class Stop extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

function usage(sub) {
  return new Stop(USAGE[sub], 64);
}

/** `--flag value` or `--flag=value`, removed from `args`. */
function takeOption(args, name) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === `--${name}`) {
      const value = args[i + 1];
      args.splice(i, 2);
      return value === undefined || value.startsWith('--') ? '' : value;
    }
    if (arg.startsWith(`--${name}=`)) {
      args.splice(i, 1);
      return arg.slice(name.length + 3);
    }
  }
  return null;
}

function takeSwitch(args, name) {
  const at = args.indexOf(`--${name}`);
  if (at < 0) return false;
  args.splice(at, 1);
  return true;
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** What the daemon said, for a person: its message, the reason of a refusal, and its hint. */
function refusal(body) {
  if (!body || typeof body !== 'object') return typeof body === 'string' && body ? body : 'refused';
  const why = typeof body.message === 'string' ? body.message : typeof body.reason === 'string' ? body.reason : null;
  const hint = typeof body.hint === 'string' ? ` Hint: ${body.hint}` : '';
  return `${why ?? (typeof body.error === 'string' ? body.error : 'refused')}${hint}`;
}

/**
 * The sentence for a failed request. A 404 that names no catalog code is the
 * route missing: the marketplace module is off on that daemon.
 */
function failure(res, what) {
  const code = res.body && typeof res.body === 'object' ? (res.body.code ?? res.body.error) : null;
  if (res.status === 401) return new Stop(`${what}: the daemon refused the credential (401). Run it from this machine's terminal, or check \`timon auth status\`.\n`, 2);
  if (res.status === 403) return new Stop(`${what}: ${refusal(res.body)}\n`, 2);
  if (res.status === 404 && typeof code !== 'string') {
    return new Stop(`${what}: the plugin catalog is not available on this daemon (module @timon/marketplace off: \`timon module enable @timon/marketplace\`).\n`, 1);
  }
  if (code === 'marketplace_not_found') return new Stop(`${what}: not in the plugin catalog.\n`, 1);
  if (code === 'catalog-empty') return new Stop(`${what}: no verified catalog index is held yet, the daemon has not reached the plugin catalog. Try again later.\n`, 1);
  if (code === 'marketplace_offline' || code === 'catalog-off' || code === 'update_offline') {
    return new Stop(`${what}: the plugin catalog is off (TIMON_OFFLINE is set, or the marketplace module is switched off).\n`, 1);
  }
  if (code === 'marketplace_unavailable' || code === 'download-failed' || code === 'update_network' || code === 'update_timeout' || code === 'update_http_status' || code === 'update_redirect') {
    return new Stop(`${what}: the plugin catalog cannot be reached right now. Check the network (or HTTPS_PROXY) and try again later.\n`, 1);
  }
  return new Stop(`${what}: ${refusal(res.body)}\n`, res.status >= 500 ? 2 : 1);
}

/** Every request, with the daemon down said in a sentence instead of a stack. */
async function request(io, method, path, body) {
  try {
    return await io.httpRaw(method, path, body);
  } catch {
    throw new Stop(`the Timon daemon cannot be reached at ${io.api}: is it running? (\`timon daemon status\`)\n`, 2);
  }
}

function parseIdVersion(spec) {
  const at = spec.indexOf('@', 1);
  const id = at < 0 ? spec : spec.slice(0, at);
  const version = at < 0 ? null : spec.slice(at + 1);
  return { id, version };
}

function channelOf(args, sub) {
  const channel = takeOption(args, 'channel');
  if (channel === null) return null;
  if (channel !== 'stable' && channel !== 'beta') throw usage(sub);
  return channel;
}

function onlyId(args, sub) {
  const [id, ...extra] = args;
  if (!id || extra.length || id.startsWith('--') || !PLUGIN_ID.test(id)) throw usage(sub);
  return id;
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

const TRUST = { official: 'official', verified: 'verified publisher', community: 'community' };

function indexNotice(index) {
  if (!index || index.seq === null || index.seq === undefined) return null;
  if (index.expired) return `warning: the catalog index held expired on ${index.expiresAt}; the daemon could not refresh it.\n`;
  return null;
}

export function searchText(listing, text) {
  const index = listing.index ?? {};
  if (index.seq === null || index.seq === undefined) {
    return 'no verified catalog index is held yet: the daemon has not reached the plugin catalog.\n'
      + 'Check the network (or HTTPS_PROXY, TIMON_OFFLINE, TIMON_MARKETPLACE_URL); the daemon tries again every 15 minutes.\n';
  }
  const items = Array.isArray(listing.items) ? listing.items : [];
  let out = '';
  if (!items.length) {
    out += text ? `no plugin of the catalog matches "${text}"\n` : 'the catalog lists no plugin\n';
  }
  for (const item of items) {
    const label = item.label ? `  ${item.label}` : '';
    out += `${item.id}  ${item.version}${item.channel === 'beta' ? ' (beta)' : ''}  ${TRUST[item.trust] ?? item.trust}, by ${item.publisher}${item.access === 'pro' ? ', Timon Pro' : ''}${label}\n`;
    if (item.description) out += `    ${item.description.split('\n')[0]}\n`;
    if (item.refusal) out += `    not offered here: ${item.refusal.message}\n`;
  }
  if (items.length) {
    const total = typeof listing.total === 'number' ? listing.total : items.length;
    out += `${plural(total, 'plugin')}${total > items.length ? `, ${items.length} shown` : ''}. Details: timon plugin info <id>\n`;
  }
  return out + (indexNotice(index) ?? '');
}

export function infoText(answer) {
  const page = answer.page ?? {};
  const indexed = answer.indexed ?? null;
  const publisher = page.publisher ?? {};
  let out = `${page.label ?? page.id} (${page.id})\n`;
  out += `by ${publisher.displayName ?? publisher.handle} (${publisher.handle}${publisher.verified ? ', verified' : ''}) · ${TRUST[page.trust] ?? page.trust}\n`;
  if ((indexed?.access ?? page.access) === 'pro') out += 'Timon Pro: downloaded with an active licence (`timon license activate <key>`).\n';
  if (page.description) out += `\n${page.description.trim()}\n\n`;
  const latest = page.latest ?? {};
  const offered = [latest.stable ? `${latest.stable} (stable)` : null, latest.beta ? `${latest.beta} (beta)` : null].filter(Boolean);
  out += `latest: ${offered.length ? offered.join(', ') : 'none'}\n`;
  out += `permissions: ${page.permissions?.length ? page.permissions.join(', ') : 'none'}\n`;
  if (page.license) out += `license: ${page.license}\n`;
  if (typeof page.installs === 'number') out += `installs: ${page.installs}\n`;
  for (const key of ['homepage', 'repository', 'support']) if (page[key]) out += `${key}: ${page[key]}\n`;
  if (indexed && Array.isArray(indexed.versions)) {
    out += 'versions in the signed index:\n';
    for (const entry of indexed.versions.slice(0, 10)) {
      const gone = entry.yanked ? `  withdrawn: ${entry.yanked.reason}` : '';
      out += `  ${entry.version}  ${entry.channel}  plugin API ${entry.apiVersion}  ${entry.publishedAt?.slice(0, 10) ?? ''}${gone}\n`;
    }
    if (indexed.versions.length > 10) out += `  … ${indexed.versions.length - 10} older\n`;
  } else {
    out += 'not in the signed index held by this daemon: it cannot be installed from here yet.\n';
  }
  if (answer.stale) out += `(copy kept on ${answer.fetchedAt}: the catalog could not be reached)\n`;
  if (indexed) out += `install: timon plugin install ${page.id}\n`;
  return out;
}

const CHECK_TEXT = {
  'index-signed': () => 'catalog index signed',
  'archive-digest': () => 'archive matches the signed digest',
  'package-signature': (c) => `package signed by the catalog (${c.keyId})`,
  'publisher-signature': (c) => `upload signed by the publisher (${c.keyId})`,
  'not-revoked': () => 'not revoked',
  compatible: (c) => `compatible (plugin API ${c.apiVersion}, Node ${c.node})`,
  review: (c) => (c.reviewed ? 'code reviewed by a person' : 'automated checks only, no human review'),
};

/**
 * What no person reviewed in this install: whether the plugin or a child it
 * brings is `community`, and the sensitive permissions those ask for, each
 * once. The daemon refuses to install the latter without an acknowledgement.
 */
export function unreviewedRisk(staged) {
  const children = Array.isArray(staged.children) ? staged.children : [];
  const facts = [staged.catalog, ...children.filter((child) => child.state === 'staged').map((child) => child.catalog)]
    .filter((catalog) => catalog?.trust === 'community');
  const sensitive = [...new Set(facts.flatMap((catalog) => (Array.isArray(catalog.sensitive) ? catalog.sensitive : [])))];
  return { unreviewed: facts.length > 0, sensitive };
}

const UNVERIFIED = 'UNVERIFIED: checked automatically and signed by Timon, but no person at Timon reviewed its code.\n';

/** The consent sheet, in text: what the app's sheet shows from the same answer. */
export function sheetText(staged) {
  const { preview, catalog } = staged;
  let out = `${preview.label ?? catalog.id} — ${catalog.id}@${catalog.version} (${catalog.channel}, ${preview.pkg})\n`;
  out += `publisher: ${catalog.publisher} · ${TRUST[catalog.trust] ?? catalog.trust}\n`;
  const risk = unreviewedRisk(staged);
  if (risk.unreviewed) out += UNVERIFIED;
  if (risk.sensitive.length) out += `UNREVIEWED SENSITIVE PERMISSIONS: ${risk.sensitive.join(', ')}\n`;
  out += `requests: ${catalog.permissions.length ? catalog.permissions.join(', ') : 'no facade permission'}\n`;
  if (catalog.sensitive.length) out += `SENSITIVE: ${catalog.sensitive.join(', ')} (act on your work, not just read it)\n`;
  if (preview.provider?.binaries?.length) out += 'launches programs on this machine: allow them afterwards from its page in the app\n';
  if (preview.vault) out += 'names secrets or hosts: grant them afterwards from its page in the app\n';
  if (preview.installed) out += `replaces the installed version ${preview.installed.version}\n`;
  out += `checks: ${catalog.checks.map((c) => (CHECK_TEXT[c.check] ?? (() => c.check))(c)).join('; ')}\n`;
  const children = Array.isArray(staged.children) ? staged.children : [];
  for (const child of children) {
    if (child.state === 'staged') out += `  with ${child.id}@${child.catalog.version}: ${child.catalog.permissions.length ? child.catalog.permissions.join(', ') : 'no facade permission'}\n`;
    else if (child.state === 'refused') out += `  without ${child.id}: ${child.message}\n`;
    else out += `  without ${child.id}: not in the catalog\n`;
  }
  return out;
}

const SURFACE = ['permissions', 'hosts', 'binaries', 'secrets', 'slots', 'publicRoutes', 'webhooks'];

function surfaceText(surface) {
  return SURFACE.filter((kind) => surface?.[kind]?.length).map((kind) => `${kind} ${surface[kind].join(', ')}`).join('; ');
}

export function outdatedText(listing) {
  const items = Array.isArray(listing.items) ? listing.items : [];
  const incompatible = Array.isArray(listing.incompatible) ? listing.incompatible : [];
  let out = '';
  if (!items.length) out += `every plugin from the catalog is up to date (channel ${listing.channel})\n`;
  for (const item of items) {
    const notes = [];
    if (item.consent === 'required') notes.push(`asks for more${item.added ? `: ${surfaceText(item.added)}` : ''}`);
    if (item.auto) notes.push('automatic');
    if (item.held) notes.push('the version a rollback left');
    out += `${item.id}  ${item.installed} → ${item.version}${item.channel === 'beta' ? ' (beta)' : ''}${notes.length ? `  [${notes.join('; ')}]` : ''}\n`;
  }
  for (const entry of incompatible) {
    const needs = entry.needs?.reason === 'api' ? `plugin API ${entry.needs.apiVersion}, a newer Timon` : `Node ${entry.needs?.range}`;
    out += `${entry.id}  ${entry.installed} → ${entry.version}  not offered: needs ${needs}\n`;
  }
  if (items.length) out += `update: timon plugin update <id> | --all\n`;
  return out;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const RUNS_IN_DAEMON = 'This plugin runs IN the daemon process, with your account\'s rights:\n'
  + 'it can reach anything you can, permissions notwithstanding.\n';

async function discard(io, tokens) {
  for (const token of tokens) {
    await request(io, 'DELETE', `/api/plugins/-/install/staged/${encodeURIComponent(token)}`).catch(() => undefined);
  }
}

async function confirmStaged(io, token, what, acknowledgeUnreviewed = false) {
  const res = await request(io, 'POST', '/api/plugins/-/install/confirm', { token, confirm: true, ...(acknowledgeUnreviewed ? { acknowledgeUnreviewed: true } : {}) });
  if (!res.ok) throw failure(res, what);
  return res.body;
}

function installedLine(done) {
  if (done.ok) return `${done.id}@${done.version} installed — the daemon loads it within the second, no restart\n`;
  return `${done.id}@${done.version} installed but NOT loaded (${done.refused}). \`timon plugin list\` says why.\n`;
}

async function search(args, io) {
  const json = takeSwitch(args, 'json');
  const channel = channelOf(args, 'search');
  const limit = takeOption(args, 'limit');
  if (limit !== null && !/^[1-9]\d{0,2}$/.test(limit)) throw usage('search');
  if (args.some((a) => a.startsWith('--'))) throw usage('search');
  const text = args.join(' ').trim();
  const query = new URLSearchParams();
  if (text) query.set('q', text.slice(0, 100));
  if (channel) query.set('channel', channel);
  if (limit) query.set('limit', String(Math.min(100, Number(limit))));
  const qs = query.toString();
  const res = await request(io, 'GET', `/api/marketplace/plugins${qs ? `?${qs}` : ''}`);
  if (!res.ok) throw failure(res, 'cannot search the plugin catalog');
  if (json) return io.out(JSON.stringify(res.body, null, 2) + '\n');
  const empty = res.body?.index?.seq === null || res.body?.index?.seq === undefined;
  if (empty) throw new Stop(searchText(res.body, text), 1);
  io.out(searchText(res.body, text));
}

async function info(args, io) {
  const json = takeSwitch(args, 'json');
  const id = onlyId(args, 'info');
  const res = await request(io, 'GET', `/api/marketplace/plugins/${encodeURIComponent(id)}`);
  if (!res.ok) throw failure(res, id);
  io.out(json ? JSON.stringify(res.body, null, 2) + '\n' : infoText(res.body));
}

async function install(args, io) {
  const json = takeSwitch(args, 'json');
  const yes = takeSwitch(args, 'yes');
  const acceptUnreviewed = takeSwitch(args, 'accept-unreviewed');
  const channel = channelOf(args, 'install');
  const [spec, ...extra] = args;
  if (!spec || extra.length || spec.startsWith('--')) throw usage('install');
  const { id, version } = parseIdVersion(spec);
  if (!PLUGIN_ID.test(id) || version === '') throw usage('install');
  const body = { id, ...(version ? { version } : {}), ...(channel ? { channel } : {}) };
  const res = await request(io, 'POST', '/api/marketplace/install', body);
  if (!res.ok) throw failure(res, `cannot install ${spec}`);
  const staged = res.body;
  const children = (Array.isArray(staged.children) ? staged.children : []).filter((child) => child.state === 'staged');
  const tokens = [staged.preview.token, ...children.map((child) => child.preview.token)];
  if (!staged.preview.installable) {
    await discard(io, tokens);
    throw new Stop(`${sheetText(staged)}cannot install ${spec}: the package is refused (${staged.preview.blocked ?? 'not installable'}): ${staged.preview.manifestError ?? staged.preview.engineError ?? 'see the daemon log'}\n`, 1);
  }
  io.out(sheetText(staged));
  const risk = unreviewedRisk(staged);
  // `--yes` answers the usual question only: unreviewed sensitive permissions
  // are accepted by their own flag, or by a second answer at the terminal.
  if (risk.sensitive.length && yes && !acceptUnreviewed) {
    await discard(io, tokens);
    throw new Stop(`not installed: no person reviewed ${spec} and it asks for ${risk.sensitive.join(', ')}. `
      + 'Read them, then add --accept-unreviewed to install it with --yes.\n', 1);
  }
  let ok = yes || await io.confirm(`${RUNS_IN_DAEMON}Install and activate? [y/N] `);
  if (ok && risk.sensitive.length && !acceptUnreviewed) {
    ok = await io.confirm(`No person reviewed this plugin, and it asks for ${risk.sensitive.join(', ')}.\nAccept these permissions anyway? [y/N] `);
  }
  if (!ok) {
    await discard(io, tokens);
    throw new Stop('cancelled, nothing installed\n', 1);
  }
  const acknowledged = risk.sensitive.length > 0;
  // A bundle's children first, as the app does: the bundle then finds them installed.
  const results = [];
  for (const child of children) results.push(await confirmStaged(io, child.preview.token, `cannot install ${child.id}`, acknowledged));
  results.push(await confirmStaged(io, staged.preview.token, `cannot install ${spec}`, acknowledged));
  if (json) return io.out(JSON.stringify(results, null, 2) + '\n');
  for (const done of results) io.out(installedLine(done));
  if (results.some((done) => !done.ok)) throw new Stop('', 1);
}

async function outdated(args, io) {
  const json = takeSwitch(args, 'json');
  if (args.length) throw usage('outdated');
  const res = await request(io, 'GET', '/api/marketplace/updates');
  if (!res.ok) throw failure(res, 'cannot read the plugin updates');
  io.out(json ? JSON.stringify(res.body, null, 2) + '\n' : outdatedText(res.body));
}

/**
 * One update: staged by the daemon, shown, confirmed. `--yes` never covers a
 * version that asks for more than what was consented to (decision 13): that
 * one is asked in a terminal, or skipped.
 */
async function updateOne(io, id, yes) {
  const res = await request(io, 'POST', `/api/marketplace/updates/${encodeURIComponent(id)}/prepare`, {});
  if (!res.ok) throw failure(res, `cannot update ${id}`);
  const { from, to, diff, preview } = res.body;
  const added = surfaceText(diff?.added);
  const removed = surfaceText(diff?.removed);
  io.out(`${id}  ${from} → ${to}\n`);
  if (added) io.out(`  adds: ${added}\n`);
  if (removed) io.out(`  removes: ${removed}\n`);
  if (!preview?.installable) {
    await discard(io, [preview.token]);
    throw new Stop(`cannot update ${id}: the new version is refused (${preview?.blocked ?? 'not installable'})\n`, 1);
  }
  let ok;
  if (diff?.requiresConsent) {
    ok = await io.confirm(`  This version asks for more than you consented to.\n${RUNS_IN_DAEMON}Update ${id} to ${to}? [y/N] `);
  } else {
    ok = yes || await io.confirm(`Update ${id} to ${to}? [y/N] `);
  }
  if (!ok) {
    await discard(io, [preview.token]);
    return { id, from, to, updated: false };
  }
  const done = await confirmStaged(io, preview.token, `cannot update ${id}`);
  return { id, from, to, updated: done.ok === true, refused: done.refused ?? null };
}

async function update(args, io) {
  const json = takeSwitch(args, 'json');
  const yes = takeSwitch(args, 'yes');
  const all = takeSwitch(args, 'all');
  let ids;
  if (all) {
    if (args.length) throw usage('update');
    const res = await request(io, 'GET', '/api/marketplace/updates');
    if (!res.ok) throw failure(res, 'cannot read the plugin updates');
    ids = (Array.isArray(res.body?.items) ? res.body.items : []).map((item) => item.id);
    if (!ids.length) {
      if (json) return io.out('[]\n');
      return io.out(`every plugin from the catalog is up to date (channel ${res.body?.channel ?? 'stable'})\n`);
    }
  } else {
    ids = [onlyId(args, 'update')];
  }
  const results = [];
  let failed = false;
  for (const id of ids) {
    try {
      const result = await updateOne(io, id, yes);
      results.push(result);
      if (!json) {
        io.out(result.updated
          ? `${id} updated to ${result.to} — no restart\n`
          : result.refused ? `${id} ${result.to} installed but NOT loaded (${result.refused})\n` : `${id} left at ${result.from}\n`);
      }
      if (result.refused) failed = true;
    } catch (error) {
      if (!(error instanceof Stop) || !all) throw error;
      // `--all` goes on with the others: one refused update does not hold the rest back.
      io.err(error.message);
      results.push({ id, updated: false, error: error.message.trim() });
      failed = true;
    }
  }
  if (json) io.out(JSON.stringify(results, null, 2) + '\n');
  if (failed) throw new Stop('', 1);
}

async function rollback(args, io) {
  const json = takeSwitch(args, 'json');
  const yes = takeSwitch(args, 'yes');
  const id = onlyId(args, 'rollback');
  const listing = await request(io, 'GET', '/api/marketplace/updates');
  if (!listing.ok) throw failure(listing, `cannot roll ${id} back`);
  const plugin = (Array.isArray(listing.body?.plugins) ? listing.body.plugins : []).find((entry) => entry.id === id);
  if (!plugin) throw new Stop(`cannot roll ${id} back: it was not installed from the catalog\n`, 1);
  if (!plugin.rollback) throw new Stop(`cannot roll ${id} back: no previous version of it is kept\n`, 1);
  const ok = yes || await io.confirm(`Put ${id} ${plugin.rollback} back in place of ${plugin.version}? Its data and settings are kept. [y/N] `);
  if (!ok) throw new Stop('cancelled, nothing changed\n', 1);
  const res = await request(io, 'POST', `/api/marketplace/updates/${encodeURIComponent(id)}/rollback`, {});
  if (!res.ok) throw failure(res, `cannot roll ${id} back`);
  io.out(json
    ? JSON.stringify(res.body, null, 2) + '\n'
    : `${id} rolled back: ${res.body.from} → ${res.body.to}. ${res.body.from} is not brought back automatically.\n`);
}

const COMMANDS = { search, info, install, outdated, update, rollback };

/**
 * io: `httpRaw(method, path, body)` → `{ ok, status, body }` (throws when the
 * daemon is unreachable), `confirm(question)` → boolean, `api` (the daemon
 * address, for the message), `out`, `err`, `exit`.
 */
export async function cmdPluginCatalog(sub, argv, io) {
  try {
    await COMMANDS[sub]([...argv], io);
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    if (error.message) io.err(error.message);
    return io.exit(error.code);
  }
}
