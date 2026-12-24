import { readJsonObject } from './json-response';
import { sharedGet } from '@/lib/shared-read';
import { parseActingAccount, parseCan, type ActingAccount, type ActingUser } from './machines/acting-account';
import { standaloneAppIdOf } from './standalone-app';

export type PublicUser = {
  id: string;
  email: string;
  name: string;
  status: string;
  is_superadmin: boolean;
  created_at: number;
  last_login_at: number | null;
  /** Uploaded picture, `null` when the avatar has to fall back to initials. */
  avatar_url: string | null;
};

export type ColorScheme = 'light' | 'dark';

export type UserPrefs = {
  theme: string;
  layout: string;
  scheme: ColorScheme;
};

/**
 * Product defaults when `/api/auth/me` has no row for the caller.
 * Source of truth: `DEFAULT_USER_PREFS` in `orchestrator/src/db.ts`.
 * The two packages do not import each other — keep this copy aligned.
 */
export const DEFAULT_USER_PREFS: UserPrefs = {
  // The Timon theme since 0.1.7; the accounts made before keep their row.
  theme: 'theme-timon',
  layout: '@timon/ui-layout',
  scheme: 'dark',
};

/** The permissions `/api/auth/me` answers for the caller. Source of truth:
 *  `ME_CAN_PERMISSIONS` in `orchestrator/src/plugins-bundled/users/routes.ts`. */
export type MePermission =
  | 'projects:manage' | 'agents:manage' | 'agents:privileged-config'
  | 'providers:manage' | 'providers:accounts' | 'settings:write' | 'forge:publish' | 'mcp:manage' | 'kanban-pipelines:manage';

export type AuthMe = {
  user: PublicUser | null;
  needsSetup: boolean;
  setupRequiresLicense?: boolean;
  /** An exposed install asks for the one-time token `timon setup-token` prints. */
  setupRequiresToken?: boolean;
  prefs: UserPrefs;
  /** `null`: a daemon older than the field, which did not say (TODO #560).
   *  The ACTIVE machine's: on a remote one, the acting account's. */
  can: Partial<Record<MePermission, boolean>> | null;
  /** Set while a remote machine is active: who this computer acts as there
   *  (`lib/machines/acting-account.ts`). `user` stays the local session's. */
  acting: ActingAccount | null;
  /** The upgrade welcome (docs/ONBOARDING.md, `Upgrade welcome`): `returning`
   *  to a signed-out browser while an account made before the new onboarding
   *  has to sign in again, `mascot` to that account once signed in. Absent on
   *  a daemon older than the field: nothing to show. */
  welcome?: MeWelcome;
  /** The account's address was made without its mailed code (a member, a
   *  first admin made offline, a moved login): the profile offers to confirm
   *  it, which a password reset by email needs. Absent on an older daemon. */
  emailUnverified?: boolean;
  /** An invited person who has not typed the mailed code yet: the daemon
   *  answers nothing but the code routes, and the app shows `/verify-email`.
   *  Absent on an older daemon. */
  emailCodeRequired?: boolean;
  /** Some projects are hidden from this account (the ACTIVE machine's, like
   *  `can`): it cannot act on every agent at once. */
  hiddenProjects?: boolean;
};

export type MeWelcome = 'returning' | 'mascot' | null;

function parseWelcome(raw: unknown): MeWelcome {
  return raw === 'returning' || raw === 'mascot' ? raw : null;
}

function coercePrefs(raw: unknown): UserPrefs {
  const prefs = raw && typeof raw === 'object' ? raw as { theme?: unknown; layout?: unknown; scheme?: unknown } : {};
  return {
    theme: typeof prefs.theme === 'string' ? prefs.theme : DEFAULT_USER_PREFS.theme,
    layout: typeof prefs.layout === 'string' ? prefs.layout : DEFAULT_USER_PREFS.layout,
    scheme: prefs.scheme === 'light' ? 'light' : 'dark',
  };
}

/**
 * The account objects of the active machine are measured against: "is this
 * mission mine", "may I open the users page". The acting account on a remote
 * machine (`null` while it could not say), the local one otherwise. The
 * avatar menu, the profile and the session keep `me.user`: `/api/auth/*`
 * never leaves this computer.
 */
export function actingUser(me: AuthMe | null): ActingUser | null {
  if (!me) return null;
  return me.acting ? me.acting.user : me.user;
}

/**
 * May the signed-in account do this? Only greys a control: the route is what
 * refuses. `null` while the account is still being read — a control stays
 * disabled, but says nothing yet. A daemon too old to say is yes: greying
 * every button of an older machine would be wrong for its admin, and its
 * route answers for itself.
 */
export function meCan(me: AuthMe | null, permission: MePermission): boolean | null {
  if (!me) return null;
  if (me.can === null) return true;
  return me.can[permission] === true;
}

export async function fetchMe(): Promise<AuthMe> {
  const response = await sharedGet('/api/ui/auth/me');
  if (!response.ok) return { user: null, needsSetup: false, prefs: { ...DEFAULT_USER_PREFS }, can: {}, acting: null };
  const body = await readJsonObject(response, '/api/ui/auth/me') as Parameters<typeof readAuthMe>[0];
  return readAuthMe(body);
}

/** A `/api/ui/auth/me` body, typed. On a remote machine the permissions are
 *  the acting account's — the routes they grey are relayed there — and none
 *  while that machine has not said who the device is. */
export function readAuthMe(body: { user?: PublicUser | null; needsSetup?: boolean; setupRequiresLicense?: boolean; setupRequiresToken?: boolean; prefs?: unknown; can?: unknown; acting?: unknown; welcome?: unknown; emailUnverified?: unknown; emailCodeRequired?: unknown; hiddenProjects?: unknown }): AuthMe {
  const acting = parseActingAccount(body.acting);
  return {
    user: body.user ?? null,
    needsSetup: body.needsSetup === true,
    setupRequiresLicense: body.setupRequiresLicense !== false,
    setupRequiresToken: body.setupRequiresToken === true,
    prefs: coercePrefs(body.prefs),
    can: acting ? (acting.user ? acting.can : {}) : parseCan(body.can),
    acting,
    welcome: parseWelcome(body.welcome),
    // The local session's own address: a remote machine's account is not confirmed from here.
    emailUnverified: !acting && body.emailUnverified === true,
    // The local session's limit: `/api/auth/*` never leaves this computer.
    emailCodeRequired: body.emailCodeRequired === true,
    ...((acting ? acting.hiddenProjects : body.hiddenProjects === true) ? { hiddenProjects: true } : {}),
  };
}

const LOGIN_PATH = '/login';
const INVITE_PATH = '/invite';
/** Followed from a mail client, which carries no session cookie of ours — the
 *  token in the URL is the whole credential. */
const CONFIRM_EMAIL_PATH = '/confirm-email';
/** The mailed code an invited person types before the app opens. Needs the
 *  session cookie like any page; the daemon answers it nothing else. */
export const VERIFY_EMAIL_PATH = '/verify-email';
/** The onboarding's welcome and account steps come before any account exists:
 *  the page itself holds no data, and every route its later steps call checks
 *  the session on its own. */
const ONBOARDING_PATH = '/onboarding';

export function isLoginPath(pathname: string): boolean {
  return pathname === LOGIN_PATH || pathname.startsWith(`${LOGIN_PATH}/`);
}

export function isInvitePath(pathname: string): boolean {
  return pathname === INVITE_PATH || pathname.startsWith(`${INVITE_PATH}/`);
}

export function isConfirmEmailPath(pathname: string): boolean {
  return pathname === CONFIRM_EMAIL_PATH || pathname.startsWith(`${CONFIRM_EMAIL_PATH}/`);
}

export function isVerifyEmailPath(pathname: string): boolean {
  return pathname === VERIFY_EMAIL_PATH || pathname.startsWith(`${VERIFY_EMAIL_PATH}/`);
}

export function isOnboardingPath(pathname: string): boolean {
  return pathname === ONBOARDING_PATH || pathname.startsWith(`${ONBOARDING_PATH}/`);
}

/** The consent page an outside MCP client sends a person to (`app/oauth/authorize`). */
export const OAUTH_AUTHORIZE_PATH = '/oauth/authorize';

/**
 * An outside MCP client's own steps, relayed to the daemon (`lib/ui/mcp-relay.ts`):
 * they carry a client's token or nothing, never a page to sign in to.
 */
export function isMcpClientPath(pathname: string): boolean {
  return pathname.startsWith('/.well-known/oauth-')
    || pathname === '/oauth/register' || pathname === '/oauth/token' || pathname === '/oauth/revoke';
}

/**
 * Where the sign-in page goes once signed in, when it was sent there with
 * `?next=`. Only the consent page, or the window of a standalone app
 * (`/standalone/<id>`, exactly), on this origin: anything else is ignored, so
 * the parameter can never become an open redirect.
 */
export function loginReturnPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (standaloneAppIdOf(raw) !== null && !raw.endsWith('/')) return raw;
  if (raw !== OAUTH_AUTHORIZE_PATH && !raw.startsWith(`${OAUTH_AUTHORIZE_PATH}?`)) return null;
  if (/[\\\s]/.test(raw)) return null;
  return raw;
}

/** Document routes that must not render without a session cookie. */
export function pageRequiresLogin(pathname: string): boolean {
  if (isLoginPath(pathname)) return false;
  if (isMcpClientPath(pathname)) return false;
  if (isInvitePath(pathname)) return false;
  if (isConfirmEmailPath(pathname)) return false;
  if (isOnboardingPath(pathname)) return false;
  if (pathname.startsWith('/api/')) return false;
  if (pathname.startsWith('/_next/')) return false;
  return true;
}

/**
 * A 401 from the UI proxy means the browser has no live session. Auth
 * endpoints stay: a bad password is a 401 we must not treat as signed-out.
 */
export function shouldRedirectOn401(pathname: string, apiPath: string): boolean {
  if (isLoginPath(pathname) || isInvitePath(pathname) || isConfirmEmailPath(pathname) || isOnboardingPath(pathname)) return false;
  if (!apiPath.startsWith('/api/ui/')) return false;
  if (apiPath.startsWith('/api/ui/auth/')) return false;
  return true;
}

/**
 * A 403 `email_code_required` from the UI proxy: the session belongs to an
 * invited person who has not typed the mailed code yet. Every page but the
 * code's own (and the invitation, which shows it in place) goes there.
 */
export function shouldRedirectToEmailCode(pathname: string, apiPath: string, code: string | undefined): boolean {
  if (code !== 'email_code_required') return false;
  if (isVerifyEmailPath(pathname) || isInvitePath(pathname) || isLoginPath(pathname)) return false;
  return apiPath.startsWith('/api/ui/');
}
