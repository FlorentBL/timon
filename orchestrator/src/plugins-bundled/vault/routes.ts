/**
 * Module `vault` — access to the knowledge vaults (graph, disc, notes) and
 * their declaration.
 *
 * Reads take an optional `?vault=<id>` (`all` = every vault side by side;
 * absent = the first one). Declaring, removing or re-filtering a vault changes
 * which folders agents may be pointed at, so those routes are for a person at
 * the screen with `settings:write`, never for the daemon token.
 */
import { z } from 'zod';
import type { Request, Response, Router } from 'express';
import {
  DEFAULT_VAULT_EXCLUDES,
  addVault,
  configuredVaults,
  declaredVaults,
  removeVault,
  setVaultExcludes,
} from '../../vault-root.js';
import { getVaultDisc } from '../../vault-disc.js';
import { getVaultGraph, getVaultNote } from '../../vault-graph.js';
import { apiError } from '../../api-error.js';
import { isPersonAuth, rejectIfDenied } from '../../users/identity.js';

const addSchema = z.object({
  name: z.string().max(80).optional(),
  path: z.string().min(1).max(4096),
  exclude: z.array(z.string().max(500)).max(200).optional(),
});
const excludeSchema = z.object({ exclude: z.array(z.string().max(500)).max(200) });

function vaultParam(req: Request): string | undefined {
  return typeof req.query.vault === 'string' && req.query.vault ? req.query.vault : undefined;
}

function summaries() {
  const reachable = new Map(configuredVaults().map((v) => [v.id, v]));
  return declaredVaults().map((v) => {
    const live = reachable.get(v.id);
    return {
      id: v.id,
      name: v.name,
      path: v.path,
      exclude: live?.exclude ?? v.exclude ?? [...DEFAULT_VAULT_EXCLUDES],
      reachable: Boolean(live),
    };
  });
}

/** A vault write: a person at the screen who may write settings. */
function guardWrite(req: Request, res: Response): boolean {
  if (!isPersonAuth(req.auth)) {
    res.status(401).json({ error: 'unauthorized' });
    return false;
  }
  return !rejectIfDenied(req, res, 'settings:write');
}

export function registerRoutes(app: Router): void {
  app.get('/api/vault/graph', (req, res) => {
    res.json({
      ...getVaultGraph(vaultParam(req)),
      configured: configuredVaults().length > 0,
      vaults: summaries(),
    });
  });

  app.get('/api/vault/disc', (req, res) => {
    res.json(getVaultDisc(vaultParam(req)));
  });

  app.get('/api/vault/note', (req, res) => {
    const id = typeof req.query.id === 'string' ? req.query.id : '';
    if (!id) {
      res.status(400).json(apiError('vault_note_id_required', 'id required'));
      return;
    }
    const note = getVaultNote(id, vaultParam(req));
    if (!note) {
      res.status(404).json(apiError('vault_note_not_found', 'note not found'));
      return;
    }
    res.json(note);
  });

  app.get('/api/vault/vaults', (_req, res) => {
    res.json({ vaults: summaries(), defaultExclude: [...DEFAULT_VAULT_EXCLUDES] });
  });

  app.post('/api/vault/vaults', (req, res) => {
    if (!guardWrite(req, res)) return;
    const parsed = addSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(apiError('vault_invalid', 'a vault needs a path'));
      return;
    }
    const out = addVault(parsed.data);
    if (!out.ok) {
      res.status(400).json(apiError('vault_path_refused', out.error, { detail: out.error }));
      return;
    }
    res.status(201).json({ vault: out.vault, vaults: summaries() });
  });

  app.delete('/api/vault/vaults/:id', (req, res) => {
    if (!guardWrite(req, res)) return;
    const out = removeVault(req.params.id ?? '');
    if (!out.ok) {
      res.status(404).json(apiError('vault_not_found', out.error));
      return;
    }
    res.json({ vaults: summaries() });
  });

  app.put('/api/vault/vaults/:id/exclude', (req, res) => {
    if (!guardWrite(req, res)) return;
    const parsed = excludeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(apiError('vault_invalid', 'exclude must be a list of folders'));
      return;
    }
    const out = setVaultExcludes(req.params.id ?? '', parsed.data.exclude);
    if (!out.ok) {
      res.status(404).json(apiError('vault_not_found', out.error));
      return;
    }
    res.json({ vaults: summaries() });
  });
}
