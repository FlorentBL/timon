/**
 * Chromium opens at most six HTTP/1.1 connections per host, counted across
 * every page of a session. The interface is served over plain HTTP/1.1 and each
 * live page holds its event streams as long as it lives, hidden ones included:
 * with a few windows the six are all streams, and every further request waits
 * for ever. Electron's `ignore-connections-limit` lifts the cap for the hosts it
 * names, matched on the host alone (any port, any session): the interface's own
 * and nothing else. Read when a session is created, so set before `ready`.
 */
export function liftConnectionLimit(commandLine: Pick<Electron.CommandLine, 'appendSwitch'>, origin: string): string | null {
  // An address no page could load (a bare IPv6 host) is reported by the startup, not here.
  if (!URL.canParse(origin)) return null;
  const host = new URL(origin).hostname;
  commandLine.appendSwitch('ignore-connections-limit', host);
  return host;
}
