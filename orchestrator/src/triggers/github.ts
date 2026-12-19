import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Filter } from './filter.js';
import { lookup, type TriggerInput } from './payload.js';
import type { Trigger } from './store.js';

function isPullRequest(trigger: Trigger, input: TriggerInput): boolean {
  if (trigger.source !== 'webhook' || trigger.config.auth !== 'github') return false;
  // Test payloads and relays can omit the event header. Reviews and review
  // comments also contain a pull_request but are separate subscriptions.
  const event = input.headers['x-github-event'];
  return (event === undefined || event === 'pull_request') && lookup(input, 'pull_request') != null;
}

function filtersDraft(filter: Filter | null): boolean {
  if (!filter) return false;
  if ('all' in filter) return filter.all.some(filtersDraft);
  if ('any' in filter) return filter.any.some(filtersDraft);
  if ('not' in filter) return filtersDraft(filter.not);
  return filter.path === 'pull_request.draft';
}

/** Leave explicit draft conditions in charge, including existing subscriptions. */
export function skipDraft(trigger: Trigger, input: TriggerInput): boolean {
  return isPullRequest(trigger, input) && lookup(input, 'pull_request.draft') === true && !filtersDraft(trigger.filter);
}

const positiveInt = z.number().int().positive();
const pullHead = z.object({
  repository: z.object({ id: positiveInt.optional(), full_name: z.string().min(1).max(256).optional() }).optional(),
  number: positiveInt.optional(),
  pull_request: z.object({
    id: positiveInt.optional(), number: positiveInt.optional(),
    head: z.object({ sha: z.string().trim().min(1).max(64) }),
  }),
});

export function pullTaskKey(trigger: Trigger, input: TriggerInput, index: number): string | null {
  if (!isPullRequest(trigger, input)) return null;
  const parsed = pullHead.safeParse(input.body);
  if (!parsed.success) return null;
  const { repository, pull_request: pr, number } = parsed.data;
  const repo = repository?.id ?? repository?.full_name?.toLowerCase();
  const pull = pr.number ?? number;
  if (!pull && !pr.id) return null;
  const identity = pr.id ? { id: pr.id } : { repo, pull };
  // Use the configured action, since a template can render different text
  // for every event about the same commit. Keep separate checks independent.
  return createHash('sha256').update(JSON.stringify([
    trigger.id, index, trigger.actions[index], identity, pr.head.sha.toLowerCase(),
  ])).digest('hex');
}
