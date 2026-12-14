/**
 * The containers of a project, as its line, the panel and the health read
 * them.
 */

import type { ReactNode } from 'react';
import type { ProjectSignalProblem } from '@/components/project-signal/problems';
import { t } from '@/lib/i18n';
import type { Docker } from '@/lib/docker-status';
import type { PastilleTone, Signal } from './signal';

/** `null` when the project has no containers: the absence of Docker is not a gap to show. */
export function dockerSignal(docker: Docker | null): Signal | null {
  if (!docker || docker.state === 'no-cwd' || docker.state === 'none') return null;
  if (docker.state === 'no-docker') return { tone: 'idle', text: t('agentsGrid.daemonUnreachable') };
  const total = docker.containers.length;
  const up = docker.containers.filter((c) => c.state === 'running').length;
  if (docker.state === 'running') {
    const host = docker.url?.replace(/^https?:\/\//, '') ?? null;
    return { tone: 'ok', text: t('agentsGrid.dockerRunning', { host: host ?? t('agentsGrid.containerCount', { count: total }) }) };
  }
  if (docker.state === 'partial') return { tone: 'warn', text: t('agentsGrid.dockerPartial', { up, total }) };
  return { tone: 'idle', text: t('agentsGrid.dockerStopped', { count: total }) };
}

export function dockerDetail(docker: Docker): string {
  if (docker.state === 'no-docker') return t('agentsGrid.daemonUnreachable');
  const total = docker.containers.length;
  const up = docker.containers.filter((c) => c.state === 'running').length;
  const host = docker.url?.replace(/^https?:\/\//, '') ?? null;
  if (docker.state === 'running') {
    return t('agentsGrid.dockerRunning', { host: host ?? t('agentsGrid.containerCount', { count: total }) });
  }
  return docker.state === 'partial'
    ? t('agentsGrid.dockerPartial', { up, total })
    : t('agentsGrid.dockerStopped', { count: total });
}

export function dockerTone(docker: Docker | null): PastilleTone | null {
  if (!docker || docker.state === 'none' || docker.state === 'no-cwd') return null;
  if (docker.state === 'no-docker') return 'neutral';
  return docker.state === 'running' ? 'ok' : 'warn';
}

/** Containers of the project's stack that do not run. */
export function containersDown(docker: Docker): number {
  return docker.containers.filter((c) => c.state !== 'running').length;
}

/** A stack the daemon can see: `none` and `no-cwd` have nothing to show. */
export function hasStack(docker: Docker | null): docker is Docker {
  return !!docker && docker.state !== 'none' && docker.state !== 'no-cwd';
}

/**
 * What a project's containers ask of a person: a stack stopped, or partly.
 * The band starts them project after project.
 */
export function dockerProblems(docker: Docker | null, start: () => Promise<unknown>, icon: ReactNode): ProjectSignalProblem[] {
  if (!docker || (docker.state !== 'stopped' && docker.state !== 'partial')) return [];
  const down = containersDown(docker) || docker.containers.length;
  return [{
    kind: 'stopped', tone: 'attention', count: down, order: 10, icon,
    label: t('agentsGrid.card.problem.dockerStopped', { count: down }),
    action: { label: t('agentsGrid.startProjectContainers'), run: start },
    bulk: { label: (projects) => t('agentsGrid.band.bulk.startAll', { count: projects }), run: start },
    groupLabel: (projects) => t('agentsGrid.band.box.dockerProjects', { count: projects }),
  }];
}
