/**
 * Route errors the webview translates (TODO #829, docs/I18N.md, section on
 * API errors). The body shape lives in the plugin contract so plugins answer the
 * same way (`packages/sdk/src/contract/api-error.ts`); this module holds the
 * daemon's own copy of its two values, kept equal to the contract's by
 * `api-error.test.ts` (the daemon compiles with `rootDir: src` and never loads
 * a module of the SDK at run time), and adds the Express side.
 *
 * Every `apiError('code', …)` written with a literal code needs the key
 * `apiErrors.<code>` in `app/src/locales/en/apiErrors.json`, with the same
 * params: `app/src/lib/api-error-codes.test.ts` reads this tree to check it.
 */
import type { Response } from 'express';
import type { Assert, Equals } from './type-equality.js';
import type {
  API_ERROR_CODE as CONTRACT_API_ERROR_CODE, apiError as contractApiError, ApiErrorBody,
} from './plugins/sdk-contract/api-error.js';

export type { ApiErrorBody, ApiErrorParams } from './plugins/sdk-contract/api-error.js';

/** snake_case, so the code is a valid key segment of a locale file. */
export const API_ERROR_CODE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

/**
 * `res.status(404).json(apiError('mission_not_found', 'mission not found'))`.
 *
 * A malformed code throws: it is a programming error, and failing on the first
 * call in a test beats an error no language can ever translate. Params that are
 * neither a string nor a finite number are dropped rather than sent as `null`.
 */
export function apiError(code: string, message: string, params?: Record<string, unknown>): ApiErrorBody {
  if (!API_ERROR_CODE.test(code)) throw new TypeError(`apiError: code must be snake_case, got "${code}"`);
  const body: ApiErrorBody = { error: message, code };
  if (params) {
    const kept: Record<string, string | number> = {};
    for (const [name, value] of Object.entries(params)) {
      if (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) kept[name] = value;
    }
    if (Object.keys(kept).length) body.params = kept;
  }
  return body;
}

type _ApiErrorCodeMatchesContract = Assert<Equals<typeof API_ERROR_CODE, typeof CONTRACT_API_ERROR_CODE>>;
type _ApiErrorMatchesContract = Assert<Equals<typeof apiError, typeof contractApiError>>;

/** `sendApiError(res, 404, 'mission_not_found', 'mission not found')`. */
export function sendApiError(
  res: Response,
  status: number,
  code: string,
  message: string,
  params?: Record<string, unknown>,
): Response<ApiErrorBody> {
  return res.status(status).json(apiError(code, message, params));
}
