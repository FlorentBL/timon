/**
 * The switch of the MCP access for outside AI apps: `/mcp`, its OAuth 2.1
 * server (`oauth-routes.ts`) and the address the MCP page shows. Off by
 * default, set from the environment or `timon.config.json` only (a hidden
 * setting, `settings.ts`), because outside clients cannot connect yet.
 *
 * Off, every path of the feature answers 404 before any credential is read,
 * so nothing is registered, stored or revealed, and the protected resource
 * metadata does not exist. `/api/remote-mcp` predates the feature: it keeps
 * answering the mission tokens plugins hand out (`tokens.ts`), and only those.
 */
import type { Request, Response } from 'express';
import { settingBool } from '../settings.js';

export const REMOTE_MCP_SETTING = 'TIMON_REMOTE_MCP';

export function remoteMcpEnabled(): boolean {
  return settingBool(REMOTE_MCP_SETTING) === true;
}

// Case-insensitive with an optional trailing slash, like Express matches
// routes: every spelling a route would answer is caught here.
const FEATURE_PATH_RE = new RegExp([
  String.raw`^\/mcp\/?$`,
  String.raw`^\/\.well-known\/oauth-(?:protected-resource|authorization-server)(?:\/.*)?$`,
  String.raw`^\/oauth(?:\/.*)?$`,
  String.raw`^\/api\/remote-access(?:\/.*)?$`,
].join('|'), 'i');

/** A path served only while the switch is on (`/api/remote-mcp` is not one). */
export function isRemoteMcpFeaturePath(path: string): boolean {
  return FEATURE_PATH_RE.test(path);
}

/**
 * Answers 404 and returns `true` when the switch is off and the request is
 * for the feature; `false` lets it through.
 */
export function refuseWhileRemoteMcpOff(req: Request, res: Response): boolean {
  if (remoteMcpEnabled() || !isRemoteMcpFeaturePath(req.path)) return false;
  res.status(404).json({ error: 'not found' });
  return true;
}
