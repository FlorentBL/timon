/**
 * The sounds a transcription writes between brackets ("[sniff]", "[sigh]").
 * A closed list, not every bracket: a person may dictate brackets. An
 * annotation can be cut between two fragments, or never closed.
 */
const SOUNDS = [
  'sniff', 'sniffs', 'sniffles', 'sniffing', 'sigh', 'sighs', 'sighing', 'cough', 'coughs', 'coughing',
  'laugh', 'laughs', 'laughing', 'laughter', 'chuckle', 'chuckles', 'chuckling', 'giggle', 'giggles',
  'breath', 'breathes', 'breathing', 'inhale', 'inhales', 'exhale', 'exhales', 'gasp', 'gasps',
  'clears throat', 'clearing throat', 'throat clearing', 'sneeze', 'sneezes', 'yawn', 'yawns', 'hiccup',
  'burp', 'lip smack', 'smack', 'tsk', 'hum', 'hums', 'humming', 'grunt', 'grunts', 'groan', 'groans',
  'whistle', 'whistling', 'swallow', 'swallows', 'click', 'clicks', 'clicking', 'typing', 'knock',
  'knocking', 'beep', 'noise', 'noises', 'background noise', 'static', 'silence', 'pause', 'music',
  'applause', 'unintelligible', 'inaudible', 'crosstalk', 'blank_audio',
];

const SOUND = `(?:${SOUNDS.map((sound) => sound.replace(/ /g, '\\s+')).join('|')})`;
const CLOSED = new RegExp(`\\s*\\[\\s*${SOUND}\\s*\\]\\s*`, 'gi');
/** Opened and never closed: no `]` follows before another bracket. */
const UNCLOSED = new RegExp(`\\s*\\[\\s*${SOUND}\\b(?![^\\[\\]]*\\])\\s*`, 'gi');
const STARTS_CLOSED = new RegExp(`^\\s*\\[\\s*${SOUND}\\s*\\]`, 'i');

/** What removing an annotation leaves: a space, unless punctuation follows. */
function gap(match: string, offset: number, text: string): string {
  return /^[,.]/.test(text.slice(offset + match.length)) ? '' : ' ';
}

/** The second half of a cut annotation, at the head of a turn: `iff]`, `]`. */
function headless(text: string): string {
  return text.replace(/^\s*([a-z_ ]*)\]/i, (match, rest: string) => {
    const tail = rest.trim().toLowerCase();
    return !tail || (tail.length >= 3 && SOUNDS.some((sound) => sound.endsWith(tail))) ? '' : match;
  });
}

/** The first half, at the end of a turn still being said: `[sni`. */
function footless(text: string): string {
  return text.replace(/\[\s*([a-z_]+)$/i, (match, start: string) =>
    (SOUNDS.some((sound) => sound.startsWith(start.toLowerCase())) ? '' : match));
}

export function withoutNoises(text: string): string {
  if (!text.includes('[') && !text.includes(']')) return text;
  return footless(headless(text.replace(CLOSED, gap).replace(UNCLOSED, gap)));
}

/** Nothing but a sound, or a half of one: not something the person said. */
export function isNoiseOnly(text: string): boolean {
  return (text.includes('[') || text.includes(']')) && !/[\p{L}\p{N}]/u.test(withoutNoises(text));
}

/** `next` closes the annotation `opening` started. */
export function closesNoise(opening: string, next: string): boolean {
  return !!opening && STARTS_CLOSED.test(opening + next);
}
