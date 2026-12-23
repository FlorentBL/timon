import { cn } from '@/lib/utils';

/**
 * A workspace's own logo, drawn in place of the colour dot or emblem a surface
 * shows for a workspace without one. The framing is baked into the picture, so
 * it is only rounded here; its transparency stays.
 */
export function WorkspaceLogo({ src, className }: { src: string; className?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" aria-hidden draggable={false} data-workspace-logo="" className={cn('shrink-0 rounded-full object-cover', className)} />
  );
}
