import type { WorkspaceRef } from '@/lib/secrets-vault-view';

/** What the pickers of the Secrets page offer, loaded once by the page. */
export type VaultEnv = {
  /** With its workspace: the folder column groups the projects by it. */
  projects: { slug: string; name?: string; workspace?: string | null }[];
  workspaces: WorkspaceRef[];
  /** With its project: the table groups and filters by it. */
  agents: { name: string; project?: string | null }[];
  /** A third-party plugin: the only kind that reads the vault by name. */
  plugins: { id: string; label: string | null }[];
  backends: { value: string; label: string }[];
  /** "Claude" for `claude`; the id itself when the backend is not known. */
  backendName: (id: string) => string;
};

export const EMPTY_ENV: VaultEnv = {
  projects: [],
  workspaces: [],
  agents: [],
  plugins: [],
  backends: [],
  backendName: (id) => id,
};
