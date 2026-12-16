/**
 * `/api/standalone-apps` — the `page` plugins a person may install as an app
 * of the system, and the apps they installed (contract in docs/PLUGINS.md,
 * "Standalone apps").
 *
 * Authentication, route by route:
 *
 *  - `GET /api/standalone-apps`: a person (a session of the app, or a paired
 *    device relaying one), who reads the plugins they may install and THEIR
 *    apps; or the daemon token (the CLI), which reads every app with its
 *    owner and no plugin to install, since it is nobody. Anything else: 401.
 *  - `POST /api/standalone-apps` (install), `PATCH /api/standalone-apps/:id`
 *    (rename, change the logo), `DELETE /api/standalone-apps/:id`
 *    (uninstall): a person, and the owner for an app. The daemon token, a
 *    mission or a plugin's token are refused (403): an app is a launcher on a
 *    person's system, which only that person decides. Another account's app
 *    answers 404, the same as an unknown one.
 *  - `POST /api/standalone-apps/logo-drafts` (three logos drawn by a text
 *    agent, for a plugin the person may install): a person only, like the
 *    writes; one request at a time per account. Nothing is stored: the
 *    person picks a draft, which then goes through `POST` or `PATCH`.
 *
 * Every body goes through a strict zod schema; a name must be a file name on
 * Windows, macOS and Linux (`format.ts`), a logo a checked PNG or SVG
 * (`logo.ts`). Every write publishes a `standalone_app` bus event carrying
 * its origin.
 */
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { apiError } from '../api-error.js';
import { bus } from '../bus.js';
import { loaderFromApp } from '../plugins/runtime.js';
import type { PluginManifest } from '../plugins/manifest.js';
import { forbidden, isPersonAuth, viewerFromRequest } from '../users/identity.js';
import { thirdPartyPluginVisible } from '../users/surfaces.js';
import { writeOriginFromRequest } from '../write-origin.js';
import {
  STANDALONE_APP_NAME_MAX, isStandaloneAppId, standaloneAppLink, standaloneAppNameProblem, standalonePagePath,
  standaloneWindowRoute,
} from './format.js';
import { STANDALONE_LOGO_MAX_CHARS, logoDataUrlProblem, pluginIconLogo } from './logo.js';
import {
  LOGO_DRAFT_DESCRIPTION_MAX, LOGO_DRAFT_STYLES, LOGO_DRAFT_SYSTEM_PROMPT, LOGO_DRAFT_TIMEOUT_MS, LogoDraftUnavailableError,
  logoDraftPrompt, parseLogoDrafts, runLogoDraftsWithMainAgent, type LogoDraftRunner,
} from './logo-drafts.js';
import { STANDALONE_APPS_PER_OWNER_MAX, StandaloneAppStore, sameAppName, type StandaloneApp } from './store.js';

/** What the routes read of an installed plugin: the loader's status, narrowed. */
export type StandalonePluginSource = {
  id: string;
  dir: string;
  state: string;
  manifest: Pick<PluginManifest, 'kind' | 'route' | 'label' | 'standalone'> | null;
};

export type StandaloneAppRoutesOptions = {
  store?: StandaloneAppStore;
  /** The installed plugins; the loader of the app by default. */
  plugins?: (req: Request) => readonly StandalonePluginSource[];
  /** The text agent that draws logo drafts; the main agent's backend by default. */
  logoDrafts?: LogoDraftRunner;
};

const nameSchema = z.string().max(STANDALONE_APP_NAME_MAX * 4).superRefine((name, ctx) => {
  const why = standaloneAppNameProblem(name);
  if (why) ctx.addIssue({ code: 'custom', message: why });
});
const logoSchema = z.string().max(STANDALONE_LOGO_MAX_CHARS).superRefine((logo, ctx) => {
  const why = logoDataUrlProblem(logo);
  if (why) ctx.addIssue({ code: 'custom', message: why });
});

const installBodySchema = z.strictObject({
  pluginId: z.string().regex(/^[a-z0-9@/._-]{1,214}$/),
  /** Absent: the plugin's `standalone.defaultName`. */
  name: nameSchema.optional(),
  /** Absent or `null`: the plugin's `standalone.icon`. */
  logo: logoSchema.nullable().optional(),
});

const updateBodySchema = z.strictObject({
  name: nameSchema.optional(),
  /** `null` puts the plugin's own icon back. */
  logo: logoSchema.nullable().optional(),
}).refine((body) => body.name !== undefined || body.logo !== undefined, 'nothing to change: give `name` or `logo`');

const logoDraftsBodySchema = z.strictObject({
  pluginId: z.string().regex(/^[a-z0-9@/._-]{1,214}$/),
  /** The name the dialog shows; absent or not a valid name: the plugin's `defaultName`. */
  name: z.string().max(STANDALONE_APP_NAME_MAX * 4).optional(),
  description: z.string().max(LOGO_DRAFT_DESCRIPTION_MAX).optional(),
  style: z.enum(LOGO_DRAFT_STYLES).optional(),
});

type EligiblePlugin = {
  pluginId: string;
  label: string;
  defaultName: string;
  pagePath: string;
  permissions: readonly string[];
  minSize: { width: number; height: number } | null;
  icon: string | null;
};

function invalid(res: Response, error: z.ZodError): void {
  const message = error.issues.map((i) => `${i.path.length ? i.path.join('.') : '<body>'}: ${i.message}`).join('; ');
  res.status(400).json(apiError('standalone_app_invalid', message));
}

/** A plugin that can be an app right now: active, a page, its block enabled. */
function eligibleManifest(source: StandalonePluginSource): (StandalonePluginSource & {
  manifest: Pick<PluginManifest, 'kind' | 'route' | 'label'> & { route: string; standalone: NonNullable<PluginManifest['standalone']> };
}) | null {
  const manifest = source.manifest;
  if (source.state !== 'active' || !manifest?.kind.includes('page') || !manifest.route || !manifest.standalone?.enabled) return null;
  return source as StandalonePluginSource & {
    manifest: Pick<PluginManifest, 'kind' | 'route' | 'label'> & { route: string; standalone: NonNullable<PluginManifest['standalone']> };
  };
}

function appView(app: StandaloneApp, available: boolean, withOwner: boolean) {
  return {
    id: app.id,
    pluginId: app.pluginId,
    name: app.name,
    logo: app.logo,
    createdAt: app.createdAt,
    updatedAt: app.updatedAt,
    link: standaloneAppLink(app.id),
    windowRoute: standaloneWindowRoute(app.id),
    /** False while the plugin is off, uninstalled or no longer offers the app: the launcher stays, the window says so. */
    available,
    ...(withOwner ? { ownerUserId: app.ownerUserId } : {}),
  };
}

function requirePerson(req: Request, res: Response): string | null {
  if (!req.auth) {
    res.status(401).json({ error: 'unauthorized' });
    return null;
  }
  if (!isPersonAuth(req.auth) || !req.auth.user) {
    forbidden(req, res, {
      kind: 'operator',
      reason: 'only a person signed in to the app may install, rename or uninstall a standalone app',
      hint: 'do it from the app, signed in with your account',
    });
    return null;
  }
  return req.auth.user.id;
}

function appIdOf(req: Request): string | null {
  const raw = req.params.id;
  return typeof raw === 'string' && isStandaloneAppId(raw) ? raw : null;
}

export function registerStandaloneAppRoutes(router: Router, opts: StandaloneAppRoutesOptions = {}): StandaloneAppStore {
  const store = opts.store ?? new StandaloneAppStore();
  const pluginsOf = opts.plugins ?? ((req: Request) => loaderFromApp(req.app)?.list() ?? []);

  const eligibleFor = (req: Request) => {
    const viewer = viewerFromRequest(req);
    return pluginsOf(req).flatMap((source) => {
      const ok = eligibleManifest(source);
      return ok && thirdPartyPluginVisible(viewer, ok.id) ? [ok] : [];
    });
  };

  const publish = (req: Request, event: 'installed' | 'updated' | 'uninstalled', app: StandaloneApp, changed: readonly ('name' | 'logo')[]) => {
    bus.publish({
      kind: 'standalone_app', event, appId: app.id, pluginId: app.pluginId, ownerUserId: app.ownerUserId,
      changed: [...changed], origin: writeOriginFromRequest(req),
    });
  };

  /** The owner's app behind `:id`, or a 404 already sent. */
  const ownedApp = (req: Request, res: Response, ownerUserId: string): StandaloneApp | null => {
    const id = appIdOf(req);
    const app = id ? store.get(id) : null;
    if (!app || app.ownerUserId !== ownerUserId) {
      res.status(404).json(apiError('standalone_app_unknown', 'unknown standalone app'));
      return null;
    }
    return app;
  };

  router.get('/api/standalone-apps', (req, res) => {
    if (!req.auth) { res.status(401).json({ error: 'unauthorized' }); return; }
    const person = isPersonAuth(req.auth) && req.auth.user ? req.auth.user.id : null;
    if (!person && req.auth.kind !== 'daemon-token') {
      forbidden(req, res, { kind: 'operator', reason: 'only a person signed in to the app, or the CLI, may list the standalone apps' });
      return;
    }
    const eligible = person ? eligibleFor(req) : [];
    const offered = new Set(pluginsOf(req).flatMap((source) => (eligibleManifest(source) ? [source.id] : [])));
    const apps = person ? store.ownedBy(person) : store.list();
    res.json({
      eligible: eligible.map((source): EligiblePlugin => ({
        pluginId: source.id,
        label: source.manifest.label ?? source.id,
        defaultName: source.manifest.standalone.defaultName,
        pagePath: standalonePagePath(source.manifest.route, source.manifest.standalone.route),
        permissions: source.manifest.standalone.permissions,
        minSize: source.manifest.standalone.minSize ?? null,
        icon: pluginIconLogo(source.dir, source.manifest.standalone.icon),
      })),
      apps: apps.map((app) => appView(app, offered.has(app.pluginId), !person)),
    });
  });

  router.post('/api/standalone-apps', (req, res) => {
    const owner = requirePerson(req, res);
    if (!owner) return;
    const parsed = installBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) { invalid(res, parsed.error); return; }
    const body = parsed.data;
    const plugin = eligibleFor(req).find((source) => source.id === body.pluginId);
    if (!plugin) {
      res.status(404).json(apiError('standalone_plugin_unknown', 'this plugin does not offer a standalone app'));
      return;
    }
    const mine = store.ownedBy(owner);
    if (mine.some((app) => app.pluginId === plugin.id)) {
      res.status(409).json(apiError('standalone_app_exists', 'this plugin is already installed as an app'));
      return;
    }
    if (mine.length >= STANDALONE_APPS_PER_OWNER_MAX) {
      res.status(409).json(apiError('standalone_app_limit', `at most ${STANDALONE_APPS_PER_OWNER_MAX} standalone apps per account`));
      return;
    }
    const name = body.name ?? plugin.manifest.standalone.defaultName;
    if (mine.some((app) => sameAppName(app.name, name))) {
      res.status(409).json(apiError('standalone_app_name_taken', 'another of your apps already has this name'));
      return;
    }
    const logo = body.logo ?? pluginIconLogo(plugin.dir, plugin.manifest.standalone.icon);
    const app = store.create({ pluginId: plugin.id, ownerUserId: owner, name, logo });
    publish(req, 'installed', app, []);
    res.status(201).json(appView(app, true, false));
  });

  const drafting = new Set<string>();
  const runDrafts = opts.logoDrafts ?? runLogoDraftsWithMainAgent;

  router.post('/api/standalone-apps/logo-drafts', async (req, res) => {
    const owner = requirePerson(req, res);
    if (!owner) return;
    const parsed = logoDraftsBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) { invalid(res, parsed.error); return; }
    const body = parsed.data;
    const plugin = eligibleFor(req).find((source) => source.id === body.pluginId);
    if (!plugin) {
      res.status(404).json(apiError('standalone_plugin_unknown', 'this plugin does not offer a standalone app'));
      return;
    }
    // Each request is a model run on the person's subscription: one at a time per account.
    if (drafting.has(owner)) {
      res.status(409).json(apiError('standalone_logo_busy', 'logos are already being drawn for this account'));
      return;
    }
    drafting.add(owner);
    try {
      const name = body.name !== undefined && !standaloneAppNameProblem(body.name) ? body.name : plugin.manifest.standalone.defaultName;
      const prompt = logoDraftPrompt({
        name, pluginLabel: plugin.manifest.label ?? plugin.id, description: body.description, style: body.style,
      });
      const drafts = parseLogoDrafts(await runDrafts(prompt, LOGO_DRAFT_SYSTEM_PROMPT, LOGO_DRAFT_TIMEOUT_MS));
      if (drafts.length === 0) {
        res.status(422).json(apiError('standalone_logo_unusable', 'the agent drew no logo that passes the checks'));
        return;
      }
      res.json({ drafts });
    } catch (error) {
      // The message can name a backend, a path or a model: the log keeps it, the person gets a code.
      console.warn(`[standalone-apps] logo drafts failed: ${error instanceof Error ? error.message : String(error)}`);
      if (error instanceof LogoDraftUnavailableError) {
        res.status(503).json(apiError('standalone_logo_unavailable', 'no agent can draw a logo on this Timon'));
      } else {
        res.status(502).json(apiError('standalone_logo_failed', 'the agent could not draw a logo'));
      }
    } finally {
      drafting.delete(owner);
    }
  });

  router.patch('/api/standalone-apps/:id', (req, res) => {
    const owner = requirePerson(req, res);
    if (!owner) return;
    const current = ownedApp(req, res, owner);
    if (!current) return;
    const parsed = updateBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) { invalid(res, parsed.error); return; }
    const body = parsed.data;
    if (body.name !== undefined && store.ownedBy(owner).some((app) => app.id !== current.id && sameAppName(app.name, body.name!))) {
      res.status(409).json(apiError('standalone_app_name_taken', 'another of your apps already has this name'));
      return;
    }
    const source = pluginsOf(req).find((p) => p.id === current.pluginId);
    const offered = source ? eligibleManifest(source) : null;
    let logo: string | null | undefined = body.logo;
    if (logo === null) logo = offered ? pluginIconLogo(offered.dir, offered.manifest.standalone.icon) : null;
    const changed = [
      ...(body.name !== undefined && body.name.normalize('NFC') !== current.name ? ['name' as const] : []),
      ...(logo !== undefined && logo !== current.logo ? ['logo' as const] : []),
    ];
    const app = changed.length ? store.update(current.id, { name: body.name, logo }) : current;
    if (!app) { res.status(404).json(apiError('standalone_app_unknown', 'unknown standalone app')); return; }
    if (changed.length) publish(req, 'updated', app, changed);
    res.json(appView(app, offered !== null, false));
  });

  router.delete('/api/standalone-apps/:id', (req, res) => {
    const owner = requirePerson(req, res);
    if (!owner) return;
    const current = ownedApp(req, res, owner);
    if (!current) return;
    const removed = store.remove(current.id);
    if (removed) publish(req, 'uninstalled', removed, []);
    res.status(204).end();
  });

  return store;
}
