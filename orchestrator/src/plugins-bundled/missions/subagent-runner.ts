import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { getBackend, type BuildSpawnOpts, type ImageAttachment } from '../../backends/index.js';
import { createLineSplitter } from '../../backends/engine/line-splitter.js';
import { closeLaunchSeal, openLaunchSeal } from '../../backends/launch-seal.js';
import { assertSpawnPinned, buildSealedSpawn } from '../../backends/sealed-spawn.js';
import { disposeProviderScratch } from '../../backends/provider-scratch.js';
import { backendRunsMinimalPrompt } from '../../backends/registry.js';
import { getHost } from '../../host/index.js';
import { recordOneShotProcess } from '../../mission-fence-state.js';
import { rateLimitFromEvent } from '../../rate-limit.js';
import { systemEnv } from '../../secrets/env.js';

export type PromptInput = {
  backend: string;
  model: string;
  prompt: string;
  instructions: string;
  images?: ImageAttachment[];
  outputSchema?: Record<string, unknown>;
  maxOutputTokensPerRequest?: number;
};

export type PromptResult = {
  text: string;
  usage: { input_tokens: number | null; output_tokens: number | null; cache_read_input_tokens: number | null; cache_creation_input_tokens: number | null };
};

export class SubagentError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

export const quotaRefused = () => new SubagentError(429, 'subagent_quota', 'The selected subscription has reached its usage limit.');

function failed(): SubagentError {
  return new SubagentError(502, 'subagent_failed', 'The subscription CLI failed to complete the prompt.');
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export const MAX_SUBAGENT_OUTPUT_CHARS = 32_768;

/** Claude Code's closing notice, "API Error: Claude's response exceeded the 10 output token maximum. …". */
const OUTPUT_TOKEN_MAXIMUM = /\bexceeded the \d+ output token maximum\b/i;

/**
 * Whether this event says the CLI stopped on its per-request output cap.
 *
 * Claude Code has no result subtype for it (2.1.340 knows `error_max_turns`,
 * `error_max_budget_usd`, `error_max_structured_output_retries` and
 * `error_during_execution` only): it ends with an assistant message flagged
 * `error: "max_output_tokens"`, then an error result whose text is the notice
 * above. Both shapes are read, so a CLI that drops one still lands here.
 */
function reportsOutputTokenLimit(type: string, payload: Record<string, unknown>): boolean {
  if (type === 'assistant') return payload.error === 'max_output_tokens';
  if (type !== 'result' || payload.is_error !== true) return false;
  if (payload.stop_reason === 'max_tokens') return true;
  const texts = [payload.result, payload.error, ...(Array.isArray(payload.errors) ? payload.errors : [])];
  return texts.some((value) => typeof value === 'string' && OUTPUT_TOKEN_MAXIMUM.test(value));
}

/** As for the daemon's summaries, there is no mission identity or token to pass to the process. */
export async function runMinimalPrompt(input: PromptInput, signal: AbortSignal): Promise<PromptResult> {
  signal.throwIfAborted();
  if (!backendRunsMinimalPrompt(input.backend)) throw failed();
  const backend = getBackend(input.backend);
  if (backend.openSession || backend.openRemoteSession) throw failed();
  const id = `subagent-${randomUUID()}`;
  const cwd = mkdtempSync(join(tmpdir(), 'timon-subagent-'));
  const opts: BuildSpawnOpts = {
    agentName: id, missionId: id, cfg: { cwd, model: input.model, permission_mode: 'plan' },
    message: input.prompt, systemPrompt: input.instructions, resumeSession: null,
    oneShot: true, minimalContext: true, timonMcp: false, readOnlyTools: true,
    ...(input.images?.length ? { images: input.images } : {}),
    ...(input.outputSchema ? { outputSchema: input.outputSchema } : {}),
    ...(input.maxOutputTokensPerRequest !== undefined ? { maxOutputTokensPerRequest: input.maxOutputTokensPerRequest } : {}),
  };
  const seal = openLaunchSeal(id, backend.name, opts, () => '');
  try {
    const spec = await buildSealedSpawn(backend, opts, seal, (built) => {
      // The binary identity check can start a process of its own.
      signal.throwIfAborted();
      return built;
    });
    signal.throwIfAborted();
    assertSpawnPinned(spec);
    const child = getHost().spawn(spec.cmd, spec.args, {
      cwd, env: { ...systemEnv(), ...(spec.env ?? {}) }, stdio: ['pipe', 'pipe', 'pipe'],
    }) as ChildProcessWithoutNullStreams;
    recordOneShotProcess(id, backend.name, child);
    return await new Promise<PromptResult>((resolve, reject) => {
      let text = '';
      let error: unknown;
      let outcome: Record<string, unknown> | undefined;
      let outputCapped = false;
      const terminate = (why?: unknown): void => {
        error ??= why;
        child.kill('SIGKILL');
      };
      const abort = (): void => terminate(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      child.once('error', () => { error ??= failed(); });
      child.stderr.resume();
      child.stdin.on('error', () => { if (!outcome) error ??= failed(); });
      child.stdout.setEncoding('utf8');
      const onLine = createLineSplitter((line) => {
        if (error || outcome) return;
        try {
          for (const event of backend.parseLine(line)) {
            const payload = record(event.payload);
            if (reportsOutputTokenLimit(event.type, payload)) outputCapped = true;
            if (event.type === 'rate_limit_event' || (event.type === 'result' && payload.is_error === true)) {
              const quota = rateLimitFromEvent(event.type, payload);
              if (quota && !quota.pending) { terminate(quotaRefused()); return; }
            }
            if (event.type === 'system' && payload.subtype === 'init') {
              const unexpectedTools = Array.isArray(payload.tools)
                && payload.tools.some((name) => name !== spec.structuredOutputTool);
              const hasMcp = Array.isArray(payload.mcp_servers) && payload.mcp_servers.length > 0;
              if (unexpectedTools || hasMcp) {
                terminate(new SubagentError(502, 'subagent_refused', 'The CLI reported unexpected tools or MCP servers.'));
                return;
              }
            }
            if (event.type === 'assistant') {
              const blocks = record(payload.message).content;
              if (!Array.isArray(blocks)) continue;
              for (const value of blocks) {
                const block = record(value);
                if (block.type === 'tool_use' && (spec.structuredOutputTool === undefined || block.name !== spec.structuredOutputTool)) {
                  terminate(new SubagentError(502, 'subagent_refused', 'The CLI reported an unexpected tool call.'));
                  return;
                }
                if (block.type === 'text' && typeof block.text === 'string') {
                  text += (text ? '\n' : '') + block.text;
                  if (text.length > MAX_SUBAGENT_OUTPUT_CHARS) { terminate(outputLimit()); return; }
                }
              }
            } else if (event.type === 'result') {
              outcome = payload;
              if (backend.persistentProcess) terminate();
            }
          }
        } catch { terminate(failed()); }
      }, { maxLineChars: 256_000, onOverflow: () => terminate(outputLimit()) });
      child.stdout.on('data', onLine);
      child.once('close', (code) => {
        signal.removeEventListener('abort', abort);
        onLine('\n');
        if (error) { reject(error); return; }
        if (!outcome || outcome.is_error || (!backend.persistentProcess && code !== 0)) {
          // The cap is the caller's own `max_accepted_output_tokens`: a 502 would read as a broken CLI.
          reject(outputCapped ? outputLimit('The CLI stopped at the per-request output token limit.') : failed());
          return;
        }
        // The final result is the CLI's validated value. Intermediate tool inputs can fail validation.
        const response = input.outputSchema && Object.hasOwn(outcome, 'structured_output')
          ? JSON.stringify(outcome.structured_output)
          : text.trim();
        if (response.length > MAX_SUBAGENT_OUTPUT_CHARS) { reject(outputLimit()); return; }
        const usage = record(outcome.usage);
        resolve({ text: response, usage: {
          input_tokens: count(usage.input_tokens), output_tokens: count(usage.output_tokens),
          cache_read_input_tokens: count(usage.cache_read_input_tokens), cache_creation_input_tokens: count(usage.cache_creation_input_tokens),
        } });
      });
      if (spec.initialStdin !== null) child.stdin.write(spec.initialStdin);
      if (!backend.persistentProcess) child.stdin.end();
    });
  } finally {
    closeLaunchSeal(seal);
    try { backend.dispose?.(id); }
    finally {
      disposeProviderScratch(id);
      rmSync(cwd, { force: true, recursive: true });
    }
  }
}

export function outputLimit(message = 'The CLI response exceeded the size limit.'): SubagentError {
  return new SubagentError(422, 'subagent_output_limit', message);
}
