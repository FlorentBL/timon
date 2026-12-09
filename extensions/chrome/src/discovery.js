// Finding Timon on this computer, for the welcome screen of an extension installed on its own. No chrome.* here, so node --test
// can run it. The daemon answers `GET /api/chrome-extension/hello` with `{ product: 'timon', pairing: true }` to anyone on the
// loopback; nothing secret is read or sent. The ports are two ranges around the defaults of a normal install (daemon 3000, web
// app 3100), because a second install, or a port already taken, moves the daemon a few ports up (3001, 3010...); and the address
// the person may have configured. The web app relays this route to its daemon, which then answers `pairing: false`: a local
// pairing cannot go through the relay, so that answer is not taken for Timon and the daemon's own port must be found.

const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
export const DEFAULT_PORTS = [...range(3000, 3020), ...range(3100, 3120)];
const HOSTS = ['127.0.0.1', 'localhost'];
export const PROBE_TIMEOUT_MS = 1500;

/** The addresses to try, most likely first and without repeats: the configured one, then each default port. */
export function candidateOrigins(configured, normalize) {
  const list = [];
  const first = configured ? normalize(configured) : null;
  if (first) list.push(first);
  for (const port of DEFAULT_PORTS) list.push(`http://${HOSTS[0]}:${port}`);
  return [...new Set(list)];
}

/** Whether a probe answer is Timon's. */
export const isHello = (body) => body !== null && typeof body === 'object' && body.product === 'timon' && body.pairing === true;

/**
 * The first candidate (in order) that answers like Timon, or null. All are tried at once so a closed port never makes the
 * welcome screen wait for each in turn, and the answer comes as soon as a candidate replies and every one before it has failed:
 * the priority of the list is kept without waiting for the slower ports. `fetchImpl(url, { signal })` is the browser's fetch in
 * the extension, a fake in tests.
 */
export function findTimon(candidates, { fetchImpl = fetch, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    const results = new Array(candidates.length).fill(undefined);
    const settle = () => {
      for (let i = 0; i < results.length; i++) {
        if (results[i] === undefined) return; // a candidate with more priority is still pending
        if (results[i] !== null) return resolve(results[i]);
      }
      resolve(null);
    };
    if (!candidates.length) return resolve(null);
    candidates.forEach(async (origin, i) => {
      try {
        const res = await fetchImpl(`${origin}/api/chrome-extension/hello`, { signal: AbortSignal.timeout(timeoutMs) });
        results[i] = res.ok && isHello(await res.json()) ? origin : null;
      } catch { results[i] = null; }
      settle();
    });
  });
}
