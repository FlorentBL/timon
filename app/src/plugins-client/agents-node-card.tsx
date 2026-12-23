'use client';

import { useState, type ReactNode } from 'react';
import { MessageSquare, Settings2, type LucideIcon } from 'lucide-react';
import { ActiveAgentAvatar, agentIdentity, showsMascot } from '@/components/agent-avatar';
import { ModelPickerPopover } from '@/components/model-picker';
import { WorkspaceLogo } from '@/components/workspace-logo';
import { accentVars } from '@/lib/accent-color';
import { agentCardStateLabel } from '@/lib/agent-card-state';
import { STATE_VISUALS } from '@/lib/agent-state';
import { useAgentNodeCard } from '@/lib/agents-node-card';
import { backendShortName, useBackendCatalog } from '@/lib/backends';
import { t } from '@/lib/i18n';
import { resolveRole } from '@/lib/roles';
import { cn } from '@/lib/utils';

/**
 * The product's card of a canvas node (`agents.node.card` fallback): the
 * agent's face and state on top, its names, where it belongs, what it runs
 * on, and two quick gestures — open its chat, open its full settings. The
 * model is changed in place, through the shared model picker.
 */
export function ProductAgentNodeCard() {
  const card = useAgentNodeCard();
  const catalog = useBackendCatalog();
  const [picking, setPicking] = useState(false);
  if (!card) return null;
  const { agent } = card;
  const identity = agentIdentity({
    name: agent.name,
    display_name: agent.label === agent.name ? null : agent.label,
    role: agent.role,
    project: agent.project?.key ?? null,
    emoji: agent.face.emoji,
    color: agent.face.color,
    icon_url: agent.face.iconUrl,
    look: agent.face.look,
    avatar: agent.face.avatar,
    main: agent.main,
  }, agent.project ? { color: agent.project.color } : null);
  const stateLabel = agentCardStateLabel({ state: agent.state, mission: agent.mission?.title ?? null });
  // A role reads by its full name: the canvas badge shortens `orchestrator` to `orch`.
  const resolved = agent.role ? resolveRole(agent.role) : null;
  const role = resolved ? (resolved.key.startsWith(resolved.label) ? resolved.key : resolved.label) : agent.role;
  const pick = agent.backend ? { backend: agent.backend, model: agent.model ?? '' } : null;
  const setPickerOpen = (open: boolean) => {
    setPicking(open);
    card.keepOpen(open);
  };

  return (
    <div className="flex flex-col">
      <div className="flex flex-col items-center text-center">
        <span className="relative mt-1 inline-grid place-items-center">
          {/* The ring says the state; at rest a quiet one, so the face is always framed alike. */}
          {agent.state === 'idle' && !showsMascot(identity) && (
            <span aria-hidden className="pointer-events-none absolute -inset-[3px] rounded-[var(--avatar-radius)] ring-1 ring-foreground/15" />
          )}
          <ActiveAgentAvatar identity={identity} state={agent.state} size="xl" />
        </span>
        <h2 className="mt-3 max-w-full truncate text-base font-semibold leading-tight" title={agent.label}>{agent.label}</h2>
        {agent.label !== agent.name && (
          <p className="mt-0.5 max-w-full truncate text-xs text-muted-foreground" title={agent.name}>{agent.name}</p>
        )}
        {(agent.project || agent.workspace) && (
          <div className="mt-2.5 flex max-w-full flex-wrap justify-center gap-1.5">
            {agent.project && <Chip color={agent.project.color} title={t('agentsPage.card.project')}>{agent.project.label}</Chip>}
            {agent.workspace && <Chip color={agent.workspace.color} logo={agent.workspace.logo} title={t('agentsPage.card.workspace')}>{agent.workspace.label}</Chip>}
          </div>
        )}
        <p className="mt-3 flex max-w-full items-start justify-center gap-2 text-sm">
          <span
            aria-hidden
            className={cn('mt-[0.45em] size-2 flex-none rounded-full', STATE_VISUALS[agent.state].pulse && 'motion-safe:animate-pulse')}
            style={{ background: STATE_VISUALS[agent.state].colorVar }}
          />
          <span className="line-clamp-2 min-w-0 text-left">{stateLabel}</span>
        </p>
      </div>

      <dl className="mt-3 space-y-1 rounded-xl bg-muted/50 px-3 py-2 text-xs">
        {role && <Row label={t('agentsPage.card.role')}><span className="truncate">{role}</span></Row>}
        {agent.backend && <Row label={t('agentsPage.card.backend')}><span className="truncate">{backendShortName(catalog, agent.backend)}</span></Row>}
        <Row label={t('agentsPage.card.model')}>
          <ModelPickerPopover
            value={pick}
            onChange={(next) => {
              if (!next) return;
              // Saved first: the save holds the card open while the picker closes.
              if (next.backend !== agent.backend || next.model !== agent.model) void card.setModel(next);
              setPickerOpen(false);
            }}
            target={{ agent: agent.name, project: agent.project?.key ?? null }}
            open={picking}
            onOpenChange={setPickerOpen}
            disabled={!card.canEdit}
            label={t('agentsPage.card.changeModel')}
            triggerClassName="h-7 bg-background/70 hover:bg-background"
          />
        </Row>
      </dl>

      <div className="mt-3 flex items-center justify-center gap-1">
        <IconButton icon={MessageSquare} label={t('agentsPage.card.openChat')} onClick={card.openChat} />
        {card.canEdit && <IconButton icon={Settings2} label={t('agentsPage.card.settings')} onClick={card.openSettings} />}
      </div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center justify-between gap-3">
      <dt className="flex-none text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 justify-end">{children}</dd>
    </div>
  );
}

/** A project or a workspace, tinted with its colour like the canvas paints it. */
function Chip({ color, logo, title, children }: { color: string | null; logo?: string | null; title: string; children: ReactNode }) {
  return (
    <span
      title={title}
      className={cn(
        'inline-flex max-w-full items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium',
        color
          ? 'bg-[var(--accent-soft)] text-[var(--accent)] dark:bg-[var(--accent-soft-dark)] dark:text-[var(--accent-dark)]'
          : 'bg-muted text-muted-foreground',
      )}
      style={color ? accentVars(color) : undefined}
    >
      {logo ? <WorkspaceLogo src={logo} className="size-3.5" /> : <span aria-hidden className="size-1.5 flex-none rounded-full bg-current" />}
      <span className="truncate">{children}</span>
    </span>
  );
}

/** One quick gesture: an icon, named by its tooltip and for assistive tech; the icon takes the button's colour. */
function IconButton({ icon: Icon, label, onClick }: { icon: LucideIcon; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className="grid size-9 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Icon className="size-[18px]" aria-hidden />
    </button>
  );
}
