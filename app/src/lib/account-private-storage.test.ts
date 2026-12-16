/**
 * Several people on one browser (audit of 13/12/2026, P1): what one of them
 * wrote or picked is forgotten when they sign out, or when another account
 * signs in where they left it. The keys are written through the real stores,
 * so a store that renames its key without being listed here fails this test.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { announceAccount } from './account-change';
import {
  STORAGE_OWNER_KEY, accountStorageTag, claimAccountStorage, forgetAccountPrivateStorage, watchAccountStorage,
} from './account-private-storage';
import { draftKey, saveDraft } from './composer-draft';
import { promptHistoryKey } from './prompt-history';
import { depositAttachment } from './pending-attachments';
import { saveQueue } from './queued-turns';
import { saveAskDraft, type AskDraft } from './ask-user-draft';
import type { AskUserQuestion } from './ask-user-answers';
import { RESUME_KEY } from '../components/onboarding/setup-entry';
import { machineKey, machineScopedStorage } from './machines/machine-storage';

class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>();
  get length(): number { return this.map.size; }
  key(index: number): string | null { return [...this.map.keys()][index] ?? null; }
  getItem(key: string): string | null { return this.map.get(key) ?? null; }
  setItem(key: string, value: string): void { this.map.set(key, String(value)); }
  removeItem(key: string): void { this.map.delete(key); }
  clear(): void { this.map.clear(); }
  keys(): string[] { return [...this.map.keys()].sort(); }
}

const local = new MemoryStorage();
const session = new MemoryStorage();
Object.defineProperty(globalThis, 'window', {
  value: { localStorage: local, sessionStorage: session, addEventListener() {}, removeEventListener() {} },
  configurable: true,
  writable: true,
});
// Every store reads `window` when it is called, never at import: the fake above is in place in time.

const REMOTE = 'mach-0123456789ab';
const QUESTIONS: AskUserQuestion[] = [{ question: 'Which branch?', header: 'Branch' }];
const ANSWER: AskDraft = { picks: {}, custom: { 'Which branch?': 'my answer' } };

/** What Ada leaves behind, through each store's own writer. */
function adaWrites(): void {
  saveDraft(draftKey('agent-1'), 'my salary review, first draft');
  local.setItem(promptHistoryKey('agent-1'), JSON.stringify(['summarise my medical results']));
  assert.equal(depositAttachment('box-1', { kind: 'text', label: 'notes.txt', text: 'private notes' }).ok, true);
  saveQueue(local, 'mission-ada', [{ id: 'q1', txt: 'then email my lawyer', imgs: [], files: [] }]);
  machineScopedStorage(local).setItem('timon:backend-override:agent-1', 'claude@k3f9a2b1c0');
  machineScopedStorage(local).setItem('timon:model-override:agent-1', 'opus');
  local.setItem('timon:last-route', '/chat?agent=agent-1&mission=mission-ada');
  saveAskDraft(session, 'mission-ada', QUESTIONS, ANSWER);
  session.setItem(RESUME_KEY, JSON.stringify({ agent: 'agent-1', missionId: 'mission-ada' }));
}

/** What the device keeps whoever uses it. */
function devicePrefs(): void {
  local.setItem('timon-theme', 'dark');
  local.setItem('timon.dictation.engine', 'local');
  local.setItem('timon.kanban.filters', '{}');
}

const privateKeysOf = (storage: MemoryStorage) => storage.keys().filter((key) => !['timon-theme', 'timon.dictation.engine', 'timon.kanban.filters'].includes(key));

test('signing out forgets what the person wrote, on every machine, and keeps the device\'s preferences', () => {
  local.clear(); session.clear();
  devicePrefs();
  adaWrites();
  local.setItem(machineKey('timon.composer-draft.v1:agent-9', REMOTE), 'a draft on a remote machine');
  local.setItem(STORAGE_OWNER_KEY, accountStorageTag('ada'));
  assert.ok(privateKeysOf(local).length >= 8, 'every store wrote its key');
  assert.ok(session.length >= 2);

  const removed = forgetAccountPrivateStorage();
  assert.ok(removed >= 10);
  assert.deepEqual(local.keys(), ['timon-theme', 'timon.dictation.engine', 'timon.kanban.filters']);
  assert.deepEqual(session.keys(), []);
});

test('another account signing in where someone left their things forgets them first', () => {
  local.clear(); session.clear();
  devicePrefs();
  assert.equal(claimAccountStorage('ada'), false, 'the first account of the browser forgets nothing');
  adaWrites();
  assert.equal(claimAccountStorage('ada'), false, 'the same account keeps its drafts');
  assert.ok(local.getItem(draftKey('agent-1')));

  assert.equal(claimAccountStorage('bob'), true);
  assert.deepEqual(privateKeysOf(local), [STORAGE_OWNER_KEY]);
  assert.equal(local.getItem(STORAGE_OWNER_KEY), accountStorageTag('bob'));
  assert.deepEqual(session.keys(), []);
  assert.equal(local.getItem('timon-theme'), 'dark');
});

test('the owner is recorded as a tag, never as the account id', () => {
  local.clear();
  claimAccountStorage('3f0c8f4e-account-id');
  const stored = local.getItem(STORAGE_OWNER_KEY) ?? '';
  assert.match(stored, /^[0-9a-f]{8}$/);
  assert.ok(!stored.includes('3f0c8f4e'));
  assert.notEqual(accountStorageTag('ada'), accountStorageTag('bob'));
});

test('drafts written before this version are adopted, not dropped', () => {
  local.clear(); session.clear();
  adaWrites();
  assert.equal(claimAccountStorage('ada'), false);
  assert.ok(local.getItem(draftKey('agent-1')));
});

test('a claim on one machine leaves another machine\'s keys alone', () => {
  local.clear(); session.clear();
  local.setItem(machineKey('timon.composer-draft.v1:agent-9', REMOTE), 'remote draft');
  claimAccountStorage('ada');
  adaWrites();
  claimAccountStorage('bob');
  assert.equal(local.getItem(draftKey('agent-1')), null);
  assert.equal(local.getItem(machineKey('timon.composer-draft.v1:agent-9', REMOTE)), 'remote draft');
});

test('the workspace\'s announcements drive the claim', () => {
  local.clear(); session.clear();
  watchAccountStorage();
  announceAccount('ada');
  adaWrites();
  announceAccount(null);
  assert.ok(local.getItem(draftKey('agent-1')), 'the login page alone forgets nothing: signing out does');
  announceAccount('bob');
  assert.equal(local.getItem(draftKey('agent-1')), null);
  assert.equal(local.getItem(STORAGE_OWNER_KEY), accountStorageTag('bob'));
});

test('a blocked storage is no error', () => {
  assert.equal(claimAccountStorage('ada', { local: null }), false);
  const throwing = { getItem() { throw new Error('denied'); } } as unknown as Storage;
  assert.equal(claimAccountStorage('ada', { local: throwing }), false);
});
