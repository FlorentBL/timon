/**
 * The sections of a project's panel, in their order, and what each one reads.
 *
 * The panel is one scroll, no tabs (the maintainer, 04/12/2026: the tabs
 * complicated a panel this small). A list rather than six branches in the
 * panel: the slot `project.panel.tab` planned for plugins will append its
 * occupants after the product's sections here, each with an id and a
 * component reading these same props, without the panel learning about any
 * of them.
 *
 * A section is either a component, which paints its own label and nothing at
 * all when it has nothing to show, or some of the project's state lines
 * (`project.signal`): those the panel paints itself under the section's
 * label, and hides while none of them has anything to say about the project.
 */

import type { ComponentType } from 'react';
import type { ProjectEditFields } from '@/components/project-edit-dialog-context';
import type { SlotEntry } from '@/lib/plugin-host/slots';
import type { ProjectPanelData } from './use-project-panel-data';

export type ProjectSectionProps = {
  slug: string;
  /** The record as the host read it, `null` while it is read. */
  project: ProjectEditFields | null;
  data: ProjectPanelData;
  /** The agent the project's conversation runs on: its orchestrator, if any. */
  lead: string | null;
  /** Closes the panel: a conversation opened from it is where the person goes. */
  onClose: () => void;
};

export type ProjectSection =
  | { id: string; Panel: ComponentType<ProjectSectionProps>; lines?: never; label?: never }
  /** The `project.signal` lines it keeps, painted in the panel's mode under its label, read when painted. */
  | { id: string; lines: (entry: SlotEntry) => boolean; label: () => string; Panel?: never };
