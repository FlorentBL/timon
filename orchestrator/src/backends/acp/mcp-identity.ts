/**
 * Which MCP tool an ACP permission request is about, as `mcp__<server>__<tool>`.
 *
 * ACP has no field for it: an agent titles the call as it likes. The identity
 * is what a remembered approval is stored under, so it is given only when the
 * server is one the session was handed and nothing else in the request says
 * otherwise. Anything doubtful is null: the card keeps Allow and Deny only.
 */

/** An MCP tool's name. It never starts with a separator: `mcp_srv__x` is not the tool `_x`. */
const TOOL_NAME = /^[A-Za-z0-9][\w.-]*$/;
/** agy's title of a call whose server and tool are in its input. */
const AGY_STRUCTURED = /^MCP Tool (\S+)$/;
/** Fields read as a command line (cf. `COMMAND_FIELDS` of `cross-project-writes.ts`), lower-cased. */
const COMMAND_FIELDS = new Set(['command', 'cmd', 'commandline', 'script']);
/** agy's own tool that carries an MCP call: the one `toolCall.name` that names neither server nor tool. */
const MCP_ENVELOPES = new Set(['call_mcp_tool']);

export type AcpMcpRequest = {
  readonly kind: string | null;
  readonly title: string | null;
  readonly input: unknown;
  /** Files the request names (ACP `locations`, the paths of its diffs). */
  readonly paths: readonly string[];
  /** `toolCall.name`, outside the protocol: some agents send it. */
  readonly name: string | null;
  /** What the turn announced of this call before asking: it must not tell another story. */
  readonly announced?: { readonly kind: string | null; readonly rawInput: unknown } | null;
};

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Every value of a field, whatever its case: two spellings that disagree must be seen. */
function fieldValues(input: Record<string, unknown>, field: string): unknown[] {
  return Object.entries(input).filter(([key]) => key.toLowerCase() === field).map(([, value]) => value);
}

/** The one string every spelling of a field agrees on; undefined = absent, null = unreadable. */
function agreedField(input: Record<string, unknown>, field: string): string | null | undefined {
  const values = fieldValues(input, field);
  if (!values.length) return undefined;
  const [first] = values;
  return typeof first === 'string' && first !== '' && values.every((v) => v === first) ? first : null;
}

/**
 * Whether the input, or the arguments agy wraps in it, names a command line:
 * under an MCP tool's title that is a shell call. A real MCP tool with such a
 * parameter is not told apart, so it is not remembered either.
 */
function namesCommand(input: unknown): boolean {
  const record = asRecord(input);
  if (!record) return false;
  return [record, ...fieldValues(record, 'arguments').map(asRecord)]
    .some((fields) => fields !== null && Object.keys(fields).some((key) => COMMAND_FIELDS.has(key.toLowerCase())));
}

/** `other` or unsaid: an MCP call has no kind of its own. */
function isMcpKind(kind: string | null): boolean {
  return kind === null || kind === 'other';
}

/**
 * Every declared server and tool a single name can be read as. More than one
 * (`mcp_timon_ask_x` with both `timon` and `timon_ask` declared) is ambiguous.
 */
function readings(name: string, servers: readonly string[]): string[] {
  const found = new Set<string>();
  for (const server of servers) {
    if (!server) continue;
    // portability: an MCP tool's name as an agent writes it, not a path
    for (const prefix of [`mcp__${server}__`, `mcp_${server}_`, `mcp_${server}.`, `${server}/`]) {
      if (!name.startsWith(prefix)) continue;
      const tool = name.slice(prefix.length);
      if (TOOL_NAME.test(tool)) found.add(`mcp__${server}__${tool}`);
    }
  }
  return [...found];
}

function onlyReading(name: string, servers: readonly string[]): string | null {
  const found = readings(name, servers);
  return found.length === 1 ? found[0]! : null;
}

/**
 * The identity opens a rule that lasts, so no driver may claim it: it is kept
 * here, outside `PermissionRequest`, for the daemon's ACP driver to set. A
 * plugin's driver has no way in, and a copy of a request does not carry it.
 */
const identified = new WeakMap<object, string>();

export function markMcpTool(request: object, tool: string): void {
  identified.set(request, tool);
}

export function mcpToolOf(request: object): string | undefined {
  return identified.get(request);
}

export function acpMcpTool(request: AcpMcpRequest, servers: readonly string[]): string | null {
  // A shell, edit, delete or move call is never an MCP one, and a `read` or `fetch` that looks like
  // one contradicts itself, whether the request says so or the announcement did.
  if (!isMcpKind(request.kind) || !isMcpKind(request.announced?.kind ?? null)) return null;
  const title = request.title?.trim() ?? '';
  if (!title || request.paths.length) return null;
  if (namesCommand(request.input) || namesCommand(request.announced?.rawInput)) return null;
  const input = asRecord(request.input) ?? {};

  const server = agreedField(input, 'servername');
  const tool = agreedField(input, 'toolname');
  if (server === null || tool === null) return null;

  let identity: string | null;
  const structured = AGY_STRUCTURED.exec(title);
  if (structured) {
    identity = server && tool && structured[1] === tool && TOOL_NAME.test(tool) && servers.includes(server)
      ? `mcp__${server}__${tool}`
      : null;
  } else {
    const run = /^Run (mcp_\S+)$/.exec(title);
    identity = onlyReading(run?.[1] ?? title, servers);
    // Fields that name a server or a tool must name the same ones as the title.
    if (identity && (server !== undefined || tool !== undefined) && identity !== `mcp__${server}__${tool}`) return null;
  }
  if (!identity) return null;
  // A `__` in a server's name lets a canonical name split two ways: no rule is stored under it.
  // portability: an MCP tool's name, not a path
  if (servers.some((s) => s.includes('__') && identity.startsWith(`mcp__${s}__`))) return null;
  // The call's own name is the agent's real tool (`write_file`, `run_command`): only one that says
  // the same MCP call is accepted, so any built-in is refused without having to list them.
  const { name } = request;
  // The server holds no `__` (checked above), so the tool is all that follows the second one.
  const toolName = identity.slice(identity.indexOf('__', 'mcp__'.length) + 2);
  if (name !== null && !MCP_ENVELOPES.has(name) && name !== toolName && onlyReading(name, servers) !== identity) return null;
  return identity;
}
