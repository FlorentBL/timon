/**
 * What the agent import shows the outside world: the socket a source adapter
 * plugs into, the shapes its routes answer with, and its declared event.
 * No runtime dependency here: the browser half and a third-party adapter read
 * the same file.
 */

/**
 * The list socket a source adapter registers into (`client.slots` of the
 * adapter). Slot names admit no hyphen (`[a-z][a-z0-9]*` segments), hence
 * `agentimport` rather than the plugin id.
 */
export const SOURCE_SLOT = 'agentimport.source';

/** Local name of the event published per imported agent; qualified `<id>:applied@1`. */
export const APPLIED_EVENT_NAME = 'applied';
export const APPLIED_EVENT_VERSION = 1;

/** Payload of `agent-import:applied@1`, one per agent the import created or updated. */
export type AgentImportApplied = {
  /** Stable identity of the agent in its source, the key of a re-import. */
  sourceRef: string;
  /** Name of the Timon agent created or updated. */
  agent: string;
  /** Who wrote it: always `plugin:<id>` of the import. */
  origin: string;
  /** The application the agent came from (`hermes`, `openbot`, `timon`…). */
  sourceApp: string;
};

/** A staged archive, as `stage` and `preview` describe it. Never carries the token. */
export type StagedArchive = {
  sha256: string;
  size: number;
  /** Epoch ms after which the token no longer opens anything. */
  expiresAt: number;
};

export type StageResponse = StagedArchive & {
  /** Single-use, bound to the account that staged it. Sent back in a JSON body only. */
  token: string;
};

export type PreviewAgentAction = 'create' | 'update' | 'skip';

/** What an imported agent may bring besides its instructions, each one a box the user may untick. */
export const IMPORT_ELEMENTS = ['soul', 'memory', 'skills', 'mcp', 'routines', 'team'] as const;
export type ImportElement = (typeof IMPORT_ELEMENTS)[number];

/** Role an imported agent gets unless the user picks another. */
export const DEFAULT_IMPORT_ROLE = 'research';

export type PreviewElement = {
  /** What would actually be written (after the rules of the import and the caller's rights). */
  count: number;
  selected: boolean;
};

export type PreviewAgent = {
  sourceRef: string;
  displayName: string;
  action: PreviewAgentAction;
  warnings: string[];
  /** The Timon name the agent gets (or already has, for an update). */
  finalName?: string;
  role?: string;
  project?: string | null;
  cwd?: string | null;
  /** The chosen working directory does not exist: the agent is created without it. */
  cwdMissing?: boolean;
  /** The working directory at the source (manifest `hints.cwd`), as written there. */
  sourceCwd?: string | null;
  /**
   * A directory of this machine that looks like the source's one (same
   * trailing folders under the home directory, or the project's), proposed
   * when `sourceCwd` does not exist here. Applied only if chosen (`cwd`).
   */
  cwdSuggestion?: string | null;
  /** The backend and model the agent gets: the source's when they exist here, else `null` (Timon's default). */
  backend?: string | null;
  model?: string | null;
  /** The source names a backend this Timon does not have. */
  backendMissing?: boolean;
  /** The source names a model its backend does not offer here. */
  modelMissing?: boolean;
  /**
   * Routines that are switched on at the source. They are imported switched
   * off unless the user chooses `keepRoutinesActive` for this agent.
   */
  activeRoutines?: number;
  elements?: Partial<Record<ImportElement, PreviewElement>>;
  /** A team pack only: the backend and model its author suggests, shown and never applied. */
  suggestedBackend?: string | null;
  suggestedModel?: string | null;
  /** A team pack only: the secrets, by name, to enter in the vault once the team is installed. */
  secretsToProvide?: string[];
};

/** A project an imported agent may be put on. */
export type PreviewProject = { slug: string; name: string | null };

export type ImportPreview = {
  agents: PreviewAgent[];
  warnings: string[];
  /** The application the manifest came from, and when it was exported. */
  source?: { app: string; exportedAt: string | null };
  /**
   * The projects of this Timon the account may give an agent, by name. Empty
   * or absent when the daemon cannot list them: the slug is then typed.
   */
  projects?: PreviewProject[];
  /**
   * A team pack only: the `{{…}}` its texts write that are not a variable
   * (ten at most, `more` when there are others), left as written, and the
   * warning of `warnings` that says so, which a screen saying it in its own
   * words leaves out.
   */
  unknownVariables?: { names: string[]; more: boolean; warning: string };
  /** A team pack only: the project roles it names, and whether the install sets each one. */
  roles?: PackRolePreview[];
  /** A team pack only: the pipelines it creates once its agents exist. */
  pipelines?: PackPipelinePreview[];
};

/** A project role a team pack names. */
export type PackRolePreview = {
  /** A task role: `code`, `review`, `merge`, `research`, `doc` or `chore`. */
  role: string;
  /** The agent's key in the pack, and the Timon name it gets. */
  agentKey: string;
  agent: string;
  /** Who holds the role in the target project now; `null`: nobody, or no project chosen yet. */
  current: string | null;
  /** Whether `apply` sets it: `ImportOptions.roles`, else on only for a project without any role. */
  selected: boolean;
};

/** A pipeline a team pack ships: created at install, run only when somebody runs it. */
export type PackPipelinePreview = { name: string; steps: number; agents: string[] };

export type PreviewResponse = {
  archive: StagedArchive;
  preview: ImportPreview;
  /** A team pack's staging: which pack, which installation, and the digest of its document. */
  pack?: PackPreview;
  /** `true` once the import engine reads the archive. */
  ready: boolean;
};

/** The user's choice for one agent of the manifest; absent fields keep the preview's default. */
export type AgentChoice = {
  sourceRef: string;
  /** `false` leaves the agent out. */
  include?: boolean;
  /** Full Timon name, instead of `<prefix>.<key>`. */
  name?: string;
  role?: string;
  project?: string | null;
  /** A directory of this machine; `null` = none, even if the source had one. Absent: the source's, when it exists here. */
  cwd?: string | null;
  elements?: Partial<Record<ImportElement, boolean>>;
  /**
   * Routines switched on at the source stay on. Absent or `false`: every
   * routine is imported switched off. An imported instruction starts tasks
   * with nobody in front, so only an explicit choice turns one on.
   */
  keepRoutinesActive?: boolean;
};

export type ImportOptions = {
  /** Id of the source adapter that produced the manifest (informational). */
  source?: string;
  /** Name prefix instead of the source application's (`hermes` → `hermes.<key>`). Ignored for a team pack, which names its installation. */
  prefix?: string;
  agents?: AgentChoice[];
  /** A team pack only: where its agents go. Required by `apply`; the working folder comes from that project. */
  target?: PackTarget;
  /** A team pack only: the SHA-256 of the document the preview showed (`PackPreview.sha256`); `apply` refuses another. */
  packSha256?: string;
  /**
   * A team pack only: the project roles to set, among those it names. Absent:
   * all of them when the target project has no role at all, none otherwise,
   * so a role already held is replaced only when asked. A workspace
   * installation sets none.
   */
  roles?: string[];
};

/**
 * Where a team pack is installed. `project`: an existing project;
 * `new-project`: one registered for it (its folder, if any, an existing
 * directory of this machine the user picked); `workspace`: a project named
 * after the installation, registered in that workspace (made when
 * `createWorkspace`), with no folder. A pack never names a folder itself.
 */
export type PackTarget =
  | { kind: 'project'; project: string }
  | { kind: 'new-project'; project: string; name?: string; cwd?: string; workspace?: string; createWorkspace?: boolean }
  | { kind: 'workspace'; workspace: string; createWorkspace?: boolean };

/**
 * `POST pack/stage`: the document `GET /api/plugins/<id>/-/team` served, as
 * text. `installation` absent: the first one, refused when the account
 * already has one (enabling the pack again installs nothing); `'new'`:
 * another one, in another project, under its own prefix; a number: that
 * installation again (an update). Answers a `StageResponse`.
 */
export type PackStageRequest = { plugin: string; document: string; installation?: 'new' | number };

/** `GET /api/plugins/<id>/-/team`: a team pack's document as the daemon serves it, `document` as text. */
export type TeamDocumentResponse = { pluginId: string; version: string; sha256: string; document: string };

/**
 * The window event that opens the team assistant (the app dispatches it: the
 * first enable of a team pack, "Install in another project"). The browser
 * half of the import only reaches its own routes, so the opener hands it
 * `load`, which fetches `GET /api/plugins/<plugin>/-/team`; the assistant
 * calls it for the preview and again right before `apply`.
 */
export const ADD_TEAM_EVENT = 'timon:agent-import:add-team';

/**
 * The window event "Teams already installed" sends: a plugin cannot list the
 * other plugins, so the app answers it with a picker of the enabled team
 * packs, then opens the assistant for the chosen one with an
 * {@link ADD_TEAM_EVENT}. The event is cancelable and has no `detail`; the
 * app calls `preventDefault()` to say it answers. Not answered (an app
 * without the picker), the entry opens the Plugins page's Team filter.
 */
export const PICK_TEAM_EVENT = 'timon:agent-import:pick-team';

/**
 * The window event "Choose a folder" sends: a plugin cannot open the app's
 * folder browser, so the app answers it with that browser (the one Settings
 * and projects use) on the machine the window drives. Cancelable; the app
 * calls `preventDefault()` to say it answers, then `detail.respond` with the
 * chosen folder, or `null` when the person closed the browser. Not answered
 * (an app without the bridge), the card says the browser is not available.
 */
export const PICK_FOLDER_EVENT = 'timon:agent-import:pick-folder';

/** `detail` of {@link PICK_FOLDER_EVENT}. */
export type PickFolderRequest = { respond: (path: string | null) => void };

/** `detail` of {@link ADD_TEAM_EVENT}. `installation` as in {@link PackStageRequest}. */
export type AddTeamRequest = {
  plugin: string;
  label?: string;
  installation?: 'new' | number;
  load: () => Promise<TeamDocumentResponse>;
};

/** The pack a staging holds, as the daemon lists it: never what the request claimed. */
export type PackPreview = {
  id: string;
  version: string;
  author: string | null;
  label: string | null;
  /** SHA-256 of the document; `apply` takes it back in `options.packSha256`. */
  sha256: string;
  /** Number of the installation, 1 for the first one of the account. */
  installation: number;
  /** `false` for an update of an installation made before. */
  fresh: boolean;
  /** Prefix of the agents' names: the pack id, then `-<n>` from the second installation. */
  prefix: string;
};

/** Which pack, and which installation of it, an agent comes from; kept with its import record. */
export type PackProvenance = { id: string; version: string; author: string | null; label: string | null; installation: number };

/** An installation of a team pack, as `GET packs` lists it. */
export type PackInstallation = PackProvenance & {
  /** The project its agents were put on. */
  project: string;
  target: PackTarget['kind'];
  sha256: string;
  installedAt: number;
  /** The agents it made that still exist, by Timon name: "From <label> <version>" on their card. */
  agents: Array<{ name: string; sourceRef: string }>;
  /** The pipelines it created that still exist: removed with its agents. */
  pipelines: PackPipelineRef[];
};

/** A pipeline a team pack created, to name and open it. */
export type PackPipelineRef = { id: string; name: string };

/** `GET packs`: the installations of the calling account. */
export type PackInstallationsResponse = { installations: PackInstallation[] };

/** `POST packs/remove`: forgets an installation; its agents go to the agent trash only when `removeAgents`. */
export type PackRemoveRequest = { pack: string; installation: number; removeAgents?: boolean };
/** `trashed`: the agents moved to the agent trash; `failed`: those that could not be. */
export type PackRemoveResponse = { removed: true; trashed: string[]; failed: string[] };

/**
 * What a team pack export may carry on request. Working folders, absolute
 * paths and the conversation history are never a choice: they never leave.
 */
export type PackExportInclude = {
  /** The agents' memory rules. */
  memories: boolean;
  /** Identity documents other than `SOUL.md` (`USER.md`…). */
  identityDocs: boolean;
  /** The names of the secrets the MCP servers need (never a value). */
  secretNames: boolean;
  /** The roles the exported agents hold in their project, by agent key. */
  roles: boolean;
  /** The pipelines this plugin made (from installed packs) whose every step is an exported agent. */
  pipelines: boolean;
};

/** Body of `export/pack/preview` and `export/pack`: which agents, the pack's card, and what travels. */
export type PackExportRequest = ({ agents: string[] } | { all: true } | { team: string }) & {
  pack: { id: string; label: string; description?: string; author?: string; version?: string };
  include?: Partial<PackExportInclude>;
};

/** One agent of the pack: what it carries, and what stays on this machine. */
export type PackExportAgent = {
  name: string;
  key: string;
  carries: {
    instructions: boolean;
    docs: string[];
    memories: number;
    skills: string[];
    mcpServers: string[];
    routines: string[];
    secretNames: string[];
    avatar: boolean;
    team: string | null;
  };
  leftOut: {
    workingFolder: boolean;
    docs: string[];
    memories: number;
    secretNames: number;
    /** MCP servers that run a program on this machine: a pack carries none. */
    localServers: string[];
  };
};

/**
 * `POST export/pack/preview`: exactly what the zip of `export/pack` will hold,
 * built the same way, before anything is built. `files` are its entries.
 */
export type PackExportPreview = {
  pack: { id: string; label: string; description: string | null; author: string | null; version: string; signed: false };
  fileName: string;
  files: string[];
  include: PackExportInclude;
  agents: PackExportAgent[];
  /** Replaced in every text: absolute paths, email addresses, tokens shaped like a credential. */
  scrubbed: { paths: number; emails: number; tokens: number };
  /** The project roles the pack carries: role → agent key. */
  roles: Record<string, string>;
  /** The names of the pipelines it carries. */
  pipelines: string[];
  warnings: string[];
};

/** Body of `preview` and `apply`. */
export type ImportRequest = { token: string; options?: ImportOptions };

export type ImportResultStatus = 'created' | 'updated' | 'skipped' | 'failed';

export type ImportResultAgent = {
  sourceRef: string;
  displayName: string;
  /** The Timon agent, `null` when nothing was kept. */
  agent: string | null;
  status: ImportResultStatus;
  error?: string;
  warnings: string[];
  /** A team pack only: secrets, by name, still to enter in the vault. */
  secretsToProvide?: string[];
};

export type ApplyResponse = {
  agents: ImportResultAgent[];
  warnings: string[];
  /** A team pack only: the installation it made or updated, the roles it set and the pipelines it created. */
  pack?: PackProvenance & { project: string; roles: string[]; pipelines: PackPipelineRef[] };
};

export type AgentImportErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'invalid'
  | 'unsupported_media_type'
  | 'not_a_zip'
  | 'empty'
  | 'too_large'
  | 'too_many'
  | 'not_found'
  | 'archive_changed'
  | 'already_installed'
  | 'invalid_manifest'
  | 'not_implemented'
  | 'internal';

export type AgentImportError = { error: string; code: AgentImportErrorCode };

/** A Hermes profile the daemon found on its own disk. Named, never located: no path reaches a browser. */
export type HermesProfileSummary = { name: string; displayName: string };

/** `GET hermes`: the Hermes installation of the daemon's machine, if any. */
export type HermesDetectResponse = {
  found: boolean;
  /** Where it was found, as the user knows it (`~/.hermes`, `%LOCALAPPDATA%\hermes`). */
  label?: string;
  profiles: HermesProfileSummary[];
};

/** `POST hermes/stage`: profile names among the detected ones, all of them when absent. Answers a `StageResponse`. */
export type HermesStageRequest = { profiles?: string[] };

/** The file sources a folder can be read for (`POST folder/stage`). */
export const FOLDER_SOURCE_IDS = ['markdown-agents', 'yaml-agents'] as const;
export type FolderSourceId = (typeof FOLDER_SOURCE_IDS)[number];

/** `POST folder/stage`: a folder of the daemon's machine the person picked, read for one file source. */
export type FolderStageRequest = { source: FolderSourceId; path: string };

/**
 * Why a file of a picked folder was passed over: the file source's own
 * reasons (`skill-file`, `not-agent-file`, `no-agents-file`: a tasks file
 * with no agents file beside it), or the reader's (`SkipReason`: a link, a
 * secret, a file too large…).
 */
export type FolderPassedOver = { path: string; reason: string };

/** What a picked folder held, relative paths only, at most `FOLDER_LIST_MAX` of each. */
export type FolderListing = {
  recognised: string[];
  passedOver: FolderPassedOver[];
  /** Entries of both lists left out past their ceiling. */
  more: number;
};

/**
 * Answer of `POST folder/stage`: `201` with `staged` when a file was
 * recognised (then `preview` / `apply` as for a zip), `200` with `staged:
 * null` when none was.
 */
export type FolderStageResponse = { folder: FolderListing; staged: StageResponse | null };
