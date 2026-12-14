/**
 * Some backends (Codex) store an MCP tool's answer as a STRING holding a JSON array of content blocks
 * (`[{"type":"image",…},{"type":"text","text":"{\"thumb\":…}"}]`). Read as plain text, the quotes of the
 * inner text are escaped and the facts it carries (call number, thumbnail, application) are invisible to
 * the cards. This turns such a string into the text of its text blocks; any other string is returned as is.
 */
export function textOfBlocksString(content: string): string {
  const trimmed = content.trimStart();
  // Cheap guard: only an array whose first element is a typed block is worth parsing.
  if (!/^\[\s*\{\s*"type"\s*:/.test(trimmed)) return content;
  let parsed: unknown;
  try { parsed = JSON.parse(trimmed); } catch { return content; }
  if (!Array.isArray(parsed) || parsed.length === 0) return content;
  if (!parsed.every((b) => b && typeof b === 'object' && typeof (b as { type?: unknown }).type === 'string')) return content;
  const texts: string[] = [];
  for (const b of parsed as Array<{ type: string; text?: unknown }>) {
    if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text);
  }
  // No text block: not (or not only) MCP content (a file listing, GitHub events, an image alone). Keep the
  // string so the chat still shows it instead of '(empty)'.
  return texts.length ? texts.join('\n') : content;
}
