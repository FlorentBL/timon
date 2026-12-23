import { notFound } from 'next/navigation';
import { SkillsOriginScreen } from '@/components/plugins-area/skills/screens/origin-screen';
import { isSkillOrigin } from '@/lib/plugins-routes';

export default async function SkillsOriginPage(props: { params: Promise<{ origin: string }> }) {
  if (!isSkillOrigin((await props.params).origin)) notFound();
  return <SkillsOriginScreen />;
}
