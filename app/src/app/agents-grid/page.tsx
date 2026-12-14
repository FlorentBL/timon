import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

/** The grid is the Projects view of `/agents`. The old URL is still served
 *  so no bookmark or existing link breaks. */
export default function AgentsGridPage() {
  redirect('/agents?view=projects');
}
