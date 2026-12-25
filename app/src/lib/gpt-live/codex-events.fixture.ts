/**
 * Data channel events of a real Codex 0.179.0 session (realtime v3), in the
 * order they arrived, ids shortened.
 */
// french-ok-file: the session replayed here was spoken in French; the words are the recorded data.
const fragment = (speaker: 'input' | 'output', text: string, start_ms: number, end_ms: number) => ({
  type: `${speaker}_transcript.added`,
  start_ms,
  end_ms,
  item: { id: `item_${start_ms}`, type: `${speaker}_transcript`, text },
});

// i18n-exempt: recorded speech, replayed by the tests
export const REQUEST = 'Bonjour, est-ce que tu peux lister les fichiers du projet , s\'il te plaît';

export const OPENING = [
  { type: 'session.started' },
  { type: 'session.usage.updated' },
  { type: 'session.context.appended' },
  { type: 'turn.created', turn: { id: 'turn_v', role: 'assistant', start_ms: 400, end_ms: 600, transcript: ' Salut !' } },
  fragment('output', ' Salut !', 400, 600),
  { type: 'turn.delta', turn_id: 'turn_v', delta: ' Comment', start_ms: 600, end_ms: 800 },
  fragment('output', ' Comment puis-je t\'aider ?', 600, 1800),
  { type: 'turn.done', turn: { id: 'turn_v', role: 'assistant', start_ms: 400, end_ms: 1800, transcript: ' Salut ! Comment puis-je t\'aider ?' } },
];

export const REQUESTED = [
  { type: 'turn.created', turn: { id: 'turn_u', role: 'user', start_ms: 3000, end_ms: 3200, transcript: 'Bonjour' } },
  fragment('input', 'Bonjour', 3000, 3200),
  fragment('input', ', est', 3200, 3400),
  fragment('input', '-ce que tu peux lister les fichiers du projet', 3400, 6000),
  {
    type: 'delegation.created',
    offset_ms: 6800,
    item: {
      id: 'item_z',
      type: 'delegation',
      content: [{ type: 'input_text', text: REQUEST }],
      handoff_id: 'handoff_1',
      target: 'client',
      user_bidi_turn_id: 'turn_u',
    },
  },
];

/** What still arrives for the request once it is handed over, then the voice
 *  filling the silence while the agent works. */
export const WAITING = [
  // i18n-exempt: recorded speech, replayed by the tests
  fragment('input', ' , s\'il te plaît', 6000, 6600),
  { type: 'turn.done', turn: { id: 'turn_u', role: 'user', start_ms: 3000, end_ms: 6600, transcript: REQUEST } },
  fragment('output', ' D\'accord, je regarde…', 7000, 8200),
];

export const READING = [
  fragment('output', ' Il y a deux fichiers.', 12000, 13500),
];
