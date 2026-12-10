/**
 * What a mission's agent may NOT run, and which of Timon's own CLI commands it
 * needs, as data a provider turns into its CLI's rule syntax
 * (`ctx.provider.mcp().commandPolicy`, docs/PROVIDERS-SDK.md S1).
 *
 * These are decisions of the PRODUCT, not of a provider (AGENTS.md rules 1 and 3):
 * a mission runs UNDER the orchestrator, so restarting it kills its own mission;
 * the frozen archive of the ancestor must not be started again. A provider
 * written as a plugin must enforce them as the product's own do, and must not
 * have to know why. grok writes them as `Bash(rm -rf /*)`, copilot as
 * `shell(rm -rf /)`: each keeps its syntax and reads the content from here
 * (`command-policy.test.ts` holds both to this list).
 *
 * A `*` ending a command matches any continuation of it.
 */
export const COMMAND_POLICY = Object.freeze({
  /** Programs refused whatever their arguments: privilege and machine-level operations. */
  denyPrograms: Object.freeze(['sudo', 'mkfs', 'shutdown', 'reboot']),
  /** Command lines refused. */
  denyCommands: Object.freeze([
    // Recursive destruction outside the project's perimeter.
    'rm -rf /',
    'rm -rf /*',
    'rm -rf ~',
    'rm -rf ~*',
    'rm -rf $HOME*',
    // A task runs UNDER the orchestrator: restarting it kills its own mission
    // mid-flight (AGENTS.md rule 1). That is ops, never agent work.
    'systemctl --user restart timon-orchestrator*',
    'systemctl --user stop timon-orchestrator*',
    // The ancestor's unit, for the opposite reason: stopped and disabled but still
    // `loaded`, an explicit start would bring it back and let it write into
    // the archive's home, frozen because it holds data no other copy has
    // (AGENTS.md rule 3). public-name-ok: the archive guard refuses it by name
    'systemctl --user restart pkos-orchestrator*',
    'systemctl --user stop pkos-orchestrator*',
    'systemctl --user start pkos-orchestrator*',
  ]),
  /** `timon <command>` refused: the service, an approved update and the web app all restart under the mission. */
  denyTimonCommands: Object.freeze(['service', 'update', 'daemon', 'app restart']),
  /**
   * The Timon CLI commands a mission needs, as `<command> <subcommand>` after `timon`.
   * Named one by one because `timon:*` also covers the CLI's host operations
   * (`service install|uninstall`, `update approve`, `plugin add`, `auth`, `secret`,
   * `user`, `backup`, `import`…), which a mission never runs and some of which kill it.
   */
  timonCliCommands: Object.freeze([
    'task list', 'task get', 'task create', 'task update', 'task done', 'task block',
    'task mark-as-done', 'task mark-as-failed',
    'notify report', 'notify alert',
    'msg send', 'msg recv', 'msg pick', 'msg reply',
    'spawn', 'wait', 'status', 'send', 'list',
    'worktree info',
    'memory rule add', 'memory rule list',
    'series fallback list', 'series role list',
    'project list', 'project roles',
    'project-todo list', 'project-todo add',
    'workflow node done',
  ]),
});

/** What separates two commands of one line: `&&`, `||`, `;`, `&`, a pipe, a subshell, a substitution. */
const SHELL_SPLIT = /\|\||&&|[;&|\n\r()`]|\$\(/;
/** Words a command may start with that run the next word as the command. */
const COMMAND_PREFIXES = new Set(['exec', 'command', 'nohup', 'time', 'env', 'builtin']);

/** One rule of the policy against one command's normalised text: `*` at the end is any continuation. */
function breaks(rule: string, text: string): boolean {
  return rule.endsWith('*') ? text.startsWith(rule.slice(0, -1)) : text === rule || text.startsWith(`${rule} `);
}

/**
 * The rule of `COMMAND_POLICY` a command line breaks, or null when an agent may
 * run it. Every command of the line is read, so a rebuild proposed on one line
 * (`cd … && npm run build && systemctl --user restart timon-orchestrator`) is
 * caught by its last step; runs of spaces count as one, and `env`, `exec` or a
 * leading `VAR=1` do not hide the program. It reads the same lists the
 * providers turn into their rules, with their meaning (Claude's
 * `Bash(timon service)` + `Bash(timon service *)`, Pi's `deniedCommand`): the
 * cards use it so that nobody is offered "Allow" for a command the agent's CLI
 * would refuse anyway. Best effort, like the providers' own matching: a seatbelt
 * on what a card offers, not a sandbox.
 */
export function agentForbiddenCommand(command: string): string | null {
  const timonRules = COMMAND_POLICY.denyTimonCommands.map((c) => `timon ${c}`);
  for (const raw of command.split(SHELL_SPLIT)) {
    let words = raw.trim().split(/\s+/).filter(Boolean);
    while (words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!) || COMMAND_PREFIXES.has(words[0]!))) words = words.slice(1);
    if (!words.length) continue;
    const program = words[0]!.replace(/^["'\\]+|["']+$/g, '').split(/[\\/]/).pop()?.replace(/\.exe$/i, '') ?? '';
    if (COMMAND_POLICY.denyPrograms.includes(program)) return program;
    const text = [program, ...words.slice(1)].join(' ');
    const rule = COMMAND_POLICY.denyCommands.find((r) => breaks(r, text)) ?? timonRules.find((r) => breaks(r, text));
    if (rule) return rule;
  }
  return null;
}

/**
 * What a broken rule would do, for the one line a card shows: restart or stop
 * Timon itself (its service, its update, its web app), or act on the machine.
 */
export function agentForbiddenKind(rule: string): 'timon' | 'machine' {
  return /\btimon\b/.test(rule) ? 'timon' : 'machine';
}

/** Why the agent cannot run a command, in one sentence an agent or a log reads. */
export function agentForbiddenReason(rule: string): string {
  return `Timon never lets an agent run \`${rule}\`: it acts on the machine or restarts Timon under its own mission.`;
}
