'use client';

/**
 * `project.settings` (client API 19): the rows plugins add to a project's
 * settings, in the project's window, as its last section ("Integrations").
 *
 * Each occupant paints ONE row of the settings grammar: a title and a status
 * line on the left, one action on the right, the rest in a "…" menu; a form
 * opens in a dialog, never in the row. The occupant reads the project from
 * `useProjectSettings()`, never from props: one entry, every project.
 * Nothing at all is painted while no plugin holds a row, and the section
 * hides itself while every row it holds paints nothing (a project without a
 * GitHub repository gets none).
 *
 * A row registered with a `section` (client API 25) leaves "Integrations"
 * for a section of its own, which the panel places after the product
 * section it names (`projectSettingsSections`).
 */

import React, { createContext, useContext, useMemo } from 'react';
import { renderSlotEntries, useSlotEntries } from '@/lib/plugin-host/render';
import { PROJECT_SETTINGS_SLOT, type ProjectSettingsSectionOptions, type SlotEntry } from '@/lib/plugin-host/slots';
import { hasKey, t } from '@/lib/i18n';

export type ProjectSettingsValue = {
  /** Slug of the project whose settings are open. */
  project: string;
};

const ProjectSettingsContext = createContext<ProjectSettingsValue | null>(null);

/** The project a `project.settings` occupant is painted for; `null` outside one. */
export function useProjectSettings(): ProjectSettingsValue | null {
  return useContext(ProjectSettingsContext);
}

/**
 * The sections the rows name, each once, in the order of their first row:
 * rows of two plugins naming the same id share it, under the first one's label.
 */
export function projectSettingsSections(entries: readonly SlotEntry[]): ProjectSettingsSectionOptions[] {
  const seen = new Map<string, ProjectSettingsSectionOptions>();
  for (const { section } of entries) {
    if (section && !seen.has(section.id)) seen.set(section.id, section);
  }
  return [...seen.values()];
}

/** The product's sections with the plugins' placed in: each after the one it names, else at the end. */
export function placeSections<T extends { id: string }>(
  product: readonly T[], plugin: readonly ProjectSettingsSectionOptions[],
): Array<{ product: T } | { plugin: ProjectSettingsSectionOptions }> {
  const known = new Set(product.map((s) => s.id));
  const after = (id: string | null) => plugin.filter((s) => (s.after && known.has(s.after) ? s.after : null) === id).map((s) => ({ plugin: s }));
  return [...product.flatMap((s) => [{ product: s }, ...after(s.id)]), ...after(null)];
}

/**
 * The rows of one section of the panel: those registered without a section
 * under "Integrations" (`section` left out), or those naming `section`.
 */
export function ProjectSettingsSlot({ project, section = null }: {
  project: string;
  section?: ProjectSettingsSectionOptions | null;
}): React.ReactElement | null {
  const all = useSlotEntries(PROJECT_SETTINGS_SLOT);
  const entries = useMemo(() => all.filter((e) => (e.section?.id ?? null) === (section?.id ?? null)), [all, section]);
  const value = useMemo(() => ({ project }), [project]);
  if (entries.length === 0) return null;
  // A bundled plugin names a key of the locale files, read here to follow a language switch.
  const title = section ? (hasKey(section.label) ? t(section.label) : section.label) : t('projectsPage.integrations');
  return (
    // The label and the card of the panel's other sections (`PanelSection`): the panel is one scroll of them.
    <section data-project-settings={section?.id ?? ''} aria-label={title} className="flex flex-col gap-2 has-[>div:empty]:hidden">
      <div className="flex min-h-7 items-center text-[13px] font-medium text-muted-foreground">{title}</div>
      <div className="flex flex-col gap-0.5 rounded-xl bg-muted p-1">
        <ProjectSettingsContext.Provider value={value}>{renderSlotEntries(entries)}</ProjectSettingsContext.Provider>
      </div>
    </section>
  );
}
