/**
 * The configuration of a `kanban.pipeline` workflow node, apart from its
 * runner (`kanban-pipeline.ts`): the node registry reads it at every
 * validation, and must not pull the Kanban's task routes in to do so.
 *
 * No per-step setting: the pipeline, its project adjustments and the agent
 * types decide. `title` and `description` are templates of the run's context,
 * like an agent node's input; `base` follows `timon task create --base`.
 */
import { z } from 'zod';
import { isPlausibleGitRef } from '../../task-git.js';

export const kanbanPipelineNodeConfigSchema = z.object({
  pipeline: z.string().trim().min(1).max(200),
  project: z.string().trim().min(1).max(100),
  title: z.string().trim().min(1).max(2000),
  description: z.string().max(20_000).default(''),
  base: z.string().trim().min(1).max(255).refine(isPlausibleGitRef, 'is not a plausible git ref').optional(),
}).strict();

export type KanbanPipelineNodeConfig = z.output<typeof kanbanPipelineNodeConfigSchema>;
