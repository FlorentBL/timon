/**
 * « Ask an agent for it », when a search finds nothing: a new conversation
 * with the main agent, its box already written. Nothing is sent: the reader
 * reads it, changes it and sends it, or not.
 */
import { resolveChatAgent } from '@/lib/chat-entry';
import { openChat } from '@/lib/chat-navigation';
import { draftKey, loadDraft, saveDraft } from '@/lib/composer-draft';
import { newMissionHref } from '@/lib/new-mission-agents';

type Router = Parameters<typeof openChat>[1];

/** `false` when the install has no main agent to talk to. */
export async function askAgentFor(text: string, router: Router): Promise<boolean> {
  const agent = await resolveChatAgent(new URLSearchParams());
  if (!agent) return false;
  const key = draftKey(agent);
  // Words already waiting in that box stay: ours go under them, once.
  const waiting = loadDraft(key);
  if (!waiting.includes(text)) saveDraft(key, waiting ? `${waiting}\n\n${text}` : text);
  openChat(newMissionHref(agent), router);
  return true;
}
