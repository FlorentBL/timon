/**
 * The temporary folder of one mission: `<home>/tmp/missions/<id>`, handed to
 * its CLI as `TMPDIR` (plus `TEMP` and `TMP` on Windows), fenced or not.
 * `purgeMissionTmpDirs` (`mission-fence-target.ts`) removes it once the
 * mission is over, so an agent never has to clean its scratch files up: a
 * `rm -rf /tmp/<pattern>` at the end of a turn is what a permission judge
 * refuses, and what then stayed on the disk (06/12/2026).
 */
import { mkdirSync } from 'node:fs';
import { isFenceSegment, missionTmpDir } from './host/isolation.js';

/** The mission's temporary folder, or null for an id that cannot name a folder. Creates nothing. */
export function missionTmpPath(timonHome: string, missionId: string): string | null {
  return isFenceSegment(missionId) ? missionTmpDir(timonHome, missionId) : null;
}

/**
 * Creates the mission's temporary folder, owner-only like the rest of the
 * Timon home. Null when it cannot: the CLI then keeps the system's folder,
 * as before, rather than being refused a launch for a scratch folder.
 */
export function prepareMissionTmpDir(timonHome: string, missionId: string): string | null {
  const dir = missionTmpPath(timonHome, missionId);
  if (!dir) return null;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  } catch (err) {
    console.warn(`[agent] cannot create the temporary folder of mission ${missionId.slice(0, 8)}: ${(err as Error).message}`);
    return null;
  }
}

/**
 * The variables that point a process at `dir` for its temporary files:
 * `TMPDIR` everywhere (`mktemp`, and Node's `os.tmpdir()` on macOS and
 * Linux), `TEMP` and `TMP` too on Windows, which `os.tmpdir()`,
 * `GetTempPath` and `%TEMP%` read there instead.
 */
export function missionTempEnv(dir: string, platform: NodeJS.Platform): Record<string, string> {
  return platform === 'win32' ? { TMPDIR: dir, TEMP: dir, TMP: dir } : { TMPDIR: dir };
}
