/**
 * The models THIS machine's Codex CLI offers, asked of the CLI itself (`codex debug models`).
 *
 * `models_cache.json` (`models-cache.js`) is only a side effect of the CLI: it writes it in its own
 * `CODEX_HOME` after fetching the account's list. Timon's missions run with a `CODEX_HOME` of
 * their own, so the host's file is only as fresh as the last time the person ran `codex` by
 * hand, and the CLI never writes it at all on an API key sign-in (it serves the list bundled in
 * its binary instead). Without the file the catalogue fell back on the profile's frozen list, and
 * models the CLI already offered (GPT-6.1, GPT-6.2) did not appear in Timon.
 *
 * `codex debug models` prints the catalogue the CLI itself works from, in the cache's schema: on a
 * ChatGPT sign-in it fetches the account's list and rewrites the host's cache (the catalogue then
 * reads it on its next look), on an API key it prints the bundled list. A CLI too old to have the
 * command, or one that fails, is no answer: the catalogue keeps what it had.
 *
 * The probe only runs for the product's own `codex` profile: a provider the person added speaks the
 * same dialect towards another endpoint, whose models have nothing to do with OpenAI's list.
 */
import { CODEX_PROFILE } from './profile.js';
import { parseCodexModels } from './models-cache.js';
/** The account's list comes over the network on a ChatGPT sign-in: generous, but bounded. */
const PROBE_TIMEOUT_MS = 30_000;
/** About 800 KB for a dozen models today (each carries its prompt templates). */
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const OUTPUT_QUIET_MS = 100;
const OUTPUT_DRAIN_MAX_MS = 2_000;
/**
 * @param {import('@timon-ai/sdk/provider').ProviderServices} services
 * @param {string} binaryName the declared name of the CLI (`provider.binaries`)
 * @param {Record<string, string | undefined>} [hostEnv] the daemon's environment (a test hands its own)
 */
export function createCodexModels(services, binaryName, hostEnv = process.env) {
    /**
     * Resolves to the models the CLI lists (`visibility: list`), with their levels and window.
     * Rejects when it cannot tell; the catalogue then keeps serving what it had.
     *
     * @param {{ id?: string, env?: Record<string, string> }} profile
     */
    async function discover(profile) {
        if (profile?.id !== CODEX_PROFILE.id)
            throw new Error('only the codex profile lists the CLI\'s models');
        // A suite that boots the providers must neither run the developer's CLI nor reach their account.
        if (hostEnv['NODE_TEST_CONTEXT'])
            throw new Error('the CLI is not asked under the test runner');
        const codexHome = hostEnv['CODEX_HOME'];
        // The CLI must answer from the home whose cache the catalogue reads.
        const env = { ...(profile.env ?? {}), ...(codexHome ? { CODEX_HOME: codexHome } : {}) };
        const output = await run(['debug', 'models'], env);
        let parsed;
        try {
            parsed = parseCodexModels(JSON.parse(output));
        }
        catch {
            parsed = null;
        }
        if (!parsed)
            throw new Error('codex debug models printed no model catalogue');
        const seen = new Set();
        const listed = parsed
            .filter((model) => model.visibility === 'list' && !seen.has(model.slug) && seen.add(model.slug))
            .map((model) => ({
                slug: model.slug,
                ...(model.levels?.length ? { supportedReasoningLevels: [...new Set(model.levels)] } : {}),
                ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
            }));
        if (listed.length === 0)
            throw new Error('codex debug models listed no visible model');
        return listed;
    }
    /** Runs the CLI to its end and returns what it printed on stdout. */
    async function run(args, env) {
        const conversation = await services.binary.converse(binaryName, args, { env, timeoutMs: PROBE_TIMEOUT_MS });
        const chunks = [];
        let size = 0;
        let overflow = false;
        let lastChunkAt = Date.now();
        const stopListening = conversation.onData((chunk) => {
            lastChunkAt = Date.now();
            size += chunk.byteLength;
            if (size > MAX_OUTPUT_BYTES) {
                overflow = true;
                void conversation.stop();
                return;
            }
            chunks.push(Buffer.from(chunk));
        });
        const { code } = await conversation.exited;
        // The process's exit can be reported before the last of its stdout is read: wait for the pipe
        // to fall quiet (a truncated document fails to parse anyway, and the next look asks again).
        const exitedAt = Date.now();
        while (Date.now() - lastChunkAt < OUTPUT_QUIET_MS && Date.now() - exitedAt < OUTPUT_DRAIN_MAX_MS)
            await new Promise((resolve) => setTimeout(resolve, OUTPUT_QUIET_MS));
        stopListening();
        await conversation.stop();
        if (overflow)
            throw new Error('codex debug models printed more than expected');
        if (code !== 0)
            throw new Error(`codex debug models exited (${code ?? 'signal'})`);
        return Buffer.concat(chunks).toString('utf8');
    }
    return { discover };
}
