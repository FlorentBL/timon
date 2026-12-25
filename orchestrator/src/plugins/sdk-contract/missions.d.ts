// Generated from packages/sdk/src/contract/missions.ts by packages/sdk/scripts/gen-daemon-contract.mjs: do not edit.
/**
 * Mission spawn input and remote MCP tokens (`ctx.missions.spawn`, `ctx.mcp`).
 */
/** Who caused a title change: an account, an agent's mission, a plugin, or the daemon itself. */
export type MissionTitleOrigin = Readonly<{
    kind: 'user' | 'agent' | 'plugin' | 'system';
    id: string | null;
}>;
/** Where a mission's title comes from, by decreasing authority. */
export type MissionTitleSource = 'manual' | 'preset' | 'native' | 'generated';
/**
 * API 32 — the work comes from another machine (a paired peer, a Room): its
 * brief was written where this machine's operator cannot read it. `machine`
 * names that machine for the audit and the refusals (printable, one line,
 * at most 200 characters).
 */
export type PluginRemoteOrigin = {
    machine: string;
};
export type PluginMissionInput = {
    agent: string;
    mission: string;
    /** Free metadata attached to the source. `channel` is enforced by the facade. */
    meta?: unknown;
    /** Display name of the mission (`title_source = 'preset'`, ≤ 200 characters); absent, Timon generates one for a user conversation. */
    title?: string;
    /**
     * API 32 — first-turn image input, also available with `readOnly`. Up to six
     * PNG, JPEG, WebP or GIF images of at most 8 MiB each, as standard padded
     * base64 without a data URL prefix. If the provider reports that it cannot
     * receive images, Timon sends the brief with a notice instead.
     */
    images?: readonly {
        media_type: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
        data: string;
    }[];
    /**
     * API 32 — the mission is caused by another machine. Timon marks it remote
     * for its whole life, and for whatever it starts in turn: it runs only
     * inside the strict fence, whoever owns it, and its Timon token only reads
     * and notifies. Where this machine cannot apply that fence fully (Windows,
     * no fence, Landlock below ABI 3, isolation off, an agent in
     * `bypassPermissions`, a Unix socket exception), the spawn is refused with
     * `remote_execution_refused`, never run unfenced. Check
     * `ctx.system.remoteExecution()` before offering the machine to a peer. The
     * mark only tightens: nothing in `meta` can set or lift it.
     */
    remote?: PluginRemoteOrigin;
} & PluginMissionSpawnOverrides;
/** `ctx.mcp.issueToken` input. `ttl` in milliseconds, 60 s to 24 h, default 1 h. */
export type PluginMcpTokenInput = {
    missionId: string;
    /** Tool names (`kanban_add`) or families (`kanban_*`); at least one, nothing broader. */
    scopes: readonly string[];
    ttl?: number;
};
/**
 * A remote MCP token. `token` is the only copy of the secret: hand it to the
 * remote agent in an `Authorization: Bearer` header, never in a URL, never in
 * a log. `path` is the endpoint on the daemon (`/api/remote-mcp`).
 */
export type PluginMcpToken = {
    id: string;
    token: string;
    expiresAt: number;
    scopes: string[];
    path: string;
};
export type PluginMissionErrorCode = 'invalid' | 'not_found' | 'forbidden' | 'not_running' | 'turn_in_progress' | 'backend_exhausted' | 'override_denied' | 'failed'
/** API 32 — a `remote` spawn this machine cannot run under the strict fence. */
 | 'remote_execution_refused';
export type PluginMissionSendResult = {
    /** `true` when the process had died and the mission was resumed in place (same id, same session). */
    resumed: boolean;
};
export type PluginMissionSummary = {
    summary: string;
    cached: boolean;
};
export type PluginMissionForkInput = {
    /** Target agent: it runs the continuation with its own config. */
    to: string;
    /** First message of the fork; a one-line acknowledgement by default. */
    message?: string;
};
export type PluginMissionFork = {
    missionId: string;
    cached: boolean;
    /** The summary the fork was seeded with — transcript content, so only with `missions:transcript`. */
    summary?: string;
};
export type PluginMissionSearchFilter = {
    agent?: string;
    project?: string;
    /** Epoch milliseconds, ISO date or relative (`2h`, `7d`) — the CLI's forms. */
    since?: string | number;
    until?: string | number;
    limit?: number;
};
export type PluginMissionSearchResult = {
    q: string;
    count: number;
    hits: unknown[];
    /** Index backfill state: until it is done, zero hits do not mean "it does not exist". */
    progress: unknown;
};
export type PluginStopScope = {
    agent: string;
} | {
    project: string;
};
export type PluginStopReport = Readonly<Record<string, unknown>>;
export type PluginTraceOptions = {
    /** Most spans returned, 1–2000 (default 500). */
    spanLimit?: number;
    /** Span payloads (tool inputs and outputs); only honoured with `missions:transcript`. */
    payload?: boolean;
};
/** A read-only mission's explicit exceptions: at least one. */
export type PluginReadOnlyMissionOptions = {
    /** API 32 — GitHub CLI issue operations on one repository, as one account. */
    githubIssues?: {
        /** A GitHub.com repository in owner/name form. The model cannot change it. */
        repository: string;
        operations: readonly ('list' | 'view' | 'create' | 'comment')[];
        /** Absolute path of the operator's GitHub CLI configuration directory. */
        configDir: string;
        /** Only this GitHub account may run the commands. */
        login: string;
    };
    /**
     * API 35 — one tool that leaves a message in the inbox of a listed agent.
     * Needs the `messages:send` permission in the manifest, and in a request the
     * caller's own right to write to agents: the list restricts that right, it
     * grants none. The message is a `msg`: it wakes nobody and has no answer the
     * mission could read. Timon wraps the text in a header that names your
     * plugin and the mission and marks it as untrusted data.
     *
     * An agent only reads the messages of the account it works for, so each
     * message belongs to one: the caller's in a request, the one that accepted
     * `accountLink` in a job. Without either, the spawn is refused with
     * `forbidden`.
     */
    agentMessages?: {
        /** Exact names of the agents the mission may write to: 1 to 20, no duplicate. */
        to: readonly string[];
        /** Messages the whole mission may send, resumes included: 1 to 5. */
        max: number;
        /**
         * The id of an active link of this plugin (`ctx.accountLinks`) that
         * carries `messages.send` for every agent of `to`: the messages then
         * belong to the link's account. The mission stays the plugin's. Timon
         * checks the link at the spawn, which fails with a
         * `PluginAccountLinkError`, and again at each send: a revocation stops
         * the next message. Needs `accounts:act-for`.
         */
        accountLink?: string;
    };
};
/** Overrides a plugin may ask `missions.spawn` for, beyond agent and brief. */
export type PluginMissionSpawnOverrides = {
    model?: string;
    backend?: string;
    extraSkills?: string[];
    extraMcp?: string[];
    allow?: string[];
    /**
     * API 31 — the mission reads, it never writes: it runs in the agent's
     * read-only permission mode (`plan`: Claude Code's plan mode, Codex's
     * read-only sandbox) at every turn, whatever its agent, a person or a quota
     * fallback asks later, with no MCP server, no connector and no pre-allowed
     * tool. A backend that cannot guarantee it (a CLI that runs every tool
     * unguarded, a remote agent, a third-party dialect) is refused with
     * `override_denied`, never run writable instead. Not combinable with
     * `extraMcp` or `allow` (`invalid`). Meant for a mission that reads text
     * nobody vouches for. The object form exposes only the exceptions it names,
     * as structured tools: the listed GitHub issue operations (API 32), a
     * message to one of the listed agents (API 35). Other commands and file
     * writes remain unavailable. A backend without support for these exceptions
     * refuses the spawn, and so does a mission another machine causes
     * (`invalid`).
     */
    readOnly?: boolean | PluginReadOnlyMissionOptions;
    /**
     * API 36 — `true` starts the mission in a conversation of its own. By
     * default a mission resumes the latest conversation its agent had for the
     * same owner, and every job of a plugin shares one owner: two unrelated
     * requests handled by the same agent would then read each other. Set it
     * whenever a mission answers someone who must not see what came before. A
     * later `ctx.missions.send` still continues this conversation, and a
     * `readOnly` mission always starts a new one. Anything but a boolean is
     * refused (`invalid`).
     */
    newConversation?: boolean;
};
export type PluginMissionEventKind = 'mission_started' | 'turn_complete' | 'mission_title_changed' | 'event' | 'event_delta';
/** Who caused the mission: `user` (account id), `plugin` (plugin id), or the spawn channel (`agent`, `fork`, `routine`…). */
export type PluginMissionOrigin = Readonly<{
    kind: string;
    id: string | null;
}>;
export type PluginMissionStartedEvent = Readonly<{
    kind: 'mission_started';
    missionId: string;
    agent: string;
    /** Epoch milliseconds. */
    at: number;
    origin: PluginMissionOrigin;
}>;
export type PluginMissionTurnCompleteEvent = Readonly<{
    kind: 'turn_complete';
    missionId: string;
    agent: string;
    /** `cancelled`: a steer stopped the turn and its instruction opens the next
     *  one — the agent's answer comes with that next turn. */
    outcome: 'completed' | 'failed' | 'cancelled';
}>;
/**
 * The mission's title was written. `source` ranks who set it
 * (`manual` > `preset` > `native` > `generated`; null = cleared) and `origin`
 * says who caused the write — a plugin's own rename comes back as
 * `{ kind: 'plugin', id: <its id> }`, so it can ignore its echo.
 */
export type PluginMissionTitleChangedEvent = Readonly<{
    kind: 'mission_title_changed';
    missionId: string;
    agent: string;
    title: string | null;
    source: MissionTitleSource | null;
    origin: MissionTitleOrigin;
}>;
export type PluginMissionTranscriptEvent = Readonly<{
    kind: 'event';
    missionId: string;
    agent: string;
    /** Transcript row type: `user`, `assistant`, `result`… */
    type: string;
    timestamp: number;
    payload: unknown;
}>;
export type PluginMissionTranscriptDeltaEvent = Readonly<{
    kind: 'event_delta';
    missionId: string;
    agent: string;
    type: string;
    payload: unknown;
}>;
export type PluginMissionEvent = PluginMissionStartedEvent | PluginMissionTurnCompleteEvent | PluginMissionTitleChangedEvent | PluginMissionTranscriptEvent | PluginMissionTranscriptDeltaEvent;
export type PluginMissionEventMap = {
    mission_started: PluginMissionStartedEvent;
    turn_complete: PluginMissionTurnCompleteEvent;
    mission_title_changed: PluginMissionTitleChangedEvent;
    event: PluginMissionTranscriptEvent;
    event_delta: PluginMissionTranscriptDeltaEvent;
};
export type PluginMissionEventHandler = (ev: PluginMissionEvent) => void | Promise<void>;
