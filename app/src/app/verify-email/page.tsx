'use client';

import { useEffect, useState } from 'react';
import { fetchMe } from '@/lib/auth';
import { VerifyEmailStep } from '@/components/auth/verify-email-step';

/**
 * Where an invited person lands until they typed the mailed code: after a
 * reload, a new sign-in, or any route the daemon refused with
 * `email_code_required`. Nothing to confirm sends the browser on.
 */
export default function VerifyEmailPage() {
  const [email, setEmail] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void fetchMe().then((me) => {
      if (!alive) return;
      if (!me.user) { window.location.replace('/login'); return; }
      if (!me.emailCodeRequired) { window.location.replace('/'); return; }
      setEmail(me.user.email);
    });
    return () => { alive = false; };
  }, []);

  return email ? <VerifyEmailStep email={email} /> : null;
}
