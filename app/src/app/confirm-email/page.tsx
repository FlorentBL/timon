import { ConfirmEmailClient } from './[token]/confirm-email-client';

export const dynamic = 'force-dynamic';

// The link carries its token after `#` (`lib/confirm-email-link.ts`): the
// server never sees it, the page reads it in the browser.
export default function ConfirmEmailPage() {
  return <ConfirmEmailClient />;
}
