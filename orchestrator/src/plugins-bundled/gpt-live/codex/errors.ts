/**
 * Every refusal and every end of a Codex voice call, one literal `apiError`
 * each so the webview's translations are checked against this file
 * (`app/src/lib/api-error-codes.test.ts`).
 */
import { apiError, type ApiErrorBody } from '../../../api-error.js';

export class VoiceError extends Error {
  constructor(readonly status: number, readonly body: ApiErrorBody) {
    super(body.error);
    this.name = 'VoiceError';
  }

  get code(): string {
    return this.body.code ?? '';
  }
}

export const cliMissing = (): VoiceError => new VoiceError(409,
  apiError('gpt_live_codex_cli_missing', 'the Codex CLI is not installed'));

export const cliOutdated = (required: string): VoiceError => new VoiceError(409,
  apiError('gpt_live_codex_cli_outdated', `the Codex CLI must be ${required} or newer`, { required }));

export const signedOut = (): VoiceError => new VoiceError(409,
  apiError('gpt_live_codex_signed_out', 'Codex is not signed in with ChatGPT'));

export const noAccount = (): VoiceError => new VoiceError(409,
  apiError('gpt_live_codex_no_account', 'no Codex account is usable by this user'));

export const usageLimit = (): VoiceError => new VoiceError(429,
  apiError('gpt_live_codex_usage_limit', 'the ChatGPT usage limit is reached'));

export const refused = (): VoiceError => new VoiceError(502,
  apiError('gpt_live_codex_refused', 'the service refused the voice session'));

export const incompatible = (): VoiceError => new VoiceError(502,
  apiError('gpt_live_codex_incompatible', 'this version of the Codex CLI does not support the voice session'));

export const failed = (): VoiceError => new VoiceError(502,
  apiError('gpt_live_codex_failed', 'the Codex voice session did not work'));

export const callNotFound = (): VoiceError => new VoiceError(404,
  apiError('gpt_live_codex_call_not_found', 'no such voice call'));

export const expired = (): VoiceError => new VoiceError(410,
  apiError('gpt_live_codex_expired', 'the page stopped asking for the call'));

export const maxDuration = (): VoiceError => new VoiceError(410,
  apiError('gpt_live_codex_max_duration', 'the voice call reached its maximum length'));

export const stopped = (): VoiceError => new VoiceError(410,
  apiError('gpt_live_codex_stopped', 'the Codex voice session stopped'));
