import { notFound, redirect } from 'next/navigation';
import { SkillsOriginScreen } from '@/components/plugins-area/skills/screens/origin-screen';
import { isSkillOrigin, legacyOriginTarget } from '@/lib/plugins-routes';

export default async function SkillsOriginPage(props: { params: Promise<{ origin: string }> }) {
  const { origin } = await props.params;
  const target = legacyOriginTarget(origin);
  if (target) redirect(target);
  if (!isSkillOrigin(origin)) notFound();
  return <SkillsOriginScreen />;
}
