/**
 * One release list, every machine: from a signed list carrying an installer per
 * system and architecture, through the daemon's check, to the installer a
 * machine downloads. A Mac Intel gets the Intel pkg and a Linux ARM machine the
 * ARM deb or AppImage, never another architecture's; a list that predates an
 * architecture offers that machine nothing rather than a build that cannot run.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as reference from '../../../../scripts/release-manifest.mjs';
import { UpdateChecker } from './checker.js';
import { offerFromStatus } from './download.js';
import type { ReleasePublicKey } from './manifest.js';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const key = reference.releaseKeyPair(privateKey.export({ type: 'pkcs8', format: 'pem' }), publicKey.export({ type: 'spki', format: 'pem' }));
const keyring: ReleasePublicKey[] = [{ keyId: key.keyId, publicKey: key.publicKey }];
const at = new Date('2026-11-10T08:00:00.000Z');
const VERSION = '0.1.9';

const NAMES: Record<string, string> = {
  'linux-x64-appimage': `Timon-${VERSION}.AppImage`,
  'linux-x64-deb': `timon-desktop_${VERSION}_amd64.deb`,
  'linux-arm64-appimage': `Timon-${VERSION}-arm64.AppImage`,
  'linux-arm64-deb': `timon-desktop_${VERSION}_arm64.deb`,
  'mac-arm64-pkg': `Timon-${VERSION}-arm64.pkg`,
  'mac-x64-pkg': `Timon-${VERSION}.pkg`,
  'win-x64-nsis': `Timon.Setup.${VERSION}.exe`,
};

/** The signed list of `keys`, each key's file named as in NAMES. */
function listOf(keys: string[]): string {
  const artifacts = Object.fromEntries(keys.map((name, index) => [name, {
    name: NAMES[name]!,
    url: `https://github.com/acme/timon/releases/download/v${VERSION}/${NAMES[name]}`,
    size: 1000 + index,
    sha256: (index % 10).toString().repeat(64),
  }]));
  const entry = { version: VERSION, publishedAt: at.toISOString(), notesUrl: 'https://docs.timon-ai.com/changelog', notes: 'n', artifacts };
  const { payload } = reference.composeReleasesPayload({ entry, now: at });
  return reference.serializeEnvelope(reference.signReleasesPayload(payload, key));
}

/** What the daemon of that machine reports after a check, then what its shell would download. */
async function offeredTo(list: string, platform: NodeJS.Platform, arch: string, appImage = false): Promise<string | null> {
  const checker = new UpdateChecker({
    releasesOverride: () => null,
    enabled: () => true,
    channel: () => 'stable',
    channelSetting: () => 'auto',
    installed: () => '0.1.6',
    keyring: () => keyring,
    stateFile: join(mkdtempSync(join(tmpdir(), 'timon-arch-offer-')), 'updates', 'state.json'),
    fetch: async () => new Response(list),
    now: () => at,
    platform,
    arch,
    random: () => 0.5,
    onOffer: () => {},
    log: () => {},
  });
  const status = await checker.check();
  return offerFromStatus(status, '0.1.6', { platform, arch, appImage })?.artifact.name ?? null;
}

test('every machine gets the installer of its own architecture and none of another', async () => {
  const list = listOf(Object.keys(NAMES));
  assert.equal(await offeredTo(list, 'darwin', 'x64'), NAMES['mac-x64-pkg'], 'a Mac Intel');
  assert.equal(await offeredTo(list, 'darwin', 'arm64'), NAMES['mac-arm64-pkg'], 'an Apple Silicon Mac');
  assert.equal(await offeredTo(list, 'linux', 'arm64'), NAMES['linux-arm64-deb'], 'a Linux ARM machine, installed from the deb');
  assert.equal(await offeredTo(list, 'linux', 'arm64', true), NAMES['linux-arm64-appimage'], 'a Linux ARM machine running the AppImage');
  assert.equal(await offeredTo(list, 'linux', 'x64'), NAMES['linux-x64-deb']);
  assert.equal(await offeredTo(list, 'linux', 'x64', true), NAMES['linux-x64-appimage']);
  assert.equal(await offeredTo(list, 'win32', 'x64'), NAMES['win-x64-nsis']);
  assert.equal(await offeredTo(list, 'win32', 'arm64'), null, 'there is no Windows ARM build');
  assert.equal(await offeredTo(list, 'linux', 'riscv64'), null, 'an architecture the release does not ship');
});

test('a list that predates an architecture offers that machine nothing, never another architecture\'s build', async () => {
  const old = listOf(['linux-x64-appimage', 'linux-x64-deb', 'mac-arm64-pkg', 'win-x64-nsis']);
  assert.equal(await offeredTo(old, 'darwin', 'x64'), null, 'a Mac Intel does not get the Apple Silicon pkg');
  assert.equal(await offeredTo(old, 'linux', 'arm64'), null, 'a Linux ARM machine does not get the x64 deb');
  assert.equal(await offeredTo(old, 'darwin', 'arm64'), NAMES['mac-arm64-pkg'], 'the machines it did cover are unchanged');
  assert.equal(await offeredTo(old, 'linux', 'x64'), NAMES['linux-x64-deb']);
});
