/**
 * Context-window snapshot of a codex mission, read from its rollout.
 *
 * `codex exec --json` only reports usage on `turn.completed`, and that usage
 * is SUMMED over every model call of the turn (millions of tokens on a long
 * tool loop): it cannot say how full the context is. The rollout the CLI
 * writes in the mission's CODEX_HOME can — each `token_count` event carries
 * `last_token_usage` (the latest call alone) and `model_context_window`.
 */
import { closeSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
/** A rollout grows to megabytes; the last events are all we need. */
const TAIL_BYTES = 512 * 1024;
function newestRollout(sessionsDir, threadId) {
    let best = null;
    let entries;
    try {
        entries = readdirSync(sessionsDir, { recursive: true, encoding: 'utf8' });
    }
    catch {
        return null;
    }
    for (const rel of entries) {
        if (!/rollout-[^/\\]*\.jsonl$/.test(rel))
            continue;
        if (threadId && !rel.includes(threadId))
            continue;
        const path = join(sessionsDir, rel);
        try {
            const mtime = statSync(path).mtimeMs;
            if (!best || mtime > best.mtime)
                best = { path, mtime };
        }
        catch { /* vanished */ }
    }
    return best?.path ?? null;
}
function readTail(path) {
    const fd = openSync(path, 'r');
    try {
        const size = statSync(path).size;
        const len = Math.min(size, TAIL_BYTES);
        const buf = Buffer.alloc(len);
        readSync(fd, buf, 0, len, size - len);
        return buf.toString('utf8');
    }
    finally {
        closeSync(fd);
    }
}
/** Parses the tail of a rollout. Exported for the test. */
export function snapshotFromRolloutTail(tail) {
    const lines = tail.split('\n');
    let snap = null;
    // Backwards: the latest token_count wins, then the latest turn_context
    // names the model it was measured on.
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i] ?? '';
        const isCount = line.includes('"token_count"');
        const isTurn = snap && line.includes('"turn_context"');
        if (!isCount && !isTurn)
            continue;
        let row;
        try {
            row = JSON.parse(line);
        }
        catch {
            continue;
        } // first line of the tail is cut
        if (!snap && row.payload?.type === 'token_count') {
            const tokens = row.payload.info?.last_token_usage?.input_tokens;
            if (typeof tokens !== 'number' || tokens <= 0)
                continue;
            const window = row.payload.info?.model_context_window;
            snap = { tokens, window: typeof window === 'number' && window > 0 ? window : null, model: null };
        }
        else if (snap && row.type === 'turn_context') {
            if (typeof row.payload?.model === 'string' && row.payload.model)
                snap.model = row.payload.model;
            break;
        }
    }
    return snap;
}
export function codexContextSnapshot(codexHome) {
    try {
        const rollout = newestRollout(join(codexHome, 'sessions'));
        return rollout ? snapshotFromRolloutTail(readTail(rollout)) : null;
    }
    catch {
        return null;
    }
}
export function codexRolloutMarker(codexHome) {
    try {
        const path = newestRollout(join(codexHome, 'sessions'));
        if (!path)
            return null;
        return { path, size: statSync(path).size };
    }
    catch {
        return null;
    }
}
export function codexContextSnapshotAfter(codexHome, marker) {
    try {
        const path = newestRollout(join(codexHome, 'sessions'));
        if (!path)
            return null;
        const size = statSync(path).size;
        const offset = marker && marker.path === path ? marker.size : 0;
        if (size <= offset)
            return null;
        const start = Math.max(offset, size - TAIL_BYTES);
        const len = size - start;
        const fd = openSync(path, 'r');
        try {
            const buf = Buffer.alloc(len);
            readSync(fd, buf, 0, len, start);
            return snapshotFromRolloutTail(buf.toString('utf8'));
        }
        finally {
            closeSync(fd);
        }
    }
    catch {
        return null;
    }
}

/**
 * What a resumed thread still holds of Timon's instructions (#316): the trimmed, non-empty lines
 * of its last preamble turn and of every user message after it (instruction updates included), or
 * null when the whole preamble is due again.
 *
 * Codex compacts a thread in place (`thread/compact/start`, or its own auto-compaction), and the
 * compacted history keeps only a summary plus a token-bounded pick of user messages: the first
 * message, which holds Timon's instructions, can be dropped. Read in a codex-cli 0.167 rollout:
 * a compaction is a top-level `{"type":"compacted","payload":{"replacement_history":[...]}}` line,
 * and the preamble turn is a top-level `response_item` whose payload is a `role: "user"` message
 * whose text starts with the `# Instructions` header. The preamble is due when a `compacted`
 * line follows the last such message, or when none is found. An unreadable rollout answers null
 * (the safe default: a duplicate preamble costs tokens, a missing one costs the agent its rules).
 */
export function codexSentInstructions(codexHome, threadId) {
    try {
        const path = newestRollout(join(codexHome, 'sessions'), threadId);
        if (!path)
            return null;
        return sentInstructionsFromRollout(readFileSync(path, 'utf8'));
    }
    catch {
        return null;
    }
}
const PREAMBLE_HEADER = '# Instructions\n';
/** The texts of a rollout line when it is a user message, else null. */
function userTexts(row) {
    if (row.type !== 'response_item' || row.payload?.type !== 'message' || row.payload.role !== 'user'
        || !Array.isArray(row.payload.content))
        return null;
    return row.payload.content.flatMap((c) => (typeof c?.text === 'string' ? [c.text] : []));
}
/** Parses a whole rollout. Exported for the test. */
export function sentInstructionsFromRollout(text) {
    let lastPreamble = -1;
    let lastCompacted = -1;
    /** Every user message, in order, with its line: the lines sent since the last preamble are picked at the end. */
    const users = [];
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? '';
        // Cheap pre-filter: a rollout is megabytes of tool output, and only these two kinds matter.
        if (!line.includes('"compacted"') && !line.includes('"user"'))
            continue;
        let row;
        try {
            row = JSON.parse(line);
        }
        catch {
            continue;
        }
        if (row.type === 'compacted') {
            lastCompacted = i;
            continue;
        }
        const texts = userTexts(row);
        if (!texts)
            continue;
        users.push({ at: i, texts });
        if (texts.some((t) => t.startsWith(PREAMBLE_HEADER)))
            lastPreamble = i;
    }
    if (lastPreamble < 0 || lastCompacted > lastPreamble)
        return null;
    const sent = new Set();
    for (const { at, texts } of users) {
        if (at < lastPreamble)
            continue;
        for (const t of texts) {
            for (const l of t.split('\n')) {
                const trimmed = l.trim();
                if (trimmed)
                    sent.add(trimmed);
            }
        }
    }
    return sent;
}
