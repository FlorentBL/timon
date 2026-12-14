// src/client.tsx
import React6 from "react";
import * as ui5 from "@timon/ui";

// src/hooks.ts
import React from "react";

// src/contract.ts
var SOURCE_SLOT = "agentimport.source";
var IMPORT_ELEMENTS = ["soul", "memory", "skills", "mcp", "routines", "team"];
var DEFAULT_IMPORT_ROLE = "research";
var ADD_TEAM_EVENT = "timon:agent-import:add-team";
var PICK_TEAM_EVENT = "timon:agent-import:pick-team";
var PICK_FOLDER_EVENT = "timon:agent-import:pick-folder";
var FOLDER_SOURCE_IDS = ["markdown-agents", "yaml-agents"];

// src/hooks.ts
var CONTEXT_KEY = /* @__PURE__ */ Symbol.for("timon.plugin.agent-import.context");
function agentImportContext() {
  const holder = globalThis;
  holder[CONTEXT_KEY] ??= React.createContext(null);
  return holder[CONTEXT_KEY];
}
function useAgentImport() {
  return React.useContext(agentImportContext());
}

// src/readers/limits.ts
var MiB = 1024 * 1024;
var SOURCE_MAX_BYTES = 500 * MiB;
var SOURCE_MAX_FILES = 5e3;
var FILE_MAX_BYTES = 10 * MiB;
var SKILL_MAX_BYTES = 10 * MiB;
var SKILL_MAX_FILES = 200;
var ZIP_UPLOAD_MAX_BYTES = 50 * MiB;
var ZIP_MAX_RATIO = 200;
var ZIP_RATIO_FLOOR_BYTES = 1 * MiB;
var DIR_MAX_VISITED = 1e5;
var DIR_MAX_DEPTH = 32;
var DEFAULT_READER_LIMITS = Object.freeze({
  maxBytes: SOURCE_MAX_BYTES,
  maxFiles: SOURCE_MAX_FILES,
  maxFileBytes: FILE_MAX_BYTES,
  maxSkillBytes: SKILL_MAX_BYTES,
  maxSkillFiles: SKILL_MAX_FILES,
  maxRatio: ZIP_MAX_RATIO,
  ratioFloorBytes: ZIP_RATIO_FLOOR_BYTES,
  maxVisited: DIR_MAX_VISITED,
  maxDepth: DIR_MAX_DEPTH
});

// src/assistant-state.ts
var IMPORT_ROLES = ["research", "coder", "reviewer", "merger", "librarian", "ops"];
var UPLOAD_MAX_BYTES = ZIP_UPLOAD_MAX_BYTES;
function shownChoice(agent, choice) {
  const elements = {};
  for (const element of IMPORT_ELEMENTS) {
    const shown = agent.elements?.[element];
    if (shown) elements[element] = choice?.elements?.[element] ?? shown.selected;
  }
  return {
    include: choice?.include ?? agent.action !== "skip",
    /** The engine skips this agent on its own (changed by hand, no free name): the user cannot force it. */
    lockedOut: agent.action === "skip" && choice?.include === void 0,
    name: choice?.name ?? agent.finalName ?? agent.displayName,
    role: choice?.role ?? agent.role ?? DEFAULT_IMPORT_ROLE,
    project: choice?.project !== void 0 ? choice.project : agent.project ?? null,
    cwd: choice?.cwd !== void 0 ? choice.cwd : agent.cwd ?? null,
    elements,
    /** Routines on at the source stay on only when the user says so: off by default. */
    keepRoutinesActive: choice?.keepRoutinesActive === true
  };
}
function projectOptions(projects, current) {
  if (!projects || projects.length === 0) return null;
  const names = /* @__PURE__ */ new Map();
  for (const p of projects) if (p.name) names.set(p.name, (names.get(p.name) ?? 0) + 1);
  const options = projects.map((p) => ({
    slug: p.slug,
    label: !p.name ? p.slug : (names.get(p.name) ?? 0) > 1 ? `${p.name} (${p.slug})` : p.name,
    known: true
  }));
  if (current !== null && !projects.some((p) => p.slug === current)) options.push({ slug: current, label: current, known: false });
  return options;
}
function mergeChoices(previous, preview) {
  const next = {};
  for (const agent of preview.agents) next[agent.sourceRef] = previous[agent.sourceRef] ?? { sourceRef: agent.sourceRef };
  return next;
}
function importOptions(sourceId, preview, choices) {
  const agents = (preview?.agents ?? []).map((agent) => choices[agent.sourceRef]).filter((choice) => choice !== void 0).map((choice) => {
    const out = { ...choice };
    if (choice.name !== void 0) out.name = choice.name.trim() || void 0;
    if (out.name === void 0) delete out.name;
    if (choice.cwd !== void 0) out.cwd = choice.cwd?.trim() || null;
    return out;
  });
  return { ...sourceId ? { source: sourceId } : {}, agents };
}
function requestBody(token, ready, options) {
  return ready ? { token, options } : { token };
}
function applySummary(preview, choices) {
  let included = 0;
  let updated = 0;
  for (const agent of preview?.agents ?? []) {
    const choice = choices[agent.sourceRef];
    if (agent.action === "skip" || choice?.include === false) continue;
    included += 1;
    if (agent.action === "update") updated += 1;
  }
  return { included, updated };
}
var KNOWN_CODES = /* @__PURE__ */ new Set([
  "unauthorized",
  "forbidden",
  "invalid",
  "unsupported_media_type",
  "not_a_zip",
  "empty",
  "too_large",
  "too_many",
  "not_found",
  "archive_changed",
  "already_installed",
  "invalid_manifest",
  "not_implemented",
  "internal"
]);
var FOLDER_CODES = /* @__PURE__ */ new Set(["not_found", "too_large", "archive_changed"]);
function failureOf(step, status, body) {
  const record = body !== null && typeof body === "object" ? body : {};
  const code = typeof record.code === "string" ? record.code : "";
  const error = typeof record.error === "string" ? record.error : "";
  if (step === "hermes/stage" && FOLDER_CODES.has(code)) return { key: `errors.hermes.${code}` };
  if (step === "folder/stage" && FOLDER_CODES.has(code)) return { key: `errors.folder.${code}` };
  if (step === "folder/stage" && code === "forbidden") return { key: "errors.folder.forbidden" };
  if (step === "stage" && status === 400 && error === "invalid JSON body") return { key: "errors.uploadUnavailable" };
  if (KNOWN_CODES.has(code)) {
    if (code === "too_large") return { key: "errors.too_large", vars: { size: UPLOAD_MAX_BYTES / (1024 * 1024) } };
    return { key: `errors.${code}` };
  }
  if (status === 401) return { key: "errors.unauthorized" };
  if (status === 403) return { key: "errors.forbidden" };
  if (error) return { text: error };
  return { key: "errors.network" };
}
function fileFailure(file) {
  if (file.size === 0) return { key: "errors.empty" };
  if (file.size > UPLOAD_MAX_BYTES) return { key: "errors.too_large", vars: { size: UPLOAD_MAX_BYTES / (1024 * 1024) } };
  return null;
}

// src/export-state.ts
var EXPORT_DIALOG_MAX = 100;
var EXPORT_ERROR_CODES = ["unauthorized", "forbidden", "invalid", "not_found", "too_many", "too_large"];
function toggled(selected, name) {
  return selected.includes(name) ? selected.filter((n) => n !== name) : [...selected, name];
}
function toggledAll(selected, agents) {
  const all = agents.map((a) => a.name);
  return all.every((name) => selected.includes(name)) ? [] : all;
}
function kept(selected, agents) {
  return agents.map((a) => a.name).filter((name) => selected.includes(name));
}
function exportBody(selected) {
  if (selected.length === 0 || selected.length > EXPORT_DIALOG_MAX) return null;
  return { agents: [...selected] };
}
function exportFileName(now) {
  const p = (n) => String(n).padStart(2, "0");
  return `timon-agents-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}.zip`;
}
function exportFailureKey(status, body) {
  const record = body !== null && typeof body === "object" ? body : {};
  const code = typeof record.code === "string" ? record.code : "";
  if (EXPORT_ERROR_CODES.includes(code)) return `export.errors.${code}`;
  if (status === 401) return "export.errors.unauthorized";
  if (status === 403) return "export.errors.forbidden";
  if (status === 404) return "export.errors.unavailable";
  return "export.errors.network";
}

// src/team-state.ts
function requestTeamPicker() {
  return !window.dispatchEvent(new Event(PICK_TEAM_EVENT, { cancelable: true }));
}
function addTeamRequest(detail) {
  if (detail === null || typeof detail !== "object") return null;
  const d = detail;
  if (typeof d.plugin !== "string" || !/^[a-z0-9-]{3,40}$/.test(d.plugin) || typeof d.load !== "function") return null;
  const installation = d.installation === "new" || typeof d.installation === "number" && Number.isInteger(d.installation) && d.installation >= 1 ? d.installation : void 0;
  return {
    plugin: d.plugin,
    load: d.load,
    ...typeof d.label === "string" && d.label.trim() ? { label: d.label.trim() } : {},
    ...installation !== void 0 ? { installation } : {}
  };
}
var NO_WHERE = { kind: "project", project: "", name: "", cwd: "", workspace: "", roles: true };
function packRoles(where) {
  return where.kind === "new-project" && where.roles ? void 0 : [];
}
function unknownList(unknown) {
  return unknown.names.join(", ") + (unknown.more ? "\u2026" : "");
}
function withPackChoices(options, target, roles) {
  return { ...options, ...target ? { target } : {}, ...roles ? { roles } : {} };
}
function slugOf(name) {
  return name.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 64);
}
function packTarget(where) {
  if (where.kind === "project") return where.project ? { kind: "project", project: where.project } : null;
  if (where.kind === "workspace") {
    const workspace = where.workspace.trim();
    return workspace ? { kind: "workspace", workspace } : null;
  }
  const name = where.name.trim();
  const project = slugOf(name);
  if (!project) return null;
  const cwd = where.cwd.trim();
  return { kind: "new-project", project, name, ...cwd ? { cwd } : {} };
}
function memoryBox(preview, choices) {
  let count = 0;
  let on = true;
  for (const agent of preview?.agents ?? []) {
    const memory = agent.elements?.memory;
    if (!memory || memory.count === 0) continue;
    const shown = shownChoice(agent, choices[agent.sourceRef]);
    if (!shown.include) continue;
    count += memory.count;
    if (shown.elements.memory !== true) on = false;
  }
  return { count, on: count > 0 && on };
}
function withMemories(preview, choices, on) {
  const next = { ...choices };
  for (const agent of preview?.agents ?? []) {
    if (!agent.elements?.memory?.count) continue;
    const before = choices[agent.sourceRef] ?? { sourceRef: agent.sourceRef };
    next[agent.sourceRef] = { ...before, elements: { ...before.elements, memory: on } };
  }
  return next;
}
async function packApplyOptions(options, target, load, roles) {
  const served = await load();
  return { ...withPackChoices(options, target, roles), packSha256: served.sha256 };
}
function leftToDo(result, preview, choices) {
  const out = [];
  const secrets = /* @__PURE__ */ new Set();
  for (const agent of result.agents) {
    if (!agent.agent || agent.status !== "created" && agent.status !== "updated") continue;
    for (const name of agent.secretsToProvide ?? []) {
      if (secrets.has(name)) continue;
      secrets.add(name);
      out.push({ kind: "secret", name, agent: agent.agent });
    }
    const shown = preview?.agents.find((a) => a.sourceRef === agent.sourceRef);
    if (!shown) continue;
    const elements = shownChoice(shown, choices[shown.sourceRef]).elements;
    const mcp = shown.elements?.mcp?.count ?? 0;
    const routines = shown.elements?.routines?.count ?? 0;
    if (mcp > 0 && elements.mcp === true) out.push({ kind: "mcp", agent: agent.agent, count: mcp });
    if (routines > 0 && elements.routines === true) out.push({ kind: "routine", agent: agent.agent, count: routines });
  }
  return out;
}
var PACK_ID_RE = /^[a-z0-9-]{3,40}$/;
var PACK_VERSION_RE = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,40})?$/;
function packIdOf(label) {
  return slugOf(label).replace(/[._]+/g, "-").replace(/-{2,}/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
}
function packExportBody(selected, label, version, include) {
  const name = label.trim();
  const id = packIdOf(name);
  if (!name || name.length > 100 || !PACK_ID_RE.test(id) || !PACK_VERSION_RE.test(version.trim())) return null;
  if (selected.length === 0 || selected.length > EXPORT_DIALOG_MAX) return null;
  return { agents: [...selected], pack: { id, label: name, version: version.trim() }, include };
}

// src/team-assistant.tsx
import React2 from "react";
import * as ui2 from "@timon/ui";

// src/role-label.ts
import * as ui from "@timon/ui";

// src/messages.json
var messages_default = {
  en: {
    title: "Agent import",
    intro: "Bring the agents you already have in Hermes, Grok Bot, another agent tool or another Timon into this one. You will see what will be created before anything is written.",
    open: "Import agents",
    openOnboarding: "I already have agents elsewhere: import them",
    dialogDescription: "Pick where your agents come from, check the preview, then import.",
    "closeConfirm.title": "Close the import?",
    "closeConfirm.body": "The archive you sent is dropped, and nothing is imported.",
    "closeConfirm.yes": "Close",
    sources: "Where are your agents?",
    noSource: "No source is available yet.",
    "timonSource.label": "Timon agent archive (.zip)",
    "timonSource.description": "Agents exported from another Timon: Export on its Agents page, or timon agent export.",
    "markdownSource.label": "Agent files (Markdown)",
    "markdownSource.description": "One .md file per agent: a header with its name and description, then its instructions. Pick the folder that holds them, or a .zip of it.",
    "yamlSource.label": "Agent definitions (YAML)",
    "yamlSource.description": "An agents.yaml file with one entry per agent (role, goal, backstory), and tasks.yaml if there is one. Pick the folder that holds them, or a .zip of it.",
    pickZip: "Choose a .zip file",
    folderHint: "Agent files are often in a hidden folder named agents, inside your project or your home folder: pick the project, or that folder (turn on Hidden folders in the browser to see it). Only an administrator of this Timon can read a folder of its computer; anyone can send a .zip of it.",
    pickFolder: "Choose a folder",
    readingFolder: "Reading the folder\u2026",
    "folder.path": "Folder: {path}",
    "folder.recognised": "Recognised ({count})",
    "folder.passedOver": "Passed over ({count})",
    "folder.passedOverItem": "{path}: {reason}",
    "folder.empty": "This folder holds none of the files this source reads.",
    "folder.more": "{count} more files are not listed.",
    "folder.nothing.markdown-agents": "No agent file was found in this folder. What was looked for: Markdown files (.md) that start with a header giving the agent a name and a description. Pick another folder, or the project that holds them.",
    "folder.nothing.yaml-agents": "No agent definitions were found in this folder. What was looked for: a file named agents.yaml (or agents.yml), with one entry per agent. Pick another folder, or the project that holds it.",
    "folder.pickerUnavailable": "This version of the app cannot open the folder browser: pick a .zip of the folder instead.",
    "folder.reason.not-agent-file": "no agent header",
    "folder.reason.skill-file": "a skill, not an agent",
    "folder.reason.no-agents-file": "no agents.yaml beside it",
    "folder.reason.blocked": "secrets or tool folders, never read",
    "folder.reason.link": "a link, never followed",
    "folder.reason.hard-link": "a file with several names, not read",
    "folder.reason.special": "not a regular file",
    "folder.reason.nested-archive": "an archive, never opened",
    "folder.reason.unportable-name": "a name a Windows disk cannot hold",
    "folder.reason.too-large": "too large to be read",
    "folder.reason.skill-too-large": "a skill too large to be read",
    "folder.reason.case-collision": "names that differ only by case",
    "errors.folder.not_found": "This folder no longer exists on the machine running Timon, or is not a folder.",
    "errors.folder.forbidden": "Only an administrator of this Timon can read a folder of its computer: send a .zip of the folder instead.",
    "errors.folder.too_large": "This folder holds too many files to be read: pick the folder that holds the agents, not a whole disk.",
    "errors.folder.archive_changed": "Files of this folder changed while they were read: try again.",
    staging: "Sending the archive\u2026",
    previewing: "Reading the archive\u2026",
    applying: "Importing\u2026",
    "hermesSource.label": "Hermes on the machine running Timon",
    "hermesSource.description": "Found in {label}. Pick the profiles to bring over: nothing to export first.",
    "hermesSource.profiles": "Hermes profiles",
    "hermesSource.import": "Import from Hermes",
    "errors.hermes.not_found": "Hermes, or one of these profiles, is no longer on the machine running Timon.",
    "errors.hermes.too_large": "This Hermes profile is too large to import.",
    "errors.hermes.archive_changed": "Hermes changed its files while they were read: try again.",
    "preview.title": "Preview",
    "preview.archive": "Archive of {size}, kept until {time}.",
    "preview.notReady": "The import engine is not installed yet: the archive was received, but nothing can be read or imported from it for now.",
    "preview.empty": "This archive holds no agent to import.",
    "preview.count": "{count} agent(s) found.",
    "preview.refresh": "Update the preview",
    "preview.back": "Start over",
    "preview.apply": "Import {count} agent(s)",
    "preview.warnings": "To know before importing",
    "action.create": "New",
    "action.update": "Replaces an earlier import",
    "action.skip": "Skipped",
    "agent.include": "Import this agent",
    "agent.from": "From: {name}",
    "agent.name": "Name in Timon",
    "agent.role": "Role",
    "agent.project": "Project",
    "agent.projectNone": "No project (bot)",
    "agent.projectUnknown": "{slug} (not on this Timon)",
    "agent.cwd": "Working folder",
    "agent.cwdNone": "None",
    "agent.cwdMissing": "This folder does not exist on this machine: pick another one, or leave it empty.",
    "agent.cwdSuggested": "The folder of the source does not exist here. This one looks like it: {path}",
    "agent.cwdUse": "Use it",
    "agent.elements": "What to bring",
    "agent.routinesActive": "Keep active the {count} routine(s) that run at the source",
    "agent.routinesActiveHint": "Off by default: an active routine starts tasks on its own, on its schedule. Leave it off to check the routines first.",
    "role.research": "Research",
    "role.coder": "Code",
    "role.reviewer": "Review",
    "role.merger": "Merge",
    "role.librarian": "Documentation",
    "role.ops": "Operations",
    "element.soul": "Identity (SOUL)",
    "element.memory": "Memory",
    "element.skills": "Skills",
    "element.mcp": "MCP servers",
    "element.routines": "Routines",
    "element.team": "Team",
    elementCount: "{label} \xB7 {count}",
    "confirm.title": "Import {count} agent(s)?",
    "confirm.body": "The agents are created in Timon with what you selected.",
    "confirm.bodyUpdate": "{updated} of them replace an earlier import of the same agent.",
    "confirm.yes": "Import",
    "result.title": "Import finished",
    "result.created": "Created",
    "result.updated": "Updated",
    "result.skipped": "Skipped",
    "result.failed": "Failed, nothing kept",
    "result.summary": "{ok} imported, {failed} failed.",
    "result.again": "Import more agents",
    "result.done": "Done",
    "errors.unauthorized": "Sign in to import agents.",
    "errors.forbidden": "Your account is not allowed to create agents.",
    "errors.invalid": "The request was refused as malformed.",
    "errors.unsupported_media_type": "Only a .zip archive can be sent.",
    "errors.not_a_zip": "This file is not a zip archive.",
    "errors.empty": "This file is empty.",
    "errors.too_large": "The archive is larger than {size} MiB.",
    "errors.too_many": "Too many imports are waiting: finish or close one, then try again.",
    "errors.not_found": "This archive expired or was already used: send it again.",
    "errors.archive_changed": "The archive changed since it was sent: send it again.",
    "errors.not_implemented": "The import engine is not installed yet: nothing was imported.",
    "errors.internal": "The import failed on the daemon side.",
    "errors.network": "The daemon did not answer. Try again.",
    "errors.uploadUnavailable": "Sending an archive from the browser is not available yet in this version of Timon.",
    "errors.invalid_manifest": "This archive holds no agent Timon can read: check that it is an agent export.",
    "otherAgentSource.label": "Grok Bot, Hermes or another agent",
    "otherAgentSource.description": "Copy Timon's export skill, paste it to the other agent (Hermes, Grok Bot\u2026) and ask it to save it as a skill named timon-export. Then ask it: Export my agents for Timon, and pick the .zip it makes.",
    "otherAgentSource.copySkill": "Copy the export skill",
    "otherAgentSource.skillCopied": "Copied",
    "otherAgentSource.copyFailed": "The export skill could not be copied: check that you are signed in, then try again.",
    "export.open": "Export",
    "export.title": "Export agents",
    "export.description": "Pick the agents to carry to another Timon. You get a .zip to import there.",
    "export.loading": "Loading the agents\u2026",
    "export.empty": "There is no agent to export.",
    "export.all": "All agents ({count})",
    "export.secrets": "Secrets, conversations and logs are not in the archive: only the names of the secrets, to enter again on the other side.",
    "export.tooMany": "An archive holds {max} agents at most: export them in several parts.",
    "export.run": "Export {count} agent(s)",
    "export.running": "Exporting\u2026",
    "export.done": "{count} agent(s) exported: the archive is in your downloads.",
    "export.errors.unauthorized": "Sign in to export agents.",
    "export.errors.forbidden": "Your account is not allowed to read agents.",
    "export.errors.invalid": "The request was refused as malformed.",
    "export.errors.not_found": "An agent of the selection no longer exists: reopen the list.",
    "export.errors.too_many": "An archive holds 100 agents at most: export them in several parts.",
    "export.errors.too_large": "These agents do not fit in one archive: export them in several parts.",
    "export.errors.unavailable": "The export is not available on this Timon.",
    "export.errors.network": "The daemon did not answer. Try again.",
    "export.one": "Export",
    "export.failed": "Could not export {name}",
    "export.ok": "OK",
    openIcon: "Import agents",
    "errors.already_installed": "This team is already installed.",
    "addTeam.open": "Add a team",
    "addTeam.fromFile": "Install a team pack (.zip)\u2026",
    "addTeam.fromFileHint": "Opens Plugins, where Install takes the file",
    "addTeam.installed": "Teams already installed",
    "addTeam.installedHint": "Pick an enabled team pack and install it",
    "team.title": "Add {name}",
    "team.description": "Choose where the team goes, check each agent, then install. Nothing is written before you click Install.",
    "team.loading": "Reading the team\u2026",
    "team.steps": "Steps",
    "team.step.where": "Where",
    "team.step.agents": "Agents",
    "team.step.done": "Done",
    "team.where.project": "An existing project",
    "team.where.projectHint": "The agents work in the project's folder and appear in its team.",
    "team.where.projectNone": "No project is visible to your account: choose another place.",
    "team.where.newProject": "A new project",
    "team.where.newProjectHint": "Name it and pick a folder that already exists on this machine.",
    "team.where.name": "Project name",
    "team.where.cwd": "Folder (optional)",
    "team.where.cwdPlaceholder": "A folder that already exists on this machine",
    "team.where.workspace": "The workspace",
    "team.where.workspaceHint": "A project of its own, with no folder, in the workspace you name.",
    "team.where.workspaceName": "Workspace",
    "team.where.prefix": "Names get the prefix {prefix}, so this team never collides with another installation of the same pack.",
    "team.cancel": "Cancel",
    "team.next": "Next",
    "team.back": "Back",
    "team.memories": "Bring the agents' memories ({count} entries)",
    "team.memoriesHint": "What the author's agents learned. On by default: Settings \u203A Agent import \u203A Import memories by default.",
    "team.count": "{count} agent(s) in the pack.",
    "team.createdOff": "Its MCP servers and routines are created switched off: turn them on in the agent once you have read them.",
    "team.refresh": "Update the preview",
    "team.install": "Install {count} agent(s)",
    "team.installed": "{name} installed: {count} agent(s)",
    "team.installedIn": "In {project}",
    "team.leftOut": "{count} left out",
    "team.leftToDo": "Left to do",
    "team.todo.secret": "Provide {secret}: {agent} needs it.",
    "team.todo.mcp": "Turn on the MCP servers of {agent} ({count}) once you have read them.",
    "team.todo.routine": "Turn on the routines of {agent} ({count}) if you want them.",
    "team.todo.vault": "Add to the vault",
    "team.todo.open": "Open {agent}",
    "team.nothingLeft": "Nothing left to do: the team is ready.",
    "team.done": "Done",
    "team.show": "Show the team",
    "team.already": "{name} is already installed: enabling it again installs nothing.",
    "team.another": "Install in another project",
    "team.retry": "Try again",
    "team.errors.unavailable": "The team pack cannot be read right now. Check that it is still enabled, then try again.",
    "export.kind": "What to export",
    "export.kind.archive": "Agent archive",
    "export.kind.pack": "Team pack",
    "export.packDescription": "Pick the agents to put in a team pack. You get a .zip that installs like a plugin.",
    "export.pack.name": "Pack name",
    "export.pack.version": "Version",
    "export.pack.invalid": "Give the pack a name of at least 3 letters or digits, and a version like 1.0.0.",
    "export.leaves.title": "What leaves this machine",
    "export.leaves.included": "Included",
    "export.leaves.never": "Never",
    "export.leaves.base": "Identity (SOUL.md), instructions, skills as text, roles",
    "export.leaves.paths": "Working folders and absolute paths",
    "export.leaves.history": "Conversation history",
    "export.leaves.memories": "Memories",
    "export.leaves.memoriesHint": "default from Settings",
    "export.leaves.docs": "USER.md and identity docs other than SOUL.md",
    "export.leaves.secretNames": "Names of the secrets the agents use",
    "export.leaves.footer": "Secret values never leave. The pack is unsigned: sign it with the timon plugin sign command before you share it widely.",
    "export.leaves.scrubbed": "Replaced in the texts: {paths} path(s), {emails} email address(es), {tokens} token(s).",
    "export.leaves.loading": "Checking what the pack holds\u2026",
    "export.pack.run": "Export {count} agent(s) as a pack",
    "export.pack.done": "Team pack exported: {file} is in your downloads.",
    "team.role.code": "Coder",
    "team.role.review": "Reviewer",
    "team.role.merge": "Merger",
    "team.role.research": "Researcher",
    "team.role.doc": "Docs writer",
    "team.role.chore": "Chores",
    "team.roles.held": "{role}: {agent}",
    "team.roles.set": "Set the project's roles from the pack",
    "team.roles.notHere": "This pack names project roles ({roles}). They are set only on a project the team creates: here, set them in the project's settings if you want them.",
    "team.variables.title": "Some texts keep a placeholder",
    "team.variables.body": "The pack writes {names}. Timon fills in only the project name and slug, the team name and the agent name: these are left exactly as written.",
    "team.rolesSet": "Project roles set: {roles}.",
    "team.pipelines.title": "Pipelines",
    "team.pipelines.off": "off",
    "team.pipelines.open": "Open",
    "team.pipelines.hint": "Created without a schedule: nothing runs until you run them.",
    "export.leaves.roles": "Project roles the agents hold",
    "export.leaves.pipelines": "Pipelines created by team packs",
    "export.leaves.none": "none here"
  },
  fr: {
    title: "Import d'agents",
    intro: "Faites venir dans ce Timon les agents que vous avez d\xE9j\xE0 dans Hermes, Grok Bot, un autre outil d'agents ou un autre Timon. Vous verrez ce qui sera cr\xE9\xE9 avant que rien ne soit \xE9crit.",
    open: "Importer des agents",
    openOnboarding: "J'ai d\xE9j\xE0 des agents ailleurs : les importer",
    dialogDescription: "Choisissez d'o\xF9 viennent vos agents, v\xE9rifiez l'aper\xE7u, puis importez.",
    "closeConfirm.title": "Fermer l'import ?",
    "closeConfirm.body": "L'archive envoy\xE9e est abandonn\xE9e, et rien n'est import\xE9.",
    "closeConfirm.yes": "Fermer",
    sources: "O\xF9 sont vos agents ?",
    noSource: "Aucune source n'est encore disponible.",
    "timonSource.label": "Archive d'agents Timon (.zip)",
    "timonSource.description": "Des agents export\xE9s d'un autre Timon : Exporter sur sa page Agents, ou timon agent export.",
    "markdownSource.label": "Fichiers d'agents (Markdown)",
    "markdownSource.description": "Un fichier .md par agent : un en-t\xEAte avec son nom et sa description, puis ses instructions. Choisissez le dossier qui les contient, ou un .zip de ce dossier.",
    "yamlSource.label": "D\xE9finitions d'agents (YAML)",
    "yamlSource.description": "Un fichier agents.yaml avec une entr\xE9e par agent (role, goal, backstory), et tasks.yaml s'il y en a un. Choisissez le dossier qui les contient, ou un .zip de ce dossier.",
    pickZip: "Choisir un fichier .zip",
    folderHint: "Les fichiers d'agents sont souvent dans un dossier cach\xE9 nomm\xE9 agents, dans votre projet ou dans votre dossier personnel : choisissez le projet, ou ce dossier (activez Dossiers cach\xE9s dans l'explorateur pour le voir). Seul un administrateur de ce Timon peut lire un dossier de son ordinateur ; tout le monde peut en envoyer un .zip.",
    pickFolder: "Choisir un dossier",
    readingFolder: "Lecture du dossier\u2026",
    "folder.path": "Dossier : {path}",
    "folder.recognised": "Reconnus ({count})",
    "folder.passedOver": "Laiss\xE9s de c\xF4t\xE9 ({count})",
    "folder.passedOverItem": "{path} : {reason}",
    "folder.empty": "Ce dossier ne contient aucun des fichiers que cette source lit.",
    "folder.more": "{count} autres fichiers ne sont pas list\xE9s.",
    "folder.nothing.markdown-agents": "Aucun fichier d'agent n'a \xE9t\xE9 trouv\xE9 dans ce dossier. Ce qui \xE9tait cherch\xE9 : des fichiers Markdown (.md) qui commencent par un en-t\xEAte donnant \xE0 l'agent un nom et une description. Choisissez un autre dossier, ou le projet qui les contient.",
    "folder.nothing.yaml-agents": "Aucune d\xE9finition d'agent n'a \xE9t\xE9 trouv\xE9e dans ce dossier. Ce qui \xE9tait cherch\xE9 : un fichier nomm\xE9 agents.yaml (ou agents.yml), avec une entr\xE9e par agent. Choisissez un autre dossier, ou le projet qui le contient.",
    "folder.pickerUnavailable": "Cette version de l'application ne peut pas ouvrir l'explorateur de dossiers : choisissez plut\xF4t un .zip du dossier.",
    "folder.reason.not-agent-file": "pas d'en-t\xEAte d'agent",
    "folder.reason.skill-file": "une comp\xE9tence, pas un agent",
    "folder.reason.no-agents-file": "pas de agents.yaml \xE0 c\xF4t\xE9",
    "folder.reason.blocked": "secrets ou dossiers d'outils, jamais lus",
    "folder.reason.link": "un lien, jamais suivi",
    "folder.reason.hard-link": "un fichier \xE0 plusieurs noms, non lu",
    "folder.reason.special": "pas un fichier ordinaire",
    "folder.reason.nested-archive": "une archive, jamais ouverte",
    "folder.reason.unportable-name": "un nom impossible sur un disque Windows",
    "folder.reason.too-large": "trop volumineux pour \xEAtre lu",
    "folder.reason.skill-too-large": "une comp\xE9tence trop volumineuse pour \xEAtre lue",
    "folder.reason.case-collision": "des noms qui ne diff\xE8rent que par la casse",
    "errors.folder.not_found": "Ce dossier n'existe plus sur la machine o\xF9 tourne Timon, ou ce n'est pas un dossier.",
    "errors.folder.forbidden": "Seul un administrateur de ce Timon peut lire un dossier de son ordinateur : envoyez plut\xF4t un .zip du dossier.",
    "errors.folder.too_large": "Ce dossier contient trop de fichiers pour \xEAtre lu : choisissez le dossier qui contient les agents, pas un disque entier.",
    "errors.folder.archive_changed": "Des fichiers de ce dossier ont chang\xE9 pendant leur lecture : r\xE9essayez.",
    staging: "Envoi de l'archive\u2026",
    previewing: "Lecture de l'archive\u2026",
    applying: "Import en cours\u2026",
    "hermesSource.label": "Hermes sur la machine o\xF9 tourne Timon",
    "hermesSource.description": "Trouv\xE9 dans {label}. Choisissez les profils \xE0 faire venir : rien \xE0 exporter avant.",
    "hermesSource.profiles": "Profils Hermes",
    "hermesSource.import": "Importer depuis Hermes",
    "errors.hermes.not_found": "Hermes, ou l'un de ces profils, n'est plus sur la machine o\xF9 tourne Timon.",
    "errors.hermes.too_large": "Ce profil Hermes est trop volumineux pour \xEAtre import\xE9.",
    "errors.hermes.archive_changed": "Hermes a modifi\xE9 ses fichiers pendant leur lecture : r\xE9essayez.",
    "preview.title": "Aper\xE7u",
    "preview.archive": "Archive de {size}, conserv\xE9e jusqu'\xE0 {time}.",
    "preview.notReady": "Le moteur d'import n'est pas encore install\xE9 : l'archive est bien re\xE7ue, mais rien ne peut encore en \xEAtre lu ni import\xE9.",
    "preview.empty": "Cette archive ne contient aucun agent \xE0 importer.",
    "preview.count": "{count} agent(s) trouv\xE9(s).",
    "preview.refresh": "Mettre \xE0 jour l'aper\xE7u",
    "preview.back": "Recommencer",
    "preview.apply": "Importer {count} agent(s)",
    "preview.warnings": "\xC0 savoir avant d'importer",
    "action.create": "Nouveau",
    "action.update": "Remplace un import pr\xE9c\xE9dent",
    "action.skip": "Ignor\xE9",
    "agent.include": "Importer cet agent",
    "agent.from": "Source : {name}",
    "agent.name": "Nom dans Timon",
    "agent.role": "R\xF4le",
    "agent.project": "Projet",
    "agent.projectNone": "Sans projet (bot)",
    "agent.projectUnknown": "{slug} (absent de ce Timon)",
    "agent.cwd": "Dossier de travail",
    "agent.cwdNone": "Aucun",
    "agent.cwdMissing": "Ce dossier n'existe pas sur cette machine : choisissez-en un autre, ou laissez vide.",
    "agent.cwdSuggested": "Le dossier de la source n'existe pas ici. Celui-ci lui ressemble : {path}",
    "agent.cwdUse": "Utiliser",
    "agent.elements": "Ce qui est repris",
    "agent.routinesActive": "Garder actives les {count} routine(s) qui tournent \xE0 la source",
    "agent.routinesActiveHint": "D\xE9sactiv\xE9 par d\xE9faut : une routine active lance des t\xE2ches toute seule, \xE0 son horaire. Laissez d\xE9sactiv\xE9 pour v\xE9rifier les routines d'abord.",
    "role.research": "Recherche",
    "role.coder": "Code",
    "role.reviewer": "Relecture",
    "role.merger": "Int\xE9gration",
    "role.librarian": "Documentation",
    "role.ops": "Exploitation",
    "element.soul": "Identit\xE9 (SOUL)",
    "element.memory": "M\xE9moire",
    "element.skills": "Skills",
    "element.mcp": "Serveurs MCP",
    "element.routines": "Routines",
    "element.team": "\xC9quipe",
    elementCount: "{label} \xB7 {count}",
    "confirm.title": "Importer {count} agent(s) ?",
    "confirm.body": "Les agents sont cr\xE9\xE9s dans Timon avec ce que vous avez coch\xE9.",
    "confirm.bodyUpdate": "{updated} d'entre eux remplacent un import pr\xE9c\xE9dent du m\xEAme agent.",
    "confirm.yes": "Importer",
    "result.title": "Import termin\xE9",
    "result.created": "Cr\xE9\xE9",
    "result.updated": "Mis \xE0 jour",
    "result.skipped": "Ignor\xE9",
    "result.failed": "\xC9chec, rien n'a \xE9t\xE9 gard\xE9",
    "result.summary": "{ok} import\xE9(s), {failed} en \xE9chec.",
    "result.again": "Importer d'autres agents",
    "result.done": "Termin\xE9",
    "errors.unauthorized": "Connectez-vous pour importer des agents.",
    "errors.forbidden": "Votre compte n'a pas le droit de cr\xE9er des agents.",
    "errors.invalid": "La requ\xEAte a \xE9t\xE9 refus\xE9e comme mal form\xE9e.",
    "errors.unsupported_media_type": "Seule une archive .zip peut \xEAtre envoy\xE9e.",
    "errors.not_a_zip": "Ce fichier n'est pas une archive zip.",
    "errors.empty": "Ce fichier est vide.",
    "errors.too_large": "L'archive d\xE9passe {size} Mio.",
    "errors.too_many": "Trop d'imports sont en attente : terminez-en ou fermez-en un, puis r\xE9essayez.",
    "errors.not_found": "Cette archive a expir\xE9 ou a d\xE9j\xE0 servi : renvoyez-la.",
    "errors.archive_changed": "L'archive a chang\xE9 depuis son envoi : renvoyez-la.",
    "errors.not_implemented": "Le moteur d'import n'est pas encore install\xE9 : rien n'a \xE9t\xE9 import\xE9.",
    "errors.internal": "L'import a \xE9chou\xE9 c\xF4t\xE9 daemon.",
    "errors.network": "Le daemon n'a pas r\xE9pondu. R\xE9essayez.",
    "errors.uploadUnavailable": "L'envoi d'une archive depuis le navigateur n'est pas encore disponible dans cette version de Timon.",
    "errors.invalid_manifest": "Cette archive ne contient aucun agent lisible par Timon : v\xE9rifiez qu'il s'agit bien d'un export d'agents.",
    "otherAgentSource.label": "Grok Bot, Hermes ou un autre agent",
    "otherAgentSource.description": "Copiez le skill d'export de Timon, collez-le \xE0 l'autre agent (Hermes, Grok Bot\u2026) et demandez-lui de l'enregistrer comme skill nomm\xE9 timon-export. Demandez-lui ensuite : Export my agents for Timon, puis choisissez le .zip qu'il produit.",
    "otherAgentSource.copySkill": "Copier le skill d'export",
    "otherAgentSource.skillCopied": "Copi\xE9",
    "otherAgentSource.copyFailed": "Le skill d'export n'a pas pu \xEAtre copi\xE9 : v\xE9rifiez que vous \xEAtes connect\xE9, puis r\xE9essayez.",
    "export.open": "Exporter",
    "export.title": "Exporter des agents",
    "export.description": "Choisissez les agents \xE0 emporter vers un autre Timon. Vous obtenez un .zip \xE0 importer l\xE0-bas.",
    "export.loading": "Chargement des agents\u2026",
    "export.empty": "Il n'y a aucun agent \xE0 exporter.",
    "export.all": "Tous les agents ({count})",
    "export.secrets": "Les secrets, conversations et journaux ne sont pas dans l'archive : seulement les noms des secrets, \xE0 saisir de nouveau de l'autre c\xF4t\xE9.",
    "export.tooMany": "Une archive contient {max} agents au plus : exportez-les en plusieurs fois.",
    "export.run": "Exporter {count} agent(s)",
    "export.running": "Export en cours\u2026",
    "export.done": "{count} agent(s) export\xE9(s) : l'archive est dans vos t\xE9l\xE9chargements.",
    "export.errors.unauthorized": "Connectez-vous pour exporter des agents.",
    "export.errors.forbidden": "Votre compte n'a pas le droit de lire les agents.",
    "export.errors.invalid": "La demande a \xE9t\xE9 refus\xE9e comme mal form\xE9e.",
    "export.errors.not_found": "Un agent de la s\xE9lection n'existe plus : rouvrez la liste.",
    "export.errors.too_many": "Une archive contient 100 agents au plus : exportez-les en plusieurs fois.",
    "export.errors.too_large": "Ces agents ne tiennent pas dans une seule archive : exportez-les en plusieurs fois.",
    "export.errors.unavailable": "L'export n'est pas disponible sur ce Timon.",
    "export.errors.network": "Le daemon n'a pas r\xE9pondu. R\xE9essayez.",
    "export.one": "Exporter",
    "export.failed": "Impossible d'exporter {name}",
    "export.ok": "OK",
    openIcon: "Importer des agents",
    "errors.already_installed": "Cette \xE9quipe est d\xE9j\xE0 install\xE9e.",
    "addTeam.open": "Ajouter une \xE9quipe",
    "addTeam.fromFile": "Installer un pack d'\xE9quipe (.zip)\u2026",
    "addTeam.fromFileHint": "Ouvre Plugins, o\xF9 Installer prend le fichier",
    "addTeam.installed": "\xC9quipes d\xE9j\xE0 install\xE9es",
    "addTeam.installedHint": "Choisir un pack d'\xE9quipe activ\xE9 et l'installer",
    "team.title": "Ajouter {name}",
    "team.description": "Choisissez o\xF9 va l'\xE9quipe, v\xE9rifiez chaque agent, puis installez. Rien n'est \xE9crit avant que vous cliquiez sur Installer.",
    "team.loading": "Lecture de l'\xE9quipe\u2026",
    "team.steps": "\xC9tapes",
    "team.step.where": "O\xF9",
    "team.step.agents": "Agents",
    "team.step.done": "Termin\xE9",
    "team.where.project": "Un projet existant",
    "team.where.projectHint": "Les agents travaillent dans le dossier du projet et apparaissent dans son \xE9quipe.",
    "team.where.projectNone": "Aucun projet n'est visible pour votre compte : choisissez un autre endroit.",
    "team.where.newProject": "Un nouveau projet",
    "team.where.newProjectHint": "Nommez-le et choisissez un dossier qui existe d\xE9j\xE0 sur cette machine.",
    "team.where.name": "Nom du projet",
    "team.where.cwd": "Dossier (facultatif)",
    "team.where.cwdPlaceholder": "Un dossier qui existe d\xE9j\xE0 sur cette machine",
    "team.where.workspace": "L'espace de travail",
    "team.where.workspaceHint": "Un projet \xE0 part, sans dossier, dans l'espace de travail que vous nommez.",
    "team.where.workspaceName": "Espace de travail",
    "team.where.prefix": "Les noms prennent le pr\xE9fixe {prefix} : cette \xE9quipe ne croise jamais une autre installation du m\xEAme pack.",
    "team.cancel": "Annuler",
    "team.next": "Suivant",
    "team.back": "Retour",
    "team.memories": "Apporter les m\xE9moires des agents ({count} entr\xE9es)",
    "team.memoriesHint": "Ce que les agents de l'auteur ont appris. Activ\xE9 par d\xE9faut : R\xE9glages \u203A Import d'agents \u203A Importer les m\xE9moires par d\xE9faut.",
    "team.count": "{count} agent(s) dans le pack.",
    "team.createdOff": "Ses serveurs MCP et ses routines sont cr\xE9\xE9s \xE9teints : allumez-les dans l'agent une fois que vous les avez lus.",
    "team.refresh": "Mettre \xE0 jour l'aper\xE7u",
    "team.install": "Installer {count} agent(s)",
    "team.installed": "{name} install\xE9e : {count} agent(s)",
    "team.installedIn": "Dans {project}",
    "team.leftOut": "{count} laiss\xE9(s) de c\xF4t\xE9",
    "team.leftToDo": "Reste \xE0 faire",
    "team.todo.secret": "Fournir {secret} : {agent} en a besoin.",
    "team.todo.mcp": "Allumer les serveurs MCP de {agent} ({count}) apr\xE8s les avoir lus.",
    "team.todo.routine": "Allumer les routines de {agent} ({count}) si vous les voulez.",
    "team.todo.vault": "Ajouter au coffre",
    "team.todo.open": "Ouvrir {agent}",
    "team.nothingLeft": "Plus rien \xE0 faire : l'\xE9quipe est pr\xEAte.",
    "team.done": "Termin\xE9",
    "team.show": "Voir l'\xE9quipe",
    "team.already": "{name} est d\xE9j\xE0 install\xE9e : l'activer de nouveau n'installe rien.",
    "team.another": "Installer dans un autre projet",
    "team.retry": "R\xE9essayer",
    "team.errors.unavailable": "Le pack d'\xE9quipe ne peut pas \xEAtre lu pour l'instant. V\xE9rifiez qu'il est toujours activ\xE9, puis r\xE9essayez.",
    "export.kind": "Quoi exporter",
    "export.kind.archive": "Archive d'agents",
    "export.kind.pack": "Pack d'\xE9quipe",
    "export.packDescription": "Choisissez les agents \xE0 mettre dans un pack d'\xE9quipe. Vous obtenez un .zip qui s'installe comme un plugin.",
    "export.pack.name": "Nom du pack",
    "export.pack.version": "Version",
    "export.pack.invalid": "Donnez au pack un nom d'au moins 3 lettres ou chiffres, et une version comme 1.0.0.",
    "export.leaves.title": "Ce qui quitte cette machine",
    "export.leaves.included": "Inclus",
    "export.leaves.never": "Jamais",
    "export.leaves.base": "Identit\xE9 (SOUL.md), instructions, comp\xE9tences en texte, r\xF4les",
    "export.leaves.paths": "Dossiers de travail et chemins absolus",
    "export.leaves.history": "Historique des conversations",
    "export.leaves.memories": "M\xE9moires",
    "export.leaves.memoriesHint": "par d\xE9faut selon les R\xE9glages",
    "export.leaves.docs": "USER.md et documents d'identit\xE9 autres que SOUL.md",
    "export.leaves.secretNames": "Noms des secrets qu'utilisent les agents",
    "export.leaves.footer": "Les valeurs des secrets ne partent jamais. Le pack n'est pas sign\xE9 : signez-le avec la commande timon plugin sign avant de le partager largement.",
    "export.leaves.scrubbed": "Remplac\xE9s dans les textes : {paths} chemin(s), {emails} adresse(s) e-mail, {tokens} jeton(s).",
    "export.leaves.loading": "V\xE9rification du contenu du pack\u2026",
    "export.pack.run": "Exporter {count} agent(s) en pack",
    "export.pack.done": "Pack d'\xE9quipe export\xE9 : {file} est dans vos t\xE9l\xE9chargements.",
    "team.role.code": "Codeur",
    "team.role.review": "Relecteur",
    "team.role.merge": "Int\xE9grateur",
    "team.role.research": "Recherche",
    "team.role.doc": "Documentation",
    "team.role.chore": "T\xE2ches diverses",
    "team.roles.held": "{role} : {agent}",
    "team.roles.set": "Attribuer les r\xF4les du projet selon le pack",
    "team.roles.notHere": "Ce pack nomme des r\xF4les de projet ({roles}). Ils ne sont attribu\xE9s que dans un projet cr\xE9\xE9 par l'\xE9quipe : ici, attribuez-les dans les r\xE9glages du projet si vous le souhaitez.",
    "team.variables.title": "Certains textes gardent un espace r\xE9serv\xE9",
    "team.variables.body": "Le pack \xE9crit {names}. Timon ne remplit que le nom et l'identifiant du projet, le nom de l'\xE9quipe et le nom de l'agent : ceux-ci restent tels qu'\xE9crits.",
    "team.rolesSet": "R\xF4les du projet attribu\xE9s : {roles}.",
    "team.pipelines.title": "Pipelines",
    "team.pipelines.off": "arr\xEAt\xE9",
    "team.pipelines.open": "Ouvrir",
    "team.pipelines.hint": "Cr\xE9\xE9s sans planification : rien ne s'ex\xE9cute tant que vous ne les lancez pas.",
    "export.leaves.roles": "R\xF4les de projet tenus par les agents",
    "export.leaves.pipelines": "Pipelines cr\xE9\xE9s par des packs d'\xE9quipe",
    "export.leaves.none": "aucun ici"
  },
  "zh-CN": {
    title: "\u667A\u80FD\u4F53\u5BFC\u5165",
    intro: "\u5C06 Hermes\u3001Grok Bot\u3001\u5176\u4ED6\u667A\u80FD\u4F53\u5DE5\u5177\u6216\u53E6\u4E00\u4E2A Timon \u4E2D\u5DF2\u6709\u7684\u667A\u80FD\u4F53\u5BFC\u5165\u6B64 Timon\u3002\u5199\u5165\u4EFB\u4F55\u6570\u636E\u4E4B\u524D\uFF0C\u4F60\u53EF\u4EE5\u5148\u9884\u89C8\u5C06\u521B\u5EFA\u7684\u5185\u5BB9\u3002",
    open: "\u5BFC\u5165\u667A\u80FD\u4F53",
    openOnboarding: "\u6211\u5DF2\u6709\u5176\u4ED6\u667A\u80FD\u4F53\uFF0C\u7ACB\u5373\u5BFC\u5165",
    dialogDescription: "\u9009\u62E9\u667A\u80FD\u4F53\u7684\u6765\u6E90\uFF0C\u786E\u8BA4\u9884\u89C8\u5185\u5BB9\u540E\u518D\u5BFC\u5165\u3002",
    "closeConfirm.title": "\u5173\u95ED\u5BFC\u5165\uFF1F",
    "closeConfirm.body": "\u5DF2\u4E0A\u4F20\u7684\u538B\u7F29\u5305\u5C06\u88AB\u4E22\u5F03\uFF0C\u4E0D\u4F1A\u5BFC\u5165\u4EFB\u4F55\u5185\u5BB9\u3002",
    "closeConfirm.yes": "\u5173\u95ED",
    sources: "\u4F60\u7684\u667A\u80FD\u4F53\u5728\u54EA\u91CC\uFF1F",
    noSource: "\u6682\u65E0\u53EF\u7528\u6765\u6E90\u3002",
    "timonSource.label": "Timon \u667A\u80FD\u4F53\u538B\u7F29\u5305\uFF08.zip\uFF09",
    "timonSource.description": "\u4ECE\u53E6\u4E00\u4E2A Timon \u5BFC\u51FA\u7684\u667A\u80FD\u4F53\uFF1A\u5728\u5176\u667A\u80FD\u4F53\u9875\u9762\u9009\u62E9\u300C\u5BFC\u51FA\u300D\uFF0C\u6216\u8FD0\u884C timon agent export\u3002",
    "markdownSource.label": "\u667A\u80FD\u4F53\u6587\u4EF6\uFF08Markdown\uFF09",
    "markdownSource.description": "\u6BCF\u4E2A\u667A\u80FD\u4F53\u4E00\u4E2A .md \u6587\u4EF6\uFF1A\u6587\u4EF6\u5934\u5199\u660E\u540D\u79F0\u548C\u63CF\u8FF0\uFF0C\u4E0B\u9762\u662F\u5B83\u7684\u6307\u4EE4\u3002\u8BF7\u9009\u62E9\u5305\u542B\u8FD9\u4E9B\u6587\u4EF6\u7684\u6587\u4EF6\u5939\uFF0C\u6216\u8BE5\u6587\u4EF6\u5939\u7684 .zip\u3002",
    "yamlSource.label": "\u667A\u80FD\u4F53\u5B9A\u4E49\uFF08YAML\uFF09",
    "yamlSource.description": "\u4E00\u4E2A agents.yaml \u6587\u4EF6\uFF0C\u6BCF\u4E2A\u667A\u80FD\u4F53\u4E00\u9879\uFF08role\u3001goal\u3001backstory\uFF09\uFF0C\u5982\u6709 tasks.yaml \u4E5F\u4E00\u5E76\u5305\u542B\u3002\u8BF7\u9009\u62E9\u5305\u542B\u8FD9\u4E9B\u6587\u4EF6\u7684\u6587\u4EF6\u5939\uFF0C\u6216\u8BE5\u6587\u4EF6\u5939\u7684 .zip\u3002",
    pickZip: "\u9009\u62E9 .zip \u6587\u4EF6",
    folderHint: "\u667A\u80FD\u4F53\u6587\u4EF6\u901A\u5E38\u4F4D\u4E8E\u9879\u76EE\u6216\u4E2A\u4EBA\u4E3B\u6587\u4EF6\u5939\u4E2D\u4E00\u4E2A\u540D\u4E3A agents \u7684\u9690\u85CF\u6587\u4EF6\u5939\u91CC\uFF1A\u8BF7\u9009\u62E9\u8BE5\u9879\u76EE\uFF0C\u6216\u90A3\u4E2A\u6587\u4EF6\u5939\uFF08\u5728\u6D4F\u89C8\u5668\u4E2D\u6253\u5F00\u201C\u663E\u793A\u9690\u85CF\u6587\u4EF6\u5939\u201D\u5373\u53EF\u770B\u5230\uFF09\u3002\u53EA\u6709\u6B64 Timon \u7684\u7BA1\u7406\u5458\u624D\u80FD\u8BFB\u53D6\u5176\u8BA1\u7B97\u673A\u4E0A\u7684\u6587\u4EF6\u5939\uFF1B\u4EFB\u4F55\u4EBA\u90FD\u53EF\u4EE5\u53D1\u9001\u8BE5\u6587\u4EF6\u5939\u7684 .zip\u3002",
    pickFolder: "\u9009\u62E9\u6587\u4EF6\u5939",
    readingFolder: "\u6B63\u5728\u8BFB\u53D6\u6587\u4EF6\u5939\u2026",
    "folder.path": "\u6587\u4EF6\u5939\uFF1A{path}",
    "folder.recognised": "\u5DF2\u8BC6\u522B\uFF08{count}\uFF09",
    "folder.passedOver": "\u5DF2\u8DF3\u8FC7\uFF08{count}\uFF09",
    "folder.passedOverItem": "{path}\uFF1A{reason}",
    "folder.empty": "\u6B64\u6587\u4EF6\u5939\u4E2D\u6CA1\u6709\u8BE5\u6765\u6E90\u53EF\u8BFB\u53D6\u7684\u6587\u4EF6\u3002",
    "folder.more": "\u53E6\u6709 {count} \u4E2A\u6587\u4EF6\u672A\u5217\u51FA\u3002",
    "folder.nothing.markdown-agents": "\u5728\u6B64\u6587\u4EF6\u5939\u4E2D\u672A\u627E\u5230\u667A\u80FD\u4F53\u6587\u4EF6\u3002\u67E5\u627E\u7684\u662F\uFF1A\u4EE5\u6587\u4EF6\u5934\u5199\u660E\u667A\u80FD\u4F53\u540D\u79F0\u548C\u63CF\u8FF0\u7684 Markdown \u6587\u4EF6\uFF08.md\uFF09\u3002\u8BF7\u9009\u62E9\u5176\u4ED6\u6587\u4EF6\u5939\uFF0C\u6216\u5305\u542B\u8FD9\u4E9B\u6587\u4EF6\u7684\u9879\u76EE\u3002",
    "folder.nothing.yaml-agents": "\u5728\u6B64\u6587\u4EF6\u5939\u4E2D\u672A\u627E\u5230\u667A\u80FD\u4F53\u5B9A\u4E49\u3002\u67E5\u627E\u7684\u662F\uFF1A\u540D\u4E3A agents.yaml\uFF08\u6216 agents.yml\uFF09\u7684\u6587\u4EF6\uFF0C\u6BCF\u4E2A\u667A\u80FD\u4F53\u4E00\u9879\u3002\u8BF7\u9009\u62E9\u5176\u4ED6\u6587\u4EF6\u5939\uFF0C\u6216\u5305\u542B\u8BE5\u6587\u4EF6\u7684\u9879\u76EE\u3002",
    "folder.pickerUnavailable": "\u6B64\u7248\u672C\u7684\u5E94\u7528\u65E0\u6CD5\u6253\u5F00\u6587\u4EF6\u5939\u6D4F\u89C8\u5668\uFF1A\u8BF7\u6539\u4E3A\u9009\u62E9\u8BE5\u6587\u4EF6\u5939\u7684 .zip\u3002",
    "folder.reason.not-agent-file": "\u6CA1\u6709\u667A\u80FD\u4F53\u6587\u4EF6\u5934",
    "folder.reason.skill-file": "\u662F\u6280\u80FD\uFF0C\u4E0D\u662F\u667A\u80FD\u4F53",
    "folder.reason.no-agents-file": "\u65C1\u8FB9\u6CA1\u6709 agents.yaml",
    "folder.reason.blocked": "\u5BC6\u94A5\u6216\u5DE5\u5177\u6587\u4EF6\u5939\uFF0C\u4ECE\u4E0D\u8BFB\u53D6",
    "folder.reason.link": "\u94FE\u63A5\uFF0C\u4ECE\u4E0D\u8DDF\u968F",
    "folder.reason.hard-link": "\u6709\u591A\u4E2A\u540D\u79F0\u7684\u6587\u4EF6\uFF0C\u672A\u8BFB\u53D6",
    "folder.reason.special": "\u4E0D\u662F\u666E\u901A\u6587\u4EF6",
    "folder.reason.nested-archive": "\u538B\u7F29\u5305\uFF0C\u4ECE\u4E0D\u6253\u5F00",
    "folder.reason.unportable-name": "Windows \u78C1\u76D8\u65E0\u6CD5\u4FDD\u5B58\u7684\u540D\u79F0",
    "folder.reason.too-large": "\u592A\u5927\uFF0C\u65E0\u6CD5\u8BFB\u53D6",
    "folder.reason.skill-too-large": "\u6280\u80FD\u592A\u5927\uFF0C\u65E0\u6CD5\u8BFB\u53D6",
    "folder.reason.case-collision": "\u4EC5\u5927\u5C0F\u5199\u4E0D\u540C\u7684\u540D\u79F0",
    "errors.folder.not_found": "\u6B64\u6587\u4EF6\u5939\u5728\u8FD0\u884C Timon \u7684\u673A\u5668\u4E0A\u5DF2\u4E0D\u5B58\u5728\uFF0C\u6216\u4E0D\u662F\u6587\u4EF6\u5939\u3002",
    "errors.folder.forbidden": "\u53EA\u6709\u6B64 Timon \u7684\u7BA1\u7406\u5458\u624D\u80FD\u8BFB\u53D6\u5176\u8BA1\u7B97\u673A\u4E0A\u7684\u6587\u4EF6\u5939\uFF1A\u8BF7\u6539\u4E3A\u53D1\u9001\u8BE5\u6587\u4EF6\u5939\u7684 .zip\u3002",
    "errors.folder.too_large": "\u6B64\u6587\u4EF6\u5939\u4E2D\u7684\u6587\u4EF6\u592A\u591A\uFF0C\u65E0\u6CD5\u8BFB\u53D6\uFF1A\u8BF7\u9009\u62E9\u5305\u542B\u667A\u80FD\u4F53\u7684\u6587\u4EF6\u5939\uFF0C\u800C\u4E0D\u662F\u6574\u4E2A\u78C1\u76D8\u3002",
    "errors.folder.archive_changed": "\u8BFB\u53D6\u8FC7\u7A0B\u4E2D\u6B64\u6587\u4EF6\u5939\u7684\u6587\u4EF6\u53D1\u751F\u4E86\u53D8\u5316\uFF0C\u8BF7\u91CD\u8BD5\u3002",
    staging: "\u6B63\u5728\u4E0A\u4F20\u538B\u7F29\u5305\u2026",
    previewing: "\u6B63\u5728\u8BFB\u53D6\u538B\u7F29\u5305\u2026",
    applying: "\u6B63\u5728\u5BFC\u5165\u2026",
    "hermesSource.label": "\u8FD0\u884C Timon \u7684\u673A\u5668\u4E0A\u7684 Hermes",
    "hermesSource.description": "\u5728 {label} \u4E2D\u627E\u5230\u3002\u9009\u62E9\u8981\u5BFC\u5165\u7684\u914D\u7F6E\uFF0C\u65E0\u9700\u5148\u5BFC\u51FA\u3002",
    "hermesSource.profiles": "Hermes \u914D\u7F6E",
    "hermesSource.import": "\u4ECE Hermes \u5BFC\u5165",
    "errors.hermes.not_found": "\u8FD0\u884C Timon \u7684\u673A\u5668\u4E0A\u5DF2\u627E\u4E0D\u5230 Hermes \u6216\u5176\u4E2D\u4E00\u9879\u914D\u7F6E\u3002",
    "errors.hermes.too_large": "\u6B64 Hermes \u914D\u7F6E\u8FC7\u5927\uFF0C\u65E0\u6CD5\u5BFC\u5165\u3002",
    "errors.hermes.archive_changed": "\u8BFB\u53D6\u8FC7\u7A0B\u4E2D Hermes \u6587\u4EF6\u53D1\u751F\u4E86\u53D8\u5316\uFF0C\u8BF7\u91CD\u8BD5\u3002",
    "preview.title": "\u9884\u89C8",
    "preview.archive": "\u538B\u7F29\u5305\u5927\u5C0F\u4E3A {size}\uFF0C\u4FDD\u7559\u81F3 {time}\u3002",
    "preview.notReady": "\u5BFC\u5165\u5F15\u64CE\u5C1A\u672A\u5B89\u88C5\u3002\u5DF2\u6536\u5230\u538B\u7F29\u5305\uFF0C\u4F46\u6682\u65F6\u65E0\u6CD5\u8BFB\u53D6\u6216\u5BFC\u5165\u5176\u4E2D\u7684\u5185\u5BB9\u3002",
    "preview.empty": "\u6B64\u538B\u7F29\u5305\u4E2D\u6CA1\u6709\u53EF\u5BFC\u5165\u7684\u667A\u80FD\u4F53\u3002",
    "preview.count": "\u627E\u5230 {count} \u4E2A\u667A\u80FD\u4F53\u3002",
    "preview.refresh": "\u5237\u65B0\u9884\u89C8",
    "preview.back": "\u91CD\u65B0\u5F00\u59CB",
    "preview.apply": "\u5BFC\u5165 {count} \u4E2A\u667A\u80FD\u4F53",
    "preview.warnings": "\u5BFC\u5165\u524D\u987B\u77E5",
    "action.create": "\u65B0\u5EFA",
    "action.update": "\u66FF\u6362\u5148\u524D\u5BFC\u5165\u7684\u7248\u672C",
    "action.skip": "\u8DF3\u8FC7",
    "agent.include": "\u5BFC\u5165\u6B64\u667A\u80FD\u4F53",
    "agent.from": "\u6765\u6E90\uFF1A{name}",
    "agent.name": "\u5728 Timon \u4E2D\u7684\u540D\u79F0",
    "agent.role": "\u89D2\u8272",
    "agent.project": "\u9879\u76EE",
    "agent.projectNone": "\u65E0\u9879\u76EE\uFF08\u673A\u5668\u4EBA\uFF09",
    "agent.projectUnknown": "{slug}\uFF08\u6B64 Timon \u4E2D\u4E0D\u5B58\u5728\uFF09",
    "agent.cwd": "\u5DE5\u4F5C\u76EE\u5F55",
    "agent.cwdNone": "\u65E0",
    "agent.cwdMissing": "\u6B64\u76EE\u5F55\u5728\u8FD9\u53F0\u673A\u5668\u4E0A\u4E0D\u5B58\u5728\u3002\u8BF7\u9009\u62E9\u5176\u4ED6\u76EE\u5F55\uFF0C\u6216\u7559\u7A7A\u3002",
    "agent.cwdSuggested": "\u6765\u6E90\u4E2D\u7684\u76EE\u5F55\u5728\u6B64\u5904\u4E0D\u5B58\u5728\u3002\u627E\u5230\u4E00\u4E2A\u76F8\u4F3C\u7684\u76EE\u5F55\uFF1A{path}",
    "agent.cwdUse": "\u4F7F\u7528\u6B64\u76EE\u5F55",
    "agent.elements": "\u8981\u5BFC\u5165\u7684\u5185\u5BB9",
    "agent.routinesActive": "\u4FDD\u7559\u6765\u6E90\u4E2D {count} \u4E2A\u5DF2\u542F\u7528\u7684\u4F8B\u884C\u4EFB\u52A1\u7684\u542F\u7528\u72B6\u6001",
    "agent.routinesActiveHint": "\u9ED8\u8BA4\u5173\u95ED\u3002\u542F\u7528\u7684\u4F8B\u884C\u4EFB\u52A1\u4F1A\u6309\u8BA1\u5212\u81EA\u52A8\u542F\u52A8\u4EFB\u52A1\u3002\u5982\u679C\u60F3\u5148\u68C0\u67E5\u4F8B\u884C\u4EFB\u52A1\uFF0C\u8BF7\u4FDD\u6301\u5173\u95ED\u3002",
    "role.research": "\u7814\u7A76",
    "role.coder": "\u7F16\u7A0B",
    "role.reviewer": "\u5BA1\u67E5",
    "role.merger": "\u5408\u5E76",
    "role.librarian": "\u6587\u6863",
    "role.ops": "\u8FD0\u7EF4",
    "element.soul": "\u8EAB\u4EFD\uFF08SOUL\uFF09",
    "element.memory": "\u8BB0\u5FC6",
    "element.skills": "\u6280\u80FD",
    "element.mcp": "MCP \u670D\u52A1\u5668",
    "element.routines": "\u4F8B\u884C\u4EFB\u52A1",
    "element.team": "\u56E2\u961F",
    elementCount: "{label} \xB7 {count}",
    "confirm.title": "\u5BFC\u5165 {count} \u4E2A\u667A\u80FD\u4F53\uFF1F",
    "confirm.body": "Timon \u5C06\u4F7F\u7528\u4F60\u9009\u62E9\u7684\u5185\u5BB9\u521B\u5EFA\u667A\u80FD\u4F53\u3002",
    "confirm.bodyUpdate": "\u5176\u4E2D {updated} \u4E2A\u5C06\u66FF\u6362\u540C\u4E00\u667A\u80FD\u4F53\u5148\u524D\u5BFC\u5165\u7684\u7248\u672C\u3002",
    "confirm.yes": "\u5BFC\u5165",
    "result.title": "\u5BFC\u5165\u5B8C\u6210",
    "result.created": "\u5DF2\u521B\u5EFA",
    "result.updated": "\u5DF2\u66F4\u65B0",
    "result.skipped": "\u5DF2\u8DF3\u8FC7",
    "result.failed": "\u5BFC\u5165\u5931\u8D25\uFF0C\u672A\u4FDD\u7559\u4EFB\u4F55\u5185\u5BB9",
    "result.summary": "\u6210\u529F\u5BFC\u5165 {ok} \u4E2A\uFF0C\u5931\u8D25 {failed} \u4E2A\u3002",
    "result.again": "\u5BFC\u5165\u66F4\u591A\u667A\u80FD\u4F53",
    "result.done": "\u5B8C\u6210",
    "errors.unauthorized": "\u8BF7\u767B\u5F55\u540E\u5BFC\u5165\u667A\u80FD\u4F53\u3002",
    "errors.forbidden": "\u4F60\u7684\u8D26\u53F7\u65E0\u6743\u521B\u5EFA\u667A\u80FD\u4F53\u3002",
    "errors.invalid": "\u8BF7\u6C42\u683C\u5F0F\u4E0D\u6B63\u786E\uFF0C\u5DF2\u88AB\u62D2\u7EDD\u3002",
    "errors.unsupported_media_type": "\u53EA\u80FD\u4E0A\u4F20 .zip \u538B\u7F29\u5305\u3002",
    "errors.not_a_zip": "\u6B64\u6587\u4EF6\u4E0D\u662F ZIP \u538B\u7F29\u5305\u3002",
    "errors.empty": "\u6B64\u6587\u4EF6\u4E3A\u7A7A\u3002",
    "errors.too_large": "\u538B\u7F29\u5305\u5927\u5C0F\u8D85\u8FC7 {size} MiB\u3002",
    "errors.too_many": "\u5F85\u5904\u7406\u7684\u5BFC\u5165\u8FC7\u591A\u3002\u8BF7\u5B8C\u6210\u6216\u5173\u95ED\u4E00\u4E2A\u5BFC\u5165\u540E\u91CD\u8BD5\u3002",
    "errors.not_found": "\u6B64\u538B\u7F29\u5305\u5DF2\u8FC7\u671F\u6216\u5DF2\u4F7F\u7528\uFF0C\u8BF7\u91CD\u65B0\u4E0A\u4F20\u3002",
    "errors.archive_changed": "\u538B\u7F29\u5305\u5728\u4E0A\u4F20\u540E\u53D1\u751F\u4E86\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u4E0A\u4F20\u3002",
    "errors.not_implemented": "\u5BFC\u5165\u5F15\u64CE\u5C1A\u672A\u5B89\u88C5\uFF0C\u672A\u5BFC\u5165\u4EFB\u4F55\u5185\u5BB9\u3002",
    "errors.internal": "\u540E\u53F0\u670D\u52A1\u672A\u80FD\u5B8C\u6210\u5BFC\u5165\u3002",
    "errors.network": "\u540E\u53F0\u670D\u52A1\u65E0\u54CD\u5E94\uFF0C\u8BF7\u91CD\u8BD5\u3002",
    "errors.uploadUnavailable": "\u6B64\u7248\u672C\u7684 Timon \u6682\u4E0D\u652F\u6301\u901A\u8FC7\u6D4F\u89C8\u5668\u4E0A\u4F20\u538B\u7F29\u5305\u3002",
    "errors.invalid_manifest": "\u6B64\u538B\u7F29\u5305\u4E2D\u6CA1\u6709 Timon \u80FD\u8BFB\u53D6\u7684\u667A\u80FD\u4F53\u3002\u8BF7\u786E\u8BA4\u5B83\u662F\u5BFC\u51FA\u7684\u667A\u80FD\u4F53\u538B\u7F29\u5305\u3002",
    "otherAgentSource.label": "Grok Bot\u3001Hermes \u6216\u5176\u4ED6\u667A\u80FD\u4F53",
    "otherAgentSource.description": "\u590D\u5236 Timon \u7684\u5BFC\u51FA\u6280\u80FD\u5E76\u7C98\u8D34\u7ED9\u53E6\u4E00\u4E2A\u667A\u80FD\u4F53\uFF08Hermes\u3001Grok Bot \u7B49\uFF09\uFF0C\u8BA9\u5B83\u5C06\u5185\u5BB9\u4FDD\u5B58\u4E3A\u540D\u4E3A timon-export \u7684\u6280\u80FD\u3002\u7136\u540E\u5BF9\u5B83\u8BF4\uFF1A\u300C\u5BFC\u51FA\u6211\u7684\u667A\u80FD\u4F53\u4F9B Timon \u4F7F\u7528\u300D\uFF0C\u518D\u9009\u62E9\u5B83\u751F\u6210\u7684 .zip \u6587\u4EF6\u3002",
    "otherAgentSource.copySkill": "\u590D\u5236\u5BFC\u51FA\u6280\u80FD",
    "otherAgentSource.skillCopied": "\u5DF2\u590D\u5236",
    "otherAgentSource.copyFailed": "\u65E0\u6CD5\u590D\u5236\u5BFC\u51FA\u6280\u80FD\u3002\u8BF7\u786E\u8BA4\u5DF2\u767B\u5F55\u540E\u91CD\u8BD5\u3002",
    "export.open": "\u5BFC\u51FA",
    "export.title": "\u5BFC\u51FA\u667A\u80FD\u4F53",
    "export.description": "\u9009\u62E9\u8981\u8F6C\u79FB\u5230\u53E6\u4E00\u4E2A Timon \u7684\u667A\u80FD\u4F53\u3002\u5BFC\u51FA\u7684 .zip \u6587\u4EF6\u53EF\u5728\u76EE\u6807 Timon \u4E2D\u5BFC\u5165\u3002",
    "export.loading": "\u6B63\u5728\u52A0\u8F7D\u667A\u80FD\u4F53\u2026",
    "export.empty": "\u6CA1\u6709\u53EF\u5BFC\u51FA\u7684\u667A\u80FD\u4F53\u3002",
    "export.all": "\u6240\u6709\u667A\u80FD\u4F53\uFF08{count} \u4E2A\uFF09",
    "export.secrets": "\u538B\u7F29\u5305\u4E0D\u5305\u542B\u5BC6\u94A5\u503C\u3001\u5BF9\u8BDD\u6216\u65E5\u5FD7\uFF0C\u4EC5\u4FDD\u7559\u5BC6\u94A5\u540D\u79F0\u3002\u8BF7\u5728\u76EE\u6807 Timon \u4E2D\u91CD\u65B0\u8F93\u5165\u5BC6\u94A5\u503C\u3002",
    "export.tooMany": "\u6BCF\u4E2A\u538B\u7F29\u5305\u6700\u591A\u5305\u542B {max} \u4E2A\u667A\u80FD\u4F53\uFF0C\u8BF7\u5206\u6279\u5BFC\u51FA\u3002",
    "export.run": "\u5BFC\u51FA {count} \u4E2A\u667A\u80FD\u4F53",
    "export.running": "\u6B63\u5728\u5BFC\u51FA\u2026",
    "export.done": "\u5DF2\u5BFC\u51FA {count} \u4E2A\u667A\u80FD\u4F53\uFF0C\u53EF\u5728\u4E0B\u8F7D\u5185\u5BB9\u4E2D\u627E\u5230\u538B\u7F29\u5305\u3002",
    "export.errors.unauthorized": "\u8BF7\u767B\u5F55\u540E\u5BFC\u51FA\u667A\u80FD\u4F53\u3002",
    "export.errors.forbidden": "\u4F60\u7684\u8D26\u53F7\u65E0\u6743\u8BFB\u53D6\u667A\u80FD\u4F53\u3002",
    "export.errors.invalid": "\u8BF7\u6C42\u683C\u5F0F\u4E0D\u6B63\u786E\uFF0C\u5DF2\u88AB\u62D2\u7EDD\u3002",
    "export.errors.not_found": "\u6240\u9009\u7684\u67D0\u4E2A\u667A\u80FD\u4F53\u5DF2\u4E0D\u5B58\u5728\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u5217\u8868\u3002",
    "export.errors.too_many": "\u6BCF\u4E2A\u538B\u7F29\u5305\u6700\u591A\u5305\u542B 100 \u4E2A\u667A\u80FD\u4F53\uFF0C\u8BF7\u5206\u6279\u5BFC\u51FA\u3002",
    "export.errors.too_large": "\u8FD9\u4E9B\u667A\u80FD\u4F53\u65E0\u6CD5\u653E\u5165\u540C\u4E00\u4E2A\u538B\u7F29\u5305\uFF0C\u8BF7\u5206\u6279\u5BFC\u51FA\u3002",
    "export.errors.unavailable": "\u6B64 Timon \u5B9E\u4F8B\u4E0D\u652F\u6301\u5BFC\u51FA\u3002",
    "export.errors.network": "\u540E\u53F0\u670D\u52A1\u65E0\u54CD\u5E94\uFF0C\u8BF7\u91CD\u8BD5\u3002",
    "export.one": "\u5BFC\u51FA",
    "export.failed": "\u65E0\u6CD5\u5BFC\u51FA {name}",
    "export.ok": "\u786E\u5B9A",
    openIcon: "\u5BFC\u5165\u667A\u80FD\u4F53",
    "errors.already_installed": "\u8BE5\u56E2\u961F\u5DF2\u5B89\u88C5\u3002",
    "addTeam.open": "\u6DFB\u52A0\u56E2\u961F",
    "addTeam.fromFile": "\u5B89\u88C5\u56E2\u961F\u5305\uFF08.zip\uFF09\u2026",
    "addTeam.fromFileHint": "\u6253\u5F00\u63D2\u4EF6\u9875\u9762\uFF0C\u5728\u201C\u5B89\u88C5\u201D\u4E2D\u9009\u62E9\u6587\u4EF6",
    "addTeam.installed": "\u5DF2\u5B89\u88C5\u7684\u56E2\u961F",
    "addTeam.installedHint": "\u9009\u62E9\u4E00\u4E2A\u5DF2\u542F\u7528\u7684\u56E2\u961F\u5305\u5E76\u5B89\u88C5",
    "team.title": "\u6DFB\u52A0 {name}",
    "team.description": "\u9009\u62E9\u56E2\u961F\u7684\u4F4D\u7F6E\uFF0C\u68C0\u67E5\u6BCF\u4E2A\u667A\u80FD\u4F53\uFF0C\u7136\u540E\u5B89\u88C5\u3002\u70B9\u51FB\u201C\u5B89\u88C5\u201D\u4E4B\u524D\u4E0D\u4F1A\u5199\u5165\u4EFB\u4F55\u5185\u5BB9\u3002",
    "team.loading": "\u6B63\u5728\u8BFB\u53D6\u56E2\u961F\u2026",
    "team.steps": "\u6B65\u9AA4",
    "team.step.where": "\u4F4D\u7F6E",
    "team.step.agents": "\u667A\u80FD\u4F53",
    "team.step.done": "\u5B8C\u6210",
    "team.where.project": "\u73B0\u6709\u9879\u76EE",
    "team.where.projectHint": "\u667A\u80FD\u4F53\u5728\u9879\u76EE\u6587\u4EF6\u5939\u4E2D\u5DE5\u4F5C\uFF0C\u5E76\u51FA\u73B0\u5728\u9879\u76EE\u56E2\u961F\u4E2D\u3002",
    "team.where.projectNone": "\u60A8\u7684\u8D26\u6237\u770B\u4E0D\u5230\u4EFB\u4F55\u9879\u76EE\uFF1A\u8BF7\u9009\u62E9\u5176\u4ED6\u4F4D\u7F6E\u3002",
    "team.where.newProject": "\u65B0\u9879\u76EE",
    "team.where.newProjectHint": "\u4E3A\u5B83\u547D\u540D\uFF0C\u5E76\u9009\u62E9\u672C\u673A\u4E0A\u5DF2\u5B58\u5728\u7684\u6587\u4EF6\u5939\u3002",
    "team.where.name": "\u9879\u76EE\u540D\u79F0",
    "team.where.cwd": "\u6587\u4EF6\u5939\uFF08\u53EF\u9009\uFF09",
    "team.where.cwdPlaceholder": "\u672C\u673A\u4E0A\u5DF2\u5B58\u5728\u7684\u6587\u4EF6\u5939",
    "team.where.workspace": "\u5DE5\u4F5C\u533A",
    "team.where.workspaceHint": "\u5728\u60A8\u6307\u5B9A\u7684\u5DE5\u4F5C\u533A\u4E2D\u521B\u5EFA\u4E00\u4E2A\u72EC\u7ACB\u9879\u76EE\uFF0C\u4E0D\u5E26\u6587\u4EF6\u5939\u3002",
    "team.where.workspaceName": "\u5DE5\u4F5C\u533A",
    "team.where.prefix": "\u540D\u79F0\u4F1A\u52A0\u4E0A\u524D\u7F00 {prefix}\uFF0C\u56E0\u6B64\u8BE5\u56E2\u961F\u4E0D\u4F1A\u4E0E\u540C\u4E00\u56E2\u961F\u5305\u7684\u5176\u4ED6\u5B89\u88C5\u51B2\u7A81\u3002",
    "team.cancel": "\u53D6\u6D88",
    "team.next": "\u4E0B\u4E00\u6B65",
    "team.back": "\u8FD4\u56DE",
    "team.memories": "\u5E26\u4E0A\u667A\u80FD\u4F53\u7684\u8BB0\u5FC6\uFF08{count} \u6761\uFF09",
    "team.memoriesHint": "\u4F5C\u8005\u7684\u667A\u80FD\u4F53\u5B66\u5230\u7684\u5185\u5BB9\u3002\u9ED8\u8BA4\u5F00\u542F\uFF1A\u8BBE\u7F6E \u203A \u667A\u80FD\u4F53\u5BFC\u5165 \u203A \u9ED8\u8BA4\u5BFC\u5165\u8BB0\u5FC6\u3002",
    "team.count": "\u56E2\u961F\u5305\u4E2D\u6709 {count} \u4E2A\u667A\u80FD\u4F53\u3002",
    "team.createdOff": "\u5176 MCP \u670D\u52A1\u5668\u548C\u4F8B\u884C\u4EFB\u52A1\u521B\u5EFA\u540E\u5904\u4E8E\u5173\u95ED\u72B6\u6001\uFF1A\u9605\u8BFB\u540E\u53EF\u5728\u667A\u80FD\u4F53\u4E2D\u5F00\u542F\u3002",
    "team.refresh": "\u66F4\u65B0\u9884\u89C8",
    "team.install": "\u5B89\u88C5 {count} \u4E2A\u667A\u80FD\u4F53",
    "team.installed": "{name} \u5DF2\u5B89\u88C5\uFF1A{count} \u4E2A\u667A\u80FD\u4F53",
    "team.installedIn": "\u4F4D\u4E8E {project}",
    "team.leftOut": "{count} \u4E2A\u672A\u5B89\u88C5",
    "team.leftToDo": "\u5F85\u529E\u4E8B\u9879",
    "team.todo.secret": "\u63D0\u4F9B {secret}\uFF1A{agent} \u9700\u8981\u5B83\u3002",
    "team.todo.mcp": "\u9605\u8BFB\u540E\u5F00\u542F {agent} \u7684 MCP \u670D\u52A1\u5668\uFF08{count} \u4E2A\uFF09\u3002",
    "team.todo.routine": "\u5982\u6709\u9700\u8981\uFF0C\u5F00\u542F {agent} \u7684\u4F8B\u884C\u4EFB\u52A1\uFF08{count} \u4E2A\uFF09\u3002",
    "team.todo.vault": "\u6DFB\u52A0\u5230\u4FDD\u9669\u5E93",
    "team.todo.open": "\u6253\u5F00 {agent}",
    "team.nothingLeft": "\u6CA1\u6709\u5F85\u529E\u4E8B\u9879\uFF1A\u56E2\u961F\u5DF2\u5C31\u7EEA\u3002",
    "team.done": "\u5B8C\u6210",
    "team.show": "\u67E5\u770B\u56E2\u961F",
    "team.already": "{name} \u5DF2\u5B89\u88C5\uFF1A\u518D\u6B21\u542F\u7528\u4E0D\u4F1A\u91CD\u590D\u5B89\u88C5\u3002",
    "team.another": "\u5B89\u88C5\u5230\u53E6\u4E00\u4E2A\u9879\u76EE",
    "team.retry": "\u91CD\u8BD5",
    "team.errors.unavailable": "\u6682\u65F6\u65E0\u6CD5\u8BFB\u53D6\u8BE5\u56E2\u961F\u5305\u3002\u8BF7\u786E\u8BA4\u5B83\u4ECD\u5904\u4E8E\u542F\u7528\u72B6\u6001\uFF0C\u7136\u540E\u91CD\u8BD5\u3002",
    "export.kind": "\u5BFC\u51FA\u5185\u5BB9",
    "export.kind.archive": "\u667A\u80FD\u4F53\u5F52\u6863",
    "export.kind.pack": "\u56E2\u961F\u5305",
    "export.packDescription": "\u9009\u62E9\u8981\u653E\u5165\u56E2\u961F\u5305\u7684\u667A\u80FD\u4F53\u3002\u60A8\u5C06\u5F97\u5230\u4E00\u4E2A\u53EF\u50CF\u63D2\u4EF6\u4E00\u6837\u5B89\u88C5\u7684 .zip \u6587\u4EF6\u3002",
    "export.pack.name": "\u56E2\u961F\u5305\u540D\u79F0",
    "export.pack.version": "\u7248\u672C",
    "export.pack.invalid": "\u8BF7\u4E3A\u56E2\u961F\u5305\u8BBE\u7F6E\u81F3\u5C11 3 \u4E2A\u5B57\u6BCD\u6216\u6570\u5B57\u7684\u540D\u79F0\uFF0C\u4EE5\u53CA\u7C7B\u4F3C 1.0.0 \u7684\u7248\u672C\u53F7\u3002",
    "export.leaves.title": "\u54EA\u4E9B\u5185\u5BB9\u4F1A\u79BB\u5F00\u672C\u673A",
    "export.leaves.included": "\u5305\u542B",
    "export.leaves.never": "\u4ECE\u4E0D",
    "export.leaves.base": "\u8EAB\u4EFD\uFF08SOUL.md\uFF09\u3001\u6307\u4EE4\u3001\u6587\u672C\u5F62\u5F0F\u7684\u6280\u80FD\u3001\u89D2\u8272",
    "export.leaves.paths": "\u5DE5\u4F5C\u6587\u4EF6\u5939\u548C\u7EDD\u5BF9\u8DEF\u5F84",
    "export.leaves.history": "\u5BF9\u8BDD\u5386\u53F2",
    "export.leaves.memories": "\u8BB0\u5FC6",
    "export.leaves.memoriesHint": "\u9ED8\u8BA4\u503C\u53D6\u81EA\u8BBE\u7F6E",
    "export.leaves.docs": "USER.md \u4EE5\u53CA SOUL.md \u4EE5\u5916\u7684\u8EAB\u4EFD\u6587\u6863",
    "export.leaves.secretNames": "\u667A\u80FD\u4F53\u4F7F\u7528\u7684\u5BC6\u94A5\u540D\u79F0",
    "export.leaves.footer": "\u5BC6\u94A5\u7684\u503C\u6C38\u8FDC\u4E0D\u4F1A\u79BB\u5F00\u672C\u673A\u3002\u8BE5\u56E2\u961F\u5305\u672A\u7B7E\u540D\uFF1A\u5E7F\u6CDB\u5206\u4EAB\u524D\uFF0C\u8BF7\u4F7F\u7528 timon plugin sign \u547D\u4EE4\u4E3A\u5176\u7B7E\u540D\u3002",
    "export.leaves.scrubbed": "\u6587\u672C\u4E2D\u5DF2\u66FF\u6362\uFF1A{paths} \u4E2A\u8DEF\u5F84\u3001{emails} \u4E2A\u7535\u5B50\u90AE\u4EF6\u5730\u5740\u3001{tokens} \u4E2A\u4EE4\u724C\u3002",
    "export.leaves.loading": "\u6B63\u5728\u68C0\u67E5\u56E2\u961F\u5305\u7684\u5185\u5BB9\u2026",
    "export.pack.run": "\u5C06 {count} \u4E2A\u667A\u80FD\u4F53\u5BFC\u51FA\u4E3A\u56E2\u961F\u5305",
    "export.pack.done": "\u56E2\u961F\u5305\u5DF2\u5BFC\u51FA\uFF1A{file} \u5728\u60A8\u7684\u4E0B\u8F7D\u6587\u4EF6\u5939\u4E2D\u3002",
    "team.role.code": "\u7F16\u7801",
    "team.role.review": "\u5BA1\u9605",
    "team.role.merge": "\u5408\u5E76",
    "team.role.research": "\u8C03\u7814",
    "team.role.doc": "\u6587\u6863",
    "team.role.chore": "\u6742\u52A1",
    "team.roles.held": "{role}\uFF1A{agent}",
    "team.roles.set": "\u6309\u56E2\u961F\u5305\u8BBE\u7F6E\u9879\u76EE\u89D2\u8272",
    "team.roles.notHere": "\u6B64\u56E2\u961F\u5305\u6307\u5B9A\u4E86\u9879\u76EE\u89D2\u8272\uFF08{roles}\uFF09\u3002\u5B83\u4EEC\u53EA\u4F1A\u5728\u56E2\u961F\u65B0\u5EFA\u7684\u9879\u76EE\u4E2D\u8BBE\u7F6E\uFF1A\u5728\u8FD9\u91CC\uFF0C\u5982\u6709\u9700\u8981\u8BF7\u5728\u9879\u76EE\u8BBE\u7F6E\u4E2D\u81EA\u884C\u8BBE\u7F6E\u3002",
    "team.variables.title": "\u90E8\u5206\u6587\u672C\u4FDD\u7559\u4E86\u5360\u4F4D\u7B26",
    "team.variables.body": "\u56E2\u961F\u5305\u4E2D\u5199\u6709 {names}\u3002Timon \u53EA\u4F1A\u586B\u5165\u9879\u76EE\u540D\u79F0\u548C\u6807\u8BC6\u3001\u56E2\u961F\u540D\u79F0\u4EE5\u53CA\u667A\u80FD\u4F53\u540D\u79F0\uFF1A\u8FD9\u4E9B\u5360\u4F4D\u7B26\u5C06\u6309\u539F\u6837\u4FDD\u7559\u3002",
    "team.rolesSet": "\u5DF2\u8BBE\u7F6E\u7684\u9879\u76EE\u89D2\u8272\uFF1A{roles}\u3002",
    "team.pipelines.title": "\u6D41\u6C34\u7EBF",
    "team.pipelines.off": "\u672A\u542F\u7528",
    "team.pipelines.open": "\u6253\u5F00",
    "team.pipelines.hint": "\u521B\u5EFA\u65F6\u6CA1\u6709\u8BA1\u5212\uFF1A\u5728\u4F60\u8FD0\u884C\u4E4B\u524D\u4E0D\u4F1A\u6267\u884C\u4EFB\u4F55\u5185\u5BB9\u3002",
    "export.leaves.roles": "\u667A\u80FD\u4F53\u62C5\u4EFB\u7684\u9879\u76EE\u89D2\u8272",
    "export.leaves.pipelines": "\u7531\u56E2\u961F\u5305\u521B\u5EFA\u7684\u6D41\u6C34\u7EBF",
    "export.leaves.none": "\u6B64\u5904\u6CA1\u6709"
  }
};

// src/role-label.ts
var t = ui.createTranslator(messages_default);
var TASK_ROLES = ["code", "review", "merge", "research", "doc", "chore"];
function roleLabel(role) {
  return TASK_ROLES.includes(role) ? t(`team.role.${role}`) : role;
}

// src/team-assistant.tsx
var t2 = ui2.createTranslator(messages_default);
var Button2 = ui2.Button;
var Input2 = ui2.Input;
var Label2 = ui2.Label;
var Select2 = ui2.Select;
var SelectTrigger2 = ui2.SelectTrigger;
var SelectValue2 = ui2.SelectValue;
var SelectContent2 = ui2.SelectContent;
var SelectItem2 = ui2.SelectItem;
var Dialog2 = ui2.Dialog;
var DialogContent2 = ui2.DialogContent;
var DialogHeader2 = ui2.DialogHeader;
var DialogTitle2 = ui2.DialogTitle;
var DialogDescription2 = ui2.DialogDescription;
var DropdownMenu2 = ui2.DropdownMenu;
var MenuActionItem2 = ui2.MenuActionItem;
var DropdownMenuTrigger2 = ui2.DropdownMenuTrigger;
var DropdownMenuContent2 = ui2.DropdownMenuContent;
var DropdownMenuItem2 = ui2.DropdownMenuItem;
var pending = null;
var sequence = 0;
var watchers = /* @__PURE__ */ new Set();
function setPending(next) {
  pending = next ? { request: next, seq: ++sequence } : null;
  for (const watcher of watchers) watcher();
}
function watch(watcher) {
  watchers.add(watcher);
  return () => {
    watchers.delete(watcher);
  };
}
function listenForTeams() {
  const onRequest = (event) => {
    const request = addTeamRequest(event.detail);
    if (request) setPending(request);
  };
  window.addEventListener(ADD_TEAM_EVENT, onRequest);
  return () => {
    window.removeEventListener(ADD_TEAM_EVENT, onRequest);
    setPending(null);
  };
}
var ICON = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true };
function TeamIcon({ className }) {
  return /* @__PURE__ */ React2.createElement("svg", { ...ICON, className }, /* @__PURE__ */ React2.createElement("path", { d: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" }), /* @__PURE__ */ React2.createElement("circle", { cx: "9", cy: "7", r: "4" }), /* @__PURE__ */ React2.createElement("path", { d: "M22 21v-2a4 4 0 0 0-3-3.87" }), /* @__PURE__ */ React2.createElement("path", { d: "M16 3.13a4 4 0 0 1 0 7.75" }));
}
async function stagePack(api, request, installation, onAlready) {
  let document2;
  try {
    document2 = (await request.load()).document;
  } catch {
    throw new CallFailure({ key: "team.errors.unavailable" });
  }
  let response;
  try {
    response = await api("pack/stage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ plugin: request.plugin, document: document2, ...installation !== void 0 ? { installation } : {} })
    });
  } catch {
    throw new CallFailure({ key: "errors.network" });
  }
  const json = await readJson(response);
  if (!response.ok) {
    if (json?.code === "already_installed") onAlready();
    throw new CallFailure(failureOf("preview", response.status, json));
  }
  return json;
}
var TABS = ["where", "agents", "done"];
function Steps({ current }) {
  const at = TABS.indexOf(current);
  return /* @__PURE__ */ React2.createElement("ol", { "aria-label": t2("team.steps"), className: "inline-flex max-w-full items-center gap-1 self-start overflow-x-auto rounded-lg bg-muted p-1" }, TABS.map((tab, index) => /* @__PURE__ */ React2.createElement(
    "li",
    {
      key: tab,
      "aria-current": tab === current ? "step" : void 0,
      className: ui2.cn(
        "flex shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-all",
        tab === current ? "bg-background text-foreground shadow" : "text-muted-foreground"
      )
    },
    /* @__PURE__ */ React2.createElement("span", { className: ui2.cn("grid size-4 place-items-center rounded-full text-xs", index < at ? "bg-primary/15 text-primary" : "bg-muted-foreground/15") }, index < at ? /* @__PURE__ */ React2.createElement("svg", { ...ICON, className: "size-2.5" }, /* @__PURE__ */ React2.createElement("path", { d: "M20 6 9 17l-5-5" })) : index + 1),
    t2(`team.step.${tab}`)
  )));
}
function Choice({ kind, where, title, hint, icon, onPick, children }) {
  const picked = where.kind === kind;
  const id = React2.useId();
  return /* @__PURE__ */ React2.createElement("li", { className: ui2.cn("flex flex-col gap-3 rounded-lg p-3 transition-colors", picked ? "bg-primary/10" : "bg-muted/40 hover:bg-muted/60") }, /* @__PURE__ */ React2.createElement("label", { htmlFor: id, className: "flex cursor-pointer items-start gap-3" }, /* @__PURE__ */ React2.createElement("input", { id, type: "radio", name: "team-where", checked: picked, onChange: onPick, className: "mt-1 accent-primary" }), /* @__PURE__ */ React2.createElement("span", { className: "flex min-w-0 flex-col gap-0.5" }, /* @__PURE__ */ React2.createElement("span", { className: "flex items-center gap-2 text-sm font-medium" }, icon, title), /* @__PURE__ */ React2.createElement("span", { className: "text-xs text-muted-foreground" }, hint))), picked && children && /* @__PURE__ */ React2.createElement("div", { className: "flex flex-col gap-3 pl-7" }, children));
}
function RolesBox({ where, roles, disabled, onToggle }) {
  const id = React2.useId();
  const list = roles.map((r) => t2("team.roles.held", { role: roleLabel(r.role), agent: r.agent })).join(" \xB7 ");
  if (where.kind !== "new-project") return /* @__PURE__ */ React2.createElement("p", { className: "text-xs text-muted-foreground" }, t2("team.roles.notHere", { roles: list }));
  return /* @__PURE__ */ React2.createElement("label", { htmlFor: id, className: "flex cursor-pointer items-start gap-3 rounded-lg bg-muted/40 p-3" }, /* @__PURE__ */ React2.createElement("input", { id, type: "checkbox", className: "mt-0.5 accent-primary", checked: where.roles, disabled, onChange: (event) => onToggle(event.target.checked) }), /* @__PURE__ */ React2.createElement("span", { className: "flex min-w-0 flex-col gap-0.5" }, /* @__PURE__ */ React2.createElement("span", { className: "text-sm font-medium" }, t2("team.roles.set")), /* @__PURE__ */ React2.createElement("span", { className: "text-xs text-muted-foreground" }, list)));
}
function WhereStep({ where, onChange, onCancel, onNext }) {
  const { value, controls } = useImport();
  const projects = value.preview?.projects ?? [];
  const roles = value.preview?.roles ?? [];
  const id = React2.useId();
  const set = (patch) => onChange({ ...where, ...patch });
  return /* @__PURE__ */ React2.createElement("div", { className: "flex flex-col gap-4" }, /* @__PURE__ */ React2.createElement("ul", { className: "flex flex-col gap-2" }, /* @__PURE__ */ React2.createElement(
    Choice,
    {
      kind: "project",
      where,
      title: t2("team.where.project"),
      hint: t2("team.where.projectHint"),
      icon: /* @__PURE__ */ React2.createElement("svg", { ...ICON, className: "size-3.5" }, /* @__PURE__ */ React2.createElement("path", { d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" })),
      onPick: () => set({ kind: "project", project: where.project || projects[0]?.slug || "" })
    },
    projects.length > 0 ? /* @__PURE__ */ React2.createElement(Select2, { value: where.project, disabled: value.busy, onValueChange: (project) => set({ project }) }, /* @__PURE__ */ React2.createElement(SelectTrigger2, { "aria-label": t2("team.where.project") }, /* @__PURE__ */ React2.createElement(SelectValue2, null)), /* @__PURE__ */ React2.createElement(SelectContent2, null, projects.map((p) => /* @__PURE__ */ React2.createElement(SelectItem2, { key: p.slug, value: p.slug }, p.name ?? p.slug)))) : /* @__PURE__ */ React2.createElement("p", { className: "text-xs text-muted-foreground" }, t2("team.where.projectNone"))
  ), /* @__PURE__ */ React2.createElement(
    Choice,
    {
      kind: "new-project",
      where,
      title: t2("team.where.newProject"),
      hint: t2("team.where.newProjectHint"),
      icon: /* @__PURE__ */ React2.createElement("svg", { ...ICON, className: "size-3.5" }, /* @__PURE__ */ React2.createElement("path", { d: "M12 10v6M9 13h6" }), /* @__PURE__ */ React2.createElement("path", { d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" })),
      onPick: () => set({ kind: "new-project" })
    },
    /* @__PURE__ */ React2.createElement("div", { className: "grid gap-3 sm:grid-cols-2" }, /* @__PURE__ */ React2.createElement("div", { className: "flex flex-col gap-1.5" }, /* @__PURE__ */ React2.createElement(Label2, { htmlFor: `${id}-name`, className: "text-xs" }, t2("team.where.name")), /* @__PURE__ */ React2.createElement(Input2, { id: `${id}-name`, value: where.name, maxLength: 100, disabled: value.busy, onChange: (e) => set({ name: e.target.value }) })), /* @__PURE__ */ React2.createElement("div", { className: "flex flex-col gap-1.5" }, /* @__PURE__ */ React2.createElement(Label2, { htmlFor: `${id}-cwd`, className: "text-xs" }, t2("team.where.cwd")), /* @__PURE__ */ React2.createElement(
      Input2,
      {
        id: `${id}-cwd`,
        value: where.cwd,
        maxLength: 4096,
        placeholder: t2("team.where.cwdPlaceholder"),
        disabled: value.busy,
        onChange: (e) => set({ cwd: e.target.value })
      }
    )))
  ), /* @__PURE__ */ React2.createElement(
    Choice,
    {
      kind: "workspace",
      where,
      title: t2("team.where.workspace"),
      hint: t2("team.where.workspaceHint"),
      icon: /* @__PURE__ */ React2.createElement("svg", { ...ICON, className: "size-3.5" }, /* @__PURE__ */ React2.createElement("path", { d: "m12 2 10 5-10 5L2 7z" }), /* @__PURE__ */ React2.createElement("path", { d: "m2 17 10 5 10-5" }), /* @__PURE__ */ React2.createElement("path", { d: "m2 12 10 5 10-5" })),
      onPick: () => set({ kind: "workspace" })
    },
    /* @__PURE__ */ React2.createElement("div", { className: "flex flex-col gap-1.5" }, /* @__PURE__ */ React2.createElement(Label2, { htmlFor: `${id}-ws`, className: "text-xs" }, t2("team.where.workspaceName")), /* @__PURE__ */ React2.createElement(Input2, { id: `${id}-ws`, value: where.workspace, maxLength: 64, disabled: value.busy, onChange: (e) => set({ workspace: e.target.value }) }))
  )), roles.length > 0 && /* @__PURE__ */ React2.createElement(RolesBox, { where, roles, disabled: value.busy, onToggle: (on) => set({ roles: on }) }), controls.pack && /* @__PURE__ */ React2.createElement("p", { className: "text-xs text-muted-foreground" }, t2("team.where.prefix", { prefix: `${controls.pack.prefix}.` })), /* @__PURE__ */ React2.createElement("div", { className: "flex flex-wrap items-center justify-end gap-2" }, /* @__PURE__ */ React2.createElement(Button2, { variant: "ghost", disabled: value.busy, onClick: onCancel }, t2("team.cancel")), /* @__PURE__ */ React2.createElement(Button2, { disabled: value.busy || packTarget(where) === null, onClick: onNext }, t2("team.next"))));
}
function AgentsStep({ onBack }) {
  const { value, controls } = useImport();
  const preview = value.preview;
  const { included } = applySummary(preview, value.choices);
  const memories = memoryBox(preview, value.choices);
  const id = React2.useId();
  const unknown = preview?.unknownVariables;
  const warnings = (preview?.warnings ?? []).filter((w) => w !== unknown?.warning);
  return /* @__PURE__ */ React2.createElement("div", { className: "flex flex-col gap-4" }, memories.count > 0 && /* @__PURE__ */ React2.createElement("label", { htmlFor: `${id}-memories`, className: "flex cursor-pointer items-start gap-3 rounded-lg bg-muted/40 p-3" }, /* @__PURE__ */ React2.createElement(
    "input",
    {
      id: `${id}-memories`,
      type: "checkbox",
      className: "mt-0.5 accent-primary",
      checked: memories.on,
      disabled: value.busy,
      onChange: (event) => controls.setChoices(withMemories(preview, value.choices, event.target.checked))
    }
  ), /* @__PURE__ */ React2.createElement("span", { className: "flex min-w-0 flex-col gap-0.5" }, /* @__PURE__ */ React2.createElement("span", { className: "text-sm font-medium" }, t2("team.memories", { count: memories.count })), /* @__PURE__ */ React2.createElement("span", { className: "text-xs text-muted-foreground" }, t2("team.memoriesHint")))), unknown && /* @__PURE__ */ React2.createElement("div", { className: "flex flex-col gap-1 rounded-md bg-amber-500/10 p-3" }, /* @__PURE__ */ React2.createElement("span", { className: "text-sm font-medium" }, t2("team.variables.title")), /* @__PURE__ */ React2.createElement("span", { className: "text-xs text-muted-foreground" }, t2("team.variables.body", { names: unknownList(unknown) }))), warnings.length > 0 && /* @__PURE__ */ React2.createElement("div", { className: "flex flex-col gap-1.5 rounded-md bg-amber-500/10 p-3" }, /* @__PURE__ */ React2.createElement("span", { className: "text-sm font-medium" }, t2("preview.warnings")), /* @__PURE__ */ React2.createElement(WarningList, { items: warnings })), preview && /* @__PURE__ */ React2.createElement(React2.Fragment, null, /* @__PURE__ */ React2.createElement("p", { className: "text-xs text-muted-foreground" }, t2("team.count", { count: preview.agents.length })), /* @__PURE__ */ React2.createElement("ul", { className: "flex flex-col gap-3" }, preview.agents.map((agent) => /* @__PURE__ */ React2.createElement(AgentCard, { key: agent.sourceRef, agent, team: true })))), value.busy && /* @__PURE__ */ React2.createElement("p", { role: "status", className: "text-sm text-muted-foreground" }, t2("previewing")), /* @__PURE__ */ React2.createElement("div", { className: "flex flex-wrap items-center justify-end gap-2" }, onBack && /* @__PURE__ */ React2.createElement(Button2, { variant: "ghost", disabled: value.busy, onClick: onBack }, t2("team.back")), controls.dirty && /* @__PURE__ */ React2.createElement(Button2, { variant: "outline", disabled: value.busy, onClick: () => void controls.refresh() }, t2("team.refresh")), /* @__PURE__ */ React2.createElement(Button2, { disabled: value.busy || controls.dirty || included === 0, onClick: () => void controls.apply() }, t2("team.install", { count: included }))));
}
function TodoRow({ item, navigate }) {
  const text = item.kind === "secret" ? t2("team.todo.secret", { secret: item.name, agent: item.agent }) : t2(item.kind === "mcp" ? "team.todo.mcp" : "team.todo.routine", { agent: item.agent, count: item.count });
  return /* @__PURE__ */ React2.createElement("li", { className: "flex flex-wrap items-center gap-3 py-1" }, /* @__PURE__ */ React2.createElement("span", { className: "min-w-0 flex-1 text-sm" }, text), item.kind === "secret" ? /* @__PURE__ */ React2.createElement(Button2, { size: "sm", variant: "outline", onClick: () => navigate("/secrets") }, t2("team.todo.vault")) : /* @__PURE__ */ React2.createElement(Button2, { size: "sm", variant: "outline", onClick: () => navigate(`/edit?agent=${encodeURIComponent(item.agent)}`) }, t2("team.todo.open", { agent: item.agent })));
}
function DoneStep({ name, onClose, navigate }) {
  const { value } = useImport();
  const result = value.result;
  if (!result) return null;
  const installed = result.agents.filter((a) => a.status === "created" || a.status === "updated");
  const leftOut = result.agents.filter((a) => a.status === "skipped").length;
  const failed = result.agents.filter((a) => a.status === "failed");
  const todo = leftToDo(result, value.preview, value.choices);
  const pack = result.pack;
  const where = [
    result.pack ? t2("team.installedIn", { project: result.pack.project }) : null,
    installed.map((a) => a.agent ?? a.displayName).join(", ") || null,
    leftOut > 0 ? t2("team.leftOut", { count: leftOut }) : null
  ].filter(Boolean).join(" \xB7 ");
  return /* @__PURE__ */ React2.createElement("div", { className: "flex flex-col gap-4" }, /* @__PURE__ */ React2.createElement("div", { className: "flex items-center gap-3 rounded-lg bg-muted/40 p-3" }, /* @__PURE__ */ React2.createElement("span", { className: "grid size-9 shrink-0 place-items-center rounded-full bg-primary/15 text-primary" }, /* @__PURE__ */ React2.createElement(TeamIcon, { className: "size-4" })), /* @__PURE__ */ React2.createElement("div", { className: "flex min-w-0 flex-1 flex-col" }, /* @__PURE__ */ React2.createElement("span", { className: "text-sm font-medium" }, t2("team.installed", { name, count: installed.length })), where && /* @__PURE__ */ React2.createElement("span", { className: "truncate text-xs text-muted-foreground" }, where))), failed.length > 0 && /* @__PURE__ */ React2.createElement(Notice, { tone: "error" }, /* @__PURE__ */ React2.createElement("ul", { className: "flex flex-col gap-1" }, failed.map((a) => /* @__PURE__ */ React2.createElement("li", { key: a.sourceRef }, a.displayName, a.error ? `: ${a.error}` : "")))), /* @__PURE__ */ React2.createElement(WarningList, { items: result.warnings }), pack && pack.roles.length > 0 && /* @__PURE__ */ React2.createElement("p", { className: "text-sm" }, t2("team.rolesSet", { roles: pack.roles.map(roleLabel).join(", ") })), pack && pack.pipelines.length > 0 && /* @__PURE__ */ React2.createElement("div", { className: "flex flex-col gap-1.5" }, /* @__PURE__ */ React2.createElement("span", { className: "text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground" }, t2("team.pipelines.title")), /* @__PURE__ */ React2.createElement("ul", { className: "flex flex-col gap-1" }, pack.pipelines.map((pipeline) => /* @__PURE__ */ React2.createElement("li", { key: pipeline.id, className: "flex flex-wrap items-center gap-3 py-1" }, /* @__PURE__ */ React2.createElement("span", { className: "flex min-w-0 flex-1 items-center gap-2 text-sm" }, /* @__PURE__ */ React2.createElement("span", { className: "truncate" }, pipeline.name), /* @__PURE__ */ React2.createElement("span", { className: "shrink-0 rounded bg-muted px-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground" }, t2("team.pipelines.off"))), /* @__PURE__ */ React2.createElement(Button2, { size: "sm", variant: "outline", onClick: () => {
    onClose();
    navigate(`/pipelines?pipeline=${encodeURIComponent(pipeline.id)}`);
  } }, t2("team.pipelines.open"))))), /* @__PURE__ */ React2.createElement("p", { className: "text-xs text-muted-foreground" }, t2("team.pipelines.hint"))), /* @__PURE__ */ React2.createElement("div", { className: "flex flex-col gap-1.5" }, /* @__PURE__ */ React2.createElement("span", { className: "text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground" }, t2("team.leftToDo")), todo.length > 0 ? /* @__PURE__ */ React2.createElement("ul", { className: "flex flex-col gap-1" }, todo.map((item, index) => /* @__PURE__ */ React2.createElement(TodoRow, { key: `${item.kind}:${index}`, item, navigate }))) : /* @__PURE__ */ React2.createElement("p", { className: "text-sm text-muted-foreground" }, t2("team.nothingLeft"))), /* @__PURE__ */ React2.createElement("div", { className: "flex flex-wrap items-center justify-end gap-2" }, /* @__PURE__ */ React2.createElement(Button2, { variant: "ghost", onClick: onClose }, t2("team.done")), /* @__PURE__ */ React2.createElement(Button2, { onClick: () => {
    onClose();
    navigate(result.pack ? `/agents?project=${encodeURIComponent(result.pack.project)}` : "/agents");
  } }, t2("team.show"))));
}
function TeamBody({ api, request, name, navigate, onClose }) {
  const { value, controls } = useImport();
  const [where, setWhere] = React2.useState(NO_WHERE);
  const [tab, setTab] = React2.useState("where");
  const [already, setAlready] = React2.useState(false);
  const started = React2.useRef(false);
  const start = React2.useCallback((installation) => {
    setAlready(false);
    setTab("where");
    controls.setTarget(null);
    void value.submitStaged(`pack:${request.plugin}`, () => stagePack(api, request, installation, () => setAlready(true)));
  }, [api, controls, request, value]);
  React2.useEffect(() => {
    if (started.current) return;
    started.current = true;
    start(request.installation);
  }, [request.installation, start]);
  const pack = controls.pack;
  const shown = value.step === "result" ? "done" : pack && !pack.fresh ? "agents" : tab;
  const projects = value.preview?.projects;
  React2.useEffect(() => {
    if (where.project === "" && projects?.[0]) setWhere((w) => ({ ...w, project: projects[0].slug }));
  }, [projects, where.project]);
  const next = async () => {
    controls.setTarget(packTarget(where), packRoles(where));
    if (await controls.refresh()) setTab("agents");
  };
  if (already) {
    return /* @__PURE__ */ React2.createElement("div", { className: "flex flex-col gap-4" }, /* @__PURE__ */ React2.createElement(Notice, null, t2("team.already", { name })), /* @__PURE__ */ React2.createElement("div", { className: "flex flex-wrap items-center justify-end gap-2" }, /* @__PURE__ */ React2.createElement(Button2, { variant: "ghost", onClick: onClose }, t2("team.done")), /* @__PURE__ */ React2.createElement(Button2, { variant: "outline", onClick: () => start("new") }, t2("team.another")), /* @__PURE__ */ React2.createElement(Button2, { onClick: () => {
      onClose();
      navigate("/agents");
    } }, t2("team.show"))));
  }
  return /* @__PURE__ */ React2.createElement("div", { className: "flex flex-col gap-4" }, /* @__PURE__ */ React2.createElement(Steps, { current: shown }), value.error && /* @__PURE__ */ React2.createElement(Notice, { tone: "error" }, value.error), value.step === "source" && value.busy && /* @__PURE__ */ React2.createElement("p", { role: "status", className: "text-sm text-muted-foreground" }, t2("team.loading")), value.step === "source" && !value.busy && /* @__PURE__ */ React2.createElement("div", { className: "flex flex-wrap items-center justify-end gap-2" }, /* @__PURE__ */ React2.createElement(Button2, { variant: "ghost", onClick: onClose }, t2("team.cancel")), /* @__PURE__ */ React2.createElement(Button2, { onClick: () => start(request.installation) }, t2("team.retry"))), value.step === "preview" && shown === "where" && /* @__PURE__ */ React2.createElement(WhereStep, { where, onChange: setWhere, onCancel: onClose, onNext: () => void next() }), value.step === "preview" && shown === "agents" && /* @__PURE__ */ React2.createElement(AgentsStep, { onBack: pack?.fresh ? () => setTab("where") : void 0 }), shown === "done" && /* @__PURE__ */ React2.createElement(DoneStep, { name, onClose, navigate }));
}
function TeamDialog({ api, request, navigate, onClose }) {
  const name = request.label ?? request.plugin;
  return /* @__PURE__ */ React2.createElement(Dialog2, { open: true, onOpenChange: (open) => {
    if (!open) onClose();
  } }, /* @__PURE__ */ React2.createElement(DialogContent2, { style: { maxWidth: 720, maxHeight: "85vh", overflowY: "auto" } }, /* @__PURE__ */ React2.createElement(DialogHeader2, null, /* @__PURE__ */ React2.createElement(DialogTitle2, null, t2("team.title", { name })), /* @__PURE__ */ React2.createElement(DialogDescription2, null, t2("team.description"))), /* @__PURE__ */ React2.createElement(AgentImportProvider, { api, team: request }, /* @__PURE__ */ React2.createElement(TeamBody, { api, request, name, navigate, onClose }))));
}
function TeamHost({ api, navigate }) {
  const current = React2.useSyncExternalStore(watch, () => pending, () => null);
  if (!current) return null;
  return /* @__PURE__ */ React2.createElement(TeamDialog, { key: current.seq, api, request: current.request, navigate, onClose: () => setPending(null) });
}
function AddTeamEntry({ api, navigate, menuItem = false }) {
  const pickInstalled = () => {
    if (!requestTeamPicker()) navigate("/plugins?t=team");
  };
  if (menuItem) {
    return /* @__PURE__ */ React2.createElement(React2.Fragment, null, /* @__PURE__ */ React2.createElement(MenuActionItem2, { icon: /* @__PURE__ */ React2.createElement("svg", { ...ICON }, /* @__PURE__ */ React2.createElement("path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }), /* @__PURE__ */ React2.createElement("path", { d: "m7 10 5 5 5-5" }), /* @__PURE__ */ React2.createElement("path", { d: "M12 15V3" })), onClick: () => navigate("/plugins?t=team") }, t2("addTeam.fromFile")), /* @__PURE__ */ React2.createElement(MenuActionItem2, { icon: /* @__PURE__ */ React2.createElement(TeamIcon, null), onClick: pickInstalled }, t2("addTeam.installed")), /* @__PURE__ */ React2.createElement(TeamHost, { api, navigate }));
  }
  return /* @__PURE__ */ React2.createElement(React2.Fragment, null, /* @__PURE__ */ React2.createElement(DropdownMenu2, null, /* @__PURE__ */ React2.createElement(DropdownMenuTrigger2, { asChild: true }, /* @__PURE__ */ React2.createElement(Button2, { size: "sm", variant: "outline", className: "h-7 shrink-0 gap-1.5 px-2.5 text-[11.5px] font-medium" }, /* @__PURE__ */ React2.createElement(TeamIcon, { className: "size-3.5" }), t2("addTeam.open"))), /* @__PURE__ */ React2.createElement(DropdownMenuContent2, { align: "center", side: "top" }, /* @__PURE__ */ React2.createElement(DropdownMenuItem2, { onSelect: () => navigate("/plugins?t=team"), className: "items-start gap-2" }, /* @__PURE__ */ React2.createElement("svg", { ...ICON, className: "mt-0.5 size-3.5 shrink-0" }, /* @__PURE__ */ React2.createElement("path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }), /* @__PURE__ */ React2.createElement("path", { d: "m7 10 5 5 5-5" }), /* @__PURE__ */ React2.createElement("path", { d: "M12 15V3" })), /* @__PURE__ */ React2.createElement("span", { className: "flex flex-col" }, /* @__PURE__ */ React2.createElement("span", { className: "text-sm" }, t2("addTeam.fromFile")), /* @__PURE__ */ React2.createElement("span", { className: "text-xs text-muted-foreground" }, t2("addTeam.fromFileHint")))), /* @__PURE__ */ React2.createElement(DropdownMenuItem2, { onSelect: pickInstalled, className: "items-start gap-2" }, /* @__PURE__ */ React2.createElement(TeamIcon, { className: "mt-0.5 size-3.5 shrink-0" }), /* @__PURE__ */ React2.createElement("span", { className: "flex flex-col" }, /* @__PURE__ */ React2.createElement("span", { className: "text-sm" }, t2("addTeam.installed")), /* @__PURE__ */ React2.createElement("span", { className: "text-xs text-muted-foreground" }, t2("addTeam.installedHint")))))), /* @__PURE__ */ React2.createElement(TeamHost, { api, navigate }));
}

// src/export-dialog.tsx
import React3 from "react";
import * as ui3 from "@timon/ui";
var t3 = ui3.createTranslator(messages_default);
var Button4 = ui3.Button;
var MenuActionItem4 = ui3.MenuActionItem;
var Switch2 = ui3.Switch;
var Label4 = ui3.Label;
var Input4 = ui3.Input;
var Dialog4 = ui3.Dialog;
var DialogContent4 = ui3.DialogContent;
var DialogHeader4 = ui3.DialogHeader;
var DialogTitle4 = ui3.DialogTitle;
var DialogDescription4 = ui3.DialogDescription;
async function bodyOf(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}
function save(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1e3);
}
var LOCK = /* @__PURE__ */ React3.createElement("svg", { viewBox: "0 0 24 24", className: "size-3", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, /* @__PURE__ */ React3.createElement("rect", { width: "18", height: "11", x: "3", y: "11", rx: "2" }), /* @__PURE__ */ React3.createElement("path", { d: "M7 11V7a5 5 0 0 1 10 0v4" }));
function LeaveRow({ label, hint, fixed, checked, disabled, onChange }) {
  const id = React3.useId();
  return /* @__PURE__ */ React3.createElement("li", { className: "flex items-center gap-3 py-1" }, /* @__PURE__ */ React3.createElement(Label4, { htmlFor: fixed ? void 0 : id, className: "min-w-0 flex-1 text-sm font-normal" }, label, hint && /* @__PURE__ */ React3.createElement("span", { className: "text-xs text-muted-foreground" }, " \xB7 ", hint)), fixed === "included" && /* @__PURE__ */ React3.createElement("span", { className: "shrink-0 text-xs text-muted-foreground" }, "\u2713 ", t3("export.leaves.included")), fixed === "never" && /* @__PURE__ */ React3.createElement("span", { className: "flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground" }, LOCK, t3("export.leaves.never")), !fixed && onChange && /* @__PURE__ */ React3.createElement(Switch2, { id, checked: checked === true, disabled, onCheckedChange: onChange }));
}
function ExportBody({ api, kind }) {
  const [agents, setAgents] = React3.useState(null);
  const [selected, setSelected] = React3.useState([]);
  const [busy, setBusy] = React3.useState(false);
  const [error, setError] = React3.useState(null);
  const [done, setDone] = React3.useState(null);
  const [label, setLabel] = React3.useState("");
  const [version, setVersion] = React3.useState("1.0.0");
  const [include, setInclude] = React3.useState({});
  const [packPreview, setPackPreview] = React3.useState(null);
  const [previewing, setPreviewing] = React3.useState(false);
  const id = React3.useId();
  React3.useEffect(() => {
    let live = true;
    (async () => {
      try {
        const response = await api("agents");
        const json = await bodyOf(response);
        if (!live) return;
        if (!response.ok) {
          setError(t3(exportFailureKey(response.status, json)));
          setAgents([]);
          return;
        }
        const list = json?.agents ?? [];
        setAgents(list);
        setSelected((current) => kept(current, list));
      } catch {
        if (live) {
          setError(t3("export.errors.network"));
          setAgents([]);
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [api]);
  const body = exportBody(selected);
  const packBody = kind === "pack" ? packExportBody(selected, label, version, include) : null;
  const packKey = packBody ? JSON.stringify(packBody) : null;
  React3.useEffect(() => {
    if (!packKey) {
      setPackPreview(null);
      setPreviewing(false);
      setError(null);
      return;
    }
    let live = true;
    setPreviewing(true);
    const timer = setTimeout(() => {
      (async () => {
        try {
          const response = await api("export/pack/preview", { method: "POST", headers: { "content-type": "application/json" }, body: packKey });
          const json = await bodyOf(response);
          if (!live) return;
          if (!response.ok) {
            setError(t3(exportFailureKey(response.status, json)));
            setPackPreview(null);
            return;
          }
          setError(null);
          setPackPreview(json);
        } catch {
          if (live) setError(t3("export.errors.network"));
        } finally {
          if (live) setPreviewing(false);
        }
      })();
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, packKey]);
  const runPack = async () => {
    if (!packKey || !packPreview || previewing) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const response = await api("export/pack", { method: "POST", headers: { "content-type": "application/json" }, body: packKey });
      if (!response.ok) {
        setError(t3(exportFailureKey(response.status, await bodyOf(response))));
        return;
      }
      save(await response.blob(), packPreview.fileName);
      setDone(t3("export.pack.done", { file: packPreview.fileName }));
    } catch {
      setError(t3("export.errors.network"));
    } finally {
      setBusy(false);
    }
  };
  const run = async () => {
    if (kind === "pack") return runPack();
    if (!body) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const response = await api("export", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!response.ok) {
        setError(t3(exportFailureKey(response.status, await bodyOf(response))));
        return;
      }
      save(await response.blob(), exportFileName(/* @__PURE__ */ new Date()));
      setDone(t3("export.done", { count: body.agents.length }));
    } catch {
      setError(t3("export.errors.network"));
    } finally {
      setBusy(false);
    }
  };
  if (agents === null) return /* @__PURE__ */ React3.createElement("p", { className: "text-sm text-muted-foreground" }, t3("export.loading"));
  const everyone = agents.length > 0 && agents.every((a) => selected.includes(a.name));
  const shownInclude = { memories: false, identityDocs: false, secretNames: false, roles: true, pipelines: true, ...packPreview?.include, ...include };
  const packInvalid = kind === "pack" && selected.length > 0 && selected.length <= EXPORT_DIALOG_MAX && (label.trim() !== "" || version.trim() !== "1.0.0") && packBody === null;
  const switchOf = (key) => (checked) => setInclude((current) => ({ ...current, [key]: checked }));
  const scrubbed = packPreview?.scrubbed;
  return /* @__PURE__ */ React3.createElement("div", { className: "flex flex-col gap-4" }, kind === "pack" && /* @__PURE__ */ React3.createElement("div", { className: "grid gap-3 sm:grid-cols-2" }, /* @__PURE__ */ React3.createElement("div", { className: "flex flex-col gap-1.5" }, /* @__PURE__ */ React3.createElement(Label4, { htmlFor: `${id}-label`, className: "text-xs" }, t3("export.pack.name")), /* @__PURE__ */ React3.createElement(Input4, { id: `${id}-label`, value: label, maxLength: 100, disabled: busy, "aria-invalid": packInvalid, onChange: (e) => setLabel(e.target.value) })), /* @__PURE__ */ React3.createElement("div", { className: "flex flex-col gap-1.5" }, /* @__PURE__ */ React3.createElement(Label4, { htmlFor: `${id}-version`, className: "text-xs" }, t3("export.pack.version")), /* @__PURE__ */ React3.createElement(Input4, { id: `${id}-version`, value: version, maxLength: 60, disabled: busy, "aria-invalid": packInvalid, onChange: (e) => setVersion(e.target.value) }))), agents.length === 0 && !error && /* @__PURE__ */ React3.createElement("p", { className: "text-sm text-muted-foreground" }, t3("export.empty")), agents.length > 0 && /* @__PURE__ */ React3.createElement(React3.Fragment, null, /* @__PURE__ */ React3.createElement("div", { className: "flex items-center gap-3" }, /* @__PURE__ */ React3.createElement(
    Switch2,
    {
      id: `${id}-all`,
      checked: everyone,
      disabled: busy,
      onCheckedChange: () => setSelected((current) => toggledAll(current, agents))
    }
  ), /* @__PURE__ */ React3.createElement(Label4, { htmlFor: `${id}-all`, className: "text-sm font-medium" }, t3("export.all", { count: agents.length }))), /* @__PURE__ */ React3.createElement("ul", { className: "flex max-h-80 flex-col gap-1 overflow-y-auto" }, agents.map((agent, index) => /* @__PURE__ */ React3.createElement("li", { key: agent.name, className: "flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-muted/40" }, /* @__PURE__ */ React3.createElement(
    Switch2,
    {
      id: `${id}-${index}`,
      checked: selected.includes(agent.name),
      disabled: busy,
      onCheckedChange: () => setSelected((current) => toggled(current, agent.name))
    }
  ), /* @__PURE__ */ React3.createElement(Label4, { htmlFor: `${id}-${index}`, className: "flex min-w-0 flex-1 flex-col" }, /* @__PURE__ */ React3.createElement("span", { className: "truncate text-sm" }, agent.name), (agent.role || agent.project) && /* @__PURE__ */ React3.createElement("span", { className: "truncate text-xs text-muted-foreground" }, [agent.role, agent.project].filter(Boolean).join(" \xB7 "))))))), kind === "archive" && /* @__PURE__ */ React3.createElement("p", { className: "rounded-md bg-muted/40 p-3 text-xs text-muted-foreground" }, t3("export.secrets")), kind === "pack" && /* @__PURE__ */ React3.createElement("section", { "aria-label": t3("export.leaves.title"), className: "flex flex-col gap-1.5 rounded-lg bg-muted/40 p-3" }, /* @__PURE__ */ React3.createElement("h3", { className: "text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground" }, t3("export.leaves.title")), /* @__PURE__ */ React3.createElement("ul", { className: "flex flex-col" }, /* @__PURE__ */ React3.createElement(LeaveRow, { label: t3("export.leaves.base"), fixed: "included" }), /* @__PURE__ */ React3.createElement(LeaveRow, { label: t3("export.leaves.paths"), fixed: "never" }), /* @__PURE__ */ React3.createElement(LeaveRow, { label: t3("export.leaves.history"), fixed: "never" }), /* @__PURE__ */ React3.createElement(LeaveRow, { label: t3("export.leaves.memories"), hint: t3("export.leaves.memoriesHint"), checked: shownInclude.memories, disabled: busy, onChange: switchOf("memories") }), /* @__PURE__ */ React3.createElement(LeaveRow, { label: t3("export.leaves.docs"), checked: shownInclude.identityDocs, disabled: busy, onChange: switchOf("identityDocs") }), /* @__PURE__ */ React3.createElement(LeaveRow, { label: t3("export.leaves.secretNames"), checked: shownInclude.secretNames, disabled: busy, onChange: switchOf("secretNames") }), /* @__PURE__ */ React3.createElement(
    LeaveRow,
    {
      label: t3("export.leaves.roles"),
      hint: shownInclude.roles && packPreview ? Object.keys(packPreview.roles).map(roleLabel).join(", ") || t3("export.leaves.none") : void 0,
      checked: shownInclude.roles,
      disabled: busy,
      onChange: switchOf("roles")
    }
  ), /* @__PURE__ */ React3.createElement(
    LeaveRow,
    {
      label: t3("export.leaves.pipelines"),
      hint: shownInclude.pipelines && packPreview ? packPreview.pipelines.join(", ") || t3("export.leaves.none") : void 0,
      checked: shownInclude.pipelines,
      disabled: busy,
      onChange: switchOf("pipelines")
    }
  )), previewing && /* @__PURE__ */ React3.createElement("p", { role: "status", className: "text-xs text-muted-foreground" }, t3("export.leaves.loading")), !previewing && scrubbed && scrubbed.paths + scrubbed.emails + scrubbed.tokens > 0 && /* @__PURE__ */ React3.createElement("p", { className: "text-xs text-muted-foreground" }, t3("export.leaves.scrubbed", scrubbed)), !previewing && packPreview && packPreview.warnings.length > 0 && /* @__PURE__ */ React3.createElement("ul", { className: "flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground" }, packPreview.warnings.map((w, i) => /* @__PURE__ */ React3.createElement("li", { key: `${i}:${w}` }, w))), /* @__PURE__ */ React3.createElement("p", { className: "text-xs text-muted-foreground" }, t3("export.leaves.footer"))), packInvalid && /* @__PURE__ */ React3.createElement("p", { role: "alert", className: "text-sm text-destructive" }, t3("export.pack.invalid")), selected.length > EXPORT_DIALOG_MAX && /* @__PURE__ */ React3.createElement("p", { role: "alert", className: "text-sm text-destructive" }, t3("export.tooMany", { max: EXPORT_DIALOG_MAX })), error && /* @__PURE__ */ React3.createElement("p", { role: "alert", className: "rounded-md bg-destructive/10 p-3 text-sm text-destructive" }, error), done && /* @__PURE__ */ React3.createElement("p", { role: "status", className: "text-sm text-muted-foreground" }, done), /* @__PURE__ */ React3.createElement("div", { className: "flex justify-end" }, kind === "archive" ? /* @__PURE__ */ React3.createElement(Button4, { disabled: busy || body === null, onClick: () => void run() }, busy ? t3("export.running") : t3("export.run", { count: selected.length })) : /* @__PURE__ */ React3.createElement(Button4, { disabled: busy || previewing || packBody === null || packPreview === null, onClick: () => void run() }, busy ? t3("export.running") : t3("export.pack.run", { count: selected.length }))));
}
function ExportDialog({ api, open, onOpenChange }) {
  const [kind, setKind] = React3.useState("archive");
  React3.useEffect(() => {
    if (!open) setKind("archive");
  }, [open]);
  return /* @__PURE__ */ React3.createElement(Dialog4, { open, onOpenChange }, /* @__PURE__ */ React3.createElement(DialogContent4, { style: { maxWidth: 560, maxHeight: "85vh", overflowY: "auto" } }, /* @__PURE__ */ React3.createElement(DialogHeader4, null, /* @__PURE__ */ React3.createElement(DialogTitle4, null, t3("export.title")), /* @__PURE__ */ React3.createElement(DialogDescription4, null, t3(kind === "pack" ? "export.packDescription" : "export.description"))), /* @__PURE__ */ React3.createElement("div", { role: "radiogroup", "aria-label": t3("export.kind"), className: "inline-flex items-center gap-1 self-start rounded-lg bg-muted p-1" }, ["archive", "pack"].map((option) => /* @__PURE__ */ React3.createElement(
    "button",
    {
      key: option,
      type: "button",
      role: "radio",
      "aria-checked": kind === option,
      onClick: () => setKind(option),
      className: ui3.cn(
        "rounded-md px-3 py-1.5 text-xs font-medium transition-all",
        kind === option ? "bg-background text-foreground shadow" : "text-muted-foreground hover:text-foreground"
      )
    },
    t3(`export.kind.${option}`)
  ))), open && /* @__PURE__ */ React3.createElement(ExportBody, { api, kind })));
}
function ExportEntry({ api, menuItem = false }) {
  const [open, setOpen] = React3.useState(false);
  const glyph = /* @__PURE__ */ React3.createElement("svg", { viewBox: "0 0 24 24", className: "size-3.5", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, /* @__PURE__ */ React3.createElement("path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }), /* @__PURE__ */ React3.createElement("path", { d: "m17 8-5-5-5 5" }), /* @__PURE__ */ React3.createElement("path", { d: "M12 3v12" }));
  return /* @__PURE__ */ React3.createElement(React3.Fragment, null, menuItem ? /* @__PURE__ */ React3.createElement(MenuActionItem4, { icon: glyph, onClick: () => setOpen(true) }, t3("export.open")) : /* @__PURE__ */ React3.createElement(Button4, { size: "sm", variant: "outline", className: "h-7 shrink-0 gap-1.5 px-2.5 text-[11.5px] font-medium", onClick: () => setOpen(true) }, glyph, t3("export.open")), /* @__PURE__ */ React3.createElement(ExportDialog, { api, open, onOpenChange: setOpen }));
}
var MenuItem = ui3.DropdownMenuItem;
function DownloadGlyph() {
  return /* @__PURE__ */ React3.createElement("svg", { "aria-hidden": "true", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" }, /* @__PURE__ */ React3.createElement("path", { d: "M12 15V3" }), /* @__PURE__ */ React3.createElement("path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }), /* @__PURE__ */ React3.createElement("path", { d: "m7 10 5 5 5-5" }));
}
async function exportOne(api, name) {
  const body = exportBody([name]);
  if (!body) return "export.errors.invalid";
  try {
    const response = await api("export", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!response.ok) return exportFailureKey(response.status, await bodyOf(response));
    save(await response.blob(), exportFileName(/* @__PURE__ */ new Date()));
    return null;
  } catch {
    return "export.errors.network";
  }
}
function ExportAgentMenuItem({ api }) {
  const agent = ui3.useAgentMenuItem();
  if (!agent) return null;
  return /* @__PURE__ */ React3.createElement(
    MenuItem,
    {
      onSelect: () => {
        void exportOne(api, agent.name).then((failure) => {
          if (failure) void ui3.confirmAction({ title: t3("export.failed", { name: agent.name }), description: t3(failure), confirmLabel: t3("export.ok") });
        });
      }
    },
    /* @__PURE__ */ React3.createElement(DownloadGlyph, null),
    t3("export.one")
  );
}

// src/sources/openbot-client.tsx
import React4 from "react";
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
  }
}
async function copyExportSkill(api) {
  try {
    const response = await api("export-skill");
    if (!response.ok) return false;
    return await copyText(await response.text());
  } catch {
    return false;
  }
}
var COPIED_MS = 2e3;
function OpenBotSource({ label, description, skillLabel, skillCopied, skillFailed, api }) {
  const value = useAgentImport();
  const register = value?.registerSource;
  const [failed, setFailed] = React4.useState(false);
  const [copied, setCopied] = React4.useState(false);
  const run = React4.useCallback(async () => {
    const ok = await copyExportSkill(api);
    setFailed(!ok);
    setCopied(ok);
  }, [api]);
  React4.useEffect(() => {
    if (!copied) return void 0;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  const actionLabel = copied ? skillCopied : skillLabel;
  React4.useEffect(
    () => register?.({ id: "openbot", label, description, accepts: ["zip"], action: { label: actionLabel, run } }),
    [register, label, description, actionLabel, run]
  );
  return failed ? /* @__PURE__ */ React4.createElement("p", { role: "alert", className: "text-sm text-destructive" }, skillFailed) : null;
}

// src/sources/hermes-client.tsx
import React5 from "react";
import * as ui4 from "@timon/ui";
var t4 = ui4.createTranslator(messages_default);
var Button6 = ui4.Button;
var HERMES_SOURCE_ID = "hermes";
function HermesSource({ detect, stage }) {
  const value = useAgentImport();
  const [found, setFound] = React5.useState(null);
  const [checked, setChecked] = React5.useState(/* @__PURE__ */ new Set());
  const id = React5.useId();
  React5.useEffect(() => {
    let live = true;
    detect().then((answer) => {
      if (!live || !answer?.found || answer.profiles.length === 0) return;
      setFound({ label: answer.label ?? "", profiles: answer.profiles });
      setChecked(new Set(answer.profiles.map((p) => p.name)));
    }).catch(() => void 0);
    return () => {
      live = false;
    };
  }, [detect]);
  if (!value || !found) return null;
  const chosen = found.profiles.map((p) => p.name).filter((name) => checked.has(name));
  const toggle = (name, on) => {
    setChecked((current) => {
      const next = new Set(current);
      if (on) next.add(name);
      else next.delete(name);
      return next;
    });
  };
  return /* @__PURE__ */ React5.createElement("div", { className: "flex flex-col gap-3 rounded-lg bg-muted/40 p-3", "data-source": HERMES_SOURCE_ID }, /* @__PURE__ */ React5.createElement("div", { className: "flex min-w-0 flex-col gap-0.5" }, /* @__PURE__ */ React5.createElement("span", { className: "text-sm font-medium" }, t4("hermesSource.label")), /* @__PURE__ */ React5.createElement("span", { className: "text-xs text-muted-foreground" }, t4("hermesSource.description", { label: found.label }))), /* @__PURE__ */ React5.createElement("fieldset", { className: "flex flex-wrap gap-x-4 gap-y-2", disabled: value.busy }, /* @__PURE__ */ React5.createElement("legend", { className: "sr-only" }, t4("hermesSource.profiles")), found.profiles.map((profile) => /* @__PURE__ */ React5.createElement("label", { key: profile.name, htmlFor: `${id}-${profile.name}`, className: "flex items-center gap-2 text-sm" }, /* @__PURE__ */ React5.createElement(
    "input",
    {
      id: `${id}-${profile.name}`,
      type: "checkbox",
      name: profile.name,
      className: "h-4 w-4 accent-primary",
      checked: checked.has(profile.name),
      onChange: (event) => toggle(profile.name, event.target.checked)
    }
  ), profile.displayName))), /* @__PURE__ */ React5.createElement("div", { className: "flex justify-end" }, /* @__PURE__ */ React5.createElement(
    Button6,
    {
      size: "sm",
      disabled: value.busy || chosen.length === 0,
      onClick: () => void value.submitStaged(HERMES_SOURCE_ID, () => stage(chosen))
    },
    t4("hermesSource.import")
  )));
}

// src/client.tsx
var t5 = ui5.createTranslator(messages_default);
var Slot2 = ui5.Slot;
var Button8 = ui5.Button;
var MenuActionItem6 = ui5.MenuActionItem;
var TooltipProvider2 = ui5.TooltipProvider;
var Tooltip2 = ui5.Tooltip;
var TooltipTrigger2 = ui5.TooltipTrigger;
var TooltipContent2 = ui5.TooltipContent;
var Input6 = ui5.Input;
var Label6 = ui5.Label;
var Switch4 = ui5.Switch;
var Select4 = ui5.Select;
var SelectTrigger4 = ui5.SelectTrigger;
var SelectValue4 = ui5.SelectValue;
var SelectContent4 = ui5.SelectContent;
var SelectItem4 = ui5.SelectItem;
var Dialog6 = ui5.Dialog;
var DialogContent6 = ui5.DialogContent;
var DialogHeader6 = ui5.DialogHeader;
var DialogTitle6 = ui5.DialogTitle;
var DialogDescription6 = ui5.DialogDescription;
var TIMON_SOURCE = {
  id: "timon",
  label: t5("timonSource.label"),
  description: t5("timonSource.description"),
  accepts: ["zip"]
};
var FILE_SOURCES = [
  { id: "markdown-agents", label: t5("markdownSource.label"), description: t5("markdownSource.description"), accepts: ["zip", "dir"] },
  { id: "yaml-agents", label: t5("yamlSource.label"), description: t5("yamlSource.description"), accepts: ["zip", "dir"] }
];
var isFolderSource = (id) => FOLDER_SOURCE_IDS.includes(id);
var INITIAL = {
  step: "source",
  staged: null,
  warnings: [],
  sourceId: null,
  preview: null,
  ready: false,
  choices: {},
  result: null,
  busy: false,
  error: null
};
function say(failure) {
  return "text" in failure ? failure.text : t5(failure.key, failure.vars);
}
var CallFailure = class extends Error {
  constructor(failure) {
    super("agent import call failed");
    this.failure = failure;
    this.name = "CallFailure";
  }
  failure;
};
var networkFailure = { key: "errors.network" };
async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}
async function sendArchive(api, file) {
  let response;
  try {
    response = await api("stage", { method: "POST", headers: { "content-type": "application/zip" }, body: file });
  } catch {
    throw new CallFailure(networkFailure);
  }
  const json = await readJson(response);
  if (!response.ok) throw new CallFailure(failureOf("stage", response.status, json));
  return json;
}
async function detectHermes(api) {
  try {
    const response = await api("hermes", { method: "GET" });
    return response.ok ? await readJson(response) : null;
  } catch {
    return null;
  }
}
async function stageHermes(api, profiles) {
  let response;
  try {
    response = await api("hermes/stage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ profiles })
    });
  } catch {
    throw new CallFailure(networkFailure);
  }
  const json = await readJson(response);
  if (!response.ok) throw new CallFailure(failureOf("hermes/stage", response.status, json));
  return json;
}
function pickFolder() {
  return new Promise((resolve) => {
    const detail = { respond: resolve };
    if (window.dispatchEvent(new CustomEvent(PICK_FOLDER_EVENT, { cancelable: true, detail }))) resolve(void 0);
  });
}
async function stageFolder(api, source, path) {
  let response;
  try {
    response = await api("folder/stage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source, path })
    });
  } catch {
    throw new CallFailure(networkFailure);
  }
  const json = await readJson(response);
  if (!response.ok) throw new CallFailure(failureOf("folder/stage", response.status, json));
  return json;
}
var ControlsContext = React6.createContext(null);
function AgentImportProvider({ api, team, children }) {
  const [state, setState] = React6.useState(INITIAL);
  const [sources, setSources] = React6.useState([TIMON_SOURCE, ...FILE_SOURCES]);
  const [dirty, setDirty] = React6.useState(false);
  const [pack, setPack] = React6.useState(null);
  const [folder, setFolder] = React6.useState(null);
  const target = React6.useRef(null);
  const roles = React6.useRef(void 0);
  const token = React6.useRef(null);
  const latest = React6.useRef(state);
  latest.current = state;
  const post = React6.useCallback(async (path, body) => {
    let response;
    try {
      response = await api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    } catch {
      throw new CallFailure(networkFailure);
    }
    const json = await readJson(response);
    if (!response.ok) throw new CallFailure(failureOf(path, response.status, json));
    return json;
  }, [api]);
  const discard = React6.useCallback(() => {
    const held = token.current;
    token.current = null;
    if (held) post("discard", { token: held }).catch(() => void 0);
  }, [post]);
  React6.useEffect(() => discard, [discard]);
  const fail = React6.useCallback((err) => {
    const failure = err instanceof CallFailure ? err.failure : networkFailure;
    setState((current) => ({ ...current, busy: false, error: say(failure) }));
  }, []);
  const addWarning = React6.useCallback((text) => {
    setState((current) => ({ ...current, warnings: [...current.warnings, text] }));
  }, []);
  const registerSource = React6.useCallback((source) => {
    setSources((current) => [...current.filter((s) => s.id !== source.id), source]);
    return () => setSources((current) => current.filter((s) => s !== source));
  }, []);
  const stageWith = React6.useCallback(async (sourceId, stage, folderPath) => {
    discard();
    setDirty(false);
    setPack(null);
    setFolder(folderPath === null ? null : { path: folderPath, listing: null });
    setState({ ...INITIAL, sourceId, busy: true });
    try {
      const staged = await stage();
      token.current = staged.token;
      const archive = { sha256: staged.sha256, size: staged.size, expiresAt: staged.expiresAt };
      setState((current) => ({ ...current, staged: archive }));
      const answer = await post("preview", { token: staged.token });
      setPack(answer.pack ?? null);
      setState((current) => ({
        ...current,
        step: "preview",
        busy: false,
        staged: answer.archive,
        preview: answer.preview,
        ready: answer.ready,
        choices: mergeChoices({}, answer.preview)
      }));
    } catch (err) {
      discard();
      fail(err);
    }
  }, [discard, fail, post]);
  const submitStaged = React6.useCallback(
    (sourceId, stage) => stageWith(sourceId, stage, null),
    [stageWith]
  );
  const submitFolder = React6.useCallback(async (sourceId) => {
    const path = await pickFolder();
    if (path === void 0) {
      setState((current) => ({ ...current, error: t5("folder.pickerUnavailable") }));
      return;
    }
    if (path === null) return;
    await stageWith(sourceId, async () => {
      const answer = await stageFolder(api, sourceId, path);
      setFolder({ path, listing: answer.folder });
      if (!answer.staged) throw new CallFailure({ key: `folder.nothing.${sourceId}` });
      return answer.staged;
    }, path);
  }, [api, stageWith]);
  const submitFile = React6.useCallback(async (sourceId, file) => {
    const refused = fileFailure(file);
    if (refused) {
      setState((current) => ({ ...current, error: say(refused) }));
      return;
    }
    await submitStaged(sourceId, () => sendArchive(api, file));
  }, [api, submitStaged]);
  const setChoice = React6.useCallback((sourceRef, patch) => {
    setDirty(true);
    setState((current) => {
      const before = current.choices[sourceRef] ?? { sourceRef };
      return { ...current, choices: { ...current.choices, [sourceRef]: { ...before, ...patch, sourceRef } } };
    });
  }, []);
  const setChoices = React6.useCallback((choices) => {
    setDirty(true);
    setState((current) => ({ ...current, choices }));
  }, []);
  const setTarget = React6.useCallback((next, nextRoles) => {
    target.current = next;
    roles.current = nextRoles;
  }, []);
  const refresh = React6.useCallback(async () => {
    const held = token.current;
    const now = latest.current;
    if (!held || !now.preview) return false;
    setState((current) => ({ ...current, busy: true, error: null }));
    try {
      const options = importOptions(now.sourceId, now.preview, now.choices);
      const body = requestBody(held, now.ready, team && target.current ? withPackChoices(options, target.current, roles.current) : options);
      const answer = await post("preview", body);
      setDirty(false);
      setState((current) => ({
        ...current,
        busy: false,
        staged: answer.archive,
        preview: answer.preview,
        ready: answer.ready,
        choices: mergeChoices(current.choices, answer.preview)
      }));
      return true;
    } catch (err) {
      fail(err);
      return false;
    }
  }, [fail, post, team]);
  const apply2 = React6.useCallback(async () => {
    const held = token.current;
    const now = latest.current;
    if (!held || !now.preview || !now.ready) return;
    const { included, updated } = applySummary(now.preview, now.choices);
    if (included === 0) return;
    if (!team) {
      const description = updated > 0 ? `${t5("confirm.body")} ${t5("confirm.bodyUpdate", { updated })}` : t5("confirm.body");
      const yes = await ui5.confirmAction({
        title: t5("confirm.title", { count: included }),
        description,
        confirmLabel: t5("confirm.yes")
      });
      if (!yes) return;
    }
    setState((current) => ({ ...current, busy: true, error: null }));
    let options = importOptions(now.sourceId, now.preview, now.choices);
    if (team) {
      try {
        options = await packApplyOptions(options, target.current, team.load, roles.current);
      } catch {
        setState((current) => ({ ...current, busy: false, error: t5("team.errors.unavailable") }));
        return;
      }
    }
    token.current = null;
    try {
      const result = await post("apply", requestBody(held, now.ready, options));
      setState((current) => ({ ...current, step: "result", busy: false, staged: null, result }));
    } catch (err) {
      setState((current) => ({ ...INITIAL, sourceId: current.sourceId }));
      fail(err);
    }
  }, [fail, post, team]);
  const reset = React6.useCallback(() => {
    discard();
    setDirty(false);
    setPack(null);
    setFolder(null);
    setState(INITIAL);
  }, [discard]);
  const value = React6.useMemo(
    () => ({ ...state, sources, addWarning, registerSource, submitFile, submitStaged }),
    [state, sources, addWarning, registerSource, submitFile, submitStaged]
  );
  const controls = React6.useMemo(
    () => ({ setChoice, setChoices, pack, setTarget, refresh, apply: apply2, reset, dirty, submitFolder, folder }),
    [setChoice, setChoices, pack, setTarget, refresh, apply2, reset, dirty, submitFolder, folder]
  );
  const Context = agentImportContext();
  return /* @__PURE__ */ React6.createElement(Context.Provider, { value }, /* @__PURE__ */ React6.createElement(ControlsContext.Provider, { value: controls }, children));
}
function useImport() {
  const value = React6.useContext(agentImportContext());
  const controls = React6.useContext(ControlsContext);
  if (!value || !controls) throw new Error("The import assistant is rendered outside of its provider.");
  return { value, controls };
}
function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}
function formatTime(epochMs) {
  return new Date(epochMs).toLocaleTimeString(ui5.getLocale(), { hour: "2-digit", minute: "2-digit" });
}
function Notice({ tone = "muted", children }) {
  const toneClass = tone === "error" ? "bg-destructive/10 text-destructive" : tone === "warning" ? "bg-amber-500/10 text-foreground" : "bg-muted/40 text-muted-foreground";
  return /* @__PURE__ */ React6.createElement("div", { role: tone === "error" ? "alert" : void 0, className: ui5.cn("rounded-md p-3 text-sm", toneClass) }, children);
}
function WarningList({ items }) {
  if (items.length === 0) return null;
  return /* @__PURE__ */ React6.createElement("ul", { className: "flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground" }, items.map((item, index) => /* @__PURE__ */ React6.createElement("li", { key: `${index}:${item}` }, item)));
}
function SourceCard({ source }) {
  const { value, controls } = useImport();
  const picker = React6.useRef(null);
  const takesZip = source.accepts.includes("zip");
  const folderSource = isFolderSource(source.id) ? source.id : null;
  return /* @__PURE__ */ React6.createElement("li", { className: "flex flex-wrap items-center gap-3 rounded-lg bg-muted/40 p-3" }, /* @__PURE__ */ React6.createElement("div", { className: "flex min-w-0 flex-1 flex-col gap-0.5" }, /* @__PURE__ */ React6.createElement("span", { className: "text-sm font-medium" }, source.label), source.description && /* @__PURE__ */ React6.createElement("span", { className: "text-xs text-muted-foreground" }, source.description), folderSource && /* @__PURE__ */ React6.createElement("span", { className: "text-xs text-muted-foreground" }, t5("folderHint"))), /* @__PURE__ */ React6.createElement("div", { className: "flex flex-col items-stretch gap-2" }, source.action && /* @__PURE__ */ React6.createElement(Button8, { size: "sm", variant: "outline", disabled: value.busy, onClick: () => void source.action?.run() }, source.action.label), folderSource && /* @__PURE__ */ React6.createElement(Button8, { size: "sm", variant: "outline", disabled: value.busy, onClick: () => void controls.submitFolder(folderSource) }, t5("pickFolder")), takesZip && /* @__PURE__ */ React6.createElement(React6.Fragment, null, /* @__PURE__ */ React6.createElement(
    "input",
    {
      ref: picker,
      type: "file",
      accept: ".zip,application/zip,application/x-zip-compressed",
      className: "sr-only",
      tabIndex: -1,
      "aria-hidden": true,
      onChange: (event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) void value.submitFile(source.id, file);
      }
    }
  ), /* @__PURE__ */ React6.createElement(Button8, { size: "sm", variant: "outline", disabled: value.busy, onClick: () => picker.current?.click() }, t5("pickZip")))));
}
function SourceStep() {
  const { value } = useImport();
  return /* @__PURE__ */ React6.createElement("div", { className: "flex flex-col gap-3" }, /* @__PURE__ */ React6.createElement("h3", { className: "text-sm font-medium" }, t5("sources")), value.sources.length > 0 ? /* @__PURE__ */ React6.createElement("ul", { className: "flex flex-col gap-2" }, value.sources.map((source) => /* @__PURE__ */ React6.createElement(SourceCard, { key: source.id, source }))) : /* @__PURE__ */ React6.createElement("p", { className: "text-sm text-muted-foreground" }, t5("noSource")), /* @__PURE__ */ React6.createElement(Slot2, { name: SOURCE_SLOT }), value.busy && /* @__PURE__ */ React6.createElement(BusyLine, null));
}
function BusyLine() {
  const { value, controls } = useImport();
  const text = value.staged ? t5("previewing") : controls.folder ? t5("readingFolder") : t5("staging");
  return /* @__PURE__ */ React6.createElement("p", { role: "status", className: "text-sm text-muted-foreground" }, text);
}
function reasonText(reason) {
  const key = `folder.reason.${reason}`;
  return key in messages_default.en ? t5(key) : reason;
}
function FolderFiles() {
  const { controls } = useImport();
  const picked = controls.folder;
  const listing = picked?.listing;
  if (!picked || !listing) return null;
  const list = "flex max-h-40 list-none flex-col gap-0.5 overflow-y-auto p-0 text-xs text-muted-foreground";
  return /* @__PURE__ */ React6.createElement("div", { className: "flex flex-col gap-2 rounded-md bg-muted/40 p-3" }, /* @__PURE__ */ React6.createElement("p", { className: "m-0 break-all text-xs text-muted-foreground" }, t5("folder.path", { path: picked.path })), listing.recognised.length > 0 && /* @__PURE__ */ React6.createElement("div", { className: "flex flex-col gap-1" }, /* @__PURE__ */ React6.createElement("span", { className: "text-sm font-medium" }, t5("folder.recognised", { count: listing.recognised.length })), /* @__PURE__ */ React6.createElement("ul", { className: list }, listing.recognised.map((path) => /* @__PURE__ */ React6.createElement("li", { key: path, className: "break-all" }, path)))), listing.passedOver.length > 0 && /* @__PURE__ */ React6.createElement("div", { className: "flex flex-col gap-1" }, /* @__PURE__ */ React6.createElement("span", { className: "text-sm font-medium" }, t5("folder.passedOver", { count: listing.passedOver.length })), /* @__PURE__ */ React6.createElement("ul", { className: list }, listing.passedOver.map((file) => /* @__PURE__ */ React6.createElement("li", { key: file.path, className: "break-all" }, t5("folder.passedOverItem", { path: file.path, reason: reasonText(file.reason) }))))), listing.recognised.length === 0 && listing.passedOver.length === 0 && /* @__PURE__ */ React6.createElement("p", { className: "m-0 text-xs text-muted-foreground" }, t5("folder.empty")), listing.more > 0 && /* @__PURE__ */ React6.createElement("p", { className: "m-0 text-xs text-muted-foreground" }, t5("folder.more", { count: listing.more })));
}
var ACTION_CLASS = {
  create: "bg-primary/15 text-foreground",
  update: "bg-amber-500/15 text-foreground",
  skip: "bg-muted text-muted-foreground"
};
function Chip({ className, children }) {
  return /* @__PURE__ */ React6.createElement("span", { className: ui5.cn("shrink-0 rounded-full px-2 py-0.5 text-xs", className) }, children);
}
function ElementToggle({ element, count, on, disabled, onToggle }) {
  const label = t5(`element.${element}`);
  return /* @__PURE__ */ React6.createElement(
    "button",
    {
      type: "button",
      "aria-pressed": on,
      disabled,
      onClick: onToggle,
      className: ui5.cn(
        "rounded-full px-2.5 py-1 text-xs transition-colors disabled:opacity-50",
        on ? "bg-primary/15 text-foreground hover:bg-primary/25" : "bg-muted/60 text-muted-foreground line-through hover:bg-muted"
      )
    },
    count > 0 ? t5("elementCount", { label, count }) : label
  );
}
var NO_PROJECT = ":none";
function AgentCard({ agent, team = false }) {
  const { value, controls } = useImport();
  const choice = value.choices[agent.sourceRef];
  const shown = shownChoice(agent, choice);
  const projects = projectOptions(value.preview?.projects, shown.project);
  const id = React6.useId();
  const included = shown.include;
  const locked = value.busy || !included;
  const elements = IMPORT_ELEMENTS.filter((element) => agent.elements?.[element] !== void 0);
  return /* @__PURE__ */ React6.createElement("li", { className: ui5.cn("flex flex-col gap-3 rounded-lg bg-muted/40 p-3", !included && "opacity-70") }, /* @__PURE__ */ React6.createElement("div", { className: "flex items-center gap-3" }, /* @__PURE__ */ React6.createElement(
    Switch4,
    {
      checked: included,
      disabled: value.busy || shown.lockedOut,
      "aria-label": t5("agent.include"),
      onCheckedChange: (checked) => controls.setChoice(agent.sourceRef, { include: checked })
    }
  ), /* @__PURE__ */ React6.createElement("div", { className: "flex min-w-0 flex-1 flex-col" }, /* @__PURE__ */ React6.createElement("span", { className: "truncate text-sm font-medium" }, shown.name || agent.displayName), /* @__PURE__ */ React6.createElement("span", { className: "truncate text-xs text-muted-foreground" }, t5("agent.from", { name: agent.displayName }))), /* @__PURE__ */ React6.createElement(Chip, { className: ACTION_CLASS[agent.action] }, t5(`action.${agent.action}`))), included && /* @__PURE__ */ React6.createElement("div", { className: "grid gap-3 sm:grid-cols-2" }, /* @__PURE__ */ React6.createElement("div", { className: "flex flex-col gap-1.5" }, /* @__PURE__ */ React6.createElement(Label6, { htmlFor: `${id}-name`, className: "text-xs" }, t5("agent.name")), /* @__PURE__ */ React6.createElement(
    Input6,
    {
      id: `${id}-name`,
      value: shown.name,
      maxLength: 100,
      disabled: locked,
      onChange: (event) => controls.setChoice(agent.sourceRef, { name: event.target.value })
    }
  )), /* @__PURE__ */ React6.createElement("div", { className: "flex flex-col gap-1.5" }, /* @__PURE__ */ React6.createElement(Label6, { htmlFor: `${id}-role`, className: "text-xs" }, t5("agent.role")), /* @__PURE__ */ React6.createElement(
    Select4,
    {
      value: shown.role,
      disabled: locked,
      onValueChange: (role) => controls.setChoice(agent.sourceRef, { role })
    },
    /* @__PURE__ */ React6.createElement(SelectTrigger4, { id: `${id}-role`, "aria-label": t5("agent.role") }, /* @__PURE__ */ React6.createElement(SelectValue4, null)),
    /* @__PURE__ */ React6.createElement(SelectContent4, null, IMPORT_ROLES.map((role) => /* @__PURE__ */ React6.createElement(SelectItem4, { key: role, value: role }, t5(`role.${role}`))), !IMPORT_ROLES.includes(shown.role) && /* @__PURE__ */ React6.createElement(SelectItem4, { value: shown.role }, shown.role))
  )), !team && /* @__PURE__ */ React6.createElement(React6.Fragment, null, /* @__PURE__ */ React6.createElement("div", { className: "flex flex-col gap-1.5" }, /* @__PURE__ */ React6.createElement(Label6, { htmlFor: `${id}-project`, className: "text-xs" }, t5("agent.project")), projects ? /* @__PURE__ */ React6.createElement(
    Select4,
    {
      value: shown.project ?? NO_PROJECT,
      disabled: locked,
      onValueChange: (project) => controls.setChoice(agent.sourceRef, { project: project === NO_PROJECT ? null : project })
    },
    /* @__PURE__ */ React6.createElement(SelectTrigger4, { id: `${id}-project`, "aria-label": t5("agent.project") }, /* @__PURE__ */ React6.createElement(SelectValue4, null)),
    /* @__PURE__ */ React6.createElement(SelectContent4, null, /* @__PURE__ */ React6.createElement(SelectItem4, { value: NO_PROJECT }, t5("agent.projectNone")), projects.map((option) => /* @__PURE__ */ React6.createElement(SelectItem4, { key: option.slug, value: option.slug }, option.known ? option.label : t5("agent.projectUnknown", { slug: option.slug }))))
  ) : (
    // A daemon that lists no project (an older one, or none to list): the slug is typed.
    /* @__PURE__ */ React6.createElement(
      Input6,
      {
        id: `${id}-project`,
        value: shown.project ?? "",
        placeholder: t5("agent.projectNone"),
        maxLength: 64,
        disabled: locked,
        onChange: (event) => controls.setChoice(agent.sourceRef, { project: event.target.value.trim() || null })
      }
    )
  )), /* @__PURE__ */ React6.createElement("div", { className: "flex flex-col gap-1.5" }, /* @__PURE__ */ React6.createElement(Label6, { htmlFor: `${id}-cwd`, className: "text-xs" }, t5("agent.cwd")), /* @__PURE__ */ React6.createElement(
    Input6,
    {
      id: `${id}-cwd`,
      value: shown.cwd ?? "",
      placeholder: t5("agent.cwdNone"),
      maxLength: 1024,
      disabled: locked,
      "aria-invalid": agent.cwdMissing === true,
      onChange: (event) => controls.setChoice(agent.sourceRef, { cwd: event.target.value })
    }
  )))), included && agent.cwdMissing && /* @__PURE__ */ React6.createElement(Notice, { tone: "warning" }, t5("agent.cwdMissing")), included && agent.cwdSuggestion && !shown.cwd && /* @__PURE__ */ React6.createElement(Notice, { tone: "warning" }, /* @__PURE__ */ React6.createElement("div", { className: "flex flex-wrap items-center gap-2" }, /* @__PURE__ */ React6.createElement("span", { className: "min-w-0 break-all" }, t5("agent.cwdSuggested", { path: agent.cwdSuggestion })), /* @__PURE__ */ React6.createElement(
    Button8,
    {
      size: "sm",
      variant: "outline",
      disabled: locked,
      onClick: () => controls.setChoice(agent.sourceRef, { cwd: agent.cwdSuggestion ?? null })
    },
    t5("agent.cwdUse")
  ))), included && elements.length > 0 && /* @__PURE__ */ React6.createElement("div", { className: "flex flex-col gap-1.5" }, /* @__PURE__ */ React6.createElement("span", { className: "text-xs text-muted-foreground" }, t5("agent.elements")), /* @__PURE__ */ React6.createElement("div", { className: "flex flex-wrap gap-1.5" }, elements.map((element) => {
    const on = shown.elements[element] ?? true;
    return /* @__PURE__ */ React6.createElement(
      ElementToggle,
      {
        key: element,
        element,
        count: agent.elements?.[element]?.count ?? 0,
        on,
        disabled: locked,
        onToggle: () => controls.setChoice(agent.sourceRef, { elements: { ...choice?.elements, [element]: !on } })
      }
    );
  }))), team && included && (shown.elements.mcp === true || shown.elements.routines === true) && /* @__PURE__ */ React6.createElement("p", { className: "text-xs text-muted-foreground" }, t5("team.createdOff")), !team && included && (agent.activeRoutines ?? 0) > 0 && shown.elements.routines === true && /* @__PURE__ */ React6.createElement("div", { className: "flex items-start gap-3" }, /* @__PURE__ */ React6.createElement(
    Switch4,
    {
      id: `${id}-routines`,
      checked: shown.keepRoutinesActive,
      disabled: locked,
      onCheckedChange: (checked) => controls.setChoice(agent.sourceRef, { keepRoutinesActive: checked })
    }
  ), /* @__PURE__ */ React6.createElement("div", { className: "flex min-w-0 flex-col gap-0.5" }, /* @__PURE__ */ React6.createElement(Label6, { htmlFor: `${id}-routines`, className: "text-xs" }, t5("agent.routinesActive", { count: agent.activeRoutines ?? 0 })), /* @__PURE__ */ React6.createElement("span", { className: "text-xs text-muted-foreground" }, t5("agent.routinesActiveHint")))), /* @__PURE__ */ React6.createElement(WarningList, { items: agent.warnings }));
}
function PreviewStep() {
  const { value, controls } = useImport();
  const preview = value.preview;
  const { included } = applySummary(preview, value.choices);
  const warnings = [...value.warnings, ...preview?.warnings ?? []];
  return /* @__PURE__ */ React6.createElement("div", { className: "flex flex-col gap-4" }, /* @__PURE__ */ React6.createElement("div", { className: "flex flex-col gap-1" }, /* @__PURE__ */ React6.createElement("h3", { className: "text-sm font-medium" }, t5("preview.title")), value.staged && /* @__PURE__ */ React6.createElement("p", { className: "text-xs text-muted-foreground" }, t5("preview.archive", { size: formatSize(value.staged.size), time: formatTime(value.staged.expiresAt) }))), !value.ready && /* @__PURE__ */ React6.createElement(Notice, { tone: "warning" }, t5("preview.notReady")), value.ready && preview && preview.agents.length === 0 && /* @__PURE__ */ React6.createElement(Notice, null, t5("preview.empty")), warnings.length > 0 && /* @__PURE__ */ React6.createElement("div", { className: "flex flex-col gap-1.5 rounded-md bg-amber-500/10 p-3" }, /* @__PURE__ */ React6.createElement("span", { className: "text-sm font-medium" }, t5("preview.warnings")), /* @__PURE__ */ React6.createElement(WarningList, { items: warnings })), preview && preview.agents.length > 0 && /* @__PURE__ */ React6.createElement(React6.Fragment, null, /* @__PURE__ */ React6.createElement("p", { className: "text-xs text-muted-foreground" }, t5("preview.count", { count: preview.agents.length })), /* @__PURE__ */ React6.createElement("ul", { className: "flex flex-col gap-3" }, preview.agents.map((agent) => /* @__PURE__ */ React6.createElement(AgentCard, { key: agent.sourceRef, agent })))), value.busy && /* @__PURE__ */ React6.createElement("p", { role: "status", className: "text-sm text-muted-foreground" }, t5("previewing")), /* @__PURE__ */ React6.createElement("div", { className: "flex flex-wrap items-center justify-end gap-2" }, /* @__PURE__ */ React6.createElement(Button8, { variant: "ghost", disabled: value.busy, onClick: controls.reset }, t5("preview.back")), value.ready && controls.dirty && /* @__PURE__ */ React6.createElement(Button8, { variant: "outline", disabled: value.busy, onClick: () => void controls.refresh() }, t5("preview.refresh")), /* @__PURE__ */ React6.createElement(Button8, { disabled: value.busy || !value.ready || controls.dirty || included === 0, onClick: () => void controls.apply() }, t5("preview.apply", { count: included }))));
}
var STATUS_CLASS = {
  created: "bg-primary/15 text-foreground",
  updated: "bg-primary/15 text-foreground",
  skipped: "bg-muted text-muted-foreground",
  failed: "bg-destructive/15 text-destructive"
};
function ResultStep({ onDone }) {
  const { value, controls } = useImport();
  const result = value.result;
  if (!result) return null;
  const ok = result.agents.filter((agent) => agent.status === "created" || agent.status === "updated").length;
  const failed = result.agents.filter((agent) => agent.status === "failed").length;
  return /* @__PURE__ */ React6.createElement("div", { className: "flex flex-col gap-4" }, /* @__PURE__ */ React6.createElement("div", { className: "flex flex-col gap-1" }, /* @__PURE__ */ React6.createElement("h3", { className: "text-sm font-medium" }, t5("result.title")), /* @__PURE__ */ React6.createElement("p", { className: "text-xs text-muted-foreground" }, t5("result.summary", { ok, failed }))), /* @__PURE__ */ React6.createElement(WarningList, { items: result.warnings }), /* @__PURE__ */ React6.createElement("ul", { className: "flex flex-col gap-2" }, result.agents.map((agent) => /* @__PURE__ */ React6.createElement("li", { key: agent.sourceRef, className: "flex flex-col gap-1.5 rounded-lg bg-muted/40 p-3" }, /* @__PURE__ */ React6.createElement("div", { className: "flex items-center gap-3" }, /* @__PURE__ */ React6.createElement("span", { className: "min-w-0 flex-1 truncate text-sm font-medium" }, agent.agent ?? agent.displayName), /* @__PURE__ */ React6.createElement(Chip, { className: STATUS_CLASS[agent.status] }, t5(`result.${agent.status}`))), agent.error && /* @__PURE__ */ React6.createElement("p", { className: "text-xs text-destructive" }, agent.error), /* @__PURE__ */ React6.createElement(WarningList, { items: agent.warnings })))), /* @__PURE__ */ React6.createElement("div", { className: "flex flex-wrap items-center justify-end gap-2" }, /* @__PURE__ */ React6.createElement(Button8, { variant: "outline", onClick: controls.reset }, t5("result.again")), onDone && /* @__PURE__ */ React6.createElement(Button8, { onClick: onDone }, t5("result.done"))));
}
function Assistant({ onDone }) {
  const { value } = useImport();
  return /* @__PURE__ */ React6.createElement("div", { className: "flex flex-col gap-4" }, value.error && /* @__PURE__ */ React6.createElement(Notice, { tone: "error" }, value.error), value.step !== "result" && /* @__PURE__ */ React6.createElement(FolderFiles, null), value.step === "source" && /* @__PURE__ */ React6.createElement(SourceStep, null), value.step === "preview" && /* @__PURE__ */ React6.createElement(PreviewStep, null), value.step === "result" && /* @__PURE__ */ React6.createElement(ResultStep, { onDone }));
}
function AgentImportSettings({ api }) {
  return /* @__PURE__ */ React6.createElement(AgentImportProvider, { api }, /* @__PURE__ */ React6.createElement("section", { className: "flex flex-col gap-5 p-4" }, /* @__PURE__ */ React6.createElement("div", { className: "flex flex-col gap-1" }, /* @__PURE__ */ React6.createElement("h2", { className: "text-base font-semibold" }, t5("title")), /* @__PURE__ */ React6.createElement("p", { className: "text-sm text-muted-foreground" }, t5("intro"))), /* @__PURE__ */ React6.createElement(Assistant, null)));
}
function DialogBody({ onPending, onDone }) {
  const { value } = useImport();
  const pending2 = value.step === "preview" || value.busy;
  React6.useEffect(() => onPending(pending2), [onPending, pending2]);
  return /* @__PURE__ */ React6.createElement(Assistant, { onDone });
}
function ImportDialog({ api, open, onOpenChange }) {
  const pending2 = React6.useRef(false);
  const setPending2 = React6.useCallback((value) => {
    pending2.current = value;
  }, []);
  const close = React6.useCallback(async (ask) => {
    if (ask && pending2.current) {
      const yes = await ui5.confirmAction({
        title: t5("closeConfirm.title"),
        description: t5("closeConfirm.body"),
        confirmLabel: t5("closeConfirm.yes"),
        destructive: true
      });
      if (!yes) return;
    }
    pending2.current = false;
    onOpenChange(false);
  }, [onOpenChange]);
  return /* @__PURE__ */ React6.createElement(Dialog6, { open, onOpenChange: (next) => {
    if (!next) void close(true);
  } }, /* @__PURE__ */ React6.createElement(DialogContent6, { style: { maxWidth: 720, maxHeight: "85vh", overflowY: "auto" } }, /* @__PURE__ */ React6.createElement(DialogHeader6, null, /* @__PURE__ */ React6.createElement(DialogTitle6, null, t5("title")), /* @__PURE__ */ React6.createElement(DialogDescription6, null, t5("dialogDescription"))), open && /* @__PURE__ */ React6.createElement(AgentImportProvider, { api }, /* @__PURE__ */ React6.createElement(DialogBody, { onPending: setPending2, onDone: () => void close(false) }))));
}
function ToolbarEntry({ api, menuItem = false }) {
  const [open, setOpen] = React6.useState(false);
  const glyph = /* @__PURE__ */ React6.createElement("svg", { viewBox: "0 0 24 24", className: "size-3.5", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, /* @__PURE__ */ React6.createElement("path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }), /* @__PURE__ */ React6.createElement("path", { d: "m7 10 5 5 5-5" }), /* @__PURE__ */ React6.createElement("path", { d: "M12 15V3" }));
  return /* @__PURE__ */ React6.createElement(React6.Fragment, null, menuItem ? /* @__PURE__ */ React6.createElement(MenuActionItem6, { icon: glyph, onClick: () => setOpen(true) }, t5("open")) : /* @__PURE__ */ React6.createElement(Button8, { size: "sm", variant: "outline", className: "h-7 shrink-0 gap-1.5 px-2.5 text-[11.5px] font-medium", onClick: () => setOpen(true) }, glyph, t5("open")), /* @__PURE__ */ React6.createElement(ImportDialog, { api, open, onOpenChange: setOpen }));
}
function RailEntry({ api }) {
  const [open, setOpen] = React6.useState(false);
  return /* @__PURE__ */ React6.createElement(React6.Fragment, null, /* @__PURE__ */ React6.createElement(TooltipProvider2, { delayDuration: 300 }, /* @__PURE__ */ React6.createElement(Tooltip2, null, /* @__PURE__ */ React6.createElement(TooltipTrigger2, { asChild: true }, /* @__PURE__ */ React6.createElement(
    "button",
    {
      type: "button",
      "aria-label": t5("openIcon"),
      onClick: () => setOpen(true),
      className: "grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    },
    /* @__PURE__ */ React6.createElement("svg", { viewBox: "0 0 24 24", className: "size-4", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, /* @__PURE__ */ React6.createElement("path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }), /* @__PURE__ */ React6.createElement("path", { d: "m7 10 5 5 5-5" }), /* @__PURE__ */ React6.createElement("path", { d: "M12 15V3" }))
  )), /* @__PURE__ */ React6.createElement(TooltipContent2, { side: "top", sideOffset: 6, className: "rounded-md bg-popover px-2 py-1 text-[11.5px] font-medium text-popover-foreground shadow-elev-2" }, t5("openIcon")))), /* @__PURE__ */ React6.createElement(ImportDialog, { api, open, onOpenChange: setOpen }));
}
function OnboardingEntry({ api }) {
  const [open, setOpen] = React6.useState(false);
  return /* @__PURE__ */ React6.createElement(React6.Fragment, null, /* @__PURE__ */ React6.createElement(
    "button",
    {
      type: "button",
      className: "text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground",
      onClick: () => setOpen(true)
    },
    t5("openOnboarding")
  ), /* @__PURE__ */ React6.createElement(ImportDialog, { api, open, onOpenChange: setOpen }));
}
function OpenBotEntry({ api }) {
  return /* @__PURE__ */ React6.createElement(
    OpenBotSource,
    {
      label: t5("otherAgentSource.label"),
      description: t5("otherAgentSource.description"),
      skillLabel: t5("otherAgentSource.copySkill"),
      skillCopied: t5("otherAgentSource.skillCopied"),
      skillFailed: t5("otherAgentSource.copyFailed"),
      api
    }
  );
}
var ENTRY_SLOTS = ["agents.toolbar", "onboarding.agent"];
var RAIL_SLOT = "bots.rail.action";
var AGENT_MENU_SLOT = "agent.menu.item";
function apply(ctx) {
  const api = (path, init) => ctx.api(path, init);
  const Settings = () => /* @__PURE__ */ React6.createElement(AgentImportSettings, { api });
  const Toolbar = () => /* @__PURE__ */ React6.createElement(ToolbarEntry, { api });
  const navigate = (href) => ctx.navigate(href);
  const AddTeam = () => /* @__PURE__ */ React6.createElement(AddTeamEntry, { api, navigate });
  const Onboarding = () => /* @__PURE__ */ React6.createElement(OnboardingEntry, { api });
  const Export = () => /* @__PURE__ */ React6.createElement(ExportEntry, { api });
  const MenuImport = () => /* @__PURE__ */ React6.createElement(ToolbarEntry, { api, menuItem: true });
  const MenuExport = () => /* @__PURE__ */ React6.createElement(ExportEntry, { api, menuItem: true });
  const MenuAddTeam = () => /* @__PURE__ */ React6.createElement(AddTeamEntry, { api, navigate, menuItem: true });
  const Rail = () => /* @__PURE__ */ React6.createElement(RailEntry, { api });
  const ExportAgent = () => /* @__PURE__ */ React6.createElement(ExportAgentMenuItem, { api });
  const detect = () => detectHermes(api);
  const stage = (profiles) => stageHermes(api, profiles);
  const HermesEntry = () => /* @__PURE__ */ React6.createElement(HermesSource, { detect, stage });
  const OtherAgents = () => /* @__PURE__ */ React6.createElement(OpenBotEntry, { api });
  ctx.effect(listenForTeams);
  const disposers = [
    ctx.slots.register({ slot: "settings.section", children: { [SOURCE_SLOT]: "list" } }, Settings),
    // After the section: the socket only exists while the section holds it open.
    ctx.slots.register({ slot: SOURCE_SLOT }, OtherAgents),
    ctx.slots.register({ slot: SOURCE_SLOT }, HermesEntry),
    ctx.slots.register({ slot: ENTRY_SLOTS[0] }, Toolbar),
    ctx.slots.register({ slot: ENTRY_SLOTS[0] }, AddTeam),
    ctx.slots.register({ slot: ENTRY_SLOTS[0] }, Export),
    ctx.slots.register({ slot: "agents.action" }, MenuImport),
    ctx.slots.register({ slot: "agents.action" }, MenuAddTeam),
    ctx.slots.register({ slot: "agents.action" }, MenuExport),
    ctx.slots.register({ slot: ENTRY_SLOTS[1] }, Onboarding),
    ctx.slots.register({ slot: RAIL_SLOT }, Rail),
    ctx.slots.register({ slot: AGENT_MENU_SLOT }, ExportAgent)
  ];
  return () => {
    for (const dispose of disposers.reverse()) dispose();
  };
}
export {
  AGENT_MENU_SLOT,
  AgentCard,
  AgentImportProvider,
  CallFailure,
  Chip,
  ENTRY_SLOTS,
  Notice,
  RAIL_SLOT,
  WarningList,
  apply,
  readJson,
  say,
  useImport
};
