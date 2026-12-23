/**
 * The rules of `@timon-ai/plugin-check`, on their own: each fires on the
 * package that breaks it and stays quiet on one that does not. What only Timon
 * judges (manifest, signature, Node range) and npm are stand-ins here; the
 * daemon runs the same rules with its own judges and the real npm in
 * `orchestrator/src/plugins/preship-check.test.ts`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  checkExitCode, checkPlugin, checkPluginFolder, createNpmPackLister, formatCheckReport, npmCouldNotStart,
  type CheckOptions, type ManifestFacts, type ManifestReader, type PackExec, type PackLister, type SignatureVerifier,
} from './index.js';

const WORK = mkdtempSync(join(tmpdir(), 'timon-plugin-check-'));
let serial = 0;

type Files = Record<string, string>;

function pkg(opts: { json?: Record<string, unknown>; files?: Files; signed?: boolean } = {}): string {
  const dir = join(WORK, `p-${++serial}`);
  mkdirSync(dir, { recursive: true });
  const json = {
    name: '@acme/check', version: '1.0.0', type: 'module', main: 'lib/index.js', files: ['lib', 'README.md'],
    timon: { id: 'acme-check', apiVersion: 1, kind: 'behavior', label: 'Check', permissions: [] },
    ...(opts.json ?? {}),
  };
  const files: Files = {
    'package.json': JSON.stringify(json, null, 2),
    'lib/index.js': 'export function apply() {}\n',
    'README.md': '# Check\n\nA plugin.\n',
    ...(opts.signed ? { SIGNATURE: '{}' } : {}),
    ...(opts.files ?? {}),
  };
  for (const [path, content] of Object.entries(files)) {
    const abs = join(dir, ...path.split('/'));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  return dir;
}

/** A file outside every plugin folder, whose content a check must never quote. */
const SECRET = join(WORK, 'secret.js');
writeFileSync(SECRET, "const home = '/home/jane/private';\n");

function link(target: string, path: string): boolean {
  try { symlinkSync(target, path, 'file'); return true; } catch { return false; }
}

const facts = (over: Partial<ManifestFacts> = {}): ManifestFacts => ({
  id: 'acme-check', label: 'Check', kind: ['behavior'], permissions: [], sensitive: [], secrets: [], hosts: [],
  binaries: [], assets: [], team: null, dictation: [], licenseRequired: false, pureTeamPack: false, hostHalf: true,
  ...over,
});
const reader = (over: Partial<ManifestFacts> = {}): ManifestReader => () => ({ ok: true, manifest: facts(over) });
const verified: SignatureVerifier = () => ({ ok: true });

const packed = (files: string[]): PackLister => async () => ({ files });
const DEFAULT_PACK = packed(['README.md', 'lib/index.js', 'package.json']);
const BASE: CheckOptions = { manifest: reader(), pack: DEFAULT_PACK };

const rules = (r: { findings: Array<{ rule: string }> }) => r.findings.map((f) => f.rule);

test('a clean package passes with no finding; its install sheet is what the manifest reader says', async () => {
  const dir = pkg({ signed: true });
  const report = await checkPluginFolder(dir, {
    manifest: reader({ permissions: ['storage', 'missions:control'], sensitive: ['missions:control'] }),
    signature: verified,
    pack: packed(['README.md', 'SIGNATURE', 'lib/index.js', 'package.json']),
  });
  assert.deepEqual(report.findings, []);
  assert.equal(report.signature, 'signed');
  assert.equal(checkExitCode(report), 0);
  assert.deepEqual(report.sheet?.permissions, [{ name: 'storage', sensitive: false }, { name: 'missions:control', sensitive: true }]);
  assert.match(formatCheckReport(report), /0 error\(s\), 0 warning\(s\)/);
  assert.ok(report.manual.length >= 4, 'the rules no regex decides are listed');
});

test('a manifest the reader refuses is an error at the key it names, or at the top of the file', async () => {
  const dir = pkg();
  const at = await checkPluginFolder(dir, { ...BASE, manifest: () => ({ ok: false, rule: 'manifest', key: 'timon', message: 'id: invalid' }) });
  const finding = at.findings.find((f) => f.rule === 'manifest');
  assert.equal(finding?.level, 'error');
  assert.ok((finding?.line ?? 0) > 1, 'the line of `"timon"`');
  assert.equal(at.sheet, null);

  const top = await checkPluginFolder(dir, { ...BASE, manifest: () => ({ ok: false, rule: 'team', key: null, message: 'no team' }) });
  assert.deepEqual(top.findings.filter((f) => f.rule === 'team').map((f) => [f.level, f.line]), [['error', 1]]);
});

test('without a manifest reader, the check says so and skips the rules that read it', async () => {
  const dir = pkg({ files: { 'README.md': '# Check\n' } });
  const report = await checkPluginFolder(dir, { pack: DEFAULT_PACK });
  assert.deepEqual(report.findings.map((f) => [f.level, f.rule]), [['warn', 'unsigned'], ['info', 'manifest-unchecked']]);
  assert.equal(report.ok, true);
  assert.equal(report.sheet, null);
});

test('engines.node is judged only for a host half, at the line of `engines`', async () => {
  const dir = pkg({ json: { engines: { node: '>=99' } } });
  const engine = () => ({ level: 'error' as const, message: 'requires Node >=99' });
  const host = await checkPluginFolder(dir, { ...BASE, engine });
  const finding = host.findings.find((f) => f.rule === 'node-engine');
  assert.equal(finding?.level, 'error');
  assert.ok((finding?.line ?? 0) > 0);

  const browserOnly = await checkPluginFolder(dir, { ...BASE, manifest: reader({ hostHalf: false }), engine });
  assert.ok(!rules(browserOnly).includes('node-engine'));
});

test('signature: refused is an error, absent a warning, present and unverified an info', async () => {
  const refused = await checkPluginFolder(pkg({ signed: true }), { ...BASE, signature: () => ({ ok: false, message: 'hash mismatch' }) });
  assert.equal(refused.signature, 'invalid');
  assert.deepEqual(refused.findings.map((f) => [f.level, f.rule, f.file]), [['error', 'signature', 'SIGNATURE']]);

  const unsigned = await checkPluginFolder(pkg(), { ...BASE, signature: verified });
  assert.equal(unsigned.signature, 'unsigned');
  assert.deepEqual(unsigned.findings.map((f) => [f.level, f.rule]), [['warn', 'unsigned']]);

  const unchecked = await checkPluginFolder(pkg({ signed: true }), { ...BASE, pack: packed(['README.md', 'SIGNATURE', 'lib/index.js', 'package.json']) });
  assert.equal(unchecked.signature, 'unchecked');
  assert.deepEqual(unchecked.findings.map((f) => [f.level, f.rule]), [['info', 'signature-unchecked']]);
});

test('a signature npm leaves out of the archive is an error', async () => {
  const report = await checkPluginFolder(pkg({ signed: true }), { ...BASE, signature: verified });
  assert.deepEqual(report.findings.map((f) => [f.level, f.rule, f.file]), [['error', 'signature', 'package.json']]);
  assert.match(report.findings[0]!.message, /not among the shipped files/);
});

test('--strict makes every warning an error, and leaves an info an info', async () => {
  const report = await checkPluginFolder(pkg(), { pack: DEFAULT_PACK, strict: true });
  assert.deepEqual(report.findings.map((f) => [f.level, f.rule]), [['error', 'unsigned'], ['info', 'manifest-unchecked']]);
  assert.equal(checkExitCode(report), 1);
});

test('npm absent: the shipped files come from `files`, with a warning that says so', async () => {
  const dir = pkg({ files: { 'notes/todo.md': 'private notes\n', 'lib/extra.js': 'export {};\n' } });
  const report = await checkPluginFolder(dir, { manifest: reader(), signature: verified, pack: async () => null });
  assert.deepEqual(rules(report), ['npm-missing', 'unsigned']);
  assert.equal(report.packed.source, 'files');
  assert.deepEqual(report.packed.files, ['README.md', 'lib/extra.js', 'lib/index.js', 'package.json']);
});

test('no lister and no `files`: the whole folder is read as shipped, and the missing allow-list is an error', async () => {
  const dir = pkg({ json: { files: undefined }, files: { '.env': 'TOKEN=x\n' } });
  const report = await checkPluginFolder(dir, { manifest: reader() });
  assert.equal(report.packed.source, 'folder');
  for (const rule of ['files', 'packed-env', 'npm-missing']) assert.ok(rules(report).includes(rule), rule);
});

test('npm refusing the package is an error, and the check still reads the folder', async () => {
  const report = await checkPluginFolder(pkg(), { ...BASE, pack: async () => ({ error: 'Invalid name' }) });
  assert.match(report.findings.find((f) => f.rule === 'pack')?.message ?? '', /Invalid name/);
  assert.equal(report.packed.source, 'files');
});

test('development leftovers in what ships are errors; an `.env.example` is not', async () => {
  const report = await checkPluginFolder(pkg(), {
    ...BASE,
    pack: packed(['package.json', 'README.md', 'lib/index.js', '.env', '.env.example', 'data/app.db', 'debug.log', 'tests/a.test.js', 'lib/x.spec.ts', 'state/cache.json', 'lib/state/store.js', 'key.pem']),
  });
  const byFile = Object.fromEntries(report.findings.map((f) => [f.file, f.rule]));
  assert.equal(byFile['.env'], 'packed-env');
  assert.equal(byFile['.env.example'], undefined);
  assert.equal(byFile['data/app.db'], 'packed-data');
  assert.equal(byFile['debug.log'], 'packed-log');
  assert.equal(byFile['tests/a.test.js'], 'packed-dev');
  assert.equal(byFile['lib/x.spec.ts'], 'packed-dev');
  assert.equal(byFile['state/cache.json'], 'packed-dev');
  assert.equal(byFile['lib/state/store.js'], undefined, 'a source folder named state is code, not local state');
  assert.equal(byFile['key.pem'], 'packed-key');
});

test('an entry point the package does not ship is an error', async () => {
  const report = await checkPluginFolder(pkg({ json: { exports: { './client': './lib/client.js' } } }), BASE);
  const entry = report.findings.find((f) => f.rule === 'entry');
  assert.match(entry?.message ?? '', /lib\/client\.js/);
  assert.equal(entry?.level, 'error');
});

test('machine paths, repository files, personal emails and literal secret names are errors with their line', async () => {
  const dir = pkg({
    files: {
      'lib/index.js': [
        'export function apply(ctx) {',
        "  const root = '/home/jane/notes';",
        "  const brief = 'read AGENTS.md first';",
        "  const to = 'jane.doe@gmail.com';",
        "  return ctx.secrets.get('OPENAI_KEY');",
        '}',
      ].join('\n'),
    },
  });
  const report = await checkPluginFolder(dir, BASE);
  const at = (rule: string) => report.findings.find((f) => f.rule === rule);
  assert.deepEqual([at('machine-path')?.line, at('author-file')?.line, at('personal-email')?.line, at('secret-literal')?.line], [2, 3, 4, 5]);
  for (const rule of ['machine-path', 'author-file', 'personal-email', 'secret-literal']) assert.equal(at(rule)?.level, 'error');
  assert.match(formatCheckReport(report), /^error  machine-path  lib\/index\.js:2  /m);
});

test('localhost, a hard-coded zone or locale and a dev hook are warnings', async () => {
  const dir = pkg({
    files: {
      'lib/index.js': "const a = 'http://localhost:8080';\nconst z = 'Europe/Paris';\nconst l = d.toLocaleString('fr-FR');\nwindow.__demoBoot = 1;\nconst t = createTranslator({ 'zh-CN': { title: 'x' } });\n",
    },
  });
  const report = await checkPluginFolder(dir, BASE);
  const got = report.findings.filter((f) => f.rule !== 'unsigned').map((f) => [f.level, f.rule, f.line]);
  assert.deepEqual(got, [['warn', 'localhost', 1], ['warn', 'locale', 2], ['warn', 'locale', 3], ['warn', 'dev-hook', 4]]);
});

test('--deny words are errors in code, but not in the publisher metadata of package.json or in LICENSE', async () => {
  const dir = pkg({
    json: { name: '@janedoe/check', author: 'Jane Doe <jane@gmail.com>', repository: 'github:janedoe/check' },
    files: { 'lib/index.js': "// written for JaneDoe's setup\n", LICENSE: 'Copyright Jane Doe <jane@gmail.com>\n' },
  });
  const report = await checkPluginFolder(dir, { ...BASE, deny: ['janedoe'], pack: packed(['LICENSE', 'README.md', 'lib/index.js', 'package.json']) });
  const deny = report.findings.filter((f) => f.rule === 'deny' || f.rule === 'personal-email');
  assert.deepEqual(deny.map((f) => [f.rule, f.file, f.line]), [['deny', 'lib/index.js', 1]]);

  const manifest = await checkPluginFolder(pkg({ json: { description: 'Sync for janedoe only' } }), { ...BASE, deny: ['JaneDoe'] });
  assert.ok((manifest.findings.find((f) => f.rule === 'deny')?.line ?? 0) > 0);
});

test('`timon-check: <reason>` on the line or the one above justifies a finding; an empty one does not', async () => {
  const dir = pkg({
    files: {
      'lib/index.js': [
        "const a = 'http://localhost:11434'; // timon-check: Ollama's documented default, editable in settings",
        '// timon-check: example shown in the setup screen',
        "const b = 'Europe/Paris';",
        "const c = 'en-US'; // timon-check:",
      ].join('\n'),
    },
  });
  const report = await checkPluginFolder(dir, BASE);
  assert.deepEqual(report.justified.map((f) => [f.rule, f.line, f.reason]), [
    ['localhost', 1, "Ollama's documented default, editable in settings"],
    ['locale', 3, 'example shown in the setup screen'],
  ]);
  assert.deepEqual(report.findings.filter((f) => f.rule !== 'unsigned').map((f) => [f.rule, f.line]), [['locale', 4]]);
});

test('hosts and programs the manifest declares must be named in the README; `http:outbound` needs hosts', async () => {
  const dir = pkg({ files: { 'README.md': '# Check\n\nCalls api.example.com and runs ffmpeg.\n' } });
  const report = await checkPluginFolder(dir, {
    ...BASE,
    manifest: reader({ permissions: ['http:outbound'], hosts: ['api.example.com', 'cdn.example.org'], binaries: ['ffmpeg', 'sox'] }),
  });
  assert.deepEqual(report.findings.filter((f) => f.rule.startsWith('readme-')).map((f) => [f.rule, f.message.includes('cdn.example.org') || f.message.includes('sox')]), [
    ['readme-hosts', true], ['readme-binaries', true],
  ]);
  assert.deepEqual(report.sheet?.binaries, [], 'programs show on the sheet of a provider only');

  const bare = await checkPluginFolder(dir, { ...BASE, manifest: reader({ permissions: ['http:outbound'] }) });
  assert.ok(rules(bare).includes('http-hosts'));
  const connections = await checkPluginFolder(dir, { ...BASE, manifest: reader({ permissions: ['http:outbound', 'connections:register'] }) });
  assert.ok(!rules(connections).includes('http-hosts'));
});

test('an asset or a team document the manifest names must ship', async () => {
  const report = await checkPluginFolder(pkg(), { ...BASE, manifest: reader({ assets: ['assets/icon.png'], team: 'team.json' }) });
  assert.deepEqual(report.findings.filter((f) => f.rule !== 'unsigned').map((f) => [f.level, f.rule]), [['error', 'team'], ['warn', 'asset']]);
});

test('no README shipped is a warning; a bundled React in the browser half is a warning', async () => {
  const dir = pkg({ files: { 'lib/client.js': 'var x = React.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;\n' } });
  const report = await checkPluginFolder(dir, { ...BASE, pack: packed(['lib/client.js', 'lib/index.js', 'package.json']) });
  assert.ok(rules(report).includes('readme'));
  assert.equal(report.findings.find((f) => f.rule === 'bundled-react')?.file, 'lib/client.js');
});

test('no package.json: an error, and nothing else is guessed', async () => {
  const dir = join(WORK, `empty-${++serial}`);
  mkdirSync(dir);
  const report = await checkPluginFolder(dir, BASE);
  assert.equal(report.findings[0]?.rule, 'package-json');
  assert.equal(checkExitCode(report), 1);
});

test('a path that leads outside the folder is refused and never read', async (t) => {
  const dir = pkg();
  if (!link(SECRET, join(dir, 'lib', 'leak.js'))) { t.skip('no link can be created here'); return; }
  const report = await checkPluginFolder(dir, { ...BASE, pack: packed(['README.md', 'lib/index.js', 'lib/leak.js', 'package.json', '../escape.js']) });
  const outside = report.findings.filter((f) => f.rule === 'outside-folder');
  assert.deepEqual(outside.map((f) => [f.level, f.file]), [['error', '../escape.js'], ['error', 'lib/leak.js']]);
  assert.ok(!rules(report).includes('machine-path'), 'the linked file was read');
  assert.ok(!formatCheckReport(report).includes('/home/jane'), 'the report quotes a file outside the folder');
  assert.equal(report.ok, false);
});

test('a package.json that is a link out of the folder is not read', async (t) => {
  const dir = join(WORK, `linked-${++serial}`);
  mkdirSync(dir);
  const outsideJson = join(WORK, `outside-${serial}.json`);
  writeFileSync(outsideJson, JSON.stringify({ name: 'elsewhere', version: '1.0.0', files: ['lib'] }));
  if (!link(outsideJson, join(dir, 'package.json'))) { t.skip('no link can be created here'); return; }
  const report = await checkPluginFolder(dir, BASE);
  assert.deepEqual(report.findings.filter((f) => f.level === 'error').map((f) => f.rule).sort(), ['outside-folder', 'package-json']);
});

test('an unpacked archive: every file ships, links included, and npm is not asked', async (t) => {
  const dir = pkg({ signed: true, files: { 'notes.md': 'notes\n' } });
  const linked = link(SECRET, join(dir, 'lib', 'leak.js'));
  let signed: readonly string[] | undefined;
  let listed = false;
  const report = await checkPluginFolder(dir, {
    manifest: reader(),
    archive: true,
    pack: async () => { listed = true; return null; },
    signature: (_dir, files) => { signed = files; return { ok: true }; },
  });
  assert.equal(listed, false);
  assert.equal(report.packed.source, 'archive');
  assert.ok(report.packed.files.includes('notes.md'));
  assert.ok(!rules(report).includes('npm-missing'));
  assert.ok(signed && !signed.includes('SIGNATURE') && signed.includes('package.json'), 'the signature covers the archive');
  assert.match(formatCheckReport(report), /unpacked archive/);
  if (!linked) { t.diagnostic('no link could be created here: the link case is not exercised'); return; }
  assert.deepEqual(report.findings.filter((f) => f.rule === 'outside-folder').map((f) => f.file), ['lib/leak.js']);
});

test('checkPlugin: a flat list, errors first, the manual checks and justifications as info', async () => {
  const dir = pkg({ files: { 'lib/index.js': "const a = '/home/jane/x';\nconst b = 'Europe/Paris'; // timon-check: an example\n" } });
  const result = await checkPlugin(dir, BASE);
  assert.equal(result.ok, false);
  assert.deepEqual(result.findings[0], {
    level: 'error', code: 'machine-path', file: 'lib/index.js', line: 1,
    message: 'absolute path of a machine `/home/jane`: files go under `ctx.storage.dir`, a user-chosen path is a setting',
  });
  assert.deepEqual(result.findings.find((f) => f.code === 'unsigned'), {
    level: 'warning', code: 'unsigned', file: 'package.json',
    message: 'the package is not signed: it only loads where developer mode is open (signing goes through the distributor)',
  });
  assert.match(result.findings.find((f) => f.code === 'locale')?.message ?? '', /\(justified: an example\)$/);
  assert.equal(result.findings.find((f) => f.code === 'locale')?.level, 'info');
  assert.ok(result.findings.filter((f) => f.code === 'manual').every((f) => f.level === 'info' && f.file === undefined));
  const levels = result.findings.map((f) => f.level);
  assert.deepEqual(levels, [...levels].sort((a, b) => ['error', 'warning', 'info'].indexOf(a) - ['error', 'warning', 'info'].indexOf(b)));
});

test('the npm lister runs npm on a copy stripped of scripts, `.git` and `node_modules`', async () => {
  const dir = pkg({ json: { scripts: { prepare: 'node build.js' } }, files: { '.git/HEAD': 'ref\n', 'node_modules/dep/index.js': '' } });
  const calls: Array<{ cwd: string; args: string[]; json: Record<string, unknown>; git: boolean; modules: boolean }> = [];
  const exec: PackExec = async (command, args, opts) => {
    assert.equal(command, 'npm');
    calls.push({
      cwd: opts.cwd, args,
      json: JSON.parse(readFileSync(join(opts.cwd, 'package.json'), 'utf8')) as Record<string, unknown>,
      git: existsSync(join(opts.cwd, '.git')), modules: existsSync(join(opts.cwd, 'node_modules')),
    });
    return { code: 0, stdout: JSON.stringify([{ files: [{ path: 'package.json' }, { path: 'lib/index.js' }] }]), stderr: '' };
  };
  assert.deepEqual(await createNpmPackLister(exec)(dir), { files: ['package.json', 'lib/index.js'] });
  const got = calls[0]!;
  assert.notEqual(got.cwd, dir);
  assert.ok(got.args.includes('--ignore-scripts') && got.args.includes('--dry-run'));
  assert.equal(got.json.scripts, undefined);
  assert.equal(got.git, false);
  assert.equal(got.modules, false);
  assert.equal(existsSync(got.cwd), false, 'the copy is removed');

  assert.equal(await createNpmPackLister(async () => { throw new Error('ENOENT'); })(dir), null);
  assert.equal(await createNpmPackLister(async () => ({ code: 127, stdout: '', stderr: '' }))(dir), null);
  assert.deepEqual(await createNpmPackLister(async () => ({ code: 1, stdout: '', stderr: 'npm error code EJSONPARSE\n' }))(dir), { error: 'code EJSONPARSE' });
});

test('npm that could not start is told apart from npm refusing the package, in any language', () => {
  // `env` finds no `node`: its message follows the user's locale, the exit code does not.
  assert.equal(npmCouldNotStart({ code: 127, stdout: '', stderr: '/usr/bin/env: «node»: Aucun fichier ou dossier de ce nom\n' }), true); // french-ok: the error a French system prints
  assert.equal(npmCouldNotStart({ code: 127, stdout: '', stderr: '' }), true);
  assert.equal(npmCouldNotStart({ code: 1, stdout: '', stderr: "'npm' is not recognized as an internal or external command" }), true);
  assert.equal(npmCouldNotStart({ code: 1, stdout: '', stderr: 'spawn npm ENOENT' }), true);
  assert.equal(npmCouldNotStart({ code: 1, stdout: '', stderr: 'npm error code EJSONPARSE' }), false);
  assert.equal(npmCouldNotStart({ code: 127, stdout: '[]', stderr: '' }), false);
});
