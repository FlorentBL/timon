/**
 * Said once to an install that already had claude.ai account connectors when
 * they became blocked by default: what happened, where to allow them again, and
 * what of its settings leaned on one, so that nothing stops working in silence.
 */
import { ACCOUNT_CONNECTORS_SETTING } from './account-connectors.js';
import { daemonMessage } from './daemon-message.js';
import { dbApi } from './db.js';
import { blockedNotesConnector, listMcp } from './mcp.js';
import { createNotification } from './notifications.js';
import { resolve } from './settings.js';

/** Set once the question is settled for this install, whether or not anything had to be said. */
export const ACCOUNT_CONNECTORS_NOTICE_KEY = 'accountConnectors.blockedNoticeAt';

export function announceBlockedAccountConnectors(): void {
  if (dbApi.getAllSettings()[ACCOUNT_CONNECTORS_NOTICE_KEY]) return;
  const settle = (): void => dbApi.setSetting(ACCOUNT_CONNECTORS_NOTICE_KEY, String(Date.now()));
  // A value somebody chose needs no announcement, and an install with none of them has nothing to hear.
  const count = listMcp().filter((s) => s.source === 'claude_ai').length;
  if (resolve(ACCOUNT_CONNECTORS_SETTING)?.source !== 'default' || count === 0) { settle(); return; }
  const notes = blockedNotesConnector();
  const what = `Timon now blocks the connectors of your claude.ai account (${count} found) for every agent. `
    + 'To give them back, open Marketplace → MCP connectors and switch Allow on at the bottom of the page. '
    + 'Until then, agents, tasks and routines that listed one run without it.';
  const raised = createNotification({
    type: 'report',
    title: 'claude.ai connectors are now blocked',
    body: notes ? `${what} Your notes connector (${notes}) is one of them: task agents and the librarian no longer have it.` : what,
    message: notes
      ? daemonMessage('account_connectors_blocked_notes', { count, name: notes })
      : daemonMessage('account_connectors_blocked', { count }),
  });
  // The centre switched off took nothing: try again at a later start.
  if (raised) settle();
}
