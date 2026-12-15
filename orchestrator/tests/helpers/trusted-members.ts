/**
 * For suites about what a member's mission does (its chat, its browser
 * profile, its token, its delegation), not about who pays for it nor about
 * the fence around it: the installation of a trusted team.
 *
 * Two guards stand before a member's mission since TODO #1368. A member is
 * refused the computer's own AI sign-in unless an administrator opens it
 * (`TIMON_MEMBERS_USE_HOST_SIGNIN`, `backends/host-sign-in-sharing.ts`), and
 * a member's mission is confined, hence refused where the checkout has no
 * fence launcher built, as in CI (`host.isolation.accounts`,
 * `account-confinement.ts`). Both have suites of their own
 * (`host-sign-in-sharing.test.ts`, `account-confinement.test.ts`,
 * `agent-fence-launch.test.ts`); a suite that only needs a member's mission to
 * start sets up the team the way an administrator would: members trusted
 * like the operator, the computer's sign-in shared with them.
 *
 * Import it right after `test-home.js` and the licence helper: the
 * configuration it sets is the one the suite's later `config()` calls start
 * from.
 */
import { config, setConfig } from '../../src/config/load.js';
import { setSetting } from '../../src/settings.js';

const current = config();
setConfig({ ...current, host: { ...current.host, isolation: { ...current.host.isolation, accounts: 'trusted' } } });
const shared = setSetting('TIMON_MEMBERS_USE_HOST_SIGNIN', 'true');
if (!shared.ok) throw new Error(`trusted-members: ${shared.error}`);
