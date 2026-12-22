/**
 * The only way a scoped read-only mission can write to an agent. It forwards a
 * recipient and a text to one route of the daemon, which decides everything:
 * the recipients, the ceiling and the envelope come from the mission's row, so
 * what this process is told or sends can only narrow a send. Its credential
 * opens that route and nothing else, and never appears in an answer.
 */
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { serveTools } from './read-only-mcp-stdio.mjs';

const TOOL = 'send_message';
const TIMEOUT_MS = 15_000;

const config = z.strictObject({
  url: z.url({ protocol: /^https?$/ }),
  token: z.string().min(16),
  to: z.array(z.string().min(1)).min(1),
  max: z.number().int().positive(),
  maxChars: z.number().int().positive(),
});

export function agentMessageTools(raw, request = fetch) {
  const scope = config.parse(raw);
  const schema = z.strictObject({
    to: z.enum(scope.to).describe('The agent to write to.'),
    text: z.string().min(1).max(scope.maxChars).describe('What the agent must know, in plain text.'),
  });
  const answer = (text, isError = false) => ({ content: [{ type: 'text', text }], ...(isError ? { isError } : {}) });
  return {
    list: () => [{
      name: TOOL,
      description: `Leave a message in the inbox of one of the listed agents. At most ${scope.max} in this whole mission. `
        + 'The agent is not woken and its answer cannot be read here.',
      inputSchema: z.toJSONSchema(schema, { unrepresentable: 'any' }),
    }],
    async call(name, input) {
      if (name !== TOOL) return answer('This mission has no such tool.', true);
      const parsed = schema.safeParse(input);
      if (!parsed.success) {
        return answer(`Give \`to\` (one of: ${scope.to.join(', ')}) and a \`text\` of at most ${scope.maxChars} characters.`, true);
      }
      try {
        const response = await request(scope.url, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: { 'content-type': 'application/json', authorization: `Bearer ${scope.token}` },
          body: JSON.stringify(parsed.data),
        });
        const body = await response.json().catch(() => null);
        if (response.status === 201) {
          return answer(`Message left in the inbox of ${parsed.data.to}. ${body?.remaining ?? 0} more can be sent in this mission.`);
        }
        return answer(typeof body?.message === 'string' ? body.message : 'Timon refused the message.', true);
      } catch {
        // A network error can quote the address or the headers of the request. The send may have
        // gone through before it: a retry could deliver it twice.
        return answer('Timon did not confirm the message: it may or may not have been delivered. Do not send it again.', true);
      }
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await serveTools('read_only_messages', agentMessageTools(JSON.parse(process.env.TIMON_READ_ONLY_MESSAGES ?? 'null')));
}
