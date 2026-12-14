// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * A private folder a provider writes its per-mission state into — the system
 * prompt a CLI reads from a file, its MCP configuration, a turn's images, the
 * session store of a CLI that keeps it next to the mission — and the operations that go wrong on a user's
 * machine if each provider writes them by hand.
 *
 * The daemon builds one over `<TIMON_HOME>/provider-runs/…`, and
 * the conformance bench builds one over a temporary folder, so a provider is exercised
 * against the same code.
 *
 *   - every path is RELATIVE to the folder and resolved inside it: `..`, an
 *     absolute path and a link that leads outside are refused;
 *   - a file is written 0600, in a folder that is 0700 (Windows ignores the modes:
 *     the folder sits in the user's profile, whose ACL already shuts others out);
 *   - `writeFile` hands the content to `swap` first, which is where the daemon
 *     turns its secret references back into values;
 *   - `link` exposes a credential file of the user's to the mission with the
 *     chain CLIs' auth files need: a symbolic link, then
 *     a hard link, then a copy — Windows without the privilege refuses the first.
 */
/** How a reference is written back: as the inside of a JSON or TOML string, or raw. */
export type ScratchEscape = 'none' | 'json';
export type ScratchLinkMethod = 'symlink' | 'hardlink' | 'copy';
export type ScratchWriteOptions = {
    /** How a secret reference inside a text is written back: inside a JSON/TOML string, or as is. Default by extension: `.json`, `.toml`, `.jsonc` escape, the rest not. */
    readonly escape?: ScratchEscape;
};
export type ProviderScratchDir = {
    /** Absolute path of the folder: what to hand a CLI (`GROK_HOME`, `--prompt-file`). */
    readonly path: string;
    /** Absolute path of `name` inside the folder; throws if it would leave it. Creates nothing. */
    resolve(name: string): string;
    /** Writes `content` (text, or bytes untouched) at `name`, folders included, 0600. Returns the absolute path. */
    writeFile(name: string, content: string | Uint8Array, options?: ScratchWriteOptions): string;
    /**
     * Exposes `source` — a file under one of the credential folders this provider
     * declared (`declares.credentialDirs`) — at `name`: a symbolic link, else a hard
     * link, else a copy. Returns which. A source anywhere else is refused.
     */
    link(source: string, name: string): ScratchLinkMethod;
    /** Whether `name` exists inside the folder (a link counts, even a dangling one). */
    has(name: string): boolean;
    /** Removes `name` (a file or a folder) if it exists. */
    remove(name: string): void;
};
export declare const MAX_SCRATCH_FILE_BYTES: number;
export declare class ScratchPathError extends Error {
    constructor(message: string);
}
export type ScratchDirOptions = {
    readonly root: string;
    /** Turns the text a provider writes into the text that reaches the disk. Identity outside the daemon. */
    swap?(text: string, escape: ScratchEscape): string;
    /** Absolute folders `link` may take a source from. Empty = `link` refuses everything. */
    readonly linkRoots?: readonly string[];
    /** For tests: the attempts `link` makes, in order. Default: symbolic link, hard link, copy. */
    readonly linkChain?: (real: string, target: string) => Array<[ScratchLinkMethod, () => void]>;
};
export declare function createScratchDir(options: ScratchDirOptions): ProviderScratchDir;
