/**
 * First import of `boot.ts`: everything the daemon prints from here on lands
 * in `<home>/tmp/daemon-<day>.log`, stamped (TODO #343). Only the daemon
 * imports it — the CLI and the desktop runners print to their caller.
 */
import { performance } from 'node:perf_hooks';
import { traceBootStep } from './boot-trace.js';
import { installProcessLog, limitsFromFiles } from './log-file.js';
import { TIMON_HOME } from './paths.js';

// ES modules are all read and linked before the first one runs: this is when `boot.ts` starts running.
const evaluated = performance.now();
installProcessLog({ home: TIMON_HOME, kind: 'daemon', limits: () => limitsFromFiles(TIMON_HOME) });
// Written once the log exists, so they land in the dated file with the rest.
traceBootStep('node ready', performance.nodeTiming.bootstrapComplete);
traceBootStep('boot.ts start (static imports loaded)', evaluated);
traceBootStep('log ready');
