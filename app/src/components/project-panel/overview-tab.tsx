'use client';

/**
 * The project's work: what waits for a person (one row per problem its state
 * lines report, its gesture as an icon), then the missions its agents run.
 * Each part shows only when it holds something: "nothing waits" and "no
 * mission" were rows saying nothing. The description lives in the form, the
 * state lines in the Git and Services sections.
 *
 * A problem's glyph carries its colour (attention or broken); its gesture
 * stays neutral, so a row is never painted twice.
 */

import type { ReactElement } from 'react';
import { CircleAlert, MessageSquare, SquareTerminal } from 'lucide-react';
import { AgentAvatar, agentIdentity } from '@/components/agent-avatar';
import { STATE_VISUALS } from '@/lib/agent-state';
import { chatHref } from '@/lib/chat-island-params';
import { t } from '@/lib/i18n';
import { humanAge } from '@/app/agents-grid/types';
import type { ProjectProblem } from '@/app/agents-grid/project-health';
import { ChatAction, IconAction, LinkAction, PanelRow, PanelSection, RowGlyph } from './panel-rows';
import type { ProjectSectionProps } from './project-tabs';

/** The commands waiting are decided in the conversation of the mission that asked: the project's lead holds it. */
function commandsAction(lead: string | null, onClose: () => void): ReactElement | null {
  return lead ? (
    <ChatAction href={chatHref(lead)} label={t('projectPanel.openConversation')} onOpen={onClose}>
      <MessageSquare aria-hidden />
    </ChatAction>
  ) : null;
}

export function WorkSection({ project, data, lead, onClose }: ProjectSectionProps): ReactElement | null {
  if (!data.problems.length && !data.missions.length) return null;

  function action(problem: ProjectProblem): ReactElement | null {
    if (problem.key === 'timon:commands') return commandsAction(lead, onClose);
    const gesture = problem.action;
    if (!gesture) return null;
    if (gesture.run) {
      const run = gesture.run;
      return (
        <IconAction label={gesture.refusal ?? gesture.label} disabled={!!gesture.refusal} onClick={() => { void Promise.resolve(run()).catch(() => undefined); }}>
          {problem.icon ?? <CircleAlert aria-hidden />}
        </IconAction>
      );
    }
    if (!gesture.href) return null;
    return /^https?:\/\//i.test(gesture.href) ? (
      <LinkAction href={gesture.href} label={gesture.label}>{problem.icon ?? <CircleAlert aria-hidden />}</LinkAction>
    ) : (
      <ChatAction href={gesture.href} label={gesture.label} onOpen={onClose}>{problem.icon ?? <CircleAlert aria-hidden />}</ChatAction>
    );
  }

  return (
    <div className="flex flex-col gap-6" data-project-panel-work="">
      {data.problems.length > 0 && (
        <PanelSection title={t('projectPanel.todo')}>
          {data.problems.map((problem) => (
            <PanelRow
              key={problem.key}
              data-project-problem={problem.key}
              leading={<RowGlyph tone={problem.tone === 'broken' ? 'alert' : 'warn'}>{problem.key === 'timon:commands' ? <SquareTerminal /> : problem.icon ?? <CircleAlert />}</RowGlyph>}
              title={<span className="truncate">{problem.label}</span>}
              action={action(problem)}
            />
          ))}
        </PanelSection>
      )}

      {data.missions.length > 0 && (
        <PanelSection title={t('projectPanel.missions')}>
          {data.missions.map((mission) => {
            const agent = data.agents.find((a) => a.name === mission.name) ?? { name: mission.name, emoji: mission.emoji, color: mission.color, icon_url: mission.icon_url };
            const identity = agentIdentity(agent, project ? { color: project.color || null, icon: project.icon || null } : null);
            const state = t(STATE_VISUALS[mission.state].labelKey);
            const since = mission.started_at ?? mission.at;
            return (
              <PanelRow
                key={mission.mission_id}
                data-project-mission={mission.mission_id}
                leading={<AgentAvatar identity={identity} size="sm" roleBadge={false} live={false} />}
                title={<span className="truncate">{identity.label}</span>}
                status={since ? t('projectPanel.missionSince', { state, age: humanAge(Math.max(0, Date.now() - since)) }) : state}
                action={(
                  <ChatAction href={chatHref(mission.name, mission.mission_id)} label={t('projectPanel.openChat', { name: identity.label })} onOpen={onClose}>
                    <MessageSquare aria-hidden />
                  </ChatAction>
                )}
              />
            );
          })}
        </PanelSection>
      )}
    </div>
  );
}
