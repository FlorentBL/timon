// Settings shared between the person's Chrome profiles. The choice stays here, in the extension: the daemon only remembers what
// the person decided in one profile, so a profile newly paired starts from it and a change reaches the others. Nothing here is
// ever started by an agent (the daemon route takes the extension's own token and nothing else).
//
// Shared: the mode (on/off), "ask before each new site", javascript_exec, the blocked sites.
// Not shared: Timon's pause, the sites approved, the profile's name and account. A profile may be its own (KEYS.shared).
import { KEYS, loadSettings } from './settings.js';

/** What travels: the four settings, in a stable form so two equal states compare equal. */
export function sharedOf(settings) {
  const blocked = {};
  for (const site of Object.keys(settings.blocked ?? {}).sort()) {
    const entry = settings.blocked[site] ?? {};
    blocked[site] = {
      ...(typeof entry.agent === 'string' ? { agent: entry.agent.slice(0, 64) } : {}),
      ...(typeof entry.at === 'string' ? { at: entry.at.slice(0, 40) } : {}),
    };
  }
  return { enabled: settings.enabled !== false, ask: settings.ask === true, javascript: settings.javascript === true, blocked };
}

export const sameShared = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The storage writes that make this profile hold `remote`. */
export function writesOf(remote) {
  return {
    [KEYS.enabled]: remote.enabled !== false,
    [KEYS.ask]: remote.ask === true,
    [KEYS.javascript]: remote.javascript === true,
    [KEYS.blocked]: remote.blocked && typeof remote.blocked === 'object' ? remote.blocked : {},
  };
}

const isDefault = (s) => s.enabled && !s.ask && !s.javascript && Object.keys(s.blocked).length === 0;

/**
 * `api`: { get(conn) -> { rev, settings | null }, put(conn, settings) -> { rev } }. `area`: chrome.storage.local.
 * Both directions are quiet when nothing changed, so applying what the daemon said never writes it back.
 */
export function createSharedSettings({ api, loadConnection, area }) {
  let chain = Promise.resolve();
  // Pulls and pushes run one after the other: a pull must not overwrite a change a push is about to send.
  const serial = (job) => { chain = chain.then(job, job); return chain; };

  async function pullNow() {
    const conn = await loadConnection();
    if (!conn) return false;
    const local = await loadSettings(area);
    if (!local.shared) return false;
    const stored = await area.get(KEYS.sharedRev);
    const knownRev = Number.isInteger(stored[KEYS.sharedRev]) ? stored[KEYS.sharedRev] : 0;
    const remote = await api.get(conn);
    if (!remote.settings) {
      // Nobody shared anything yet: this profile's own choices, if it made any, become the person's.
      const mine = sharedOf(local);
      if (!isDefault(mine)) await pushValues(conn, mine);
      return false;
    }
    if (remote.rev <= knownRev) return false;
    const incoming = sharedOf(remote.settings);
    // Remembered BEFORE the writes: the storage listener that follows sees nothing to send.
    await area.set({ [KEYS.sharedLast]: JSON.stringify(incoming), [KEYS.sharedRev]: remote.rev });
    await area.set(writesOf(incoming));
    return true;
  }

  async function pushValues(conn, values) {
    const result = await api.put(conn, values);
    await area.set({ [KEYS.sharedLast]: JSON.stringify(values), [KEYS.sharedRev]: result.rev });
  }

  async function pushNow() {
    const conn = await loadConnection();
    if (!conn) return false;
    const local = await loadSettings(area);
    if (!local.shared) return false;
    const mine = sharedOf(local);
    const last = (await area.get(KEYS.sharedLast))[KEYS.sharedLast];
    if (last === JSON.stringify(mine)) return false;
    await pushValues(conn, mine);
    return true;
  }

  const quiet = (job) => serial(job).catch(() => false);
  return { pull: () => quiet(pullNow), push: () => quiet(pushNow) };
}
