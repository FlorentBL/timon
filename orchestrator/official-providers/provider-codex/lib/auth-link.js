/**
 * The sign-in a mission runs on: the host's (or an account's) `auth.json`, exposed in the mission's
 * CODEX_HOME, and the way a credential the CLI refreshed there gets back to it.
 *
 * Why this is more than a link: the ChatGPT sign-in rotates its refresh token, so the one the CLI used
 * in a mission is spent, and the file it came from must receive the new one or the next refresh fails
 * there. The CLI persists a refresh by writing a temporary file and renaming it over `auth.json`, so:
 *
 *   - a symbolic link may be replaced by a plain file in the mission's folder, which no longer reaches
 *     the source;
 *   - a hard link (the fallback the scratch folder takes on Windows without the symbolic-link
 *     privilege) is worse: the CLI refuses to persist anything while `auth.json` has more than one
 *     link (`persist_failed`), so neither a mission nor `codex login` on the host could write the
 *     sign-in any more, and every mission added a link (issue 341);
 *   - a copy has a single link, but its refresh stays in the mission's folder.
 *
 * So a hard link is never left in place (it becomes a copy), a source shared by hard links is given a
 * file of its own, and a copy newer than its source is written back to the source at the end of the
 * turn, and again before the next one. The write-back goes through a sibling temporary file and a
 * rename, as the CLI does: a reader never sees half a file. It gives an agent no more reach than the
 * symbolic link it replaces, which already wrote into the source.
 *
 * Every function takes the file system as its last argument (`node:fs` by default), so the tests can
 * run it on a fake one that models inodes and the CLI's rename.
 */
import * as nodeFs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';

/** An `auth.json` is a few kilobytes: anything this large is not one, and is never written back. */
const MAX_AUTH_BYTES = 1024 * 1024;

/** Whether `dst` is a symbolic link that does not lead to `src` (a dangling one included). A plain file is not. */
export function linksElsewhere(dst, src, fs = nodeFs) {
    try {
        if (!fs.lstatSync(dst).isSymbolicLink())
            return false;
    }
    catch {
        return false;
    }
    try {
        return fs.realpathSync(dst) !== fs.realpathSync(src);
    }
    catch {
        // Dangling: whatever it pointed to is gone.
        return true;
    }
}

/** The bytes and the parsed object of a credential file, or null when it is not one. */
function readAuth(path, fs) {
    try {
        const bytes = fs.readFileSync(path);
        if (bytes.length === 0 || bytes.length > MAX_AUTH_BYTES)
            return null;
        const json = JSON.parse(bytes.toString('utf8'));
        return json && typeof json === 'object' && !Array.isArray(json) ? { bytes, json } : null;
    }
    catch {
        return null;
    }
}

/** When the CLI last refreshed this sign-in (`last_refresh`, written by `codex login` and every refresh), or null. */
function refreshedAt(json) {
    const at = typeof json.last_refresh === 'string' ? Date.parse(json.last_refresh) : NaN;
    return Number.isFinite(at) ? at : null;
}

/** Writes `bytes` at `path` through a sibling temporary file and a rename: never half a file, and an inode of its own. */
export function replaceFileAtomically(path, bytes, fs = nodeFs) {
    const temp = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
    fs.writeFileSync(temp, bytes, { mode: 0o600 });
    try {
        fs.renameSync(temp, path);
    }
    catch (error) {
        try { fs.unlinkSync(temp); } catch { /* already gone */ }
        throw error;
    }
}

/**
 * Writes the mission's credential (`dest`) back to `source` when the CLI refreshed it there.
 * `source` is the real path of the sign-in the mission was given, never a path read from the
 * mission's folder. Returns:
 *   - `returned`: the source now holds the mission's credential;
 *   - `current`: nothing to return (a link, the same content, an older one, no source any more, or
 *     a file that is not a credential);
 *   - `failed`: the mission's credential is newer but could not be written; it must be kept.
 */
export function returnRefreshedAuth(dest, source, fs = nodeFs) {
    let destStat;
    let sourceStat;
    try {
        destStat = fs.lstatSync(dest);
        sourceStat = fs.statSync(source);
    }
    catch {
        // No copy, or a source removed since (a sign-out): nothing is brought back to life.
        return 'current';
    }
    if (destStat.isSymbolicLink() || !destStat.isFile())
        return 'current';
    const mine = readAuth(dest, fs);
    if (!mine)
        return 'current';
    const theirs = readAuth(source, fs);
    if (theirs && mine.bytes.equals(theirs.bytes))
        return 'current';
    // The CLI's own stamp when both carry it; the files' times otherwise. Either way, a host that
    // signed in again since (`codex login`) wins over the mission.
    const mineAt = refreshedAt(mine.json);
    const theirsAt = theirs ? refreshedAt(theirs.json) : null;
    const newer = mineAt !== null && theirsAt !== null ? mineAt > theirsAt : destStat.mtimeMs > sourceStat.mtimeMs;
    if (!newer)
        return 'current';
    try {
        replaceFileAtomically(source, mine.bytes, fs);
        return 'returned';
    }
    catch {
        return 'failed';
    }
}

/**
 * Gives `source` a file of its own when hard links share it: the CLI refuses to persist a sign-in
 * whose file has more than one link, `codex login` on the host included. The links left by earlier
 * missions keep the old inode and become plain copies. Returns whether it did.
 */
export function detachHardLinks(source, fs = nodeFs) {
    if (fs.statSync(source).nlink <= 1)
        return false;
    replaceFileAtomically(source, fs.readFileSync(source), fs);
    return true;
}

/**
 * Exposes `source` (a real path) at `dest` for the turn about to start, and returns how:
 * `symlink` or `copy`, never `hardlink`.
 *
 *   - `sameSource`: the mission ran on this sign-in last turn, so a refresh it made is returned first;
 *   - `link()`: makes the link at `dest` (absent by then) and says which kind (`scratch.link`);
 *   - `warn(text)`: what went wrong without stopping the turn.
 *
 * A symbolic link to the source is kept. Anything else is replaced, except a copy newer than a
 * source that could not be written: the mission keeps the only valid credential.
 */
export function exposeCodexAuth({ dest, source, sameSource, link, warn }, fs = nodeFs) {
    const returned = sameSource ? returnRefreshedAuth(dest, source, fs) : 'current';
    if (returned === 'failed')
        warn?.('codex: the mission refreshed its sign-in but it could not be written back to its source');
    try {
        if (detachHardLinks(source, fs))
            warn?.('codex: auth.json was shared by hard links (earlier missions on Windows): it now has a file of its own');
    }
    catch (error) {
        warn?.(`codex: auth.json is shared by hard links and could not be given a file of its own (${error instanceof Error ? error.message : error})`);
    }
    let present;
    try { present = fs.lstatSync(dest); } catch { /* absent */ }
    if (present) {
        if (present.isSymbolicLink() && !linksElsewhere(dest, source, fs))
            return 'symlink';
        if (returned === 'failed' && present.isFile() && present.nlink <= 1)
            return 'copy';
        fs.rmSync(dest, { force: true });
    }
    const method = link();
    if (method !== 'hardlink')
        return method;
    fs.rmSync(dest, { force: true });
    fs.copyFileSync(source, dest);
    return 'copy';
}
