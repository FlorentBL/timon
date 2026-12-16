/**
 * The only process a scoped read-only mission can ask to run commands. The
 * daemon fixes the executable, account and repository in this server's
 * environment. Tool input is data for gh, never a command line or a filename.
 */
import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

const number = z.number().int().positive();
const text = (max) => z.string().min(1).max(max).refine((value) => value.trim() !== '' && !value.includes('\0'));
const tools = {
  issue_list: {
    description: 'Run gh issue list on the configured repository. Searches open and closed issues by symptom or error keywords.',
    schema: z.strictObject({ search: text(500).refine((value) => !/\b(?:repo|org|user):/i.test(value)) }),
    args: ({ search }) => ['--state=all', `--search=${search}`],
  },
  issue_view: {
    description: 'Run gh issue view for an issue number on the configured repository.',
    schema: z.strictObject({ number }),
    args: ({ number }) => [String(number)],
  },
  issue_create: {
    description: 'Run gh issue create on the configured repository with the supplied title and body.',
    schema: z.strictObject({ title: text(256), body: text(16_000) }),
    args: ({ title, body }) => [`--title=${title}`, `--body=${body}`],
  },
  issue_comment: {
    description: 'Run gh issue comment on the specified issue number with the supplied body.',
    schema: z.strictObject({ number, body: text(16_000) }),
    args: ({ number, body }) => [String(number), `--body=${body}`],
  },
};

const config = z.strictObject({
  gh: z.string().refine((path) => isAbsolute(path) && !/\.(?:cmd|bat)$/i.test(path)),
  configDir: z.string().refine((path) => isAbsolute(path)),
  repository: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/),
  login: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/),
  operations: z.array(z.enum(['list', 'view', 'create', 'comment'])).min(1).max(4),
});

function runGh(binary, args, env, cwd) {
  return new Promise((resolve, reject) => {
    const child = execFile(binary, args, { env, cwd, windowsHide: true, timeout: 15_000, maxBuffer: 256 * 1024 },
      (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin?.end();
  });
}

export function githubIssueTools(raw, run = runGh, env = process.env) {
  const scope = config.parse(raw);
  const available = new Map(scope.operations.map((operation) => [`issue_${operation}`, [operation, tools[`issue_${operation}`]]]));
  // Ignore inherited GH_TOKEN/GITHUB_TOKEN and their enterprise counterparts.
  // Windows treats environment variable names as case insensitive.
  const ghEnv = Object.fromEntries(Object.entries(env).filter(([key]) => !/^(?:GH_|GITHUB_|TIMON_|GIT_)/i.test(key)));
  Object.assign(ghEnv, {
    GH_CONFIG_DIR: scope.configDir, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1', GH_NO_EXTENSION_UPDATE_NOTIFIER: '1', GH_PAGER: '',
  });
  const invoke = (args, env = ghEnv) => run(scope.gh, args, env, scope.configDir);
  const answer = (text, isError = false) => ({ content: [{ type: 'text', text }], ...(isError ? { isError } : {}) });
  async function readToken() {
    const args = ['auth', 'token', '--hostname=github.com', `--user=${scope.login}`];
    try {
      return await invoke([...args, '--no-refresh']);
    } catch (error) {
      // Older versions only read the stored token and do not have this flag.
      if (!error?.message?.includes('unknown flag: --no-refresh')) throw error;
      return invoke(args);
    }
  }
  return {
    list: () => Array.from(available, ([name, [, tool]]) => ({
      name, description: tool.description,
      inputSchema: z.toJSONSchema(tool.schema, { unrepresentable: 'any' }),
    })),
    async call(name, input) {
      const entry = available.get(name);
      if (!entry) return answer('This command is outside the mission\'s allowed GitHub operations.', true);
      const [operation, tool] = entry;
      const parsed = tool.schema.safeParse(input);
      if (!parsed.success) return answer('Invalid arguments for this GitHub issue tool.', true);

      let verifiedEnv;
      try {
        // Pin the token as well as the login: switching gh accounts in another
        // terminal between the identity check and the write cannot change it.
        const token = (await readToken()).trim();
        if (!/^[A-Za-z0-9_.-]{16,}$/.test(token)) throw new Error('Invalid GitHub credential');
        verifiedEnv = { ...ghEnv, GH_TOKEN: token };
        const login = (await invoke(['api', '--hostname=github.com', 'user', '--jq=.login'], verifiedEnv)).trim();
        if (login.toLowerCase() !== scope.login.toLowerCase()) throw new Error('Unexpected GitHub account');
      } catch {
        return answer('GitHub CLI could not verify the configured account.', true);
      }

      try {
        const output = await invoke(['issue', operation, `--repo=github.com/${scope.repository}`, ...tool.args(parsed.data)], verifiedEnv);
        return answer(output.slice(0, 24_000));
      } catch {
        // gh errors can echo environment values, arguments and absolute paths.
        return answer(`GitHub CLI could not complete issue ${operation}.`, true);
      }
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = githubIssueTools(JSON.parse(process.env.TIMON_READ_ONLY_GITHUB ?? 'null'));
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    if (!message || message.id === undefined) continue;
    const { id, method, params } = message;
    const result = method === 'initialize' ? {
      protocolVersion: params?.protocolVersion ?? '2024-11-05',
      capabilities: { tools: {} }, serverInfo: { name: 'read_only_github', version: '1' },
    } : method === 'tools/list' ? { tools: server.list() }
      : method === 'tools/call' ? await server.call(params?.name, params?.arguments)
      : method === 'ping' ? {} : undefined;
    const response = result === undefined ? { error: { code: -32601, message: 'Method not found' } } : { result };
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...response })}\n`);
  }
}
