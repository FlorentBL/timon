/**
 * Tells the service worker (`public/sw.js`) the person has nothing unread, so
 * it clears the badge on the app's icon. The worker sets that badge itself
 * when a push lands while the app is closed (the page is not there to do it);
 * once the page is up and reads zero unread, only the page knows the badge is
 * stale. Only a zero is sent: a positive count would disagree with what the
 * worker counts (the notifications still in the drawer).
 */
export const UNREAD_MESSAGE_TYPE = 'timon:unread';

export function reportNoUnread(): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const worker = navigator.serviceWorker.controller;
  if (!worker) return;
  try {
    worker.postMessage({ type: UNREAD_MESSAGE_TYPE, count: 0 });
  } catch {
    // A worker being replaced refuses the message: the badge clears on the next report.
  }
}
