/**
 * Module `@timon/updates` — tells the user a newer Timon is published
 * (docs/AUTO-UPDATE.md, P1b). It reads the signed `releases.json`, offers a
 * version strictly above the installed one on the channel it follows (the
 * build's, unless `TIMON_UPDATE_CHANNEL` picks stable or beta), publishes
 * `update_available` and leaves one notification per version. On its own it
 * downloads and installs nothing; a person may ask it to update its own host
 * (`remote.ts`, `/api/updates/remote/*`), which `timon upgrade` also does on
 * the machine.
 *
 * It also reads the signed notice feed, `timon-notices.json` (§10), whose
 * announcements the app shows as notice cards.
 *
 * Tier `std`: on by default. `TIMON_UPDATES_CHECK` (env > config > settings >
 * default on) stops every request, the notice feed's included;
 * `TIMON_NOTICES_CHECK` stops the notice feed alone. A build run from the
 * sources (`dev`) and the test runner never check.
 */
import { daemonMessage } from '../../daemon-message.js';
import type { Context } from '@deepseek-ai/cordis';
import type { ModuleManifest } from '../../kernel/registry.js';
import { liveMissionCount, workingMissionCount } from '../../agent.js';
import { buildInfo } from '../../build-info.js';
import { bus } from '../../bus.js';
import { timonVersion } from '../../data-version.js';
import { createNotification } from '../../notifications.js';
import { TIMON_HOME } from '../../paths.js';
import { settingBool, settingStr } from '../../settings.js';
import { existsSync } from 'node:fs';
import { daemonPackageRoot, isRootUser, launchUpgradeFinisher } from '../../host/system-package.js';
import {
  UpdateChecker, channelSettingOf, effectiveChannel, firstCheckDelay, overrideStateFileIn, stateFileIn,
  type UpdateChannelSetting, type UpdateOffer, type UpdateStatus,
} from './checker.js';
import { activeReleaseKeyring } from './keyring.js';
import { releasesUrlOverride } from './releases-override.js';
import { NoticesFeed, noticesStateFileIn } from './notices-checker.js';
import { RemoteUpdater } from './remote.js';
import { registerRoutes, type MissionCount } from './routes.js';

export const manifest: ModuleManifest = {
  name: '@timon/updates',
  tier: 'std',
  inject: ['http', 'timer'],
};

export const name = manifest.name;
export const inject = manifest.inject;

export const UPDATES_SETTING = 'TIMON_UPDATES_CHECK';
/**
 * A neighbour of the update check rather than the same switch: turning the
 * update check off keeps its promise of no request at all, while a person who
 * wants updates but no announcements turns this one off alone.
 */
export const NOTICES_SETTING = 'TIMON_NOTICES_CHECK';
/**
 * `auto` (the build's channel), `stable` or `beta`. A final version goes to
 * beta first and to stable a day later (release-promote.yml): without this
 * choice, nobody installed from a stable build would ever see the beta phase.
 */
export const CHANNEL_SETTING = 'TIMON_UPDATE_CHANNEL';
const channelSetting = (): UpdateChannelSetting => channelSettingOf(settingStr(CHANNEL_SETTING));
/** Between two successful checks; a failed one is retried sooner (`checkDelayAfter`, checker.ts). */
export const CHECK_INTERVAL_MS = 6 * 3_600_000;
/**
 * A short tick that only looks at the clock: switching the setting back on
 * applies without a restart, and the 15 min retry after a failure is not
 * stretched by the tick.
 */
const TICK_MS = 60_000;

function checksAllowed(): boolean {
  return buildInfo().channel !== 'dev' && settingBool(UPDATES_SETTING);
}

const noticesEnabled = (): boolean => settingBool(UPDATES_SETTING) && settingBool(NOTICES_SETTING);

export function createNoticesFeed(): NoticesFeed {
  return new NoticesFeed({
    enabled: noticesEnabled,
    // A person who follows beta reads the announcements meant for beta.
    channel: () => effectiveChannel(buildInfo().channel, channelSetting()),
    installed: timonVersion,
    keyring: activeReleaseKeyring,
    stateFile: noticesStateFileIn(TIMON_HOME),
  });
}

export function createChecker(): UpdateChecker {
  const created: UpdateChecker = new UpdateChecker({
    enabled: () => settingBool(UPDATES_SETTING),
    channel: () => buildInfo().channel,
    channelSetting,
    buildExpiresAt: () => buildInfo().expiresAt,
    installed: timonVersion,
    keyring: activeReleaseKeyring,
    stateFile: stateFileIn(TIMON_HOME),
    releasesOverride: releasesUrlOverride,
    overrideStateFile: overrideStateFileIn(TIMON_HOME),
    onOffer: (offer, channel) => announce(created, offer, channel),
  });
  return created;
}

/** The update of this daemon's own host, for an interface on another machine (`remote.ts`). */
export function createRemoteUpdater(status: () => UpdateStatus, missions: () => MissionCount): RemoteUpdater {
  const platform = process.platform;
  return new RemoteUpdater({
    platform,
    arch: process.arch,
    home: TIMON_HOME,
    status,
    installed: timonVersion,
    missions,
    packaged: () => buildInfo().channel !== 'dev',
    packageRoot: () => daemonPackageRoot(TIMON_HOME, platform),
    isRoot: isRootUser,
    exists: existsSync,
    launchFinisher: (launcher, args, logFile) => launchUpgradeFinisher({ platform, launcher, args, home: TIMON_HOME, logFile }),
    log: (line) => { console.log(line); },
  });
}

/** `update_available` for every newly found version; one notification per version, ever. */
export function announce(target: UpdateChecker, offer: UpdateOffer, channel: 'beta' | 'stable'): void {
  bus.publish({ kind: 'update_available', version: offer.version, channel });
  if (!target.markNotified(offer.version)) return;
  createNotification({
    type: 'report',
    title: `Timon ${offer.version} is available`,
    body: `You run ${timonVersion()}. Open Timon to see what changed and download the installer.`,
    anchor: `timon-update:${offer.version}`,
    message: daemonMessage('update_available', { version: offer.version, current: timonVersion() }),
  });
}

export function apply(ctx: Context): void {
  const checker = createChecker();
  const feed = createNoticesFeed();
  const missions = () => ({ live: liveMissionCount(), working: workingMissionCount() });
  const remote = createRemoteUpdater(() => checker.status(), missions);
  void remote.init().catch((error: unknown) => { console.warn(`[updates] could not locate this host's package: ${(error as Error).message}`); });
  registerRoutes(ctx.http.router(), {
    status: () => checker.status(),
    check: () => checker.check(),
    missions,
    notices: () => feed.notices(),
    remote,
  });

  // Not under the test runner: a suite that boots the kernel must not reach timon-ai.com.
  if (process.env.NODE_TEST_CONTEXT) return;
  // The checker holds the first check until this spread delay, so the minute
  // tick cannot run it early; the timeout below runs it on time rather than at
  // the next tick. The notice feed waits for the same moment.
  const firstDelay = firstCheckDelay();
  checker.deferFirstCheck(firstDelay);
  let noticesDueAt = Date.now() + firstDelay;
  const tick = (): void => {
    // Off or a source build: the clock is not even read, so switching it on checks at the next tick.
    if (!checksAllowed()) return;
    // The checker keeps the schedule: a failure brings the next check closer, and a check asked by the desktop or by hand pushes it back.
    if (Date.now() >= checker.nextCheckAt(CHECK_INTERVAL_MS)) void checker.check();
    if (noticesEnabled() && Date.now() >= noticesDueAt) {
      noticesDueAt = Date.now() + CHECK_INTERVAL_MS;
      void feed.refresh();
    }
  };
  ctx.timeout(tick, firstDelay);
  ctx.interval(tick, TICK_MS);
}
