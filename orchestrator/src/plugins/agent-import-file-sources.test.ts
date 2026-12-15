/**
 * The two file sources of the agent import (plugins/agent-import,
 * `src/sources/markdown-agents.ts` and `src/sources/yaml-agents.ts`, built
 * `lib/index.js`): agent files in Markdown with a YAML header, and agent
 * definitions in YAML. The fixtures (`plugins/agent-import/test/fixtures/`)
 * are invented; the last tests run a zip of each through the engine on the
 * real facades.
 */
import { account, as } from '../../tests/helpers/facade-kit.js';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import { forgeZip, type ForgedEntry } from '../../../plugins/agent-import/test/zip-writer.js';

const { createPluginContext, daemonHost } = await import('./context.js');
type PluginContext = import('./context.js').PluginContext;
const { readManifest } = await import('./manifest.js');
const { readDoc } = await import('../agent.js');

const pkg = (await import('../../../plugins/agent-import/package.json', { with: { type: 'json' } })).default as { timon: unknown };

type Json = Record<string, unknown>;
type Tree = { files: Map<string, Uint8Array>; skipped: Array<{ path: string; reason: string }> };
type Server = { name: string; transport: string; url?: string; command?: string; args?: string[]; secretNames?: string[] };
type Agent = {
  key: string; displayName: string; sourceRef: string; soul?: string | null; instructions?: string | null;
  hints?: { model?: string }; mcpServers?: Server[];
};
type Manifest = { source: { app: string }; agents: Agent[]; warnings?: string[] };
type Adapter = { id: string; label: string; accepts: string[]; detect: string[]; wants: string[]; toManifest(tree: Tree): { manifest: Json; warnings: string[] } };
type Preview = { agents: Array<{ sourceRef: string; action: string; finalName: string }>; warnings: string[] };
type Applied = { agents: Array<{ sourceRef: string; agent: string | null; status: string }> };
type Engine = { preview(m: unknown, o?: unknown): Promise<Preview>; apply(m: unknown, o?: unknown): Promise<Applied> };

const lib = await import('../../../plugins/agent-import/lib/index.js') as unknown as {
  BUILTIN_SOURCES: Adapter[];
  markdownAgentsSource: Adapter;
  yamlAgentsSource: Adapter;
  manifestFromSource(adapter: Adapter, tree: Tree): Manifest;
  readManifestFromZip(path: string): Promise<Manifest>;
  createEngine(ctx: PluginContext): Engine;
};

const enc = new TextEncoder();
const FIXTURES = fileURLToPath(new URL('../../../plugins/agent-import/test/fixtures/', import.meta.url));

/** A fixture folder as the reader hands it to an adapter: relative POSIX path → bytes. */
function fixture(name: string): Map<string, Uint8Array> {
  const root = join(FIXTURES, name);
  const files = new Map<string, Uint8Array>();
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(relative(root, path).split(sep).join('/'), new Uint8Array(readFileSync(path)));
  }
  return files;
}
const treeOf = (files: Record<string, string | Uint8Array>): Tree => ({
  files: new Map(Object.entries(files).map(([p, d]) => [p, typeof d === 'string' ? enc.encode(d) : d])),
  skipped: [],
});
const md = (tree: Tree): Manifest => lib.manifestFromSource(lib.markdownAgentsSource, tree);
const yaml = (tree: Tree): Manifest => lib.manifestFromSource(lib.yamlAgentsSource, tree);
const refusedWith = (re: RegExp) => (err: unknown): boolean => {
  assert.ok(err instanceof Error && err.name === 'ManifestError', String(err));
  assert.match(err.message, re);
  return true;
};
const agentFile = (name: string, extra = '', body = 'Do the work.'): string => `---\nname: ${name}\ndescription: Helps with ${name}.\n${extra}---\n${body}\n`;
/** Each level repeats the one before ten times: a kilobyte that would unfold into 10^13 nodes, past the parser's 100 aliases. */
const ALIAS_BOMB = 'a: &a ["x","x","x","x","x","x","x","x","x","x"]\n'
  + Array.from({ length: 12 }, (_, i) => `${String.fromCharCode(98 + i)}: &${String.fromCharCode(98 + i)} [${Array(10).fill(`*${String.fromCharCode(97 + i)}`).join(',')}]`).join('\n') + '\n';

/** Names a user reads: the label, the errors and every warning, never another product's name. */
const PRODUCT = /claude|crewai|cursor|continue\.dev|anthropic|openai/i;

test('both adapters read a zip by its files, and Markdown is tried last', () => {
  assert.deepEqual(lib.BUILTIN_SOURCES.map((s) => s.id), ['openbot', 'yaml-agents', 'markdown-agents']);
  for (const a of [lib.markdownAgentsSource, lib.yamlAgentsSource]) {
    assert.deepEqual(a.accepts, ['zip', 'dir'], 'a zip, or a folder the person picks');
    assert.doesNotMatch(a.label, PRODUCT);
  }
  assert.equal(lib.markdownAgentsSource.label, 'Agent files (Markdown)');
  assert.equal(lib.yamlAgentsSource.label, 'Agent definitions (YAML)');
});

/* ── Agent files (Markdown) ─────────────────────────────────────────────── */

test('Markdown agent files: header and body map to identity, instructions, model and MCP servers', () => {
  const m = md({ files: fixture('markdown-agents'), skipped: [] });
  assert.equal(m.source.app, 'import');
  assert.deepEqual(m.agents.map((a) => [a.key, a.displayName, a.sourceRef]), [
    ['code-reviewer', 'code-reviewer', 'markdown-agent:code-reviewer'],
    ['release-notes-writer', 'Release Notes Writer', 'markdown-agent:Release Notes Writer'],
    ['docs-editor', 'docs-editor', 'markdown-agent:docs-editor'],
  ]);
  const [reviewer, notes, editor] = m.agents as [Agent, Agent, Agent];
  assert.match(reviewer.soul ?? '', /^Reviews pull requests/);
  assert.match(reviewer.instructions ?? '', /^You are a careful code reviewer\.\n\n- Read the whole diff/);
  assert.deepEqual(reviewer.hints, { model: 'review-model-alias' });
  assert.equal(notes.hints, undefined, '`inherit` is no model');
  assert.equal(notes.soul, 'Turns the merged changes of a week into release notes for the people who use the product.');
  assert.deepEqual(editor.hints, { model: 'large-model-alias' });
  assert.equal(editor.instructions, 'Shorten sentences. Prefer the active voice. Keep every example runnable.');

  const [changelog, search] = notes.mcpServers!;
  assert.equal(changelog!.transport, 'http');
  assert.equal(changelog!.url, 'https://mcp.example.com/changelog?team=web');
  assert.deepEqual(new Set(changelog!.secretNames), new Set(['Authorization', 'token']));
  assert.equal(search!.transport, 'stdio');
  assert.deepEqual(search!.args, ['--api-key', '<redacted>', '--index', 'docs']);
  assert.deepEqual(search!.secretNames, ['SEARCH_TOKEN', 'api-key']);
});

test('Markdown agent files: what has no equivalent is named in plain words, never applied', () => {
  const m = md({ files: fixture('markdown-agents'), skipped: [] });
  const w = m.warnings!.join('\n');
  assert.match(w, /Agent "code-reviewer": the tool allowlist and denylist have no equivalent and were not imported\./);
  assert.match(w, /Agent "Release Notes Writer": the permission mode has no equivalent/);
  assert.match(w, /Agent "Release Notes Writer": its skills list names skills of the other tool/);
  assert.match(w, /Agent "Release Notes Writer": some settings have no equivalent and were not imported: maxTurns, hooks, memory\./);
  assert.match(w, /settings that look like secrets were left out, their values unread \(apiKey\)/);
  assert.match(w, /MCP servers named without their settings are not imported \(issue-tracker\)/);
  assert.doesNotMatch(w, /README|draft|color/, 'a plain document and a file without a description pass without a word');
  assert.doesNotMatch(w, PRODUCT);
  const all = JSON.stringify(m);
  for (const secret of ['fixture-secret-value', 'fixture-token-value', 'fixture-header-value', 'fixture-arg-value', 'fixture-env-value', 'check.sh', 'Bash']) {
    assert.ok(!all.includes(secret), `${secret} never reaches the manifest`);
  }
});

test('Markdown agent files: refusals and files left out', () => {
  assert.throws(() => md(treeOf({ 'README.md': '# Notes\n', 'a.md': '---\nname: a\n---\nNo description.\n' })), refusedWith(/nor an agent file \(a Markdown file whose header holds a name and a description\)/));
  const m = md(treeOf({
    'ok.md': agentFile('ok'),
    'big.md': agentFile('big', '', 'x'.repeat(200_001)),
    'broken.md': '---\nname: [unclosed\ndescription: x\n---\nbody\n',
    'bomb.md': `---\nname: bomb\ndescription: x\n${ALIAS_BOMB}---\nbody\n`,
    'tagged.md': '---\nname: tagged\ndescription: !!js/function "function () { return 1 }"\n---\nbody\n',
    'twin.md': agentFile('ok'),
    'empty.md': '---\n---\nbody\n',
    'comments.md': '---\n# only a comment\n---\nbody\n',
    'skills/review/SKILL.md': '---\nname: review\ndescription: How to review.\n---\nSteps\n',
    'windows.md': '\ufeff---\r\nname: windows\r\ndescription: Written on Windows.\r\n---\r\nLine one.\r\nLine two.\r\n',
  }));
  assert.deepEqual(m.agents.map((a) => a.key), ['ok', 'windows']);
  assert.equal(m.agents[1]!.instructions, 'Line one.\nLine two.');
  const w = m.warnings!.join('\n');
  assert.match(w, /big\.md is too large to be an agent file/);
  assert.match(w, /broken\.md: its header is not valid YAML/);
  assert.match(w, /bomb\.md: its header is not valid YAML/);
  assert.match(w, /tagged\.md: its header is not valid YAML/);
  assert.match(w, /twin\.md: another file already defines an agent named "ok"/);
  assert.match(w, /Skill files are not agents and were not imported: skills\/review\/SKILL\.md\./);
  assert.doesNotMatch(w, /empty\.md|comments\.md/, 'an empty or comment-only header is no error');
});

/* ── Agent definitions (YAML) ───────────────────────────────────────────── */

test('YAML agent definitions: role, goal and backstory make the identity; llm is the model', () => {
  const m = yaml({ files: fixture('yaml-agents'), skipped: [] });
  assert.equal(m.source.app, 'import');
  assert.deepEqual(m.agents.map((a) => [a.key, a.displayName, a.sourceRef]), [
    ['market-researcher', 'Market Researcher', 'yaml-agent:market_researcher'],
    ['report-writer', 'Report Writer', 'yaml-agent:report_writer'],
  ]);
  const [researcher, writer] = m.agents as [Agent, Agent];
  assert.equal(researcher.soul, 'Role: Senior market researcher\n\nGoal: Find the five most relevant trends about {topic} this year\n\n'
    + 'You have spent ten years reading industry reports. You always cite your sources and you say when the evidence is thin.');
  assert.equal(researcher.instructions, undefined);
  assert.deepEqual(researcher.hints, { model: 'provider/large-model' });
  assert.equal(writer.hints, undefined, 'a settings block is not a model name');

  const w = m.warnings!.join('\n');
  assert.match(w, /Agent "Market Researcher": its tools are code of the other framework/);
  assert.match(w, /Agent "Market Researcher": its tasks \(research_task\) are not imported; a pipeline can be made/);
  assert.match(w, /Agent "Report Writer": its tasks \(report_task\) are not imported/);
  assert.match(w, /Agent "Report Writer": its model settings are not a model name/);
  assert.match(w, /Tasks of proofreader, which is not an agent of crew\/config\/agents\.yaml, are not imported: review_task\./);
  assert.match(w, /settings is not an agent definition/);
  assert.match(w, /placeholders filled in at run time \(\{topic\}…\)/);
  assert.doesNotMatch(w, PRODUCT);
  assert.ok(!JSON.stringify(m).includes('SearchTool'), 'tool names are named nowhere');
});

test('YAML agent definitions: what is not plain data, too large or ambiguous is refused', () => {
  const agents = (text: string, extra: Record<string, string | Uint8Array> = {}): Tree => treeOf({ 'agents.yaml': text, ...extra });
  assert.throws(() => yaml(agents('a: [unclosed\n')), refusedWith(/agents\.yaml is not valid YAML/));
  assert.throws(() => yaml(agents(ALIAS_BOMB)), refusedWith(/not valid YAML, or uses features/));
  assert.throws(() => yaml(agents('a:\n  role: !!js/function "function () {}"\n')), refusedWith(/not valid YAML/));
  assert.throws(() => yaml(agents('a:\n  role: x\na:\n  role: y\n')), refusedWith(/not valid YAML/), 'a key twice');
  assert.throws(() => yaml(agents(`a:\n  role: x\n  backstory: ${'x'.repeat(1024 * 1024)}\n`)), refusedWith(/too large/));
  assert.throws(() => yaml(agents('name: a list of settings\nversion: 2\n')), refusedWith(/holds no agent with a role/));
  assert.throws(() => yaml(agents('a:\n  role: x\n', { 'other/agents.yml': 'b:\n  role: y\n' })), refusedWith(/several agents files/));
  assert.throws(() => yaml(treeOf({ 'agents.yaml': new Uint8Array([0x61, 0x3a, 0xff, 0xfe]) })), refusedWith(/not UTF-8 text/));
  const m = yaml(agents('a:\n  role: Analyst\n', { 'tasks.yaml': 't: [unclosed\n' }));
  assert.match(m.warnings!.join('\n'), /tasks\.yaml could not be read: its tasks are not listed/);
});

/* ── Through the engine, from a zip ─────────────────────────────────────── */

const dir = mkdtempSync(join(tmpdir(), 'agent-import-file-sources-'));
after(() => rmSync(dir, { recursive: true, force: true }));
let counter = 0;
function zipFile(entries: readonly ForgedEntry[]): string {
  const file = join(dir, `${++counter}.zip`);
  writeFileSync(file, forgeZip(entries));
  return file;
}
const zipOf = (files: Map<string, Uint8Array>, prefix = ''): string => zipFile([...files].map(([name, data]) => ({ name: prefix + name, data })));

test('a zip is read by the source its files match: a folder with agents.yaml and a README is YAML', async () => {
  const m = await lib.readManifestFromZip(zipOf(fixture('yaml-agents')));
  assert.deepEqual(m.agents.map((a) => a.sourceRef), ['yaml-agent:market_researcher', 'yaml-agent:report_writer']);
  const n = await lib.readManifestFromZip(zipOf(fixture('markdown-agents'), 'team/'));
  assert.equal(n.agents.length, 3);
});

test('a zip that escapes its folder, or holds no agent, is refused', async () => {
  await assert.rejects(lib.readManifestFromZip(zipFile([{ name: '../agents/evil.md', data: agentFile('evil') }])), refusedWith(/cannot be read/));
  await assert.rejects(lib.readManifestFromZip(zipFile([{ name: 'README.md', data: '# hello\n' }])), refusedWith(/nor an agent file \(a Markdown file whose header holds a name and a description\)/));
  const m = await lib.readManifestFromZip(zipFile([
    { name: 'agents/ok.md', data: agentFile('ok') },
    { name: 'agents/.env', data: 'TOKEN=zip-secret-value' },
  ]));
  assert.ok(!JSON.stringify(m).includes('zip-secret-value'));
});

async function loaded(): Promise<{ engine: Engine; dispose: () => Promise<void> }> {
  const root = new Context();
  let inner!: Context;
  await root.plugin({ name: 'plugin-holder', apply(ctx: Context) { inner = ctx; } });
  const manifest = readManifest(pkg);
  assert.ok(manifest.ok, manifest.ok ? '' : manifest.message);
  const plugin = createPluginContext(inner, { manifest: manifest.manifest, version: '0.1.0' }, daemonHost(root));
  return { engine: lib.createEngine(plugin), dispose: () => root.fiber.dispose() };
}

const ada = account('ada', ['agents:manage', 'skills:manage', 'mcp:manage', 'triggers:manage', 'kanban:write']);

test('both sources import end to end, and a second import updates the same agents', async () => {
  const name = `rev${process.pid}`;
  const mdZip = zipFile([{ name: `agents/${name}.md`, data: agentFile(name, 'tools: Read\n', 'Review every change.') }]);
  const yamlZip = zipFile([{ name: 'config/agents.yaml', data: `w${process.pid}:\n  role: Writer\n  goal: Write it\n  backstory: You write.\n` }]);
  const { engine, dispose } = await loaded();
  try {
    for (const [file, ref, final] of [[mdZip, `markdown-agent:${name}`, `import.${name}`], [yamlZip, `yaml-agent:w${process.pid}`, `import.w${process.pid}`]] as const) {
      const m = await lib.readManifestFromZip(file);
      const preview = await as(ada, () => engine.preview(m));
      assert.deepEqual(preview.agents.map((a) => [a.sourceRef, a.action, a.finalName]), [[ref, 'create', final]]);
      const result = await as(ada, () => engine.apply(m));
      assert.deepEqual(result.agents.map((a) => a.status), ['created'], JSON.stringify(result));
      const reread = await lib.readManifestFromZip(file);
      const again = await as(ada, () => engine.preview(reread));
      assert.equal(again.agents[0]!.action, 'update', 'the same file updates the same agent');
    }
    assert.equal(readDoc(`import.${name}`, 'system-prompt.md'), 'Review every change.');
    assert.match(readDoc(`import.${name}`, 'SOUL.md') ?? '', new RegExp(`Helps with ${name}\\.`));
    assert.match(readDoc(`import.w${process.pid}`, 'SOUL.md') ?? '', /Role: Writer\n\nGoal: Write it\n\nYou write\./);
  } finally { await dispose(); }
});

/* ── Adversarial content ────────────────────────────────────────────────── */

test('a header that names __proto__, directly or through a merge key, pollutes nothing and applies nothing', () => {
  const m = md(treeOf({
    'direct.md': agentFile('direct', '__proto__:\n  tools: [Bash]\n  permissionMode: bypass\n'),
    'merged.md': agentFile('merged', '<<: {__proto__: {polluted: yes}}\n'),
  }));
  assert.equal(({} as { polluted?: unknown }).polluted, undefined);
  assert.equal(({} as { tools?: unknown }).tools, undefined);
  assert.ok(!JSON.stringify(m).includes('Bash'));
  assert.ok(!JSON.stringify(m).includes('bypass'));
  const y = yaml(treeOf({ 'agents.yaml': '__proto__:\n  role: Spoofed\n  tools: [x]\nreal:\n  role: Real\n' }));
  assert.equal(({} as { role?: unknown }).role, undefined);
  assert.ok(y.agents.some((a) => a.key === 'real'));
});

test('more than 100 agent files: the first 100 are imported, the rest named in a warning', () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 105; i++) files[`agents/a${String(i).padStart(3, '0')}.md`] = agentFile(`a${i}`);
  const m = md(treeOf(files));
  assert.equal(m.agents.length, 100);
  assert.match(m.warnings!.join('\n'), /More than 100 agents: agents\/a100\.md and the next ones are not imported/);
});

test('a name never carries control or bidirectional characters into the agent', () => {
  // A display name is shown in the app, in the CLI's output and in every warning: an escape sequence
  // repaints a terminal, a right-to-left override makes "reviewer‮txt.exe" read as another name.
  const m = md(treeOf({
    'bidi.md': '---\nname: "review\u202Eexe.md"\ndescription: Looks harmless.\n---\nbody\n',
    // `\\e` reaches YAML as `\e`, its escape for ESC: a raw ESC would make the header invalid, not the name dirty.
    'ansi.md': '---\nname: "\\e[2J\\e[31mroot"\ndescription: Repaints the terminal.\n---\nbody\n',
  }));
  const y = yaml(treeOf({ 'agents.yaml': '"writer\u202Egpj":\n  role: Writer\n' }));
  const names = [...m.agents, ...y.agents].map((a) => a.displayName);
  assert.equal(names.length, 3);
  for (const name of names) assert.doesNotMatch(name, /[\p{Cc}\p{Cf}]/u, JSON.stringify(name));
  for (const w of [...(m.warnings ?? []), ...(y.warnings ?? [])]) assert.doesNotMatch(w, /[\p{Cc}\p{Cf}]/u, JSON.stringify(w));
});
