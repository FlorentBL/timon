/**
 * The JSON body of a Kanban pipelines write, read by the same-origin proxy.
 *
 * An empty body stands for `{}` (duplicating with every default is a valid
 * request). A non-empty body that is not JSON is refused here with a 400 and
 * never forwarded: replacing it with `{}` would let a garbled request create a
 * pipeline with defaults the person never asked for. The error never repeats
 * the body.
 */
export async function readKanbanPipelineBody(req: Request): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
  const text = await req.text();
  if (text.trim() === '') return { ok: true, body: {} };
  try {
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, response: Response.json({ error: 'invalid_json' }, { status: 400 }) };
  }
}
