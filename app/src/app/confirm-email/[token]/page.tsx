import { ConfirmEmailClient } from './confirm-email-client';

export const dynamic = 'force-dynamic';

// A link made before the token moved after `#`: the page reads it from the
// address itself, then puts `/confirm-email` back in the bar.
export default function ConfirmEmailLegacyPage() {
  return <ConfirmEmailClient />;
}
