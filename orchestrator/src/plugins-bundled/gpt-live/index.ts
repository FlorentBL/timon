/**
 * Module `@timon/gpt-live` — the OpenAI GPT-Live voice layer of the chat.
 *
 * GPT-Live only carries the spoken conversation. It runs in CLIENT delegation
 * mode: every time it needs an answer it hands the turn back to the browser,
 * which posts the user's words to the mission as an ordinary message. The
 * mission's own agent (its backend, tools, cwd, history) stays the brain; the
 * voice model never replaces it.
 *
 * The daemon's share is small on purpose: it holds the API key (read from the
 * secrets vault, never sent to the browser) and trades the browser's WebRTC
 * offer for OpenAI's answer. Audio then flows browser ↔ OpenAI directly.
 *
 * Off by default (`TIMON_GPT_LIVE_ENABLED`): with an API key it is billed per
 * minute rather than on a CLI subscription.
 *
 * Experimental second source (`TIMON_GPT_LIVE_SOURCE=codex`, `codex/`): the
 * same session opened by the Codex CLI on the caller's ChatGPT sign-in. The
 * daemon then holds one `codex app-server` process for the length of the call.
 */
import type { Context } from '@deepseek-ai/cordis';
import { join } from 'node:path';
import type { ModuleManifest } from '../../kernel/registry.js';
import { TIMON_HOME } from '../../paths.js';
import { followTurnEnds } from './codex/answer.js';
import { createCodexVoice, hostCodexLauncher } from './codex/calls.js';
import { codexAuthFile } from './codex/home.js';
import { registerCodexRoutes } from './codex/routes.js';
import { registerRoutes } from './routes.js';

export const manifest: ModuleManifest = {
  name: '@timon/gpt-live',
  tier: 'opt',
  inject: ['http'],
};

export const name = manifest.name;
export const inject = manifest.inject;

export function apply(ctx: Context): void {
  const router = ctx.http.router();
  registerRoutes(router);
  const voice = createCodexVoice({
    launcher: hostCodexLauncher(),
    authFile: codexAuthFile,
    homeRoot: join(TIMON_HOME, 'voice-runs'),
  });
  registerCodexRoutes(router, voice);
  // Module turned off or daemon stopping: no call keeps its process.
  ctx.effect(() => () => voice.dispose());
  // The end of a turn takes its answer to a voice call that waits for it.
  ctx.effect(() => followTurnEnds(voice));
}
