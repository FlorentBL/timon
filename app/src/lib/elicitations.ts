/**
 * An MCP elicitation: a server the agent calls asks the USER to confirm an
 * action or fill in a few fields (`elicitation/create`), and the agent's turn
 * waits for the answer. Mirrors `ElicitationView` / `ElicitationField`
 * (orchestrator/src/elicitations.ts): the app and the daemon are separate
 * packages, no import possible.
 *
 * The daemon has already read the server's `requestedSchema` into a list of
 * fields; this module turns each field into a control, keeps what the person
 * types as text, and only at the end converts it to the values the schema
 * asks for. The daemon checks the answer again: an accept is the user's
 * confirmation sent to the MCP server.
 */

export const ELICITATION_REQUEST_EVENT = 'elicitation_request';
export const ELICITATION_RESOLVED_EVENT = 'elicitation_resolved';

const FIELD_TYPES = ['string', 'number', 'integer', 'boolean', 'array'] as const;
export type ElicitationFieldType = (typeof FIELD_TYPES)[number];

export type ElicitationValue = string | number | boolean | string[];

export type ElicitationField = {
  name: string;
  type: ElicitationFieldType;
  title: string | null;
  description: string | null;
  required: boolean;
  options: string[] | null;
  optionLabels: string[] | null;
  default: ElicitationValue | null;
  format: string | null;
  minLength: number | null;
  maxLength: number | null;
  minimum: number | null;
  maximum: number | null;
};

export const ELICITATION_STATUSES = ['pending', 'accepted', 'declined', 'cancelled', 'expired', 'closed', 'withdrawn', 'gone'] as const;
/**
 * `cancelled` = the person cancelled; `expired` = nobody answered in time;
 * `closed` = the turn stopped, its process exited or the mission ended;
 * `withdrawn` = the agent stopped waiting for it (its tool call was aborted);
 * `gone` = the daemon no longer knows it (restarted since).
 */
export type ElicitationStatus = (typeof ELICITATION_STATUSES)[number];

export type ElicitationView = {
  id: string;
  missionId: string;
  agent: string;
  serverName: string;
  message: string;
  mode: 'form' | 'url';
  url: string | null;
  fields: ElicitationField[];
  acceptable: boolean;
  createdAt: number;
  expiresAt: number;
  /** `url` mode: when the server reported the external step done; the card still awaits the answer. */
  completedAt: number | null;
  status: ElicitationStatus;
};

export type ElicitationAction = 'accept' | 'decline' | 'cancel';

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u0080-\u009f\u2028\u2029]/;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const strings = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? [...v as string[]] : null);

function parseValue(v: unknown): ElicitationValue | null {
  if (typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  return strings(v);
}

function parseField(raw: unknown): ElicitationField | null {
  if (!isRecord(raw)) return null;
  const name = str(raw.name);
  const type = (FIELD_TYPES as readonly unknown[]).includes(raw.type) ? raw.type as ElicitationFieldType : null;
  if (!name || !type) return null;
  const options = strings(raw.options);
  const labels = strings(raw.optionLabels);
  return {
    name,
    type,
    title: str(raw.title),
    description: str(raw.description),
    required: raw.required === true,
    options: options && options.length > 0 ? options : null,
    optionLabels: labels && options && labels.length === options.length ? labels : null,
    default: parseValue(raw.default),
    format: str(raw.format),
    minLength: num(raw.minLength),
    maxLength: num(raw.maxLength),
    minimum: num(raw.minimum),
    maximum: num(raw.maximum),
  };
}

function safeUrl(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch { return null; }
}

/**
 * The payload of an `elicitation_request` event, or null when it is not one.
 * The texts come from an MCP server: they are drawn as text nodes, and a
 * control character in the server's name is a forged card, refused.
 */
export function parseElicitationRequest(raw: unknown): ElicitationView | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  const missionId = str(raw.missionId);
  const agent = str(raw.agent);
  const serverName = str(raw.serverName);
  const mode = raw.mode === 'url' ? 'url' : raw.mode === 'form' ? 'form' : null;
  if (!id || !missionId || !agent || !serverName || !mode) return null;
  if ([agent, serverName].some((s) => CONTROL_CHARS.test(s))) return null;
  const fields = Array.isArray(raw.fields) ? raw.fields.map(parseField).filter((f): f is ElicitationField => f !== null) : [];
  const url = mode === 'url' ? safeUrl(raw.url) : null;
  return {
    id,
    missionId,
    agent,
    serverName,
    message: typeof raw.message === 'string' ? raw.message : '',
    mode,
    url,
    fields: mode === 'form' ? fields : [],
    acceptable: raw.acceptable !== false && (mode === 'form' || url !== null),
    createdAt: num(raw.createdAt) ?? 0,
    expiresAt: num(raw.expiresAt) ?? 0,
    completedAt: mode === 'url' ? num(raw.completedAt) : null,
    status: 'pending',
  };
}

export const ELICITATION_COMPLETED_EVENT = 'elicitation_completed';

/** The payload of an `elicitation_completed` event: the card it concerns and when. */
export function parseElicitationCompletion(raw: unknown): { id: string; completedAt: number } | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  const completedAt = num(raw.completedAt);
  return id && completedAt !== null ? { id, completedAt } : null;
}

/** A card already answered keeps its outcome; only an open `url` card is marked done. */
export function applyElicitationCompletion(view: ElicitationView, completion: { id: string; completedAt: number }): ElicitationView {
  if (view.id !== completion.id || view.status !== 'pending' || view.mode !== 'url') return view;
  return { ...view, completedAt: completion.completedAt };
}

export type ElicitationResolution = { id: string; status: Exclude<ElicitationStatus, 'pending' | 'gone'> };

/** The outcome an `elicitation_resolved` audit line carries; `null` for one that opened no card. */
export function parseElicitationResolution(raw: unknown): ElicitationResolution | null {
  if (!isRecord(raw) || raw.card === false) return null;
  const id = str(raw.id);
  if (!id) return null;
  if (raw.action === 'accept') return { id, status: 'accepted' };
  if (raw.action === 'decline') return { id, status: 'declined' };
  if (raw.action !== 'cancel') return null;
  if (raw.origin === 'user') return { id, status: 'cancelled' };
  if (raw.origin === 'withdrawn') return { id, status: 'withdrawn' };
  return { id, status: raw.origin === 'timeout' ? 'expired' : 'closed' };
}

/** An outcome is final: a late or replayed event never sends a card back to pending. */
export function applyElicitationResolution(view: ElicitationView, resolution: ElicitationResolution): ElicitationView {
  if (view.id !== resolution.id || view.status !== 'pending') return view;
  return { ...view, status: resolution.status };
}

/** Pending on the daemon's side, but past its expiry here: the card stops offering its answers. */
export function elicitationExpired(view: ElicitationView, now: number = Date.now()): boolean {
  return view.status === 'pending' && view.expiresAt > 0 && view.expiresAt <= now;
}

/* ── Fields ─────────────────────────────────────────────────────────────── */

/**
 * The control a field is drawn with. A choice of a few values shows them all
 * (`radio`), a longer one is a list (`select`); a string's `format` picks the
 * browser's own input, so the keyboard and the date picker fit.
 */
export type ElicitationControl =
  | 'text' | 'email' | 'url' | 'date' | 'datetime'
  | 'number' | 'checkbox' | 'radio' | 'select' | 'multi';

/** Beyond this many choices, a single choice becomes a list instead of a row of buttons. */
export const RADIO_MAX_OPTIONS = 5;

export function controlOf(field: ElicitationField): ElicitationControl {
  if (field.type === 'boolean') return 'checkbox';
  if (field.type === 'array') return 'multi';
  if (field.type === 'number' || field.type === 'integer') return 'number';
  if (field.options) return field.options.length <= RADIO_MAX_OPTIONS ? 'radio' : 'select';
  switch (field.format) {
    case 'email': return 'email';
    case 'uri': return 'url';
    case 'date': return 'date';
    case 'date-time': return 'datetime';
    default: return 'text';
  }
}

/** What the person has typed or ticked: text for the inputs, a flag, a list. */
export type DraftValue = string | boolean | string[];
export type ElicitationDraft = Record<string, DraftValue>;

const pad = (n: number): string => String(n).padStart(2, '0');

/** An RFC 3339 instant as `<input type="datetime-local">` shows it, in local time. */
export function toLocalDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function draftOf(field: ElicitationField): DraftValue {
  const d = field.default;
  switch (field.type) {
    case 'boolean': return typeof d === 'boolean' ? d : false;
    case 'array': return Array.isArray(d) ? d.filter((v) => field.options?.includes(v) ?? true) : [];
    case 'number':
    case 'integer': return typeof d === 'number' ? String(d) : '';
    default: {
      if (typeof d !== 'string') return '';
      if (field.options && !field.options.includes(d)) return '';
      return field.format === 'date-time' ? toLocalDateTime(d) : d;
    }
  }
}

/** The form as it opens: each field at the server's default, or empty. */
export function initialDraft(fields: readonly ElicitationField[]): ElicitationDraft {
  return Object.fromEntries(fields.map((f) => [f.name, draftOf(f)]));
}

export type FieldError =
  | { key: 'required' }
  | { key: 'email' } | { key: 'url' } | { key: 'date' } | { key: 'dateTime' }
  | { key: 'number' } | { key: 'integer' }
  | { key: 'minLength'; limit: number } | { key: 'maxLength'; limit: number }
  | { key: 'minimum'; limit: number } | { key: 'maximum'; limit: number }
  | { key: 'choice' };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function validDate(text: string): boolean {
  const m = DATE_RE.exec(text);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

function validUri(text: string): boolean {
  try {
    return new URL(text).protocol.length > 1;
  } catch { return false; }
}

type Read = { value: ElicitationValue | undefined; error: FieldError | null };

/** One field's draft read as the value the schema asks for, or why it cannot be. */
function readField(field: ElicitationField, draft: DraftValue | undefined): Read {
  const missing = (): Read => ({ value: undefined, error: field.required ? { key: 'required' } : null });
  switch (field.type) {
    case 'boolean':
      return { value: draft === true, error: null };
    case 'array': {
      const list = Array.isArray(draft) ? draft : [];
      if (list.length === 0) return missing();
      if (field.options && list.some((v) => !field.options!.includes(v))) return { value: undefined, error: { key: 'choice' } };
      return { value: list, error: null };
    }
    case 'number':
    case 'integer': {
      const text = typeof draft === 'string' ? draft.trim() : '';
      if (text === '') return missing();
      const n = Number(text);
      if (!Number.isFinite(n)) return { value: undefined, error: { key: 'number' } };
      if (field.type === 'integer' && !Number.isInteger(n)) return { value: undefined, error: { key: 'integer' } };
      if (field.minimum !== null && n < field.minimum) return { value: undefined, error: { key: 'minimum', limit: field.minimum } };
      if (field.maximum !== null && n > field.maximum) return { value: undefined, error: { key: 'maximum', limit: field.maximum } };
      return { value: n, error: null };
    }
    default: {
      const text = typeof draft === 'string' ? draft : '';
      if (text.trim() === '') return missing();
      if (field.options) {
        return field.options.includes(text) ? { value: text, error: null } : { value: undefined, error: { key: 'choice' } };
      }
      let value = text;
      switch (field.format) {
        case 'email': if (!EMAIL_RE.test(text.trim())) return { value: undefined, error: { key: 'email' } }; value = text.trim(); break;
        case 'uri': if (!validUri(text.trim())) return { value: undefined, error: { key: 'url' } }; value = text.trim(); break;
        case 'date': if (!validDate(text)) return { value: undefined, error: { key: 'date' } }; break;
        case 'date-time': {
          const d = new Date(text);
          if (Number.isNaN(d.getTime())) return { value: undefined, error: { key: 'dateTime' } };
          value = d.toISOString();
          break;
        }
        default: break;
      }
      if (field.minLength !== null && value.length < field.minLength) return { value: undefined, error: { key: 'minLength', limit: field.minLength } };
      if (field.maxLength !== null && value.length > field.maxLength) return { value: undefined, error: { key: 'maxLength', limit: field.maxLength } };
      return { value, error: null };
    }
  }
}

export type ReadForm = {
  /** What an `accept` sends: the fields that hold a value, typed as the schema says. */
  content: Record<string, ElicitationValue>;
  errors: Record<string, FieldError>;
  valid: boolean;
};

/** The whole form read: Accept stays disabled while `valid` is false. */
export function readForm(fields: readonly ElicitationField[], draft: ElicitationDraft): ReadForm {
  const content: Record<string, ElicitationValue> = {};
  const errors: Record<string, FieldError> = {};
  for (const field of fields) {
    const { value, error } = readField(field, draft[field.name]);
    if (error) errors[field.name] = error;
    else if (value !== undefined) content[field.name] = value;
  }
  return { content, errors, valid: Object.keys(errors).length === 0 };
}

/* ── Answer ─────────────────────────────────────────────────────────────── */

export type ElicitationAnswerError = 'gone' | 'withdrawn' | 'invalid' | 'forbidden' | 'network';
export type ElicitationAnswerOutcome = { ok: true; status: ElicitationStatus } | { ok: false; error: ElicitationAnswerError; message: string | null };

const STATUS_OF: Readonly<Record<ElicitationAction, ElicitationStatus>> = { accept: 'accepted', decline: 'declined', cancel: 'cancelled' };

/** The person's answer, from their browser session: only a person may accept. */
export async function answerElicitationRequest(
  id: string,
  action: ElicitationAction,
  content?: Record<string, ElicitationValue>,
): Promise<ElicitationAnswerOutcome> {
  let res: Response;
  try {
    // The values in the body, never the URL: a query string lands in logs and history.
    res = await fetch(`/api/ui/elicitations/${encodeURIComponent(id)}/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(action === 'accept' && content ? { action, content } : { action }),
      cache: 'no-store',
      credentials: 'same-origin',
    });
  } catch {
    return { ok: false, error: 'network', message: null };
  }
  if (res.ok) return { ok: true, status: STATUS_OF[action] };
  const body = (await res.json().catch(() => null)) as { code?: unknown; error?: unknown; message?: unknown } | null;
  const message = typeof body?.message === 'string' ? body.message : typeof body?.error === 'string' ? body.error : null;
  if (res.status === 404) return { ok: false, error: 'gone', message };
  // The agent gave the request up before this answer: it went nowhere.
  if (res.status === 409 && body?.code === 'elicitation_withdrawn') return { ok: false, error: 'withdrawn', message };
  if (res.status === 403) return { ok: false, error: 'forbidden', message };
  if (res.status === 400) return { ok: false, error: 'invalid', message };
  return { ok: false, error: 'network', message };
}
