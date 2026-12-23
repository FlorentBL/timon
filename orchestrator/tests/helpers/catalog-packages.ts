/**
 * Test helpers of the catalog install: plugin packages signed under a
 * throwaway catalog key, their `.tgz`, a catalog index payload naming them,
 * and an npm that does to the tree what npm does, without the network. Never
 * a production key.
 */
import { createHash, generateKeyPairSync, sign as signCrypto } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import type { NpmRunner } from '../../src/plugins/install.js';
import type { PluginPublicKey } from '../../src/plugins/pubkey.js';
import { hashPluginDirectory } from '../../src/plugins/signature.js';
import { buildTarGz, extractTarGz } from '../../src/plugins/tar-reader.js';

export const CATALOG_KEY_ID = 'timon-marketplace-install-test';
const pair = generateKeyPairSync('ed25519');
export const CATALOG_KEYS: PluginPublicKey[] = [
  { keyId: CATALOG_KEY_ID, publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), marketplace: true },
];

export type PackageOptions = {
  id: string;
  version?: string;
  permissions?: string[];
  kind?: string;
  contains?: string[];
  /** Written into `SIGNATURE.publisher`, as the catalog keeps the publisher's own signature. */
  publisherKeyId?: string;
  /** Unsigned, as a package that never went through the catalog. */
  unsigned?: boolean;
};

export type CatalogPackage = { id: string; version: string; dir: string; tgz: Buffer; sha256: string; contentHash: string; permissions: string[] };

const ROOT = mkdtempSync(join(tmpdir(), 'timon-catalog-packages-'));
let serial = 0;

export function catalogPackage(opts: PackageOptions): CatalogPackage {
  const version = opts.version ?? '1.0.0';
  const permissions = opts.permissions ?? ['usage:read'];
  const dir = join(ROOT, `${opts.id}-${version}-${++serial}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: `@acme/${opts.id}`,
    version,
    main: 'index.js',
    timon: {
      id: opts.id, apiVersion: 1, kind: opts.kind ?? 'behavior', label: `Plugin ${opts.id}`,
      description: 'A catalog plugin', author: 'Acme', permissions,
      ...(opts.contains ? { contains: opts.contains } : {}),
    },
  }));
  writeFileSync(join(dir, 'index.js'), 'throw new Error("must never run during a preview");\n');
  let contentHash = '';
  if (!opts.unsigned) {
    contentHash = hashPluginDirectory(dir);
    writeFileSync(join(dir, 'SIGNATURE'), JSON.stringify({
      alg: 'ed25519', keyId: CATALOG_KEY_ID, hash: contentHash,
      sig: signCrypto(null, Buffer.from(contentHash, 'hex'), pair.privateKey).toString('base64'),
      ...(opts.publisherKeyId ? { publisher: { keyId: opts.publisherKeyId, sig: 'x' } } : {}),
    }));
  }
  const tgz = tgzOf(dir);
  return { id: opts.id, version, dir, tgz, sha256: sha256(tgz), contentHash, permissions };
}

export function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function tgzOf(dir: string): Buffer {
  const files: Array<{ path: string; data: Buffer }> = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else files.push({ path: `package/${relative(dir, p).split(sep).join('/')}`, data: readFileSync(p) });
    }
  };
  walk(dir);
  return buildTarGz(files);
}

export function archiveUrl(pkg: Pick<CatalogPackage, 'id' | 'version'>): string {
  return `https://cdn.catalog.example.com/archives/${pkg.id}-${pkg.version}.tgz`;
}

export type IndexEntryOverride = Partial<{
  sha256: string; size: number; url: string; contentHash: string; signatureKeyId: string;
  apiVersion: number; node: string; permissions: string[]; yanked: { at: string; reason: string } | null;
}>;

/** One `IndexPlugin` naming `pkg`, its single version overridable. */
export function indexPlugin(pkg: CatalogPackage, over: IndexEntryOverride = {}, trust: 'official' | 'verified' | 'community' = 'verified'): Record<string, unknown> {
  return {
    id: pkg.id,
    publisher: trust === 'official' ? 'timon' : 'acme',
    trust,
    latest: { stable: pkg.version, beta: null },
    versions: [{
      version: pkg.version,
      channel: 'stable',
      sha256: over.sha256 ?? pkg.sha256,
      size: over.size ?? pkg.tgz.length,
      url: over.url ?? archiveUrl(pkg),
      contentHash: over.contentHash ?? pkg.contentHash,
      signatureKeyId: over.signatureKeyId ?? CATALOG_KEY_ID,
      apiVersion: over.apiVersion ?? 1,
      engines: { node: over.node ?? '>=18' },
      permissions: over.permissions ?? pkg.permissions,
      publishedAt: '2026-12-10T10:00:00Z',
      yanked: over.yanked ?? null,
    }],
  };
}

export function indexPayload(plugins: Record<string, unknown>[], seq = 50): Record<string, unknown> {
  return {
    schema: 1, kind: 'catalog-index', seq,
    generatedAt: '2026-12-11T00:00:00Z', expiresAt: '2026-12-18T00:00:00Z',
    plugins,
  };
}

/** Does what npm does to the tree, and records what it was asked. */
export function fakeNpm(): { npm: NpmRunner; calls: string[][] } {
  const calls: string[][] = [];
  const npm: NpmRunner = async (args, cwd) => {
    calls.push(args);
    const root = args[args.indexOf('--prefix') + 1] ?? cwd;
    const spec = args[args.length - 1] as string;
    const pkgFile = join(root, 'package.json');
    let pkg: { dependencies?: Record<string, string> } = {};
    try { pkg = JSON.parse(readFileSync(pkgFile, 'utf8')) as typeof pkg; } catch { /* first install */ }
    const tmp = mkdtempSync(join(tmpdir(), 'npm-x-'));
    const source = spec.endsWith('.tgz') ? (extractTarGz(readFileSync(spec), tmp), tmp) : spec;
    const name = (JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')) as { name: string }).name;
    const dest = join(root, 'node_modules', name);
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(join(dest, '..'), { recursive: true });
    cpSync(source, dest, { recursive: true });
    pkg.dependencies = { ...(pkg.dependencies ?? {}), [name]: `file:${spec}` };
    writeFileSync(pkgFile, JSON.stringify(pkg));
  };
  return { npm, calls };
}
