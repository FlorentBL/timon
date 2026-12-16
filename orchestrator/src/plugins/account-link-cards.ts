/**
 * The card that tells a person a plugin asks to act for their account
 * (`ctx.accountLinks.request`, API 33). It is the holder's own
 * `action_required` notification: the screens read its anchor to open the
 * core's consent dialog, which loads the request from the core's routes and
 * never from anything the plugin wrote in the card.
 *
 * The card closes once the request is answered, withdrawn or replaced, and
 * lapses with the request itself (`expiresAt`).
 */
import { daemonMessage } from '../daemon-message.js';

const ANCHOR = 'plugin-account-link:';

/** Anchor the app reads to open the review of one request. */
export function accountLinkCardAnchor(linkId: string): string {
  return `${ANCHOR}${linkId}`;
}

let cardWrites: Promise<void> = Promise.resolve();
// Imported lazily: the store is loaded by processes with no notification centre (the CLI).
function queueCardWrite(write: (notifications: typeof import('../notifications.js')) => unknown): void {
  cardWrites = cardWrites
    .then(() => import('../notifications.js'))
    .then((notifications) => { write(notifications); })
    .catch(() => { /* no notification subsystem here: the request stands without its card */ });
}

/** Resolves once every card raised or closed so far is written (tests). */
export function accountLinkCardsSettled(): Promise<void> {
  return cardWrites;
}

export function raiseAccountLinkCard(link: { id: string; pluginId: string; userId: string; expiresAt: number }): void {
  const { id, pluginId, userId, expiresAt } = link;
  queueCardWrite(({ createNotification }) => createNotification({
    type: 'action_required',
    title: `Plugin \`${pluginId}\` asks to act for your account`,
    body: 'Review what it would do and for how long, then allow or refuse it.',
    source: `plugin:${pluginId}`,
    anchor: accountLinkCardAnchor(id),
    ownerUserId: userId,
    expiresAt,
    message: daemonMessage('plugin_account_link_requested', { pluginId }),
  }));
}

/** The request is answered, withdrawn or replaced: its card goes, on the devices too. */
export function closeAccountLinkCard(linkId: string): void {
  queueCardWrite(({ resolveGoneAnchor }) => resolveGoneAnchor(accountLinkCardAnchor(linkId)));
}
