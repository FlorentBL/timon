/**
 * Module `@timon/backends` — catalogue of the LLM backends.
 * Tier `core`: without a backend, no mission can be launched.
 *
 * Routes extracted verbatim from `index.ts` (step 1.4). The Ollama Cloud proxy that used to sit here
 * had no caller and belonged to no provider: it went with the volet 5e migration.
 */
import type { Router } from 'express';
import { unlistedReasoningLevels } from '../../backends/catalog.js';
import { externallyManaged } from '../../backends/externally-managed.js';
import { catalogFor } from './account-routes.js';

export function registerRoutes(app: Router): void {
  // Account instances are filtered by the caller's access list (TODO #52).
  app.get('/api/backends/catalog', (req, res) => {
    const catalog = catalogFor(req);
    // For the selectors of the web client, which resolve a versioned slug's
    // family themselves.
    // `externallyManaged` is for the screens too: what they say when such a CLI is signed out.
    const backends = catalog.backends.map((entry) => {
      const unlisted = unlistedReasoningLevels(entry);
      return {
        ...entry,
        ...(unlisted ? { unlistedReasoningLevels: unlisted } : {}),
        ...(externallyManaged(entry.id) ? { externallyManaged: true } : {}),
      };
    });
    res.json({ ...catalog, backends });
  });
}
