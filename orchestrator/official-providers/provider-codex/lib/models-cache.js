/**
 * The model list and reasoning levels the Codex CLI caches for THIS account,
 * read from the file it keeps beside its login
 * (`<CODEX_HOME>/models_cache.json`, `~/.codex` by default).
 *
 * The models written in `profiles.ts` are true on the day of the commit; the
 * CLI refreshes its cache from the account and knows when new models are added
 * or removed. So the cache is the authoritative source for which models the
 * account can access, and the frozen list is the fallback when it is absent.
 *
 * A file owned by another program, read on every catalogue read:
 *   - the schema is loose — codex adds keys between versions, and a strict
 *     parse would reject the cache at the next CLI update; an entry that does
 *     not fit is skipped, the others still count;
 *   - absent, unreadable or invalid means no cache, never an error;
 *   - the parse is kept until the file's mtime changes.
 *
 * Under the test runner, only an explicit `CODEX_HOME` is read: otherwise every
 * catalogue test would see the developer's own account (same guard as
 * `paths.ts` for `TIMON_HOME`).
 */
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
/** Level names end up as a CLI argument (`-c model_reasoning_effort=…`). */
const LEVEL_NAME = /^[a-z][a-z0-9_-]{0,39}$/;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
/** `null` is how the CLI writes a key it has no value for: the same as an absent key. */
const isAbsent = (value) => value === undefined || value === null;
/**
 * The levels of one entry, or undefined when the entry gives none the reader can use (the profile's
 * own then apply). A level that is not a plain name never reaches a CLI argument: it is left out.
 * Codex accepts efforts it does not know yet (`ReasoningEffort::Custom`), so an odd name is a
 * level to skip, not a reason to doubt the rest of the entry.
 */
function parseLevels(raw) {
    if (isAbsent(raw) || !Array.isArray(raw) || raw.length > 12)
        return undefined;
    const levels = [];
    for (const level of raw) {
        if (isRecord(level) && typeof level.effort === 'string' && LEVEL_NAME.test(level.effort))
            levels.push(level.effort);
    }
    return levels;
}
/**
 * The models of the CLI's catalogue (`models_cache.json`, or what `codex debug models` prints: the
 * same schema), or null when the document is not a catalogue at all. Loose on purpose — keys it does
 * not know are ignored — and strict on what becomes a slug or a CLI argument: an entry that does not
 * fit is skipped, never the whole list. Rejecting the document for one entry (as this reader did
 * until 0.1.14) put the frozen list of the profile in place of the account's whenever the CLI
 * shipped a field this reader had not seen yet.
 */
export function parseCodexModels(value) {
    if (!isRecord(value) || !Array.isArray(value.models) || value.models.length > 500)
        return null;
    const models = [];
    for (const model of value.models) {
        if (!isRecord(model) || typeof model.slug !== 'string' || model.slug.length < 1 || model.slug.length > 200)
            continue;
        if (!isAbsent(model.visibility) && typeof model.visibility !== 'string')
            continue;
        const levels = parseLevels(model.supported_reasoning_levels);
        // What becomes a rank, a label or a window is typed: a value of another type means a schema
        // this reader does not know, and guessing its meaning would show the wrong entry.
        if (!isAbsent(model.priority) && !(typeof model.priority === 'number' && Number.isFinite(model.priority)))
            continue;
        if (!isAbsent(model.display_name) && !(typeof model.display_name === 'string' && model.display_name.length <= 200))
            continue;
        if (!isAbsent(model.context_window) && !(typeof model.context_window === 'number' && Number.isFinite(model.context_window)))
            continue;
        const label = typeof model.display_name === 'string' && model.display_name.trim() !== '' ? model.display_name : undefined;
        // Zero or a fraction is a placeholder, not a window: the profile's figure, or none, serves.
        const contextWindow = Number.isInteger(model.context_window) && model.context_window > 0 ? model.context_window : undefined;
        const priority = typeof model.priority === 'number' ? model.priority : undefined;
        models.push({ slug: model.slug, visibility: model.visibility, levels, label, contextWindow, priority });
    }
    return models;
}
/** Where the CLI keeps its cache, or null when nothing should be read. */
export function codexModelsCachePath() {
    const fromEnv = process.env['CODEX_HOME'];
    if (fromEnv)
        return join(fromEnv, 'models_cache.json');
    if (process.env['NODE_TEST_CONTEXT'])
        return null;
    return join(homedir(), '.codex', 'models_cache.json');
}
let memo = null;
function readCache() {
    const path = codexModelsCachePath();
    if (!path)
        return NO_CACHE;
    let mtimeMs;
    let size;
    try {
        ({ mtimeMs, size } = statSync(path));
    }
    catch {
        return NO_CACHE;
    }
    if (memo && memo.path === path && memo.mtimeMs === mtimeMs && memo.size === size)
        return memo.read;
    let read = NO_CACHE;
    try {
        const parsed = parseCodexModels(JSON.parse(readFileSync(path, 'utf8')));
        if (parsed) {
            const levels = new Map();
            const slugs = [];
            const listed = [];
            for (const model of parsed) {
                if (model.visibility === 'list') {
                    slugs.push(model.slug);
                    listed.push(model);
                }
                const efforts = [...new Set(model.levels ?? [])];
                if (efforts.length)
                    levels.set(model.slug, efforts);
            }
            read = { levels, slugs, models: accountModels(listed) };
        }
    }
    catch {
        // Unreadable or not JSON: the frozen list serves, as with no cache at all.
    }
    memo = { path, mtimeMs, size, read };
    return read;
}
const NO_CACHE = Object.freeze({ levels: null, slugs: null, models: null });
/**
 * The listed models as the C11 contract describes them, in the CLI's order (lowest `priority` first,
 * then the unranked ones in file order). The default is the CLI's own pick: the lowest priority; with
 * no priority at all, the core takes the first. A duplicated slug keeps its first entry.
 */
function accountModels(listed) {
    const seen = new Set();
    const unique = listed.filter((model) => !seen.has(model.slug) && seen.add(model.slug));
    const ordered = unique
        .map((model, index) => ({ model, index }))
        .sort((a, b) => ((a.model.priority ?? Infinity) - (b.model.priority ?? Infinity)) || (a.index - b.index))
        .map(({ model }) => model);
    const defaultSlug = ordered.find((model) => model.priority !== undefined)?.slug;
    return ordered.map((model) => Object.freeze({
        slug: model.slug,
        label: model.label ?? model.slug,
        ...(model.priority !== undefined ? { rank: model.priority } : {}),
        ...(model.contextWindow !== undefined ? { contextWindow: model.contextWindow } : {}),
        ...(model.slug === defaultSlug ? { isDefault: true } : {}),
    }));
}
/**
 * Levels per model slug, as the account's cache lists them. Null when there is
 * no usable cache. A model listed without levels is absent from the map: it
 * keeps whatever the profile says.
 */
export function codexAccountLevels() {
    return readCache().levels;
}
/**
 * Slugs the account's cache lists with `visibility: 'list'`. Null when there
 * is no usable cache; an empty array means the cache was valid but listed no
 * visible model. The frozen profile list is the fallback when this returns null.
 */
export function codexAccountSlugs() {
    return readCache().slugs;
}
/**
 * The models the account's cache lists with `visibility: 'list'`, as the core's catalogue takes them
 * for the truth (C11 `models()`): order (`priority` → rank), name (`display_name` → label, the slug
 * otherwise), context window (`context_window`, a positive integer only) and default (the lowest
 * priority). Null when there is no usable cache; empty when it lists no visible model.
 */
export function codexAccountModels() {
    return readCache().models;
}
