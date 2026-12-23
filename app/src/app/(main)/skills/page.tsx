import { redirectToArea, type LegacySearchParams } from '@/lib/legacy-area-page';

/** The former Skills page, now the Skills space of Plugins. */
export default async function SkillsPage(props: { searchParams: LegacySearchParams }) {
  return redirectToArea('skills', props.searchParams);
}
