// @ts-check
/**
 * The profile of Kimi Code (`kimi acp`). It holds its own sign-in (`kimi login`, the Kimi account),
 * kept in `~/.kimi-code` with its configuration, its sessions and its own binary: the folder the
 * manifest declares, writable by a Kimi Code mission and masked from the others. Timon stores no key.
 * It is not the `kimi` profile, which runs Claude Code on Moonshot's API with a `KIMI_API_KEY`.
 *
 * `timon.provider.backends` of the manifest: the vendor's own installers (getting-started guide of
 * moonshotai.github.io/kimi-code, read 15/12/2026), `install.sh` and `install.ps1`, which need no
 * Node.js and write `~/.kimi-code/bin/kimi` (`kimi.exe` on Windows), hence `searchDirs`. Kimi Code is
 * also published on npm as `@moonshot-ai/kimi-code` (the Node.js its `engines` asks, `>=24.15.0` for
 * 2.10.0): `install`, and where the newest version is read. The program's identity is read from
 * `kimi acp --help`, which names `kimi-code`: the older Python kimi-cli installs a `kimi` too, often in
 * `~/.local/bin`.
 *
 * What this plugin relies on was read on 0.27.0 (`agent.js`), the oldest version it accepts
 * (`minCliVersion`), and checked in the 2.10.0 package. The npm line went from 0.43.1 to 2.0.0 (no 1.x),
 * and `latest` is a 2.x: `updateCheck.supportedMajor: 2` offers the update from a 0.x and does not flag
 * a 2.x as unsupported, while a 3.x nobody has driven yet stays held back.
 */
import { manifestBackend } from './manifest.js';

/** @type {import('@timon-ai/sdk/provider').BackendProfile} */
export const KIMI_CODE_PROFILE = {
  id: 'kimi-code',
  dialect: 'kimi-code',
  label: 'Kimi Code',
  vendor: 'Moonshot',
  brand: 'moonshot',
  requiredBinary: manifestBackend('kimi-code').binary?.names[0],
  minCliVersion: '0.27.0',
  subscription: {
    note: 'Calls go through the Kimi account Kimi Code itself is signed in to (`kimi login` on the host), '
      + 'within that account\'s Kimi Code plan. Every edit and command Kimi Code asks about appears as an '
      + 'Allow / Deny card, settled by the agent\'s mode; Auto is not offered, as Kimi Code has no judge behind it.',
  },
  // A self-update in the middle of a mission, or of the model probe, would replace the program under it.
  env: { KIMI_CODE_NO_AUTO_UPDATE: '1' },
  // No model is named: the list depends on the account and comes from the agent (`session/new`). An
  // empty field means "the agent's own default".
  defaultModel: null,
  models: [],
};
