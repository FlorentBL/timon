// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * What a provider DECLARES about itself, as data the core reads.
 *
 * The core never asks "is this claude?": it asks the provider what it declared.
 * This is the vocabulary of those declarations and the pure helpers that read
 * them. A provider's tests run the same validation
 * (`runtime.check.definitionProblems`) the daemon runs at registration.
 */
/// <reference types="node" preserve="true" />
import type { BackendCapabilities, LocalEnvPolicy, NormalizedEvent, SpanOp, SpanState } from './types.js';
export const INSTALL_PLATFORMS = ['linux', 'darwin', 'win32'] as const;
export type InstallPlatform = (typeof INSTALL_PLATFORMS)[number];
export const PACKAGE_MANAGERS = ['apt', 'dnf', 'pacman', 'zypper', 'apk', 'brew', 'winget'] as const;
export type PackageManagerName = (typeof PACKAGE_MANAGERS)[number];
/**
 * How Timon installs the binary on one OS. `none` is an honest blank: grok
 * and hermes-acp have no installer anyone can name, and a command
 * invented for them would fail in the user's terminal for a reason WE made up.
 */
export type ProviderInstallPlan = {
    readonly kind: 'none';
} | {
    readonly kind: 'npm';
    readonly package: string;
}
/** The vendor's standalone installer, as its documentation gives it. */
 | {
    readonly kind: 'script';
    readonly posix?: string;
    readonly windows?: string;
} | {
    readonly kind: 'package';
    readonly packages: Readonly<Partial<Record<PackageManagerName, string>>>;
};
/**
 * A build shipped by a desktop app next to the CLI: one folder per build under
 * `root`, the executable at `executable` inside it. The app deletes the old
 * folder on update, so a `host.binaries` pin into such a build goes stale on its
 * own and resolution falls back to detection instead of losing the CLI.
 */
export type ProviderDesktopBuild = {
    readonly platform: 'darwin' | 'win32';
    /** Template of the folder that holds the builds (see `expandDirectory`). */
    readonly root: string;
    /** Path of the executable inside a build's folder, one segment each. */
    readonly executable: readonly string[];
    /** `newest`: the most recently written executable first; `semver`: the highest version-named folder first. */
    readonly order: 'newest' | 'semver';
};
export const SERVICE_NEEDS = ['longLivedToken', 'graphicalSession'] as const;
export type ProviderServiceNeed = (typeof SERVICE_NEEDS)[number];
export type ProviderBinaryDeclaration = {
    /**
     * The names the program goes by, canonical first, aliases after: BARE names,
     * never a path (`cursor-agent`, `agent`). The manifest's `provider.binaries`
     * authorizes them at install; this lists what the daemon should look for.
     */
    readonly names: readonly string[];
    /** Install plan per OS; `any` applies where the OS has no entry. */
    readonly install?: Readonly<Partial<Record<InstallPlatform | 'any', ProviderInstallPlan>>>;
    /**
     * Folders to search beyond the PATH, per OS, where the vendor's installer puts
     * the binary and a daemon's PATH forgets it. Templates: a leading `~` is the
     * home folder, `${NAME}` an environment variable (the folder is dropped when
     * unset); separators are always `/`. `A|B` lists alternatives: the first one that expands.
     */
    readonly searchDirs?: Readonly<Partial<Record<InstallPlatform | 'any', readonly string[]>>>;
    readonly desktopBuilds?: readonly ProviderDesktopBuild[];
    /** What the service that runs the daemon must provide for this binary to work. */
    readonly serviceNeeds?: readonly ProviderServiceNeed[];
    /**
     * How the daemon tells this program from another one that goes by the same name (Cursor's `agent` and
     * grok's both land in `~/.local/bin`): checked before the program runs for a mission, a refusal naming
     * what it printed otherwise. Absent = the name is trusted, as before.
     */
    readonly identity?: ProviderBinaryIdentity;
    /**
     * The program is published on npm as a Node launcher that only starts a native build shipped in its
     * package (Codex): when the resolved binary is that launcher, the daemon starts the native build
     * instead, for missions, sign-in, version and doctor alike. Absent = the resolved file runs as found.
     */
    readonly npmNative?: ProviderNpmNative;
};
/** `<os>-<arch>` of the machine, as Node names them: the key of `ProviderNpmNative.executable`. */
export const NPM_NATIVE_TARGETS = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64', 'win32-arm64'] as const;
export type NpmNativeTarget = (typeof NPM_NATIVE_TARGETS)[number];
/**
 * Where an npm launcher's native build sits, and what the launcher gives it. The swap happens only when
 * the resolved binary is a Node script (or, on Windows, the npm shim of one) inside
 * `node_modules/<package>`, and the native file exists there, is executable and is not a folder a mission
 * writes; otherwise the launcher runs as before.
 */
export type ProviderNpmNative = {
    /** The npm package whose `bin` is the launcher (`@openai/codex`). */
    readonly package: string;
    /**
     * The package that carries the native build of one target, installed as an optional dependency of
     * `package` (nested in its `node_modules`, or beside it): `${target}` stands for the key of `executable`
     * (`@openai/codex-${target}`). Absent, or not installed: the build is looked for in `package` itself.
     */
    readonly platformPackage?: string;
    /** Per target, the native executable's path inside the package that carries it, one plain segment each. A target not listed keeps the launcher. */
    readonly executable: Readonly<Partial<Record<NpmNativeTarget, readonly string[]>>>;
    /**
     * A folder the launcher puts first on the build's PATH (the tools it bundles), relative to the native
     * executable's folder, one segment each, `..` allowed (`['..', 'codex-path']`). It must stay inside
     * the package that carries the build; a folder that does not exist is skipped.
     */
    readonly extraPath?: readonly string[];
    /**
     * Variables the launcher sets for the build (`CODEX_MANAGED_BY_NPM: '1'`): upper-case names, plain
     * values, or `${packageRoot}` for the real folder of `package`. At most 8; the loader, the PATH, the
     * home and Timon's own variables are refused.
     */
    readonly env?: Readonly<Record<string, string>>;
};
/**
 * A program's own words about itself: what it prints for `args` must match `pattern`. Choose arguments
 * that only print (a version, a help line) — never one that signs in, opens a session or writes.
 */
export type ProviderBinaryIdentity = {
    /** Default `['--version']`. At most 4, plain words (no shell runs them). */
    readonly args?: readonly string[];
    /**
     * A regular expression (its source, at most 200 characters), tested on stdout and stderr together; `^` and `$` match a
     * line. A test that runs past 250 ms (a pattern that backtracks without end) is stopped and the program refused.
     */
    readonly pattern: string;
    /** How a person knows the right program, for the refusal: "Cursor's agent CLI". */
    readonly expected?: string;
};
export const BINARY_IDENTITY_MAX_PATTERN = 200;
/** Why the identity declaration cannot be used, or null. `where` names the field for its author: the manifest carries a mirror of it. */
export declare function binaryIdentityProblem(identity: unknown, where?: string): string | null;
/**
 * The subjects a provider may mark as unverified: written from the vendor's documentation, its test
 * fixtures reconstructed rather than recorded. Closed list, so the screens can word each one.
 *   - `session`: the protocol as a whole (handshake, turns) — nothing ran against the real program;
 *   - `mcp`: Timon's MCP servers handed through the session reach the agent's tools;
 *   - `permissions`: the agent's permission requests and their answers;
 *   - `sign-in`: how it signs in and what it says when signed out;
 *   - `models`: the model list and the switch between models;
 *   - `extension-requests`: the agent's own blocking requests (`extensionRequests`);
 *   - `credential-dirs`: the folders declared as its sign-in folders;
 *   - `binary-identity`: what its program prints about itself.
 */
export const UNVERIFIED_SUBJECTS = [
  'session', 'mcp', 'permissions', 'sign-in', 'models', 'extension-requests', 'credential-dirs', 'binary-identity',
] as const;
export type UnverifiedSubject = (typeof UNVERIFIED_SUBJECTS)[number];
/** One thing the provider has not seen work, and the sentence a person reads about it. */
export type ProviderUnverified = {
    readonly subject: UnverifiedSubject;
    /** One sentence, 200 characters at most: what is assumed, and on what basis. */
    readonly note: string;
};
export const UNVERIFIED_NOTE_MAX_CHARS = 200;
export type ProviderAuthStatus = {
    readonly ok: boolean;
    /** One sentence for the screen: what was found, or what is missing. */
    readonly detail: string;
    /** The command that signs in, when there is one (`agent login`). */
    readonly signInCommand: string | null;
    /** Where the credentials were looked for, when the provider can say (`timon doctor` prints it). */
    readonly path?: string;
    /** Where they were found: a file, or the environment the mission would get. */
    readonly source?: 'file' | 'environment' | null;
};
/** One model as the CLI's own cache describes it for the signed-in account (`ProviderModelCache.models`). */
export type ProviderCachedModel = {
    readonly slug: string;
    /** The name the CLI shows; the slug serves when absent. */
    readonly label?: string;
    /** Position in the CLI's own list, lowest first. Models without one follow the ranked ones, in list order. */
    readonly rank?: number;
    /** Context window in tokens, when the cache gives one. */
    readonly contextWindow?: number;
    /** The model the CLI picks when none is named. The lowest rank serves when no model says so. */
    readonly isDefault?: boolean;
};
/**
 * The models a CLI itself lists for the account that is signed in, read from a local file it keeps (no
 * network: the catalogue is read synchronously, on the dispatch path). Slugs the profile does not name
 * yet, and the thinking levels each model accepts for THIS account. Null = the CLI has left nothing usable,
 * and the profile's own list serves. Only read for a profile that runs the CLI's own account, never for a
 * custom endpoint behind the same CLI.
 *
 * `models()` is optional. When it returns a list, that list is the account's truth: it decides which models
 * exist (a model of the profile it does not name is dropped), their order, the default, their label and
 * context window; the profile only lends what Timon adds by slug (tier, preset label, thinking control). The
 * models the user added by hand, and the user's order, default and removals, still win. Without it, or when
 * it returns null, `slugs()` only appends what the profile does not name.
 */
export type ProviderModelCache = {
    slugs(): readonly string[] | null;
    levels(): ReadonlyMap<string, readonly string[]> | null;
    models?(): readonly ProviderCachedModel[] | null;
};
/**
 * The protocols the "add a provider" form offers for an endpoint the user types in: the shape of the API
 * at the other end, which decides the CLI that talks to it. A provider that declares one is the CLI that
 * serves it.
 */
export declare const PROVIDER_PROTOCOLS: readonly ["anthropic", "openai-responses"];
export type ProviderProtocol = (typeof PROVIDER_PROTOCOLS)[number];
/** The logo of the provider, as inline SVG data. It is shown through an image (never injected into the page), so it can carry no script; the checks below refuse what would only look suspicious. */
export type ProviderBrand = {
    readonly svg: string;
};
export const MAX_BRAND_SVG_BYTES = 16 * 1024;
/** What the person sees to sign an account in: paste a code the provider's page shows, or type a code on that page. */
export type ProviderLoginPrompt = {
    readonly kind: 'paste-code';
    readonly url: string;
} | {
    readonly kind: 'device-code';
    readonly url: string;
    readonly code: string;
};
/** Who an account is signed in as. `key` is stable and opaque (a hash): two accounts of the same person collide on it. */
export type ProviderLoginIdentity = {
    readonly key: string;
    readonly label: string;
};
/** Runs a command of the CLI to its end, with a deadline; never throws. The daemon's: the process gets the system environment plus `env`. */
export type ProviderLoginRun = (args: readonly string[], env: Readonly<Record<string, string>>, timeoutMs?: number) => Promise<{
    readonly code: number;
    readonly stdout: string;
}>;
/**
 * How a CLI signs an account in, as a PURE description the daemon plays: the CLI runs on the daemon's machine while the
 * person is in a browser, maybe on another one, so a callback to `localhost` would
 * never reach it. The CLI signs in in a staging folder; only once the identity is
 * checked (not a duplicate, the one expected on a reconnect) does `install` move the
 * credential into the account's folder. The daemon owns the process, the timers,
 * the staging folder, the rights and the audit trail; the provider owns what is
 * specific to its CLI.
 */
export type ProviderLoginDriver = {
    /** `paste-code`: the person pastes a code, the CLI reads it on its stdin. `device-code`: the person types a code on a page and the CLI polls. */
    readonly promptKind: ProviderLoginPrompt['kind'];
    /**
     * Whether the CLI keeps its sign-in outside the folder it is given (the macOS
     * keychain, under a name derived from that folder's path): the daemon then
     * signs in in the account's own folder, since a move would lose it. Default no.
     */
    readonly inPlace?: (platform: NodeJS.Platform) => boolean;
    /** The CLI's arguments; `expectedLabel` is who a reconnect expects (an e-mail), or null. */
    args(expectedLabel: string | null): string[];
    /** The environment that points the CLI at `dir`; `base` is the system whitelist, to extend. */
    env(dir: string, base: Readonly<Record<string, string>>): Record<string, string>;
    /** The prompt, once the CLI printed enough of it. */
    parse(output: string): ProviderLoginPrompt | null;
    /** Who `dir` is signed in as, or null when it is not. */
    identity(dir: string, run: ProviderLoginRun): Promise<ProviderLoginIdentity | null>;
    /** Moves the credential from `staging` into `dest` (the account's folder). Throws if there is none. */
    install(staging: string, dest: string): void;
    /** Signs `dir` out (only for a CLI that signs in in place). */
    signOut(dir: string, run: ProviderLoginRun): Promise<void>;
    /** How long a flow waits for the person. Default 10 minutes. */
    readonly ttlMs?: number;
};
/**
 * A long-lived token the CLI mints through the same paste-code page (`claude setup-token`),
 * played by the daemon like a login. The CLI draws a screen and reads the code there, so it runs
 * in a pseudo-terminal, in a throwaway folder; nothing it prints leaves the daemon but the page's
 * address, and the token goes from its output to `save` and nowhere else.
 */
export type ProviderTokenDriver = {
    /** The CLI's arguments. */
    args(): string[];
    /** The environment that points the CLI at the throwaway `dir`; `base` is the system whitelist, to extend. */
    env(dir: string, base: Readonly<Record<string, string>>): Record<string, string>;
    /** The page to open, once the CLI printed it (escape sequences included, as the terminal got them). */
    parse(output: string): Extract<ProviderLoginPrompt, {
        kind: 'paste-code';
    }> | null;
    /** The token, once the CLI printed it; null until then. */
    token(output: string): string | null;
    /** The CLI refused the pasted code and waits for another one. */
    rejected(output: string): boolean;
    /** Keeps the token where the provider's launches read it. Throws when it cannot. */
    save(token: string): void;
    /** Whether a token is kept now. */
    stored(): boolean;
    /** How long a flow waits for the person. Default 10 minutes. */
    readonly ttlMs?: number;
};
/**
 * The host's own sign-in of the backend (the profile without an account), kept by Timon in a
 * folder of its own instead of the CLI's default one. It is signed in with `login`, like an
 * account, and the base profile's launches then carry it as their `account` (`account.of`).
 */
export type ProviderHostSignInDeclaration = {
    /** A long-lived token for the host's launches, minted in the app. */
    readonly token?: ProviderTokenDriver;
};
export type ProviderAccountsDeclaration = {
    readonly login: ProviderLoginDriver;
    /** The host's sign-in can be kept by Timon (`ProviderHostSignInDeclaration`). Absent: only the CLI's own. */
    readonly host?: ProviderHostSignInDeclaration;
};
export type ProviderDeclarations = {
    /** The CLI program the provider runs: its names, versions and how it installs. */
    readonly binary?: ProviderBinaryDeclaration;
    /**
     * Folders, relative to the home folder (`.grok`, `.config/opencode`), where
     * the CLI keeps its sign-in. A mission running on ANOTHER backend has them
     * masked; a mission on this one keeps them.
     */
    readonly credentialDirs?: readonly string[];
    /**
     * Names of variables of the daemon's environment that MOVE the folder where the CLI
     * keeps its sign-in (`CODEX_AUTH_DIR`, `GROK_AUTH_DIR`). The operator set them on purpose, and
     * the CLI's own error message tells people to; a mission must keep finding its sign-in there.
     * The folder is added to the places `scratch.link` takes a source from — for a provider shipped
     * in the release only, and never the home folder or a parent of it.
     */
    readonly credentialDirEnv?: readonly string[];
    /**
     * Names of NON-secret variables of the daemon's environment copied into
     * the CLI's: `COPILOT_HOME`, `OPENCODE_CONFIG`, `HERMES_HOME`… The CLI needs
     * them to find its own sign-in; a name that looks like a credential is refused.
     */
    readonly passthroughEnv?: readonly string[];
    /** This provider can serve the daemon's own one-shot tasks (summaries, memory…), with this model. */
    readonly oneShot?: {
        readonly model: string;
    };
    /**
     * Which trace spans an event opens or closes: `'stream-json'` for a provider
     * that speaks claude's vocabulary (`runtime.events`), or its own function.
     * Absent = the provider is not traced.
     */
    readonly spans?: 'stream-json' | ((ev: NormalizedEvent, state: SpanState, eventId: number) => SpanOp[]);
    /**
     * This provider takes subscription accounts: several sign-ins of the same CLI,
     * each in a folder of its own, that missions run on (`<backend>@<account>`). Who
     * may use which account, and when, stays the core's; the provider
     * says how its CLI signs in.
     */
    readonly accounts?: ProviderAccountsDeclaration;
    /** The account's own model list, as the CLI last reported it. */
    readonly modelCache?: ProviderModelCache;
    /** The API protocols this provider's CLI can be pointed at (`anthropic`, `openai-responses`). */
    readonly protocols?: readonly ProviderProtocol[];
    /** Whether the user is signed in to the CLI, read from the environment it would run with. */
    authStatus?(env: Readonly<Record<string, string>>): ProviderAuthStatus | Promise<ProviderAuthStatus>;
    /** The provider's logo in the interface. */
    readonly brand?: ProviderBrand;
    /** Cf. `BackendCapabilities`: what this provider cannot do, whatever profile runs it. A key left out = true. */
    readonly capabilities?: Partial<BackendCapabilities>;
    /** Cf. `LocalEnvPolicy`: the variable names a user-added profile may set on this provider. Absent = none. */
    readonly localEnv?: LocalEnvPolicy;
    /** Does the CLI bring the hosted-account connectors on top of Timon's MCP servers? Default no. */
    readonly hostedConnectors?: boolean;
    /** Cf. `Dialect.hostedConnectorsFor`: the answer for one profile, from the variables it declares. Absent = `hostedConnectors`. */
    hostedConnectorsFor?(env: Readonly<Record<string, string>>): boolean;
    readonly browserToolsHint?: string;
    readonly permissionsHint?: string;
    /**
     * What this provider has not seen work on the real program (fixtures reconstructed from the vendor's
     * documentation): shown with the backend in the catalogue, so the person choosing it knows. One entry
     * per subject. Absent or empty = nothing claimed either way.
     */
    readonly unverified?: readonly ProviderUnverified[];
};
export type TemplateContext = {
    readonly platform: NodeJS.Platform;
    readonly home: string;
    readonly env: NodeJS.ProcessEnv;
};
/**
 * `~/.opencode/bin` or `${LOCALAPPDATA}/OpenAI/Codex/bin` as a real folder of
 * `platform`, or null when a variable it needs is unset (the entry is then simply
 * not searched). The first segment is the root; the rest are joined with the OS's
 * own separator, so the same declaration serves every OS.
 */
export declare function expandDirectory(template: string, ctx: TemplateContext): string | null;
/** What is wrong with the binary declaration; empty = fine. */
export declare function binaryProblems(binary: unknown): string[];
/** The value replaced by the real folder of the launcher's package. */
export declare const NPM_NATIVE_PACKAGE_ROOT = "${packageRoot}";
/** What is wrong with `declares.binary.npmNative`; empty = fine. */
export declare function npmNativeProblems(value: unknown): string[];
/** What is wrong with the unverified claims; empty = fine. */
export declare function unverifiedProblems(unverified: unknown): string[];
/** Why a passthrough name is refused, or null. */
export declare function passthroughProblem(name: unknown): string | null;
/** Why `dir` cannot be a credential folder of the provider `ownId` (or of a profile among `ownId`), or null. */
export declare function credentialDirProblem(dir: unknown, ownId?: string | readonly string[]): string | null;
/** What is wrong with the accounts declaration: a login driver is five functions and a kind of prompt. */
export declare function accountsProblems(accounts: unknown): string[];
/** What is wrong with the brand: oversized, or SVG that is more than a picture. */
export declare function brandProblems(brand: unknown): string[];
/** What is wrong with the declarations of a provider; empty = coherent. */
export declare function declarationProblems(declares: unknown, ownId?: string): string[];
