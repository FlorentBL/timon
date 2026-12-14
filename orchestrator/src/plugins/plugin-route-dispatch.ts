/**
 * The routers a loaded plugin mounted under its own prefix
 * (`/api/plugins/<id>`), by plugin id: what the MCP relay hands a request for
 * a `plugin` MCP server to, in process (`mcp-relay-server.ts`).
 *
 * The very routers `ctx.router()` mounts on the daemon's app, behind the same
 * shell (the plugin's composition and visibility guards, its request identity,
 * the error handler): there is no second router. An entry leaves with the
 * plugin's fiber, so a plugin disabled, removed or reloaded is not reached
 * through a handler of its former life.
 *
 * A leaf (express types only): `mcp.ts` asks it whether a plugin is loaded
 * without pulling the plugin layer in.
 */
import type { NextFunction, Request, Response } from 'express';

export type PluginRouteHandler = (req: Request, res: Response, next: NextFunction) => void;

/** A plugin's routers and the prefix they are mounted under (`/api/plugins/<id>`). */
export type PluginRouteDispatcher = { prefix: string; handle: PluginRouteHandler };

const routers = new Map<string, PluginRouteHandler[]>();
const prefixes = new Map<string, string>();

/** Registers one router of `pluginId`, mounted under `prefix`; returns what removes it. */
export function registerPluginRouteHandler(pluginId: string, prefix: string, handler: PluginRouteHandler): () => void {
  const list = routers.get(pluginId) ?? [];
  list.push(handler);
  routers.set(pluginId, list);
  prefixes.set(pluginId, prefix);
  return () => {
    const current = routers.get(pluginId);
    if (!current) return;
    const next = current.filter((h) => h !== handler);
    if (next.length) routers.set(pluginId, next);
    else { routers.delete(pluginId); prefixes.delete(pluginId); }
  };
}

/** Whether `pluginId` is loaded and serves routes of its own right now. */
export function pluginServesRoutes(pluginId: string): boolean {
  return (routers.get(pluginId)?.length ?? 0) > 0;
}

/**
 * The plugin's routers chained in mounting order, as Express tries them: each
 * one that does not answer passes to the next; `next` once none did. `null`
 * when the plugin serves no route (not loaded, disabled, removed).
 */
export function pluginRouteDispatcher(pluginId: string): PluginRouteDispatcher | null {
  const list = routers.get(pluginId);
  const prefix = prefixes.get(pluginId);
  if (!list?.length || prefix === undefined) return null;
  const chain = [...list];
  const handle: PluginRouteHandler = (req, res, next) => {
    const step = (index: number, err?: unknown): void => {
      if (err !== undefined && err !== null) { next(err as Parameters<NextFunction>[0]); return; }
      const handler = chain[index];
      if (!handler) { next(); return; }
      handler(req, res, (e?: unknown) => step(index + 1, e));
    };
    step(0);
  };
  return { prefix, handle };
}

/** Tests: forget every registration. */
export function resetPluginRouteHandlersForTest(): void {
  routers.clear();
  prefixes.clear();
}
