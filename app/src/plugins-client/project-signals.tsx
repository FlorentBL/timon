'use client';

/**
 * The product's lines of a project's state (`project.signal`): git, the
 * containers and the code index, each the client half of the module that
 * owns the route it reads. A module switched off takes its line with it.
 *
 * grepai is a tool of its own, not part of Timon: its line waits for the
 * capabilities to say `@timon/grepai` runs, rather than show on a guess
 * while they load (the rule every client half follows by default).
 */

import dynamic from 'next/dynamic';
import { isModuleExplicitlyOn } from '@/lib/capabilities';
import { PROJECT_SIGNAL_SLOT } from '@/lib/plugin-host/slots';
import type { BundledClientPlugin } from './types';

// Loaded on demand (docs/BUNDLE-SIZE.md): only a page that shows a project paints them.
const GitSignalLine = dynamic(() => import('./project-signals/git-line').then((m) => m.GitSignalLine), { ssr: false });
const DockerSignalLine = dynamic(() => import('./project-signals/docker-line').then((m) => m.DockerSignalLine), { ssr: false });
const GrepaiSignalLine = dynamic(() => import('./project-signals/grepai-line').then((m) => m.GrepaiSignalLine), { ssr: false });

export const GREPAI_MODULE = '@timon/grepai';

export const gitSignalClient: BundledClientPlugin = {
  module: '@timon/git',
  apply(ctx) {
    ctx.register({ slot: PROJECT_SIGNAL_SLOT, key: 'git', order: 10 }, GitSignalLine);
  },
};

export const dockerSignalClient: BundledClientPlugin = {
  module: '@timon/docker-supervision',
  apply(ctx) {
    ctx.register({ slot: PROJECT_SIGNAL_SLOT, key: 'containers', order: 20 }, DockerSignalLine);
  },
};

export const grepaiSignalClient: BundledClientPlugin = {
  module: GREPAI_MODULE,
  apply(ctx) {
    if (!isModuleExplicitlyOn(ctx.caps, GREPAI_MODULE)) return;
    ctx.register({ slot: PROJECT_SIGNAL_SLOT, key: 'index', order: 30 }, GrepaiSignalLine);
  },
};
