// Generated from packages/sdk/src/contract/system.ts by packages/sdk/scripts/gen-daemon-contract.mjs: do not edit.
/// <reference types="node" preserve="true" />
export type LinuxRelease = {
    /** `ID` of `/etc/os-release`, e.g. `ubuntu`, `debian`, `fedora`. */
    id: string | null;
    /** `ID_LIKE`, split — a derived distro says here what it derives from. */
    idLike: string[];
    /** Human name (`PRETTY_NAME`), for the screen only. */
    prettyName: string | null;
    packageManager: PackageManager | null;
};
export type PackageManager = 'apt' | 'dnf' | 'pacman' | 'zypper' | 'apk' | 'brew' | 'winget';
/** Supervisors Timon can install the daemon into. `null` = none available. */
export type SupervisorKind = 'systemd-user' | 'launchd' | 'windows' | null;
export type ResourceHealth = {
    guardEnabled: boolean;
    systemd: boolean;
    profile: ResourceProfile;
    limits: ProfileLimits;
    /** Profile actually pushed to systemd (may differ if applying it failed). */
    appliedProfile: ResourceProfile | null;
    service: CgroupStats;
    missions: CgroupStats;
    /** Scopes of the missions currently alive. */
    scopes: string[];
    loadavg: [number, number, number];
    cpuCount: number;
};
export type CgroupStats = {
    unit: string;
    /** null = unit inactive (or cgroup unreadable): nothing runs in it. */
    memoryCurrent: number | null;
    memoryHigh: number | null;
    memoryMax: number | null;
    /** CPU quota in % of one core (1600 = 16 cores), null = unlimited. */
    cpuQuotaPct: number | null;
    cpuWeight: number | null;
    /** Cgroup path relative to /sys/fs/cgroup, null if the unit is inactive. */
    controlGroup: string | null;
    /** Cumulative counters of memory.events (high/max crossings, OOM). */
    events: {
        high: number;
        max: number;
        oom: number;
        oomKill: number;
    } | null;
    /** `some avg10` of memory.pressure, in %: the very measure systemd-oomd
     *  reads. null if the cgroup is unreadable. */
    pressureSomeAvg10: number | null;
};
export type ProfileLimits = {
    profile: ResourceProfile;
    /** COLLECTIVE CPU quota of the slice, in % of one core (400 = 4 cores). */
    cpuQuotaPct: number;
    /** COLLECTIVE memory ceiling of the slice, in GB. The slice's only memory
     *  limit: there is no soft threshold. */
    memMaxGb: number;
    /** PER-MISSION memory ceiling actually applied, in GB (may be
     *  fractional: it is `missionMemMaxMiB` / 1024). */
    missionMemMaxGb: number;
    /** The same ceiling in MiB — the value written to `MemoryMax=`. Always
     *  STRICTLY below `memMaxGb`, see `missionMemCapMiB()`. */
    missionMemMaxMiB: number;
    /** Value of `TIMON_MISSION_MEM_MAX_GB`: a maximum, not a target. */
    missionMemConfiguredGb: number;
    nice: number;
    /** ionice class: 1=realtime, 2=best-effort, 3=idle. */
    ioniceClass: number;
    maxLive: number;
    maxParallel: number;
};
export type ResourceProfile = 'day' | 'night';
/**
 * API 32 — why this machine refuses missions another machine causes:
 * `windows` (no fence; refused whatever the configuration says), `off`
 * (isolation turned off), `no_fence` (no ready fence), `landlock_abi` (below
 * ABI 3, a mission can empty files it may only read), `partial_fence` (the
 * namespace fence of a kernel without Landlock, not qualified), `bypass` (the
 * agent runs unguarded), `unix_sockets` (a Unix socket exception applies),
 * `host_sign_in` (the operator's own sign-in of the AI tool), `home_folder`
 * (the agent works in the whole home). The last three only come from a launch.
 */
export type RemoteExecutionRefusal = 'windows' | 'off' | 'no_fence' | 'landlock_abi' | 'partial_fence' | 'bypass' | 'unix_sockets' | 'host_sign_in' | 'home_folder';
/**
 * API 32 — the `remote-execution` capability of this machine, what a fleet
 * publishes so that the sender greys a machine out before sending it work.
 * `qualified`: a remote mission runs here inside the strict fence (a given
 * agent can still be refused, for `bypass`, `unix_sockets`, `host_sign_in` or
 * `home_folder`). `refused`: none runs here, `reason` says why. `unisolated`:
 * the operator accepted unisolated execution in the configuration file, and
 * remote missions run like local ones. `detail` is English.
 */
export type PluginRemoteExecution = {
    state: 'qualified' | 'refused' | 'unisolated';
    /** `host.isolation.remoteExecution`, verbatim. */
    policy: 'isolated' | 'unisolated';
    reason: RemoteExecutionRefusal | null;
    detail: string | null;
};
export type DoctorReport = {
    platform: NodeJS.Platform;
    /**
     * The home directory of the account the daemon runs as. Onboarding writes its
     * example project path from it, in this machine's own notation: a Windows
     * user was being shown `~/webdev`, a path they would never type.
     */
    home: string;
    profile: string;
    edition: string;
    timonHome: string;
    configFile: {
        path: string;
        present: boolean;
    };
    binaries: BinaryReport[];
    /** Whether the user is signed in, for the providers that can tell. */
    auth: ProviderAuthReport[];
    /** Providers reached with an API key through the CLI of another one. */
    apiKeyProviders: Array<{
        id: string;
        label: string;
        brand: string;
        via: string;
        viaLabel: string;
    }>;
    systemd: boolean;
    /**
     * The supervisor available on this machine. Distinct from
     * `config.daemon.supervisor`, which is what the config ASKS for: onboarding
     * no longer offers a choice, the machine dictates the answer. `null` = no
     * supervisor Timon knows how to install into (a Linux without systemd), or
     * a Windows account whose task Windows never started.
     */
    supervisor: SupervisorKind;
    /** Distribution and package manager; `null` off Linux or without os-release. */
    linux: LinuxRelease | null;
    docker: {
        present: boolean;
        usable: boolean;
        detail: string;
    };
    display: string | null;
    /**
     * Whether the built-in terminal can start: node-pty's native module loads
     * in this process, and the loader's own error when it does not.
     * A warning, never a blocker. Optional: reports built before it lack it.
     * Contract 20: 0.1.10 and 0.1.11 shipped 19 without it.
     */
    terminal?: {
        available: boolean;
        reason: string | null;
    };
    /**
     * The built-in browser: who provides it on this machine and, when nobody does or something
     * degrades it, why and the command that repairs it. A warning, never a blocker: a web-only
     * install has no browser and still works. Optional: reports built before it lack it.
     */
    builtInBrowser?: BuiltInBrowserReport;
    /**
     * Mission isolation: whether the kernel fences a mission launched now,
     * and what a launch does
     * when it cannot. `tampered` is apart from `unsupported` on purpose: the
     * release ships a launcher that is gone, not executable, replaced or unable
     * to run, a sign the package was altered.
     *
     * `launcher` and `maskedPaths` describe the older systemd masking (audit
     * finding #4), which a `--scope` launcher never emits: they only matter
     * while no fence applies.
     */
    missionIsolation: {
        /** `host.isolation.filesystem`, verbatim. */
        configured: 'auto' | 'enforce' | 'off';
        /**
         * The mechanism that fences a mission launched now; `none` when missions
         * run unfenced. `namespaces` is the Linux launcher on a kernel without Landlock.
         */
        mechanism: 'landlock' | 'seatbelt' | 'namespaces' | 'none';
        /** Landlock ABI of the kernel, 0 when unknown, absent or not Landlock. */
        abi: number;
        /** `true` only when a mission launched now runs inside the fence. */
        enforced: boolean;
        state: 'ready' | 'unsupported' | 'tampered' | 'off';
        /** What a mission launch does today: `unfenced` warns, `refused` is `enforce` without a fence. */
        launch: 'fenced' | 'unfenced' | 'refused';
        /** Why missions are not fenced, in English; null when they are. */
        reason: string | null;
        /** The diagnostic line, in English: what holds and, when nothing does, what a mission can reach. */
        message: string;
        /** What the fence leaves open on this machine and configuration, one English line each; empty when unfenced. */
        gaps: string[];
        /** `host.isolation.unixSockets`, the default every exception departs from. */
        unixSockets: 'deny' | 'allow';
        /** Agents and projects with a fence exception (`host.isolation.exceptions`). */
        exceptions: {
            agents: string[];
            projects: string[];
        };
        /** Unit kind missions are wrapped in; `null` when the host declares none. */
        launcher: string | null;
        /** Paths the systemd masking policy would hide. Non-zero and unfenced = inert. */
        maskedPaths: number;
        /**
         * Missions started for an account other than a superadmin
         * (`host.isolation.accounts`): whether they run confined, and whether this
         * machine can start them at all. Optional: reports built before it lack it.
         */
        accounts?: {
            /** `host.isolation.accounts`, verbatim. */
            policy: 'confined' | 'trusted';
            /**
             * What such a launch does now: `confined` runs inside the strict fence,
             * `refused` is not started on this machine, `trusted` runs as the operator's own.
             */
            launch: 'confined' | 'refused' | 'trusted';
            /** Why they are refused, in English; null otherwise. */
            reason: string | null;
            /** What a confined mission still reaches on this machine, one English line each; empty unless `launch` is `confined`. */
            limits: string[];
        };
        /**
         * Missions another machine causes (`host.isolation.remoteExecution`):
         * whether this machine can run them under the strict fence. Optional:
         * reports built before it lack it.
         */
        remoteExecution?: PluginRemoteExecution;
    };
    /**
     * Free space on the filesystem of `timonHome`: a full or failing
     * disk stops the database, and the daemon with it. `null` when the OS
     * cannot tell. A warning, never a blocker.
     */
    storage: {
        path: string;
        freeBytes: number | null;
        low: boolean;
    };
    /**
     * The cross-project orchestrator seat: who holds it, and who may
     * take it when nobody does. `null` while the first-run wizard is pending
     * or before any agent exists, when an empty seat is expected. A warning,
     * never a blocker. Optional: reports built before it existed lack it.
     */
    mainSeat?: {
        holder: string | null;
        empty: boolean;
        candidates: string[];
    } | null;
    capabilities: string[];
    /**
     * Bundled modules this machine's capabilities switch off or reduce, one
     * line each (what each module `requires` or `recommends`). Read from
     * the catalogue, not from the live daemon: a forced module or a licence
     * can still change the outcome.
     */
    modules: string[];
    /** What prevents TIMON from working at all. */
    blockers: string[];
    ok: boolean;
};
/** Why the built-in browser is missing or degraded. */
export type BuiltInBrowserProblemId = 'stale-provider' | 'host-turned-off' | 'host-appimage' | 'desktop-missing' | 'host-unit-missing' | 'host-unit-stopped' | 'host-crash-loop' | 'host-not-ready' | 'desktop-closed' | 'no-provider' | 'no-fonts' | 'no-sandbox';
export type BuiltInBrowserProblem = {
    id: BuiltInBrowserProblemId;
    /** True when it keeps the browser away; false when the browser runs, degraded. */
    blocking: boolean;
    /** English, for the CLI, the log and the agents. */
    message: string;
    /** The command, or the gesture, that repairs it; `null` when there is none to give. */
    fix: string | null;
};
export type BuiltInBrowserReport = {
    /** Who provides it now: the desktop app, the browser host of a server, or nobody. */
    provider: 'desktop' | 'host' | 'none';
    /** A Linux machine with no desktop session, where only the browser host can provide it. */
    server: boolean;
    /** The browser host's systemd unit, when this install has one. */
    unit: string | null;
    problems: BuiltInBrowserProblem[];
};
export type BinaryReport = {
    name: string;
    /** Set for the AI CLIs of the product's own providers. */
    provider?: BinaryProvider;
    /** Resolved path, `null` if not found. */
    path: string | null;
    ok: boolean;
    /** Comes from `config.host.binaries` rather than PATH. */
    pinned: boolean;
    attemptedPaths?: string[];
    error?: string;
    /** Found, yet unable to run: a Node CLI on a machine where no node is reachable. */
    warning?: string;
    /**
     * What would install it HERE, `null` when we know of no command for this
     * machine. Present even when the binary is found: the onboarding screen
     * shows it for what is missing, and a diagnostic that only computes it on
     * failure is a diagnostic nobody can test on a healthy machine.
     */
    installCommand: string | null;
};
/** The provider behind an AI CLI, as the first-run screen shows it. */
export type BinaryProvider = {
    /** Profile id of the provider. */
    id: string;
    /** Short name on its card. */
    label: string;
    /** Logo key. */
    brand: string | null;
    /** Place among the cards. */
    order: number;
    /** Offered first when no CLI is installed. */
    suggested: boolean;
    /** A fresh install may seed its main agent on it. */
    seedsMainAgent: boolean;
};
export type ProviderAuthReport = {
    /** Profile id of the provider. */
    provider: string;
    /** The binary it runs, as `binaries` names it. */
    binary: string;
    ok: boolean;
    detail: string;
    signInCommand: string | null;
    /** Where the credentials were looked for, when the provider says. */
    path: string | null;
    /** Where the credentials were found, when the provider says. */
    source: 'file' | 'environment' | null;
};
export type DaemonMemory = {
    /** V8 heap in use, and the ceiling after which the process aborts (SIGABRT). */
    heapUsedMb: number;
    heapLimitMb: number;
    /** What the OS charges the process: heap + native + buffers. */
    rssMb: number;
    externalMb: number;
    /** SSE streams open vs bus subscribers: a gap means a subscriber leaks. */
    sse: {
        clients: number;
        busEventListeners: number;
    };
};
export type PluginSystemHealth = {
    ok: true;
    service: string;
    /** Digest of the data directory, as the public probe gives it. */
    instance: string;
    liveMissions: number;
    resources: ResourceHealth;
    daemon: DaemonMemory;
};
/** The doctor report of this machine; `desktop` is true when the desktop shell runs the daemon. */
export type PluginDoctorReport = DoctorReport & {
    desktop: boolean;
};
/** `daemon`: the daemon's own log. `desktop`: the desktop shell's. The prompts log is never offered. */
export type PluginLogKind = 'daemon' | 'desktop';
export type PluginLogsOptions = {
    kind?: PluginLogKind;
    /** 1 to 1000, default 100. */
    lines?: number;
};
