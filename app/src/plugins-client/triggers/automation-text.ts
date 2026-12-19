/**
 * The words of the Triggers page: a schedule read aloud ("Every Monday at
 * 8:00"), what an automation does in one line, why it needs a look. The
 * decisions are in `schedule.ts` and `automations.ts`; this file only words them.
 */

import { t } from '@/lib/i18n';
import { formatDate, formatList, formatRelativeTime, formatTime } from '@/lib/intl';
import type { Attention, Automation } from './automations';
import { isEventKind, type TriggerAction, type WebhookConfig, type EventConfig } from './model';
import { describeCron, type Clock } from './schedule';

/** 8:00 the language's way ("8:00 AM", `08:00`), from a date that has no zone to cross. */
export function clockText(clock: Clock): string {
  return formatTime(new Date(2000, 0, 3, clock.h, clock.m), { hour: 'numeric', minute: '2-digit' });
}

/** 0 is Sunday: 2 January 2000 was one. */
export function dayName(day: number, width: 'long' | 'short' = 'long'): string {
  return formatDate(new Date(2000, 0, 2 + (day % 7)), { weekday: width });
}

const times = (list: readonly Clock[]) => formatList(list.map(clockText));
const pad = (n: number) => String(n).padStart(2, '0');

export function scheduleText(cron: string): string {
  const shape = describeCron(cron);
  switch (shape.kind) {
    case 'minutes': return t('triggersView.when.minutes', { n: shape.every });
    case 'hourly': return shape.minute === 0 ? t('triggersView.when.hourly') : t('triggersView.when.hourlyAt', { minute: pad(shape.minute) });
    case 'hours': return shape.minute === 0 ? t('triggersView.when.hours', { n: shape.every }) : t('triggersView.when.hoursAt', { n: shape.every, minute: pad(shape.minute) });
    case 'daily': return t('triggersView.when.daily', { times: times(shape.times) });
    case 'weekdays': return t('triggersView.when.weekdays', { times: times(shape.times) });
    case 'weekends': return t('triggersView.when.weekends', { times: times(shape.times) });
    case 'weekly': return t('triggersView.when.weekly', { days: formatList(shape.days.map((d) => dayName(d))), times: times(shape.times) });
    case 'monthly': return t('triggersView.when.monthly', { days: formatList(shape.days.map(String)), times: times(shape.times) });
    case 'custom': return t('triggersView.when.cron', { expr: shape.expr });
  }
}

export function eventLabel(event: string): string {
  return isEventKind(event) ? t(`triggersView.event.${event}`) : t('triggersView.event.plugin', { event });
}

/** "When" in a few words: the schedule, the caller, the event. */
export function whenText(item: Automation): string {
  if (item.source === 'schedule') return item.cron ? scheduleText(item.cron) : t('triggersView.when.noSchedule');
  const config = item.trigger?.config;
  if (item.source === 'webhook') {
    const auth = (config as WebhookConfig | null)?.auth;
    const slug = item.trigger?.slug ?? '';
    if (auth === 'github') return t('triggersView.when.github');
    if (auth === 'gitlab') return t('triggersView.when.gitlab');
    return t('triggersView.when.webhook', { slug });
  }
  const event = (config as EventConfig | null)?.event;
  return event ? eventLabel(event) : t('triggersView.when.noEvent');
}

function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

function basename(command: string): string {
  return command.split(/[\\/]/).pop() || command;
}

/** One action in a few words; `agentLabel` names an agent the way the rest of the app does. */
export function actionText(action: TriggerAction, agentLabel: (name: string) => string = (name) => name): string {
  switch (action.type) {
    case 'task': return t('triggersView.then.task', { agent: agentLabel(action.agent) });
    case 'notify': return t('triggersView.then.notify');
    case 'todo': return t('triggersView.then.todo');
    case 'workflow': return t('triggersView.then.workflow');
    case 'webhook': return t('triggersView.then.webhook', { host: hostOf(action.url) });
    case 'script': return t('triggersView.then.script', { command: basename(action.command) });
  }
}

/** What an action carries, quoted: the prompt, the title, the text, the address. */
export function actionDetail(action: TriggerAction): string | null {
  switch (action.type) {
    case 'task': return action.prompt;
    case 'notify': return action.body ? `${action.title} · ${action.body}` : action.title;
    case 'todo': return action.text;
    case 'workflow': return action.workflow;
    case 'webhook': return action.url;
    case 'script': return [action.command, ...(action.args ?? [])].join(' ');
  }
}

export function thenText(actions: readonly TriggerAction[], agentLabel?: (name: string) => string): string {
  const [first, ...rest] = actions;
  if (!first) return t('triggersView.then.nothing');
  const text = actionText(first, agentLabel);
  return rest.length ? t('triggersView.then.more', { text, n: rest.length }) : text;
}

export function attentionText(attention: Attention, now = Date.now()): string {
  switch (attention.kind) {
    case 'script': return t(`triggersPage.scriptApproval.${attention.state}`);
    case 'unavailable': return t(`triggersPage.eventUnavailable.${attention.code}`);
    case 'waiting': return t('triggersView.attention.waiting', { agent: attention.agent });
    case 'failed': return t(attention.status === 'rejected' ? 'triggersView.attention.rejected' : 'triggersView.attention.failed', {
      when: formatRelativeTime(attention.at, now, 'long'),
    });
  }
}

/** The same, short, for a row. */
export function attentionTag(attention: Attention): string {
  return t(`triggersView.tag.${attention.kind === 'failed' && attention.status === 'rejected' ? 'rejected' : attention.kind}`);
}
