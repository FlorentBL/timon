/**
 * The sign-in a codex mission runs on, on a fake file system that models what the bug was made of:
 * inodes shared by hard links, symbolic links a machine may refuse (Windows without the privilege),
 * and the CLI persisting a refresh by writing a temporary file and renaming it over `auth.json`, which
 * it refuses to do while the file has more than one link (`persist_failed`).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { posix } from 'node:path';

const { exposeCodexAuth, returnRefreshedAuth, detachHardLinks } = await import('../../official-providers/provider-codex/lib/auth-link.js');

type Inode = { data: Buffer; mtimeMs: number };
type Entry = { kind: 'file'; inode: Inode } | { kind: 'symlink'; target: string };

function fsError(code: string, path: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: ${path}`), { code });
}

class FakeFs {
  readonly entries = new Map<string, Entry>();
  private clock = 1_000;
  /** Folders a rename into is refused (a sign-in folder the daemon cannot write). */
  readonly readOnlyDirs = new Set<string>();

  constructor(readonly symlinks: boolean) {}

  private tick(): number { return ++this.clock; }

  /** The path of the file `path` leads to, symbolic links followed. */
  private follow(path: string): string {
    for (let depth = 0; depth < 8; depth++) {
      const entry = this.entries.get(path);
      if (!entry) throw fsError('ENOENT', path);
      if (entry.kind === 'file') return path;
      path = posix.resolve(posix.dirname(path), entry.target);
    }
    throw fsError('ELOOP', path);
  }

  private fileAt(path: string): Inode {
    return (this.entries.get(this.follow(path)) as { inode: Inode }).inode;
  }

  private stats(entry: Entry) {
    const nlink = entry.kind === 'file'
      ? [...this.entries.values()].filter((other) => other.kind === 'file' && other.inode === entry.inode).length
      : 1;
    return {
      isSymbolicLink: () => entry.kind === 'symlink',
      isFile: () => entry.kind === 'file',
      nlink,
      mtimeMs: entry.kind === 'file' ? entry.inode.mtimeMs : 0,
    };
  }

  lstatSync(path: string) {
    const entry = this.entries.get(path);
    if (!entry) throw fsError('ENOENT', path);
    return this.stats(entry);
  }

  statSync(path: string) { return this.stats(this.entries.get(this.follow(path))!); }

  realpathSync(path: string): string { return this.follow(path); }

  readFileSync(path: string): Buffer { return Buffer.from(this.fileAt(path).data); }

  /** As `fs.writeFileSync`: an existing file is written in place, through a link, keeping its inode. */
  writeFileSync(path: string, data: string | Uint8Array): void {
    const bytes = Buffer.from(data);
    try {
      const inode = this.fileAt(path);
      inode.data = bytes;
      inode.mtimeMs = this.tick();
    } catch {
      this.entries.set(path, { kind: 'file', inode: { data: bytes, mtimeMs: this.tick() } });
    }
  }

  /** Replaces the entry at `to`, whatever it was: a hard link is broken, a symbolic link replaced. */
  renameSync(from: string, to: string): void {
    const entry = this.entries.get(from);
    if (!entry) throw fsError('ENOENT', from);
    if (this.readOnlyDirs.has(posix.dirname(to))) throw fsError('EACCES', to);
    this.entries.delete(from);
    this.entries.set(to, entry);
  }

  unlinkSync(path: string): void {
    if (!this.entries.delete(path)) throw fsError('ENOENT', path);
  }

  rmSync(path: string, options?: { force?: boolean }): void {
    if (!this.entries.delete(path) && !options?.force) throw fsError('ENOENT', path);
  }

  linkSync(source: string, target: string): void {
    this.entries.set(target, { kind: 'file', inode: this.fileAt(source) });
  }

  symlinkSync(source: string, target: string): void {
    if (!this.symlinks) throw fsError('EPERM', target);
    this.entries.set(target, { kind: 'symlink', target: source });
  }

  /** Windows' CopyFile keeps the last-write time: the copy is not newer than its source. */
  copyFileSync(source: string, target: string): void {
    const inode = this.fileAt(source);
    this.entries.set(target, { kind: 'file', inode: { data: Buffer.from(inode.data), mtimeMs: inode.mtimeMs } });
  }

  text(path: string): string { return this.readFileSync(path).toString('utf8'); }
}

/** The CLI persisting a sign-in (`codex login`, or a refresh): refused on a hard-linked file, then a temporary file renamed over it. */
function codexPersist(fs: FakeFs, path: string, content: string): void {
  try {
    if (fs.lstatSync(path).nlink > 1) throw new Error('persist_failed: auth.json has hard links');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  fs.writeFileSync(`${path}.tmp`, content);
  fs.renameSync(`${path}.tmp`, path);
}

/** What `scratch.link` walks in the daemon: symbolic link, hard link, copy. */
function scratchLink(fs: FakeFs, source: string, dest: string) {
  return () => {
    try { fs.symlinkSync(source, dest); return 'symlink'; } catch { /* no privilege */ }
    try { fs.linkSync(source, dest); return 'hardlink'; } catch { /* another volume */ }
    fs.copyFileSync(source, dest);
    return 'copy';
  };
}

const HOST = '/home/u/.codex/auth.json';
const mission = (id: string) => `/home/u/.timon/provider-runs/provider-codex/${id}/auth.json`;
const signIn = (token: string, day: number) => JSON.stringify({ tokens: { refresh_token: token }, last_refresh: `2026-12-${String(day).padStart(2, '0')}T00:00:00Z` });

function expose(fs: FakeFs, dest: string, sameSource = true, warnings: string[] = []) {
  return exposeCodexAuth({ dest, source: HOST, sameSource, link: scratchLink(fs, HOST, dest), warn: (text: string) => warnings.push(text) }, fs);
}

test('Windows without the symbolic-link privilege: the mission gets a copy, never a hard link', () => {
  const fs = new FakeFs(false);
  fs.writeFileSync(HOST, signIn('rt-1', 1));
  assert.equal(expose(fs, mission('a'), false), 'copy');
  assert.equal(fs.lstatSync(mission('a')).nlink, 1);
  assert.equal(fs.lstatSync(HOST).nlink, 1, 'the host\'s sign-in keeps a single link');
  assert.equal(fs.text(mission('a')), signIn('rt-1', 1));
  // Many missions later, still one link: `codex login` on the host persists.
  for (const id of ['b', 'c', 'd']) expose(fs, mission(id), false);
  codexPersist(fs, HOST, signIn('rt-login', 2));
  assert.equal(fs.text(HOST), signIn('rt-login', 2));
});

test('a refresh the CLI makes in the mission goes back to the host at the end of the turn', () => {
  const fs = new FakeFs(false);
  fs.writeFileSync(HOST, signIn('rt-1', 1));
  expose(fs, mission('a'), false);
  codexPersist(fs, mission('a'), signIn('rt-2', 2));
  assert.equal(returnRefreshedAuth(mission('a'), HOST, fs), 'returned');
  assert.equal(fs.text(HOST), signIn('rt-2', 2), 'the host holds the rotated refresh token');
  assert.equal(fs.lstatSync(HOST).nlink, 1);
  // Returned once: nothing more to do, and another mission starts on the fresh token.
  assert.equal(returnRefreshedAuth(mission('a'), HOST, fs), 'current');
  expose(fs, mission('b'), false);
  assert.equal(fs.text(mission('b')), signIn('rt-2', 2));
});

test('a refresh missed at the end of a turn is returned before the next one', () => {
  const fs = new FakeFs(false);
  fs.writeFileSync(HOST, signIn('rt-1', 1));
  expose(fs, mission('a'), false);
  codexPersist(fs, mission('a'), signIn('rt-2', 2));
  assert.equal(expose(fs, mission('a')), 'copy');
  assert.equal(fs.text(HOST), signIn('rt-2', 2));
  assert.equal(fs.text(mission('a')), signIn('rt-2', 2));
});

test('a symbolic link the CLI replaced with a file: the refresh goes back, and the link comes back', () => {
  const fs = new FakeFs(true);
  fs.writeFileSync(HOST, signIn('rt-1', 1));
  assert.equal(expose(fs, mission('a'), false), 'symlink');
  codexPersist(fs, mission('a'), signIn('rt-2', 2));
  assert.equal(fs.lstatSync(mission('a')).isSymbolicLink(), false, 'the rename replaced the link');
  assert.equal(expose(fs, mission('a')), 'symlink');
  assert.equal(fs.text(HOST), signIn('rt-2', 2));
  assert.equal(fs.lstatSync(mission('a')).isSymbolicLink(), true);
});

test('hard links left by earlier missions are undone: the host can sign in again, each mission gets a copy', () => {
  const fs = new FakeFs(false);
  fs.writeFileSync(HOST, signIn('rt-1', 1));
  for (const id of ['a', 'b', 'c']) fs.linkSync(HOST, mission(id));
  assert.equal(fs.lstatSync(HOST).nlink, 4);
  assert.throws(() => codexPersist(fs, HOST, signIn('rt-login', 2)), /persist_failed/, 'the bug, reproduced');

  const warnings: string[] = [];
  assert.equal(expose(fs, mission('a'), true, warnings), 'copy');
  assert.equal(fs.lstatSync(HOST).nlink, 1, 'the host has a file of its own');
  assert.equal(fs.lstatSync(mission('a')).nlink, 1);
  assert.ok(warnings.some((text) => /hard links/.test(text)));
  codexPersist(fs, HOST, signIn('rt-login', 2));
  assert.equal(fs.text(HOST), signIn('rt-login', 2));

  // A mission still on its old link: its next turn runs on a copy of the new sign-in, and its
  // stale credential never overwrites the host's.
  assert.equal(expose(fs, mission('b')), 'copy');
  assert.equal(fs.text(mission('b')), signIn('rt-login', 2));
  assert.equal(fs.text(HOST), signIn('rt-login', 2));
  assert.equal(fs.lstatSync(mission('b')).nlink, 1);
});

test('a host that signed in again since wins over an older mission copy', () => {
  const fs = new FakeFs(false);
  fs.writeFileSync(HOST, signIn('rt-1', 1));
  expose(fs, mission('a'), false);
  codexPersist(fs, mission('a'), signIn('rt-2', 2));
  codexPersist(fs, HOST, signIn('rt-login', 3));
  assert.equal(returnRefreshedAuth(mission('a'), HOST, fs), 'current');
  assert.equal(expose(fs, mission('a')), 'copy');
  assert.equal(fs.text(HOST), signIn('rt-login', 3));
  assert.equal(fs.text(mission('a')), signIn('rt-login', 3));
});

test('without a refresh stamp, the newer file wins', () => {
  const fs = new FakeFs(false);
  fs.writeFileSync(HOST, '{"tokens":{"refresh_token":"rt-1"}}');
  expose(fs, mission('a'), false);
  codexPersist(fs, mission('a'), '{"tokens":{"refresh_token":"rt-2"}}');
  assert.equal(returnRefreshedAuth(mission('a'), HOST, fs), 'returned');
  assert.equal(fs.text(HOST), '{"tokens":{"refresh_token":"rt-2"}}');
});

test('a sign-in that cannot be written back stays in the mission, and the next turn tries again', () => {
  const fs = new FakeFs(false);
  fs.writeFileSync(HOST, signIn('rt-1', 1));
  expose(fs, mission('a'), false);
  codexPersist(fs, mission('a'), signIn('rt-2', 2));
  fs.readOnlyDirs.add(posix.dirname(HOST));
  assert.equal(returnRefreshedAuth(mission('a'), HOST, fs), 'failed');
  const warnings: string[] = [];
  assert.equal(expose(fs, mission('a'), true, warnings), 'copy');
  assert.equal(fs.text(mission('a')), signIn('rt-2', 2), 'the only valid refresh token is kept');
  assert.ok(warnings.some((text) => /could not be written back/.test(text)));
  assert.equal([...fs.entries.keys()].some((path) => path.endsWith('.tmp')), false, 'no temporary file left behind');
  fs.readOnlyDirs.clear();
  expose(fs, mission('a'));
  assert.equal(fs.text(HOST), signIn('rt-2', 2));
});

test('nothing is written back across sign-ins, nor anything that is not a credential, nor after a sign-out', () => {
  const fs = new FakeFs(false);
  fs.writeFileSync(HOST, signIn('rt-host', 1));
  // The copy came from another sign-in (an account the mission ran on before).
  fs.writeFileSync(mission('a'), signIn('rt-account', 9));
  assert.equal(expose(fs, mission('a'), false), 'copy');
  assert.equal(fs.text(HOST), signIn('rt-host', 1));
  assert.equal(fs.text(mission('a')), signIn('rt-host', 1));

  fs.writeFileSync(mission('a'), 'not json');
  assert.equal(returnRefreshedAuth(mission('a'), HOST, fs), 'current');
  assert.equal(fs.text(HOST), signIn('rt-host', 1));

  fs.writeFileSync(mission('a'), signIn('rt-2', 2));
  fs.unlinkSync(HOST);
  assert.equal(returnRefreshedAuth(mission('a'), HOST, fs), 'current');
  assert.equal(fs.entries.has(HOST), false, 'a signed-out host is not signed back in');
});

test('detachHardLinks leaves a file with a single link alone', () => {
  const fs = new FakeFs(false);
  fs.writeFileSync(HOST, signIn('rt-1', 1));
  const before = fs.statSync(HOST).mtimeMs;
  assert.equal(detachHardLinks(HOST, fs), false);
  assert.equal(fs.statSync(HOST).mtimeMs, before);
});
