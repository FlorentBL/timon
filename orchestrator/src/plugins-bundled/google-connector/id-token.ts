/**
 * Who consented, read from the OpenID Connect `id_token` of the token response.
 *
 * `sub` keys the account (an email can change); `email` is for display. The
 * signature is not checked: the token comes straight from Google's token
 * endpoint over TLS, in answer to our own code and verifier (OpenID Connect
 * Core §3.1.3.7, point 6). What is checked is that it was issued by Google
 * for our client: `iss` and `aud`.
 */
import { z } from 'zod';
import { OAuthFlowError } from '../../oauth.js';
import { GOOGLE_ISSUERS } from './client.js';

export type GoogleIdentity = { sub: string; email: string };

const claimsSchema = z.object({
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  sub: z.string().min(1).max(255),
  email: z.string().min(3).max(320),
  exp: z.number().optional(),
});

/** Clock skew tolerated between this machine and Google. */
const SKEW_S = 300;

function payloadOf(idToken: string): unknown {
  const parts = idToken.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

/** The identity an id_token names, or an `OAuthFlowError` worded for the callback page. */
export function identityFromIdToken(idToken: string | undefined, clientId: string, now = Date.now()): GoogleIdentity {
  if (!idToken) throw new OAuthFlowError('Google did not say which account consented. Start again from Timon.');
  const parsed = claimsSchema.safeParse(payloadOf(idToken));
  if (!parsed.success) throw new OAuthFlowError('Google did not say which account consented. Start again from Timon.');
  const claims = parsed.data;
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!GOOGLE_ISSUERS.includes(claims.iss) || !audiences.includes(clientId)) {
    throw new OAuthFlowError('The answer did not come from Google for this Timon. Start again from Timon.');
  }
  if (claims.exp !== undefined && claims.exp + SKEW_S < now / 1000) {
    throw new OAuthFlowError('The answer from Google has expired. Start again from Timon.');
  }
  return { sub: claims.sub, email: claims.email };
}
