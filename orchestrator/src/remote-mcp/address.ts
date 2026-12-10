/**
 * Where this Timon can be reached by an outside MCP client, and where the
 * person approving that client signs in.
 *
 * Two questions with one source of facts (the config and `tailscale serve`):
 *  - `mcpAddress()`: the one address the MCP page shows to copy;
 *  - `consentAppOrigin()`: the web app a browser is sent to when an
 *    authorization starts on the daemon's own address (the consent page needs
 *    the person's session, which lives on the web app).
 *
 * Nothing here publishes anything: `tailscale serve` is run by the existing
 * Machines flow (`tailnet-publish.ts`), and never `funnel`.
 */
import type { Request } from 'express';
import { isIP } from 'node:net';
import { config } from '../config/load.js';
import { hostnameOfHeader } from '../http-host.js';
import { resolve as resolveSetting } from '../settings.js';
import { tailscaleReport, type ServeHandler } from '../web-access.js';
import { MCP_PATH } from './auth.js';

const LOOPBACK_TARGETS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]']);
const DEFAULT_APP_URL = 'http://timon.localhost';

export type McpAddressSource = 'tailnet' | 'public';

export type McpAddress = {
  /** The address to paste in an outside client, `null` when none is known. */
  url: string | null;
  source: McpAddressSource | null;
  /** The daemon on this machine: for a client running here (an editor, a CLI). */
  localUrl: string;
};

function originOf(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    return url.origin;
  } catch { return null; }
}

/** The app URL an administrator set on purpose (same rule as the MCP-connector OAuth return, TIM-0165). */
function explicitAppOrigin(): string | null {
  const setting = resolveSetting('TIMON_PUBLIC_APP_URL');
  if (!setting || setting.source === 'default') return null;
  return originOf(String(setting.value).trim());
}

/** A public https address, not a name only this machine resolves. */
function publicHttpsOrigin(raw: string | null): string | null {
  const origin = raw ? originOf(raw) : null;
  if (!origin || !origin.startsWith('https://')) return null;
  const host = new URL(origin).hostname;
  if (host === 'localhost' || host.endsWith('.localhost') || isIP(host.replace(/^\[|\]$/g, '')) !== 0) return null;
  return origin;
}

/** The configured public address of the web app (reverse proxy, Cloudflare Tunnel). */
function configuredPublicOrigin(): string | null {
  const configured = config().app.publicUrl;
  return publicHttpsOrigin(explicitAppOrigin()) ?? (configured === DEFAULT_APP_URL ? null : publicHttpsOrigin(configured));
}

/** A root `tailscale serve` handler forwarding to `port` on the loopback, as its https origin. */
function tailnetOriginFor(handlers: readonly ServeHandler[], port: number): string | null {
  for (const handler of handlers) {
    if (handler.host.includes('/')) continue;
    let target: URL;
    let vhost: URL;
    try {
      target = new URL(handler.target);
      vhost = new URL(`https://${handler.host}`);
    } catch { continue; }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') continue;
    if (!LOOPBACK_TARGETS.has(target.hostname) || target.port !== String(port)) continue;
    return vhost.origin;
  }
  return null;
}

function serveHandlers(): ServeHandler[] {
  try { return tailscaleReport().serve; } catch { return []; }
}

/**
 * The web app's tailnet address first (the consent page is then on the same
 * origin as the session), the daemon's own next (published by Machines), then
 * the configured public address.
 */
export function mcpAddress(handlers: readonly ServeHandler[] = serveHandlers()): McpAddress {
  const cfg = config();
  const localUrl = `http://127.0.0.1:${cfg.daemon.listen.port}${MCP_PATH}`;
  const tailnet = tailnetOriginFor(handlers, cfg.app.listen.port) ?? tailnetOriginFor(handlers, cfg.daemon.listen.port);
  if (tailnet) return { url: `${tailnet}${MCP_PATH}`, source: 'tailnet', localUrl };
  const published = configuredPublicOrigin();
  if (published) return { url: `${published}${MCP_PATH}`, source: 'public', localUrl };
  return { url: null, source: null, localUrl };
}

function requestHostname(req: Request): string | null {
  const host = req.headers.host;
  return typeof host === 'string' ? hostnameOfHeader(host) : null;
}

/**
 * The web app a browser that reached the daemon's own `/oauth/authorize` is
 * sent to. Only addresses the daemon knows its app under — never one read
 * from the request — so the redirect cannot be pointed elsewhere:
 *  1. the app URL an administrator set on purpose;
 *  2. on a tailnet name, the app published on that same name;
 *  3. on the loopback, the app on this machine;
 *  4. the configured public address.
 * `null` when none fits: the daemon then says where to approve instead.
 */
export function consentAppOrigin(req: Request, handlers?: readonly ServeHandler[]): string | null {
  const explicit = explicitAppOrigin();
  if (explicit) return explicit;
  const cfg = config();
  const hostname = requestHostname(req);
  if (hostname?.endsWith('.ts.net')) {
    const app = tailnetOriginFor(handlers ?? serveHandlers(), cfg.app.listen.port);
    if (app && new URL(app).hostname === hostname) return app;
  }
  const loopback = hostname !== null && (hostname === 'localhost' || hostname.endsWith('.localhost')
    || (isIP(hostname) !== 0 && (hostname.startsWith('127.') || hostname === '::1')));
  if (loopback) {
    if (cfg.app.enabled) return `http://localhost:${cfg.app.listen.port}`;
    return originOf(cfg.app.publicUrl);
  }
  return configuredPublicOrigin();
}
