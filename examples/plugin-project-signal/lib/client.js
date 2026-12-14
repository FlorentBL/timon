import React from 'react'
import { ProjectSignalAction, ProjectSignalLine, createTranslator, useProjectSignal } from '@timon/ui'

const h = React.createElement

// A plugin ships its own strings: the product's keys are not part of the contract.
const t = createTranslator({
  en: {
    line: 'CI', passed: 'main · passed', failed: 'main · failed', running: 'main · running',
    rerun: 'Re-run the build', open: 'Open the build', problem: 'The CI build failed',
    rerunAll: 'Re-run all ({count})', group: '{count, plural, one {# project with a red build} other {# projects with a red build}}',
  },
  fr: {
    line: 'CI', passed: 'main · réussi', failed: 'main · en échec', running: 'main · en cours',
    rerun: 'Relancer le build', open: 'Ouvrir le build', problem: 'Le build de la CI a échoué',
    rerunAll: 'Tout relancer ({count})', group: '{count, plural, one {# projet au build rouge} other {# projets au build rouge}}',
  },
})

/*
 * The fake CI, one store for every project. The line is painted once per
 * project and per surface (the card, the panel, and a hidden mount that keeps
 * the "To do" band counting the projects off screen): each mount reads this
 * store, none fetches on its own. A real plugin polls its CI here, once.
 */
const builds = new Map()
const listeners = new Set()

function seed(slug) {
  let sum = 0
  for (const c of slug) sum += c.charCodeAt(0)
  return sum % 3 === 0 ? 'failed' : 'passed'
}

function buildOf(slug) {
  if (!builds.has(slug)) builds.set(slug, seed(slug))
  return builds.get(slug)
}

function setBuild(slug, state) {
  builds.set(slug, state)
  for (const listener of listeners) listener()
}

function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Resolves once the build passed: the band waits for it before the next project. */
function rerun(slug) {
  setBuild(slug, 'running')
  return /** @type {Promise<void>} */ (new Promise((resolve) => setTimeout(() => { setBuild(slug, 'passed'); resolve() }, 1500)))
}

const picto = (d) => h('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' }, h('path', { d }))
const CI_ICON = 'M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6'
const RERUN_ICON = 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5'
const OPEN_ICON = 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5'

/**
 * A CI line for every project (`project.signal`, a list slot declared at
 * boot). The component receives no props: `useProjectSignal()` names the
 * project, the surface (`card` or `panel`) and whether the project is asleep,
 * and gives `report(problems)`.
 *
 * It paints one `ProjectSignalLine` — its picto, one line of state, then its
 * gestures as `ProjectSignalAction`s, each named by a tooltip — and reports a
 * failed build as a problem: the project's dot turns red, the card offers the
 * re-run as its main action, and the band groups the projects whose build is
 * red, with one gesture that re-runs them one after the other.
 */
function CiLine() {
  const signal = useProjectSignal()
  const slug = signal ? signal.project : null
  const state = React.useSyncExternalStore(subscribe, () => (slug ? buildOf(slug) : null), () => null)

  const report = signal ? signal.report : null
  React.useEffect(() => {
    if (!report || !slug) return
    // Called on every change, with the problems of the current state; `[]` clears them.
    report(state === 'failed' ? [{
      kind: 'red',
      tone: 'broken',
      label: t('problem'),
      icon: picto(RERUN_ICON),
      action: { label: t('rerun'), run: () => rerun(slug) },
      bulk: { label: (projects) => t('rerunAll', { count: projects }), run: () => rerun(slug) },
      groupLabel: (projects) => t('group', { count: projects }),
    }] : [])
  }, [report, slug, state])

  if (!signal || !slug || !state) return null
  return h(ProjectSignalLine, {
    icon: picto(CI_ICON),
    label: t('line'),
    text: t(state),
    tone: state === 'failed' ? 'broken' : state === 'running' ? 'neutral' : 'ok',
  },
  h(ProjectSignalAction, { label: t('rerun'), busy: state === 'running', tone: state === 'failed' ? 'broken' : undefined, onClick: () => void rerun(slug) }, picto(RERUN_ICON)),
  h(ProjectSignalAction, { label: t('open'), href: `https://ci.example.com/${encodeURIComponent(slug)}` }, picto(OPEN_ICON)))
}

/** @param {import('@timon-ai/sdk').ClientContext} ctx */
export function apply(ctx) {
  // A plugin's line comes after the product's (git, the containers, the index), in registration order.
  ctx.slots.register({ slot: 'project.signal', key: 'ci' }, CiLine)
}
