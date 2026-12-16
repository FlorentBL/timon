'use client';

import { useState } from 'react';
import { useMe } from '@/hooks/use-me';
import { actingUser } from '@/lib/auth';
import { notificationAccountLinkId } from '@/lib/plugin-account-links';
import { notificationPermissionTarget, type PluginPermissionTarget } from '@/lib/plugin-permission-requests';
import { AccountLinkReviewButton } from './account-link-dialog';
import { PluginPermissionReviewButton } from './permission-dialog';

export function PluginPermissionNotificationAction({
  notification, onReview, onAccountLinkReview,
}: {
  notification: Parameters<typeof notificationPermissionTarget>[0];
  onReview?: (target: PluginPermissionTarget) => void;
  /** A host that closes on click (the bell) opens the request in its own dialog. */
  onAccountLinkReview?: (linkId: string) => void;
}) {
  // A plugin asking to act for an account: the card is its holder's, and so is the answer.
  const linkId = notificationAccountLinkId(notification);
  if (linkId) {
    return (
      <div className="mt-2">
        <AccountLinkReviewButton linkId={linkId} onReview={onAccountLinkReview} />
      </div>
    );
  }
  const target = notificationPermissionTarget(notification);
  return target ? <Action target={target} onReview={onReview} /> : null;
}

function Action({ target, onReview }: {
  target: PluginPermissionTarget;
  onReview?: (target: PluginPermissionTarget) => void;
}) {
  const admin = actingUser(useMe())?.is_superadmin === true;
  const [resolved, setResolved] = useState(false);
  if (!admin || resolved) return null;
  return (
    <div className="mt-2">
      <PluginPermissionReviewButton target={target} onReview={onReview} onResolved={() => setResolved(true)} />
    </div>
  );
}
