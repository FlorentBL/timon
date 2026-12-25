import React from 'react'
import { Button, Input, cn, createTranslator, usePipelineEditor } from '@timon/ui'

// A plugin ships its own strings: the product's keys are not part of the contract.
const t = createTranslator({
  en: {
    loading: 'Reading the pipelines…', builtin: 'built-in', mine: 'mine', unsaved: 'unsaved',
    name: 'Name', instructions: 'Instructions of {step}', none: 'No instructions.',
    save: 'Save', discard: 'Discard', duplicate: 'Duplicate to edit', readOnly: 'Read-only: you may not change pipelines here.',
    conflict: 'Changed elsewhere: reload to go on.', reload: 'Reload', step: '{kind} · role {role}',
  },
  fr: {
    loading: 'Lecture des pipelines…', builtin: 'intégré', mine: 'à moi', unsaved: 'non enregistré',
    name: 'Nom', instructions: 'Instructions de {step}', none: 'Aucune instruction.',
    save: 'Enregistrer', discard: 'Abandonner', duplicate: 'Dupliquer pour modifier', readOnly: 'Lecture seule : vous ne pouvez pas modifier les pipelines ici.',
    conflict: 'Modifié ailleurs : rechargez pour continuer.', reload: 'Recharger', step: '{kind} · rôle {role}',
  },
})

/** One step, one line; its instructions editable when the pipeline is. */
function StepLine({ step, editable, onInstructions }) {
  return React.createElement('li', { 'data-example-step': step.id, className: 'flex flex-col gap-1 rounded-lg bg-muted/50 px-3 py-2' },
    React.createElement('span', { className: 'text-sm font-medium' }, t('step', { kind: step.kind, role: step.role || 'daemon' })),
    editable
      ? React.createElement('textarea', {
        'aria-label': t('instructions', { step: step.id }),
        value: step.instructions,
        maxLength: 8000,
        rows: 2,
        onChange: (e) => onInstructions(e.target.value),
        className: 'rounded-md bg-background px-2 py-1 text-sm',
      })
      : React.createElement('span', { className: 'text-xs text-muted-foreground' }, step.instructions || t('none')))
}

/**
 * A replacement of the Kanban pipelines editor: a list, then the selected
 * pipeline's steps one line each.
 *
 * `kanban.pipeline.editor` is a `single` slot declared at boot, whose default
 * occupant is the product's editor (`fallback`). The component receives no
 * props: it reads its host with `usePipelineEditor()`. What a replacement must
 * respect:
 *   - reach nothing itself: the host reads and writes the pipelines;
 *   - change nothing while `readOnly` (no right, or a built-in: offer
 *     `duplicate(id)` instead when `canEdit`);
 *   - hand `edit()` the whole steps list, every field of a step kept;
 *   - show `issues` on their step (`issue.step`, else `steps[issue.path[1]]`)
 *     and `conflict` with `resolveConflict()`, which reads the list again
 *     before it drops the draft.
 */
function PlainPipelineEditor() {
  const host = usePipelineEditor()
  if (!host) return null
  if (host.error) return React.createElement('p', { role: 'alert', className: 'p-4 text-sm text-destructive' }, host.error)
  const pipeline = host.selected
  const editable = !host.readOnly && pipeline !== null
  // The closures only run from the selected pipeline's form, but the type
  // check cannot carry the null test into them: they test it again.
  const setInstructions = (id, instructions) => {
    if (pipeline === null) return
    host.edit({
      name: pipeline.name,
      steps: pipeline.steps.map((s) => (s.id === id ? { ...s, instructions } : s)),
    })
  }
  // A refused save's issues, on their step: by id, else by the index of the steps sent.
  const issuesOf = (id) => host.issues.filter((i) => i.path[0] === 'steps' && (i.step ?? pipeline?.steps[i.path[1]]?.id) === id)

  return React.createElement('div', { 'data-example-pipelines': '', className: 'flex min-h-0 flex-1 gap-4 overflow-auto p-4' },
    React.createElement('ul', { className: 'flex w-56 flex-none flex-col gap-1' }, host.pipelines.map((p) => React.createElement('li', { key: p.id },
      React.createElement('button', {
        type: 'button',
        'data-example-pick': p.id,
        onClick: () => host.select(p.id),
        className: cn('w-full rounded-lg px-3 py-2 text-left text-sm', pipeline?.id === p.id ? 'bg-primary/15' : 'hover:bg-muted'),
      }, p.name, ' ',
      React.createElement('span', { className: 'text-xs text-muted-foreground' },
        host.dirtyIds.includes(p.id) ? t('unsaved') : t(p.builtin ? 'builtin' : 'mine')))))),
    pipeline === null
      ? React.createElement('p', { className: 'text-sm text-muted-foreground' }, t('loading'))
      : React.createElement('section', { 'data-example-pipeline': pipeline.id, className: 'flex min-w-0 flex-1 flex-col gap-3' },
        editable
          ? React.createElement(Input, {
            'aria-label': t('name'),
            'data-example-name': '',
            value: pipeline.name,
            onChange: (e) => host.edit({ name: e.target.value, steps: pipeline.steps }),
          })
          : React.createElement('h2', { className: 'm-0 text-base font-semibold' }, pipeline.name),
        !host.canEdit ? React.createElement('p', { className: 'm-0 text-xs text-muted-foreground' }, t('readOnly')) : null,
        host.conflict ? React.createElement('p', { role: 'alert', className: 'm-0 text-sm' }, t('conflict'), ' ',
          React.createElement(Button, { type: 'button', size: 'sm', variant: 'ghost', disabled: host.saving, onClick: () => void host.resolveConflict() }, t('reload')),
          host.writeError ? React.createElement('span', { className: 'block text-xs text-muted-foreground' }, host.writeError) : null)
          // A refusal that is no conflict (a create whose name is taken): the draft stays, rename and save again.
          : host.writeError ? React.createElement('p', { role: 'alert', 'data-example-write-error': '', className: 'm-0 text-sm text-destructive' }, host.writeError) : null,
        React.createElement('ol', { className: 'm-0 flex list-none flex-col gap-2 p-0' }, pipeline.steps.map((step) => React.createElement(React.Fragment, { key: step.id },
          React.createElement(StepLine, { step, editable, onInstructions: (text) => setInstructions(step.id, text) }),
          issuesOf(step.id).map((issue, i) => React.createElement('li', { key: i, role: 'alert', 'data-example-issue': step.id, className: 'text-xs text-destructive' }, issue.message))))),
        React.createElement('div', { className: 'flex gap-2' },
          host.canEdit && pipeline.builtin
            ? React.createElement(Button, { type: 'button', size: 'sm', 'data-example-duplicate': '', onClick: () => void host.duplicate(pipeline.id) }, t('duplicate'))
            : null,
          editable ? React.createElement(Button, { type: 'button', size: 'sm', variant: 'ghost', disabled: !host.dirty, onClick: host.discard }, t('discard')) : null,
          editable ? React.createElement(Button, {
            type: 'button', size: 'sm', 'data-example-save': '', disabled: !host.dirty || host.saving || host.conflict, onClick: () => void host.save(),
          }, t('save')) : null)))
}

/** @param {import('@timon-ai/sdk').ClientContext} ctx */
export function apply(ctx) {
  return ctx.slots.register({ slot: 'kanban.pipeline.editor' }, PlainPipelineEditor)
}
