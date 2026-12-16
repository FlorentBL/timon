import type { Metadata } from 'next';
import type { ReactNode } from 'react';

// A link made before the token moved after `#` carries it in the path: until
// the page takes it out of the address, its own requests must not repeat that
// address in a `Referer` header.
export const metadata: Metadata = { referrer: 'no-referrer' };

export default function ConfirmEmailLayout({ children }: { children: ReactNode }) {
  return children;
}
