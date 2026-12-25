/**
 * Local browser sequences for the browser MCP (`run_sequence`): a short, typed list of known steps run one
 * after the other, with no model call between them.
 *
 * The whole list is checked before the first step runs. Each step then goes through the same command, and so
 * through the same daemon checks, as the matching single tool (`fill`, `click`, `upload_file`, `wait_for`):
 * a sequence reaches nothing a mission could not reach one call at a time. The page is read again after every
 * step, and the run stops, without retrying anything, on the first surprise: a failed or uncertain step, the
 * sequence's own deadline, a cancellation, another tab or document, another origin, a dialog, a permission
 * request or a file chooser nobody asked for.
 */
import { isAbsolute } from 'node:path';

export const SEQUENCE_MAX_STEPS = 20;
export const SEQUENCE_DEFAULT_TIMEOUT_MS = 30_000;
export const SEQUENCE_MAX_TIMEOUT_MS = 120_000;
/** An expectation reads the page as it is: it waits a moment for a render, not for an outcome. */
const EXPECT_DEFAULT_TIMEOUT_MS = 1000;
const WAIT_DEFAULT_TIMEOUT_MS = 10_000;
const CONDITIONS = ['text', 'visible', 'enabled', 'gone', 'url', 'stable', 'upload'];
const TARGETED = new Set(['visible', 'enabled', 'gone', 'upload']);
const OPS = ['expect', 'fill', 'click', 'upload', 'wait'];
const ACTIONS = new Set(['fill', 'click', 'upload']);

const str = { type: 'string' };
const step = {
  type: 'object',
  properties: {
    op: { type: 'string', enum: OPS },
    uid: str, value: { type: 'string', maxLength: 32_768 },
    x: { type: 'number' }, y: { type: 'number' },
    files: { type: 'array', items: str, minItems: 1, maxItems: 20 },
    condition: { type: 'string', enum: CONDITIONS },
    selector: { type: 'string', minLength: 1, maxLength: 1024 },
    text: { type: 'string', minLength: 1, maxLength: 4096 },
    url: { type: 'string', minLength: 1, maxLength: 2048 },
    origin: str,
    timeout: { type: 'integer', minimum: 1, maximum: 60_000 },
  },
  required: ['op'], additionalProperties: false,
};

export const RUN_SEQUENCE_TOOL = {
  name: 'run_sequence',
  description: 'Run known steps locally, in order, without a model call between them: expect (origin, URL part or a '
    + 'wait_for condition, checked at once), fill (uid, value), click (uid, or x and y), upload (absolute files for '
    + 'the file chooser the previous click opened) and wait (a wait_for condition). Everything is checked before the '
    + 'first step. The page is read after each step; the run stops, never retrying, on a failed or uncertain step, '
    + 'its timeout, another tab, document or origin, a dialog, a permission request or an unexpected file chooser. '
    + 'Returns one short line per step run, why it stopped, and the final page. Use it for steps you already know '
    + 'from a snapshot, take_snapshot (since) afterwards; on a stop, observe before anything else.',
  inputSchema: {
    type: 'object',
    properties: {
      steps: { type: 'array', minItems: 1, maxItems: SEQUENCE_MAX_STEPS, items: step },
      timeout: { type: 'integer', minimum: 1000, maximum: SEQUENCE_MAX_TIMEOUT_MS },
    },
    required: ['steps'], additionalProperties: false,
  },
};

/** What a model sees in the compact catalogue: the step fields are written out, the nested schema is not. */
export const RUN_SEQUENCE_COMPACT = 'Run known steps: {op:expect|wait,condition,uid|selector|text|url,origin}'
  + ' {op:fill,uid,value} {op:click,uid|x,y} {op:upload,files}.';

const ALLOWED = {
  expect: ['origin', 'url', 'condition', 'uid', 'selector', 'text', 'timeout'],
  wait: ['condition', 'uid', 'selector', 'text', 'url', 'timeout'],
  fill: ['uid', 'value'],
  click: ['uid', 'x', 'y'],
  upload: ['files'],
};

class SequenceInputError extends Error {}
const invalid = (index, message) => new SequenceInputError(`Step ${index + 1}: ${message}`);
const isUid = (value) => typeof value === 'string' && /^\d{1,14}$/.test(value);
function parseUrl(value) {
  if (typeof value !== 'string') return null;
  try { return new URL(value); } catch { return null; }
}

function condition(raw, index, { forExpect }) {
  const { condition: name, uid, selector, text, url, timeout } = raw;
  if (name === undefined) return undefined;
  if (!CONDITIONS.includes(name)) throw invalid(index, `condition must be one of ${CONDITIONS.join(', ')}.`);
  if (uid !== undefined && !isUid(uid)) throw invalid(index, 'use an element uid from take_snapshot.');
  if (selector !== undefined && (typeof selector !== 'string' || !selector.trim() || selector.length > 1024)) throw invalid(index, 'invalid selector.');
  if ((name === 'text') !== (typeof text === 'string' && text.length > 0 && text.length <= 4096)) throw invalid(index, 'text goes with the text condition only.');
  // On an expectation, `url` is checked against the address bar; on a wait, it is the url condition.
  const urlCondition = !forExpect && name === 'url';
  if (urlCondition !== (!forExpect && url !== undefined)) throw invalid(index, 'url goes with the url condition only.');
  if (urlCondition && (typeof url !== 'string' || !url || url.length > 2048)) throw invalid(index, 'invalid url.');
  if (TARGETED.has(name) ? (uid === undefined) === (selector === undefined) : uid !== undefined || selector !== undefined) {
    throw invalid(index, 'visible, enabled, gone and upload take one uid or one selector; other conditions take neither.');
  }
  if (timeout !== undefined && (!Number.isInteger(timeout) || timeout < 1 || timeout > 60_000)) throw invalid(index, 'timeout is 1 to 60000 ms.');
  return {
    condition: name, ...(uid !== undefined && { uid }), ...(selector !== undefined && { selector }),
    ...(text !== undefined && { text }), ...(urlCondition && { url }),
    timeout: timeout ?? (forExpect ? EXPECT_DEFAULT_TIMEOUT_MS : WAIT_DEFAULT_TIMEOUT_MS),
  };
}

function parseStep(raw, index) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid(index, 'a step is an object.');
  const { op } = raw;
  if (!OPS.includes(op)) throw invalid(index, `op must be one of ${OPS.join(', ')}.`);
  const extra = Object.keys(raw).filter((key) => key !== 'op' && !ALLOWED[op].includes(key));
  if (extra.length) throw invalid(index, `${op} does not take ${extra.join(', ')}.`);
  switch (op) {
    case 'fill':
      if (!isUid(raw.uid)) throw invalid(index, 'use an element uid from take_snapshot.');
      if (typeof raw.value !== 'string' || raw.value.length > 32_768) throw invalid(index, 'supply a valid field value.');
      return { op, uid: raw.uid, value: raw.value };
    case 'click':
      if (raw.uid !== undefined) {
        if (raw.x !== undefined || raw.y !== undefined) throw invalid(index, 'click a uid or coordinates, not both.');
        if (!isUid(raw.uid)) throw invalid(index, 'use an element uid from take_snapshot.');
        return { op, uid: raw.uid };
      }
      if (!Number.isFinite(raw.x) || !Number.isFinite(raw.y)) throw invalid(index, 'supply a uid or valid coordinates.');
      return { op, x: raw.x, y: raw.y };
    case 'upload':
      if (!Array.isArray(raw.files) || !raw.files.length || raw.files.length > 20) throw invalid(index, 'supply between 1 and 20 files.');
      if (!raw.files.every((path) => typeof path === 'string' && isAbsolute(path) && !path.includes('\0'))) {
        throw invalid(index, 'files are absolute paths on the agent filesystem.');
      }
      return { op, files: [...raw.files] };
    case 'wait': {
      const wait = condition(raw, index, { forExpect: false });
      if (!wait) throw invalid(index, 'a wait needs a condition.');
      return { op, wait };
    }
    case 'expect': {
      let origin;
      if (raw.origin !== undefined) {
        const parsed = parseUrl(raw.origin);
        if (!parsed || parsed.origin === 'null' || parsed.origin !== raw.origin) throw invalid(index, 'origin is scheme://host[:port], as in the address bar.');
        origin = raw.origin;
      }
      if (raw.url !== undefined && (typeof raw.url !== 'string' || !raw.url || raw.url.length > 2048)) throw invalid(index, 'invalid url.');
      if (raw.condition === 'url') throw invalid(index, 'an expectation checks a URL part with url, without a condition.');
      const wait = condition(raw, index, { forExpect: true });
      if (!origin && raw.url === undefined && !wait) throw invalid(index, 'an expectation needs an origin, a url or a condition.');
      return { op, ...(origin && { origin }), ...(raw.url !== undefined && { url: raw.url }), ...(wait && { wait }) };
    }
  }
}

/** The whole input, checked before anything runs: a bad step 5 must not leave steps 1 to 4 done. */
export function parseSequence(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new SequenceInputError('Supply steps.');
  const extra = Object.keys(args).filter((key) => key !== 'steps' && key !== 'timeout');
  if (extra.length) throw new SequenceInputError(`run_sequence does not take ${extra.join(', ')}.`);
  const { steps, timeout = SEQUENCE_DEFAULT_TIMEOUT_MS } = args;
  if (!Array.isArray(steps) || !steps.length || steps.length > SEQUENCE_MAX_STEPS) {
    throw new SequenceInputError(`Supply between 1 and ${SEQUENCE_MAX_STEPS} steps.`);
  }
  if (!Number.isInteger(timeout) || timeout < 1000 || timeout > SEQUENCE_MAX_TIMEOUT_MS) {
    throw new SequenceInputError(`timeout is 1000 to ${SEQUENCE_MAX_TIMEOUT_MS} ms.`);
  }
  return { steps: steps.map(parseStep), timeoutMs: timeout };
}

const NEXT = {
  cancelled: 'The sequence was cancelled.',
  expired: 'The sequence ran out of time.',
  result_unknown: 'The step may have taken effect. Take a snapshot or a screenshot before anything else; never repeat it blindly.',
  user_driving: 'The user is driving this tab. Take a snapshot or a screenshot and continue from what you see.',
  confirmation_required: 'The page asks for a decision (dialog or permission). Read it with list_pages; answering is your call, not the sequence\'s.',
  target_changed: 'The target, tab or document changed. Take a new snapshot.',
  origin_changed: 'The page left the origin the sequence started on. Check where it landed before continuing.',
  condition_unmet: 'An expected condition did not hold. Take a new snapshot.',
  unexpected: 'The step failed. Take a new snapshot before continuing.',
};

/** Why a step failed, read from the error the single tool would have returned. */
function reasonOf(error, signal, timeoutNote) {
  const message = String(error?.message ?? '');
  if (error?.code === 'browser_result_unknown') return 'result_unknown';
  if (error?.code === 'browser_user_driving') return 'user_driving';
  if (signal.aborted) return 'cancelled';
  if (message === timeoutNote || error?.code === 'browser_command_timeout') return 'expired';
  if (/Timed out waiting for the page condition/.test(message)) return 'condition_unmet';
  if (/pending browser dialog|permission/i.test(message)) return 'confirmation_required';
  if (/Stale target|Take a new snapshot|no longer pending|Document changed|tab was closed|lane was closed/i.test(message)) return 'target_changed';
  return 'unexpected';
}

const activeTab = (state) => (Array.isArray(state?.tabs) ? state.tabs.find((tab) => tab?.id === state.activeTabId) : undefined);
const originOf = (url) => {
  const parsed = parseUrl(url);
  return parsed && parsed.origin !== 'null' ? parsed.origin : null;
};

/** What the page holds that the sequence will not answer for the agent. */
function pendingOf(state) {
  const pending = [];
  if (state?.dialog) pending.push('dialog');
  if (Array.isArray(state?.permissions) && state.permissions.length) pending.push('permission');
  if (state?.fileChooser) pending.push('fileChooser');
  return pending;
}

/** The final page, short: where it is and what it waits for. */
function finalOf(state) {
  const tab = activeTab(state);
  const pending = pendingOf(state);
  return { url: tab?.url ?? null, ...(typeof tab?.title === 'string' && { title: tab.title }), ...(pending.length && { pending }) };
}

/**
 * Runs a parsed sequence. `io` holds the single tools' own calls, bounded by the budget passed in:
 * `status(budgetMs)`, `fill(step, deadlineMs)`, `click(step, deadlineMs)`, `wait(args, budgetMs)`,
 * `upload(chooserId, files, budgetMs)`, plus the request's `signal`, `gestureBudgetMs` and `timeoutNote`.
 */
export async function runSequence(plan, io) {
  const deadline = (io.startedAt ?? Date.now()) + plan.timeoutMs;
  const remaining = () => deadline - Date.now();
  const done = [];
  let state;
  let stopped;
  const stop = (index, reason, error) => {
    const detail = error?.message ? String(error.message).slice(0, 300) : undefined;
    stopped = { step: index + 1, reason, next: NEXT[reason], ...(detail && { detail }) };
  };
  const read = async () => { state = await io.status(Math.max(1, remaining())); };
  try { await read(); } catch (error) {
    stop(0, reasonOf(error, io.signal, io.timeoutNote), error);
    return { completed: 0, steps: done, stopped, final: null };
  }
  const tabId = state?.activeTabId;
  const origin = originOf(activeTab(state)?.url);
  // A decision already pending belongs to the agent: the first step would only queue behind it.
  const initial = pendingOf(state);
  if (initial.includes('dialog') || initial.includes('permission')) stop(0, 'confirmation_required');
  else if (initial.includes('fileChooser') && plan.steps[0].op !== 'upload') stop(0, 'unexpected', { message: 'A file chooser is open.' });

  for (const [index, step] of plan.steps.entries()) {
    if (stopped) break;
    if (io.signal.aborted) { stop(index, 'cancelled'); break; }
    if (remaining() <= 0) { stop(index, 'expired'); break; }
    const started = Date.now();
    const line = { op: step.op };
    try {
      switch (step.op) {
        case 'expect': {
          const tab = activeTab(state);
          if (step.origin && originOf(tab?.url) !== step.origin) throw Object.assign(new Error('Origin differs.'), { unmet: true });
          if (step.url !== undefined && !String(tab?.url ?? '').includes(step.url)) throw Object.assign(new Error('URL differs.'), { unmet: true });
          if (step.wait) await io.wait({ ...step.wait, timeout: Math.max(1, Math.min(step.wait.timeout, remaining())) }, remaining() + 2000);
          break;
        }
        case 'wait': {
          await io.wait({ ...step.wait, timeout: Math.max(1, Math.min(step.wait.timeout, remaining())) }, remaining() + 2000);
          break;
        }
        case 'fill': await io.fill(step, Math.min(Date.now() + io.gestureBudgetMs, deadline)); break;
        case 'click': await io.click(step, Math.min(Date.now() + io.gestureBudgetMs, deadline)); break;
        case 'upload': {
          const chooser = state?.fileChooser;
          // Only the chooser the previous step opened, on the sequence's own tab.
          if (!chooser || chooser.tabId !== tabId || typeof chooser.id !== 'string') {
            throw Object.assign(new Error('No file chooser is open. Click the site\'s upload control first.'), { unmet: true });
          }
          if (step.files.length > 1 && chooser.multiple === false) throw new Error('This file chooser takes one file.');
          await io.upload(chooser.id, step.files, remaining());
          line.files = step.files.length;
          break;
        }
      }
    } catch (error) {
      line.ok = false;
      line.ms = Date.now() - started;
      done.push(line);
      stop(index, error?.unmet ? 'condition_unmet' : reasonOf(error, io.signal, io.timeoutNote), error);
      break;
    }
    line.ok = true;
    line.ms = Date.now() - started;
    done.push(line);
    try { await read(); } catch (error) {
      stop(index, reasonOf(error, io.signal, io.timeoutNote), error);
      state = undefined;
      break;
    }
    const tab = activeTab(state);
    const pending = pendingOf(state);
    if (!tab || state.activeTabId !== tabId) stop(index, 'target_changed', { message: 'Another tab is active.' });
    else if (originOf(tab.url) !== origin) stop(index, 'origin_changed');
    else if (pending.includes('dialog') || pending.includes('permission')) stop(index, 'confirmation_required');
    else if (pending.includes('fileChooser') && plan.steps[index + 1]?.op !== 'upload') {
      stop(index, 'unexpected', { message: 'A file chooser opened and no upload step follows.' });
    }
  }
  const completed = done.filter((line) => line.ok).length;
  // Actions are what the agent must not replay: say how many really ran.
  const actions = done.filter((line) => line.ok && ACTIONS.has(line.op)).length;
  return { completed, actions, steps: done, ...(stopped && { stopped }), final: state ? finalOf(state) : null };
}
