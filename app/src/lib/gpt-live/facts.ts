/**
 * What the voice may say about who does the work, told to it when the call
 * opens. Only what the page knows goes in: an unknown line is left out, so
 * that the voice says it does not know rather than guess.
 */
export type VoiceFacts = { agent?: string; backend?: string; model?: string };

export function missionFacts(facts: VoiceFacts): string {
  const lines = ([['Agent', facts.agent], ['Backend', facts.backend], ['Model', facts.model]] as const)
    .map(([label, value]) => [label, value?.replace(/\s+/g, ' ').trim().slice(0, 80)] as const)
    .filter(([, value]) => !!value)
    .map(([label, value]) => `- ${label}: ${value}`);
  return lines.length > 0 ? `Facts about this mission:\n${lines.join('\n')}` : 'Facts about this mission: none are known.';
}
