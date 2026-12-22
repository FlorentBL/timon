/**
 * The local-LLM mode of an agent (`prompt_mode: 'bare'`): what it takes out of a mission's prompt and tools, and
 * what the machine can afford to leave in.
 *
 * A small model on one's own machine re-reads the whole prompt at each cold start, so the mode trims it: three
 * lines of Timon, a short tool list, no browser. How far depends on the memory: 32 GB leaves no room, a 128 GB
 * box can take far more tools. Three presets set every lever at once; any lever can then be forced on or off
 * (`auto` follows the preset). The levers are settings, so the environment, `timon.config.json` and the
 * interface all reach them like any other.
 *
 * `local_llm` on the agent's config handed to a launch carries the resolved levers: a provider plugin imports
 * nothing from the core and reads them there.
 */
import { settingStr } from './settings.js';

export const LOCAL_LLM_PRESETS = ['compact', 'balanced', 'wide'] as const;
export type LocalLlmPreset = (typeof LOCAL_LLM_PRESETS)[number];

/** The families of Timon tools a local agent may have open from the start (`bin/mcp-toolset.mjs` FAMILIES). */
export const LOCAL_LLM_FAMILIES = [
  'kanban', 'todo', 'agent', 'mission', 'project', 'memory', 'skill', 'mcp', 'automation', 'ui', 'browser', 'secret', 'system', 'docs',
] as const;

export type LocalLlmLevers = {
  readonly preset: LocalLlmPreset;
  /** Three lines saying where the agent runs, how to open more tools and where the documentation is. */
  readonly note: boolean;
  /** The built-in browser's tools. */
  readonly browser: boolean;
  /** The `question` and `kanban_plan` forms. */
  readonly forms: boolean;
  /** What Pi finds on the machine: the user's skills, prompt templates, the project's AGENTS.md. */
  readonly piContext: boolean;
  /** A generated title for each conversation, a second request on the local model. */
  readonly titles: boolean;
  /** Tool families open from the start, on top of the few every local agent has. */
  readonly families: readonly string[];
};

type PresetValues = Omit<LocalLlmLevers, 'preset'>;

export const LOCAL_LLM_PRESET_VALUES: Readonly<Record<LocalLlmPreset, PresetValues>> = Object.freeze({
  // 32 GB and a 35B model: every thousand tokens is seconds of prefill.
  compact: { note: true, browser: false, forms: false, piContext: false, titles: false, families: [] },
  balanced: { note: true, browser: false, forms: true, piContext: false, titles: false, families: ['todo', 'agent', 'docs', 'ui'] },
  // 128 GB: room for most of the catalogue and for Pi's own context.
  wide: {
    note: true, browser: true, forms: true, piContext: true, titles: true,
    families: ['kanban', 'todo', 'agent', 'mission', 'project', 'memory', 'skill', 'docs', 'ui', 'browser'],
  },
});

/** `on` and `off` force a lever, anything else (`auto`) follows the preset. */
function lever(setting: string, fromPreset: boolean): boolean {
  const value = settingStr(setting);
  return value === 'on' ? true : value === 'off' ? false : fromPreset;
}

/** The families a setting lists, comma separated, kept to the ones the catalogue has. */
export function parseFamilies(raw: string): string[] {
  const known = new Set<string>(LOCAL_LLM_FAMILIES);
  return [...new Set(raw.split(',').map((item) => item.trim().toLowerCase()).filter((item) => known.has(item)))];
}

/** `auto` follows the preset, `none` opens nothing, `few`/`many` take the balanced/wide set, `all` every family. */
function familiesFor(raw: string, preset: readonly string[]): string[] {
  switch (raw) {
    case '': case 'auto': return [...preset];
    case 'none': return [];
    case 'few': return [...LOCAL_LLM_PRESET_VALUES.balanced.families];
    case 'many': return [...LOCAL_LLM_PRESET_VALUES.wide.families];
    case 'all': return [...LOCAL_LLM_FAMILIES];
    default: return [...preset];
  }
}

export function localLlmLevers(): LocalLlmLevers {
  const asked = settingStr('TIMON_LOCAL_LLM_PRESET');
  const preset: LocalLlmPreset = (LOCAL_LLM_PRESETS as readonly string[]).includes(asked) ? asked as LocalLlmPreset : 'compact';
  const base = LOCAL_LLM_PRESET_VALUES[preset];
  const families = settingStr('TIMON_LOCAL_LLM_FAMILIES').trim().toLowerCase();
  return {
    preset,
    note: lever('TIMON_LOCAL_LLM_NOTE', base.note),
    browser: lever('TIMON_LOCAL_LLM_BROWSER', base.browser),
    forms: lever('TIMON_LOCAL_LLM_FORMS', base.forms),
    piContext: lever('TIMON_LOCAL_LLM_PI_CONTEXT', base.piContext),
    titles: lever('TIMON_LOCAL_LLM_TITLES', base.titles),
    families: familiesFor(families, base.families),
  };
}

/** What an agent's config carries into a launch: its levers when it is a local agent, nothing otherwise. */
export type LocalLlmLaunch = LocalLlmLevers;

/** The agent's config as a launch gets it: a local agent carries the levers a provider plugin reads. */
export function withLocalLlmLevers<T extends { prompt_mode?: string }>(cfg: T): T & { local_llm?: LocalLlmLaunch } {
  return cfg.prompt_mode === 'bare' ? { ...cfg, local_llm: localLlmLevers() } : cfg;
}
