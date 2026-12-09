// What the person decided about autonomous agents, kept in this Chrome (chrome.storage.local), never on the daemon:
// the daemon is told how things stand (presence) but cannot change them. Autonomous agents are ON until the person switches them
// off (nothing stored = never set = on; an explicit false is kept); javascript_exec, "ask" and the blocked sites start empty.

export const KEYS = {
  enabled: 'timon.agents.enabled',
  paused: 'timon.agents.paused',
  ask: 'timon.agents.ask',
  javascript: 'timon.agents.javascript',
  blocked: 'timon.agents.blocked',
  approved: 'timon.agents.approved',
  label: 'timon.agents.label',
  account: 'timon.agents.account',
  instance: 'timon.agents.instance',
  profileKey: 'timon.agents.profile_key',
  // Whether this profile shares the mode, the questions, javascript and the blocked sites with the person's other profiles.
  shared: 'timon.agents.shared',
  sharedRev: 'timon.agents.shared_rev',
  sharedLast: 'timon.agents.shared_last',
};

export const LABEL_MAX = 100;
export const ACCOUNT_MAX = 200;

/** A host name the person typed or pasted ("https://www.Example.com/x" -> "example.com"), or null. */
export function normalizeSite(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  try {
    const host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`).hostname.toLowerCase().replace(/^www\./, '');
    return host.includes('.') || host === 'localhost' ? host : null;
  } catch {
    return null;
  }
}

/** The settings as the rest of the code reads them, with the defaults of a person who changed nothing. */
export async function loadSettings(area = chrome.storage.local) {
  const stored = await area.get(Object.values(KEYS));
  let instance = stored[KEYS.instance];
  if (typeof instance !== 'string') {
    instance = crypto.randomUUID().slice(0, 4);
    await area.set({ [KEYS.instance]: instance });
  }
  // A random key that identifies this profile to the daemon: Chrome writes it to this extension's storage folder, where the
  // daemon finds it, which tells it which browser profile folder this is (so it can open the profile when it is closed).
  let profileKey = stored[KEYS.profileKey];
  if (typeof profileKey !== 'string' || !/^timon-[\w-]{16,90}$/.test(profileKey)) {
    profileKey = `timon-${crypto.randomUUID()}`;
    await area.set({ [KEYS.profileKey]: profileKey });
  }
  const label = typeof stored[KEYS.label] === 'string' && stored[KEYS.label].trim() ? stored[KEYS.label].trim().slice(0, LABEL_MAX) : `Chrome ${instance}`;
  return {
    profileKey,
    // Never set is on; only an explicit false (the person switched it off) is off.
    enabled: stored[KEYS.enabled] !== false,
    paused: stored[KEYS.paused] === true,
    // On unless the person said "this profile is its own".
    shared: stored[KEYS.shared] !== false,
    ask: stored[KEYS.ask] === true,
    javascript: stored[KEYS.javascript] === true,
    blocked: isRecord(stored[KEYS.blocked]) ? stored[KEYS.blocked] : {},
    approved: isRecord(stored[KEYS.approved]) ? stored[KEYS.approved] : {},
    label,
    account: typeof stored[KEYS.account] === 'string' && stored[KEYS.account].trim() ? stored[KEYS.account].trim().slice(0, ACCOUNT_MAX) : null,
  };
}

const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export const saveSetting = (key, value, area = chrome.storage.local) => area.set({ [key]: value });
