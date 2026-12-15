'use client';

import { useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { shouldRedirectOn401, shouldRedirectToEmailCode, VERIFY_EMAIL_PATH } from '@/lib/auth';
import { standaloneAppIdOf, standaloneLoginHref } from '@/lib/standalone-app';

function pathOf(input: RequestInfo | URL): string {
  const raw = typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.href
      : input.url;
  try {
    return new URL(raw, window.location.origin).pathname;
  } catch {
    return raw;
  }
}

/**
 * When the UI proxy returns 401 (expired/missing session), send the
 * browser to `/login`. One place, not per page. Login's own 401 (bad
 * password) is excluded by `shouldRedirectOn401`. A 403 `email_code_required`
 * (an invited person still owing the mailed code) goes to `/verify-email`, a
 * full navigation: the stores mounted under that session start afresh.
 */
export function AuthRedirect() {
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    const orig = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await orig(input, init);
      if (res.status === 401 && shouldRedirectOn401(pathname, pathOf(input))) {
        // A standalone app's window signs in again in place, then shows its app.
        const app = standaloneAppIdOf(pathname);
        router.replace(app ? standaloneLoginHref(app, true) : '/login?reason=expired');
      }
      if (res.status === 403) {
        // Read from a copy: the caller still reads its own body.
        const code = await res.clone().json().then((body: { code?: unknown }) => (typeof body?.code === 'string' ? body.code : undefined), () => undefined);
        if (shouldRedirectToEmailCode(pathname, pathOf(input), code)) window.location.replace(VERIFY_EMAIL_PATH);
      }
      return res;
    };
    return () => {
      window.fetch = orig;
    };
  }, [pathname, router]);

  return null;
}
