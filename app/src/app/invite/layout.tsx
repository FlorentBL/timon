import type { Metadata } from 'next';
import type { ReactNode } from 'react';

// A link sent before the token moved after `#` carries it in `?token=`: until
// the page takes it out of the address, its own requests must not repeat that
// address in a `Referer` header.
export const metadata: Metadata = { referrer: 'no-referrer' };

export default function InviteLayout({ children }: { children: ReactNode }) {
  return children;
}
