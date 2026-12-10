/**
 * A project's manual status as the Projects view reads it. Only `archived`
 * changes what is shown (a badge, and hidden unless asked); any other value
 * (`active`, `paused`, `done`, none) is a live project here.
 */
export function isArchivedProject(project: { status?: string | null }): boolean {
  return project.status?.trim().toLowerCase() === 'archived';
}
