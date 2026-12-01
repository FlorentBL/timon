import { checkExternalPairing, acceptExternalPairing, parseExternalAutopair } from './pairing.js';
import { redeemWithRetry } from './auto-pair.js';
import { createSharedSettings } from './agents/shared.js';
import { pendingClipOf, PENDING_KEY as CLIP_PENDING_KEY } from './clips.js';
import { saveConnection, clearConnection, loadConnection } from './config.js';
import * as api from './api.js';
import { t } from './i18n.js';
import { runWatchTick } from './watch/runner.js';
import { registerAsk } from './ask/index.js';
import { MENU_TASK, MENU_KEEP } from './ask/menu.js';
import { badgeText, newCards, notificationOf } from './control.js';
import { buildTaskPage, base64OfDataUrl, classifyTabUrl } from './page.js';
import { PENDING_KEY } from './task-form.js';
import { CACHE_KEY as NEWTAB_CACHE_KEY } from './newtab/model.js';
import { registerNewTab } from './newtab/takeover.js';
import { runRoutineTick, registerRoutineClicks } from './teach/routines.js';
import { CARDS_KEY } from './views/state.js';
import { annotateTool } from './annotate/page-tool.js';
import { createAutonomousAgents } from './agents/index.js';
import { createApprovalWindow } from './agents/approve.js';
import { mascotLookOf } from './mascot/look.js';
import { KEYS as AGENT_KEYS, loadSettings as loadAgentSettings } from './agents/settings.js';

registerAsk();
registerNewTab();

// Autonomous agents: the agents Timon starts anywhere (routines, tasks, other agents) browse in windows of their own.
// OFF until the person switches it on in the settings; agents/index.js holds the rules.
const agents = createAutonomousAgents({
  api: { presence: api.postAutonomousPresence, result: api.postAutonomousResult },
  loadConnection,
  ask: createApprovalWindow(),
  // The agent's small mascot for the halo on its page. Drawing needs a DOM, which a service worker lacks: the offscreen document draws it.
  mascotFor: async (agent) => {
    const conn = await loadConnection();
    if (!conn) return null;
    const known = (await api.listAgents(conn)).flatMap((g) => g.agents).find((a) => a.name === agent);
    const look = mascotLookOf(known);
    if (!look) return null;
    await ensureOffscreen();
    return (await chrome.runtime.sendMessage({ type: 'halo-mascot', look }))?.mascot ?? null;
  },
});
// The settings the person shares between their Chrome profiles (agents/shared.js): a new profile starts from them, a change reaches the others.
const shared = createSharedSettings({
  api: { get: api.getSharedAgentSettings, put: api.putSharedAgentSettings },
  loadConnection,
  area: chrome.storage.local,
});
const SHARED_KEYS = [AGENT_KEYS.enabled, AGENT_KEYS.ask, AGENT_KEYS.javascript, AGENT_KEYS.blocked, AGENT_KEYS.shared];
chrome.tabs.onRemoved.addListener((tabId) => { agents.sessions.forgetTab(tabId).catch(() => {}); });
// A setting that changed is told to the daemon at once, and switching the mode off closes the agents' windows.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !Object.keys(changes).some((k) => k.startsWith('timon.agents.'))) return;
  const off = changes[AGENT_KEYS.enabled] && changes[AGENT_KEYS.enabled].newValue === false;
  (off ? agents.stopAll() : agents.announce()).catch(() => {});
  if (SHARED_KEYS.some((k) => k in changes)) shared.push();
});
// The stream of commands lives in the offscreen document: it must exist whenever Chrome starts, not only once the panel opens.
// onStartup alone is not enough: it does not fire when the extension is loaded fresh (an unpacked one, or one Chrome just
// re-enabled), and an agent whose profile the daemon just opened would wait for a stream that never starts. So the service
// worker also checks each time it starts.
const keepStreamAlive = () => { loadConnection().then((conn) => conn && ensureOffscreen()).catch(() => {}); };
chrome.runtime.onStartup.addListener(keepStreamAlive);
keepStreamAlive();
registerRoutineClicks();

// Clicking the toolbar icon opens the side panel.
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

// Pairing from the Timon web app. Origin is checked in parseExternalPairing.
chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  const automatic = parseExternalAutopair(message, sender);
  if (automatic) {
    autopair(automatic).then((ok) => sendResponse({ ok })).catch(() => sendResponse({ ok: false }));
    return true;
  }
  const pairing = checkExternalPairing(message, sender);
  if (!pairing) {
    sendResponse({ ok: false });
    return false;
  }
  if (pairing.reason) {
    sendResponse({ ok: false, reason: pairing.reason });
    return false;
  }
  // A page may refresh the token of the daemon we already trust, but never repoint
  // an existing pairing to another origin: the user must disconnect first. Then the
  // daemon at the claimed address must vouch for the token (app and daemon are on
  // different ports, so the origin alone proves nothing).
  loadConnection()
    .then(async (existing) => {
      const verdict = await acceptExternalPairing(pairing, { existing, verify: api.verifyToken });
      if (!verdict.ok) return sendResponse(verdict);
      await saveConnection({ baseUrl: pairing.baseUrl, token: pairing.token });
      await ensureOffscreen();
      sendResponse({ ok: true });
    })
    .catch(() => sendResponse({ ok: false, reason: 'verify' }));
  return true;
});

// Automatic pairing: the daemon opened this profile on its own page, which hands over a one-time code. Only when this profile is
// not paired yet (a pairing is never repointed by a page), and the code is redeemed at the origin that served the page.
async function autopair({ code, baseUrl }) {
  const existing = await loadConnection();
  if (existing) return existing.baseUrl === baseUrl;
  // Reading the settings stores this profile's key, which the daemon then finds in the profile's folder to check the code is for this profile.
  const settings = await loadAgentSettings();
  const token = await redeemWithRetry({ api, baseUrl, code, profileKey: settings.profileKey, name: settings.label });
  if (!token) return false;
  await saveConnection({ baseUrl, token });
  await ensureOffscreen();
  await shared.pull();
  await agents.announce();
  return true;
}

// The offscreen document keeps a link to the daemon while the panel is closed.
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: 'src/offscreen.html',
    reasons: ['WORKERS'],
    justification: 'Keeps the connection to the local Timon daemon while the side panel is closed.',
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (message?.type === 'ensure-offscreen') {
    // Also the moment a pairing was just made from the panel: this profile takes the person's shared settings.
    ensureOffscreen().then(() => sendResponse({ ok: true })).then(() => shared.pull()).then(() => agents.announce()).catch(() => {});
    return true;
  }
  if (message?.type === 'get-connection') {
    loadConnection().then((connection) => sendResponse({ connection })).catch(() => sendResponse({ connection: null }));
    return true;
  }
  if (message?.type === 'sign-out') {
    clearConnection().then(async () => {
      chrome.action.setBadgeText({ text: '' }).catch(() => {});
      chrome.storage.session.remove(CARDS_KEY).catch(() => {});
      chrome.storage.local.remove(NEWTAB_CACHE_KEY).catch(() => {});
      if (await chrome.offscreen.hasDocument()) await chrome.offscreen.closeDocument();
      sendResponse({ ok: true });
    });
    return true;
  }
  // Every tick of the offscreen document: the alerts of the page watches, and the ones only this Chrome can read.
  if (message?.type === 'watch-tick') {
    shared.pull().then(() => agents.announce()).catch(() => {});
    loadConnection().then((conn) => conn && Promise.all([runWatchTick({ conn, api, translate: t }), runRoutineTick({ conn, api, translate: t })])).catch(() => {});
    return false;
  }
  // A command for an autonomous agent, from the daemon's stream held by the offscreen document.
  if (message?.type === 'agents-command') {
    agents.handleCommand(message.command).catch(() => {});
    return false;
  }
  // The person's stop, from the panel: one agent, or all.
  if (message?.type === 'agents-stop') {
    (typeof message.agent === 'string' ? agents.stop(message.agent) : agents.stopAll()).then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === 'daemon-status') {
    chrome.storage.session.set({ 'timon.daemonStatus': message.status });
  }
  return false;
});

// ── Control room: badge and notifications ───────────────────────────────────
// The offscreen document reads the cards waiting for the person; here they become the badge and, while the
// panel is closed, a notification for each new one.
const panels = new Set();
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'panel' || port.sender?.id !== chrome.runtime.id) return;
  panels.add(port);
  port.onDisconnect.addListener(() => { panels.delete(port); if (!panels.size) endAnnotation(); });
});

// "Annotate" leaves no trace: when the panel closes, the layer it drew in the page is removed.
async function endAnnotation() {
  const found = (await chrome.storage.session.get('timon.annotateSession').catch(() => ({})))['timon.annotateSession'];
  if (!found) return;
  chrome.storage.session.remove('timon.annotateSession').catch(() => {});
  chrome.scripting.executeScript({ target: { tabId: found.tabId }, func: annotateTool, args: ['stop'] }).catch(() => {});
}

async function onPendingCards(cards) {
  const stored = (await chrome.storage.session.get(CARDS_KEY))[CARDS_KEY];
  const fresh = stored ? newCards(stored.ids, cards) : [];
  await chrome.storage.session.set({ [CARDS_KEY]: { ids: cards.map((c) => c.id), count: cards.length } });
  chrome.action.setBadgeText({ text: badgeText(cards.length) }).catch(() => {});
  if (cards.length) chrome.action.setBadgeBackgroundColor({ color: '#d4572e' }).catch(() => {});
  // The panel being open is the person looking at it: no notification then.
  if (panels.size) return;
  for (const card of fresh) {
    const { title, message } = notificationOf(card, (key, ...subs) => chrome.i18n.getMessage(key, subs) || key);
    chrome.notifications.create(`card:${card.id}`, { type: 'basic', iconUrl: chrome.runtime.getURL('icons/icon128.png'), title, message, priority: 2 });
  }
}

chrome.notifications.onClicked.addListener(async (id) => {
  chrome.notifications.clear(id);
  if (!id.startsWith('card:')) return;
  // The panel opens on the control room; when Chrome refuses to open it from here, the next click on the icon does.
  await chrome.storage.session.set({ [OPEN_CONTROL_KEY]: true });
  const win = await chrome.windows.getLastFocused().catch(() => null);
  if (win?.id !== undefined) chrome.sidePanel.open({ windowId: win.id }).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.id !== chrome.runtime.id || message?.type !== 'pending-cards' || !Array.isArray(message.cards)) return false;
  onPendingCards(message.cards).catch(() => {});
  return false;
});

// Right-click, "Create a Timon task": what was read on that click goes to the side panel, which shows the form.
// A picture past this size would crowd the session storage: the task is made without it.
const SHOT_MAX_CHARS = 4_000_000;

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_TASK || !tab?.id) return;
  // Opening the panel needs the user gesture this click is: first, before anything is awaited.
  const opened = chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
  const url = info.pageUrl ?? tab.url;
  if (!classifyTabUrl(url).ok) { await opened; return; }
  let screenshot = null;
  try {
    // The click grants activeTab for this tab: the picture can be taken now, not later from the panel.
    screenshot = base64OfDataUrl(await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }));
    if (screenshot && screenshot.length > SHOT_MAX_CHARS) screenshot = null;
  } catch { /* a tab that cannot be captured: no picture */ }
  const page = buildTaskPage({ url, title: tab.title, selection: info.selectionText ?? '' });
  await chrome.storage.session.set({ [PENDING_KEY]: { page, screenshot } });
  await opened;
});

// "Keep this" in the page's context menu (created with the others in ask/menu.js): the panel opens on the form, with the page and what was selected.
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_KEEP || !tab?.id) return;
  // Open first: the panel may only be opened while the click still counts as the person's gesture.
  chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
  const pending = pendingClipOf(info, tab);
  if (pending) chrome.storage.session.set({ [CLIP_PENDING_KEY]: pending }).catch(() => {});
});
