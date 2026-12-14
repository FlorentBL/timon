import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

/**
 * The project grid is the Projects view of `/agents`. The old URL is still
 * served so that no bookmark or existing link breaks; a redirect answered by
 * the server leaves no step of its own in the history.
 */
export default function ProjectsPage() {
  redirect('/agents?view=projects');
}
