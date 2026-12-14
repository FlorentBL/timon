import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  clear, deserialize, editText, enqueue, excerpt, loadQueue, moveDown, moveUp, putBack, remove, saveQueue,
  serialize, takeHead, MAX_PERSISTED_ATTACHMENT_CHARS, type QueuedTurn,
} from './queued-turns';

const mk = (txt: string): Omit<QueuedTurn, 'id'> => ({ txt, imgs: [], files: [] });
const build = (...txts: string[]): QueuedTurn[] => txts.reduce<QueuedTurn[]>((q, t) => enqueue(q, mk(t)), []);
const texts = (q: readonly QueuedTurn[]) => q.map((t) => t.txt);

test('enqueue appends with a unique id and does not mutate', () => {
  const a = build('a');
  const b = enqueue(a, mk('b'));
  assert.equal(a.length, 1);
  assert.deepEqual(texts(b), ['a', 'b']);
  assert.notEqual(b[0]?.id, b[1]?.id);
});

test('editText changes one turn and refuses an empty text', () => {
  const q = build('a', 'b');
  const id = q[1]!.id;
  assert.deepEqual(texts(editText(q, id, 'B2')), ['a', 'B2']);
  assert.deepEqual(texts(editText(q, id, '   ')), ['a', 'b']);
});

test('remove, moveUp, moveDown and their edges', () => {
  const q = build('a', 'b', 'c');
  const [a, b, c] = q.map((t) => t.id) as [string, string, string];
  assert.deepEqual(texts(remove(q, b)), ['a', 'c']);
  assert.deepEqual(texts(moveUp(q, c)), ['a', 'c', 'b']);
  assert.deepEqual(texts(moveDown(q, a)), ['b', 'a', 'c']);
  assert.deepEqual(texts(moveUp(q, a)), ['a', 'b', 'c']);
  assert.deepEqual(texts(moveDown(q, c)), ['a', 'b', 'c']);
  assert.deepEqual(texts(moveDown(q, 'nope')), ['a', 'b', 'c']);
});

test('takeHead / putBack / clear', () => {
  const q = build('a', 'b');
  const { head, rest } = takeHead(q);
  assert.equal(head?.txt, 'a');
  assert.deepEqual(texts(putBack(rest, head!)), ['a', 'b']);
  assert.equal(takeHead([]).head, null);
  assert.deepEqual(clear(), []);
});

test('serialize round-trips text, reply and small attachments', () => {
  const q = enqueue([], {
    txt: 'hello',
    reply: { eventId: 3, role: 'agent', excerpt: 'x' },
    imgs: [{ id: 'i', mediaType: 'image/png', base64: 'AAAA', previewUrl: 'blob:x', size: 3 }],
    files: [],
  });
  const { json, droppedAttachments } = serialize(q);
  assert.equal(droppedAttachments, 0);
  const back = deserialize(json);
  assert.equal(back[0]?.txt, 'hello');
  assert.equal(back[0]?.reply?.eventId, 3);
  assert.equal(back[0]?.imgs[0]?.base64, 'AAAA');
  assert.match(back[0]?.imgs[0]?.previewUrl ?? '', /^data:image\/png/);
});

test('serialize drops oversized attachments and counts them', () => {
  const q = enqueue([], {
    txt: 't',
    imgs: [{ id: 'i', mediaType: 'image/png', base64: 'A'.repeat(MAX_PERSISTED_ATTACHMENT_CHARS + 1), previewUrl: '', size: 1 }],
    files: [],
  });
  const { json, droppedAttachments } = serialize(q);
  assert.equal(droppedAttachments, 1);
  assert.equal(deserialize(json)[0]?.imgs.length, 0);
});

test('deserialize tolerates garbage', () => {
  assert.deepEqual(deserialize(null), []);
  assert.deepEqual(deserialize('{nope'), []);
  assert.deepEqual(deserialize('{"a":1}'), []);
  assert.deepEqual(deserialize('[1,{"txt":5},{"txt":"ok"}]').map((t) => t.txt), ['ok']);
});

test('saveQueue / loadQueue use one key per conversation and clean up when empty', () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  saveQueue(storage, 'm1', build('a'));
  saveQueue(storage, 'm2', build('b'));
  assert.deepEqual(texts(loadQueue(storage, 'm1')), ['a']);
  assert.deepEqual(texts(loadQueue(storage, 'm2')), ['b']);
  saveQueue(storage, 'm1', []);
  assert.equal(store.size, 1);
  assert.deepEqual(loadQueue(storage, 'm1'), []);
});

test('excerpt collapses whitespace and truncates', () => {
  assert.equal(excerpt('a\n\n b'), 'a b');
  assert.equal(excerpt('x'.repeat(200), 10).length, 10);
});
