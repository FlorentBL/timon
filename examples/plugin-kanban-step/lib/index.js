/**
 * Template of a Kanban pipeline extension: one step kind and one proof.
 *
 *   1. kind   `ctx.kanban.pipelines.registerStepKind`  a job step the daemon
 *             runs once every part of the job is complete, named
 *             `kanban-step-example:post_summary` in the editor's "+"
 *   2. proof  `ctx.kanban.pipelines.registerProof`     a check on one field
 *             the step hands over, named `kanban-step-example:at_least`
 *
 * Both are declared with the closed field vocabulary of the pipelines
 * (`text`, `number`, `boolean`, `enum`…): the editor draws the settings
 * itself. Both go when the plugin is disabled or removed; a job whose
 * pipeline still names them then waits (`plugin_missing`), it never runs a
 * built-in step in their place.
 *
 * `run` is bounded (60 s by default, `timeoutMs` to change it, 10 min at
 * most): a throw, a timeout, or an output that does not meet `outputFields`
 * is a failure, which holds the job's dependents and tells its pilot.
 */
export const name = 'kanban-step-example'

/** @param {import('@timon-ai/sdk').PluginContext} ctx */
export function apply(ctx) {
  // 1. A harmless step: a report listing the job's parts.
  ctx.kanban.pipelines.registerStepKind({
    id: 'post_summary',
    label: 'Post a summary',
    description: 'Reports the parts of the finished job in the notification center.',
    scope: 'job',
    configFields: {
      title: { type: 'text', label: 'Title of the report' },
      urgent: { type: 'boolean', label: 'Send it as an alert', required: false },
    },
    outputFields: {
      parts: { type: 'number', label: 'Parts reported' },
    },
    // A new step of this kind starts with this proof in the editor.
    proofs: [{ id: 'at_least', field: 'parts' }],
    async run(step, job) {
      const title = String(step.config.title)
      const body = job.parts.map((part) => `- ${part.title}`).join('\n')
      if (step.config.urgent === true) ctx.notify.alert(title, body)
      else ctx.notify.report(title, body)
      return { outcome: 'pass', output: { parts: job.parts.length } }
    },
  })

  // 2. A pure, quick proof: the number it reads is at least `min` (1 by default).
  ctx.kanban.pipelines.registerProof({
    id: 'at_least',
    label: 'At least',
    fieldType: 'number',
    settingsFields: { min: { type: 'number', label: 'Minimum', required: false } },
    check(value, settings) {
      const min = typeof settings.min === 'number' ? settings.min : 1
      return typeof value === 'number' && value >= min
    },
  })
}
