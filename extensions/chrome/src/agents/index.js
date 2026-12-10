// Autonomous agents: the service worker's side. A command arrives from the daemon (relayed by the offscreen document,
// which owns the stream), is checked against what the person decided, run in the agent's own window, and answered.
// Off by default; paused or off means the agent gets an error, never a silent success.
import { AGENT_PATTERN } from './lib.js';
import { isRemoteBase } from '../pairing.js';
import { AccessError, createAccess } from './access.js';
import { createAgentCdp } from './cdp.js';
import { createAgentHalo } from './halo.js';
import { KEYS, loadSettings } from './settings.js';
import { createDownloads } from './downloads.js';
import { createSessions } from './sessions.js';
import { createAgentTools } from './tools.js';

/** The extension stops acting this long before the daemon gives up on a command (120 s). */
export const COMMAND_MARGIN_MS = 10_000;
const MAX_ERROR_CHARS = 480;
const TOOL_NAMES = ['tabs_context', 'tabs_create', 'tabs_close', 'navigate', 'get_page_text', 'read_page', 'find', 'computer', 'form_input', 'upload_file', 'handle_dialog', 'wait_for', 'downloads_list', 'download_file', 'console_messages', 'network_requests', 'network_request', 'javascript_exec'];

const clip = (message) => String(message ?? 'failed').slice(0, MAX_ERROR_CHARS);

/**
 * `api`: { presence(conn, body), result(conn, body) }. `ask({ agent, site, url })` shows the approval window and resolves
 * 'always' | 'once' | 'deny' | 'closed'. `chromeApi` is injected for the tests.
 */
export function createAutonomousAgents({ api, loadConnection, ask, mascotFor, chromeApi = chrome, now = Date.now, sleep }) {
  const sessions = createSessions({ chromeApi });
  const cdp = createAgentCdp({ api: chromeApi.debugger, now });
  // What the agent saw of a tab's console and requests goes with the tab; nothing of it is kept anywhere else.
  chromeApi.tabs.onRemoved?.addListener((tabId) => cdp.forget(tabId));
  chromeApi.debugger?.onDetach?.addListener((source) => cdp.onDetach(source));
  const access = createAccess({
    load: () => loadSettings(chromeApi.storage.local),
    ask,
    remember: async (list, site, entry) => {
      const key = list === 'blocked' ? KEYS.blocked : KEYS.approved;
      const store = (await chromeApi.storage.local.get(key))[key] ?? {};
      store[site] = { ...entry, at: new Date().toISOString() };
      await chromeApi.storage.local.set({ [key]: store });
    },
  });
  // The halo and mascot on the page the agent acts in, as on a tab a person lends (agents/halo.js).
  const halo = createAgentHalo({ cdp, label: (agent) => chromeApi.i18n?.getMessage('haloLabel', [agent]) || `${agent} is using this tab`, mascotFor });
  chromeApi.tabs.onRemoved?.addListener((tabId) => halo.forget(tabId));
  const downloads = createDownloads({ chromeApi, now });
  const tools = createAgentTools({ sessions, access, cdp, halo, downloads, chromeApi, now, ...(sleep ? { sleep } : {}) });
  const running = new Map(); // agent -> number of commands in flight

  /** Runs one command and returns { ok, data? | error? }: never throws, whatever happens. */
  async function execute({ agent, tool, args, deadline, panel_window_id: panelWindowId }) {
    try {
      if (!AGENT_PATTERN.test(agent ?? '')) throw new Error('Invalid agent name');
      const settings = await loadSettings(chromeApi.storage.local);
      if (!settings.enabled) throw new Error('Autonomous agents are switched off in Chrome. Ask the user to switch them on in the Timon extension settings.');
      if (settings.paused) throw new Error('Timon is paused in Chrome. Ask the user to resume it from the extension.');
      if (tool === 'javascript_exec' && !settings.javascript) throw new Error('javascript_exec is switched off in the Timon extension settings. Use get_page_text, read_page or find instead.');
      // A response body is page content the agent could not read otherwise (an API's answer): the same switch as javascript_exec.
      if (tool === 'network_request' && args?.body === true && !settings.javascript) throw new Error('Response bodies are switched off: network_request body:true needs JavaScript to be switched on in the Timon extension settings, like javascript_exec. Without it you still get the headers, status and timing.');
      if (!TOOL_NAMES.includes(tool)) throw new Error(`Unknown tool: ${tool}`);
      const budget = Number.isFinite(deadline) ? deadline - now() - COMMAND_MARGIN_MS : 100_000;
      if (budget <= 0) throw new Error('The deadline ran out before Chrome could act.');
      running.set(agent, (running.get(agent) ?? 0) + 1);
      let timer;
      try {
        const content = await Promise.race([
          tools[tool](agent, args ?? {}, { panelWindowId }),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The deadline ran out before the page answered.')), budget); }),
        ]);
        return { ok: true, data: { content } };
      } finally {
        clearTimeout(timer);
        running.set(agent, (running.get(agent) ?? 1) - 1);
      }
    } catch (err) {
      return { ok: false, error: clip(err instanceof AccessError ? err.message : err?.message) };
    }
  }

  async function handleCommand(command) {
    const conn = await loadConnection();
    if (!conn || typeof command?.id !== 'string') return;
    const outcome = await execute(command);
    // A daemon that no longer wants the answer (deadline, disconnect) refuses it: nothing more to do.
    await api.result(conn, { command_id: command.id, ...outcome }).catch(() => {});
  }

  /** Tells the daemon how things stand: the mode, the pause, the profile's name, who is working where. */
  async function announce() {
    const conn = await loadConnection();
    if (!conn) return;
    const [settings, rows] = await Promise.all([loadSettings(chromeApi.storage.local), sessions.describe()]);
    await api.presence(conn, {
      // A Timon on another computer has no folder of this one to look the key up in: the key stays here.
      profile_key: isRemoteBase(conn.baseUrl) ? null : settings.profileKey, label: settings.label, account: settings.account, enabled: settings.enabled, paused: settings.paused, javascript: settings.javascript,
      agents: rows.map((r) => ({ agent: r.agent, window_id: r.windowId, site: r.site, tabs: r.tabs, since: r.since })),
    }).catch(() => {});
  }

  const forgetDebug = (tabs) => { for (const t of tabs) cdp.forget(t.id); };

  /** The person's stop: the agent's window closes, its tabs are gone, and the daemon is told at once. */
  async function stop(agent) {
    forgetDebug((await sessions.live(agent)).tabs);
    const stopped = await sessions.stop(agent);
    await downloads.forget(agent);
    await announce();
    return stopped;
  }

  /** Turning the mode off, or pausing, ends nothing by itself; off is the person's wish to stop all: windows close. */
  async function stopAll() {
    for (const agent of Object.keys(await sessions.all())) { forgetDebug((await sessions.live(agent)).tabs); await sessions.stop(agent); await downloads.forget(agent); }
    cdp.debug.forgetAll();
    await announce();
  }

  return { execute, handleCommand, announce, stop, stopAll, sessions, running };
}
