// Not paired yet: the daemon address and the one-time code.
import { saveConnection } from '../config.js';
import { DEFAULT_BASE_URL, normalizeBaseUrl, checkRemoteUrl, originPermission, pairFailureKey } from '../pairing.js';
import { candidateOrigins, findTimon } from '../discovery.js';
import * as api from '../api.js';
import { t } from '../i18n.js';
import { el, show } from './dom.js';
import { go } from './router.js';
import { state } from './state.js';
import { brand, island, notice } from './frame.js';
import { loadSettings } from '../agents/settings.js';
import { requestAndWait } from '../auto-pair.js';

// Welcome screen of an extension installed on its own. It looks for Timon on this computer (the usual ports, and the address the
// person may have set), then pairs in one click: the daemon shows a card to someone already signed in (the Timon app, or the panel of
// a profile that is already paired) and this view only waits for the answer. Nothing is paired without that approval, and no code is
// typed unless the person opens "Advanced".
async function pairWithoutCode(baseUrl) {
  const abort = new AbortController();
  const waiting = el('div', { class: 'setup' },
    el('div', { class: 'hero' }, el('img', { src: '../icons/icon128.png', alt: '' }), el('h1', {}, t('setupTitle')), el('p', {}, t('pairWaiting'))),
    el('button', { class: 'btn ghost', type: 'button', onclick: () => { abort.abort(); renderSetup(); } }, t('pairCancel')));
  show(el('header', { class: 'topbar' }, brand()), island(waiting));
  try {
    const settings = await loadSettings();
    const outcome = await requestAndWait({ api, baseUrl, profileKey: settings.profileKey, label: settings.label, signal: abort.signal });
    if (abort.signal.aborted) return;
    if (outcome.status !== 'approved') return renderSetup(t(outcome.status === 'denied' ? 'pairDenied' : 'pairTimeout'));
    state.conn = { baseUrl, token: outcome.token };
    await saveConnection(state.conn);
    await chrome.runtime.sendMessage({ type: 'ensure-offscreen' }).catch(() => {});
    go('home');
  } catch (err) {
    if (!abort.signal.aborted) renderSetup(t(err.kind === 'unreachable' ? 'daemonUnreachable' : pairFailureKey(err)));
  }
}

// Where Timon runs: this computer (the default, found by itself) or another one (a server, reached over HTTPS).
function modeSwitch(current) {
  const choice = (mode, label) => el('button', {
    class: `btn small ${current === mode ? '' : 'ghost'}`, type: 'button', id: `mode-${mode}`, 'aria-pressed': String(current === mode),
    onclick: () => (mode === 'remote' ? renderRemoteSetup() : renderSetup()),
  }, label);
  return el('div', { class: 'mode-switch', role: 'group', 'aria-label': t('whereTimonRuns') }, choice('local', t('modeLocal')), choice('remote', t('modeRemote')));
}

// Timon on another computer. Chrome asks permission for that one address, on the click that connects (the only moment it may ask),
// and the pairing only goes over HTTPS: the person is told, before anything is sent, what a Timon elsewhere can then do here.
export function renderRemoteSetup(error, typed = {}) {
  const address = el('input', { id: 'remote-addr', value: typed.address ?? '', placeholder: 'https://my-server.tailXXXX.ts.net', autocomplete: 'off', spellcheck: 'false', inputmode: 'url' });
  const code = el('input', { id: 'remote-code', value: typed.code ?? '', autocomplete: 'off', inputmode: 'text' });
  const message = notice(error ?? '', 'error');
  message.hidden = !error;
  const form = el(
    'form',
    { class: 'setup', id: 'remote-form', onsubmit: (e) => {
      e.preventDefault();
      const keep = { address: address.value, code: code.value };
      const checked = checkRemoteUrl(address.value);
      if (!checked.baseUrl) return renderRemoteSetup(t(checked.error === 'insecure' ? 'remoteInsecure' : 'remoteInvalid'), keep);
      if (!code.value.trim()) return renderRemoteSetup(t('remoteNeedsCode'), keep);
      connectRemote(checked.baseUrl, code.value.trim(), keep);
    } },
    el('div', { class: 'hero' }, el('img', { src: '../icons/icon128.png', alt: '' }), el('h1', {}, t('welcomeTitle')), el('p', {}, t('remoteIntro'))),
    modeSwitch('remote'),
    message,
    notice(t('remoteWarning'), 'error'),
    el('label', {}, t('remoteAddress'), address),
    el('p', { class: 'sg-intro' }, t('remoteAddressHint')),
    el('label', {}, t('pairingCode'), code),
    el('p', { class: 'sg-intro' }, t('remoteCodeHint')),
    el('button', { class: 'btn primary', type: 'submit', id: 'remote-connect' }, t('remoteConnect')),
    el('button', { class: 'btn ghost', type: 'button', id: 'remote-open', onclick: () => {
      const opened = checkRemoteUrl(address.value);
      if (!opened.baseUrl) return renderRemoteSetup(t('remoteInvalid'), { address: address.value, code: code.value });
      chrome.tabs.create({ url: opened.baseUrl }).catch(() => {});
    } }, t('remoteOpenTimon')),
  );
  show(el('header', { class: 'topbar' }, brand()), island(form));
}

async function connectRemote(baseUrl, code, keep) {
  let granted = false;
  // First await of the click handler: Chrome only grants a permission to a request made inside the person's gesture.
  try { granted = await chrome.permissions.request(originPermission(baseUrl)); } catch { granted = false; }
  if (!granted) return renderRemoteSetup(t('remoteDenied'), keep);
  try {
    const token = await api.pair(baseUrl, code);
    state.conn = { baseUrl, token };
    await saveConnection(state.conn);
    await chrome.runtime.sendMessage({ type: 'ensure-offscreen' }).catch(() => {});
    go('home');
  } catch (err) {
    // Nothing was paired: the permission goes back too, the person granted it for a connection that did not happen.
    await chrome.permissions.remove(originPermission(baseUrl)).catch(() => {});
    renderRemoteSetup(t(err.kind === 'unreachable' ? 'remoteUnreachable' : pairFailureKey(err)), keep);
  }
}

// Nothing answered at the typed address: say whether Timon is somewhere else on this computer (a wrong port), else that the browser
// itself may be blocking local access, which is what Brave does by default until it is allowed.
async function describePairFailure(err, baseUrl) {
  if (err?.kind !== 'unreachable') return t(pairFailureKey(err));
  const found = await findTimon(candidateOrigins(null, normalizeBaseUrl)).catch(() => null);
  if (found && found !== baseUrl) return t('pairWrongAddress', new URL(found).host);
  return t('pairUnreachable');
}

export function renderSetup(error) {
  const address = el('input', { id: 'addr', value: '', placeholder: DEFAULT_BASE_URL, autocomplete: 'off' });
  const code = el('input', { id: 'code', autocomplete: 'off', inputmode: 'text' });
  const message = notice(error ?? '', 'error');
  message.hidden = !error;
  // What the welcome shows: searching, then either Timon's address with one button, or how to start Timon and a retry.
  const advanced = el('details', { class: 'setup-advanced', id: 'setup-advanced' });
  const finding = el('div', { class: 'setup-find', id: 'setup-find', role: 'status' }, el('p', {}, t('welcomeSearching')));
  const look = async () => {
    finding.replaceChildren(el('p', {}, t('welcomeSearching')));
    const found = await findTimon(candidateOrigins(address.value, normalizeBaseUrl));
    if (!finding.isConnected) return;
    if (found) {
      // The address field shows where Timon really is, not a port it may not listen on.
      address.value = found;
      finding.replaceChildren(
        el('p', {}, t('welcomeFound', new URL(found).host)),
        el('button', { class: 'btn primary', type: 'button', id: 'welcome-connect', onclick: () => pairWithoutCode(found) }, t('welcomeConnect')),
        el('p', { class: 'sg-intro' }, t('pairAutoHint')));
    } else {
      // Nothing found: the address and code are what is left to do, so they are shown, not folded away.
      advanced.open = true;
      finding.replaceChildren(
        el('p', {}, t('welcomeNotFound')),
        el('button', { class: 'btn', type: 'button', id: 'welcome-retry', onclick: look }, t('welcomeRetry')));
    }
  };
  // Changing the address in "Advanced" looks again there first.
  address.addEventListener('change', look);
  const form = el(
    'form',
    { class: 'setup', onsubmit: async (e) => {
      e.preventDefault();
      // Each missing piece is named: the field starts empty when Timon was not found, and "failed" would blame the wrong thing.
      if (!address.value.trim()) return renderSetup(t('pairNeedsAddress'));
      const baseUrl = normalizeBaseUrl(address.value);
      if (!baseUrl) return renderSetup(t('pairBadAddress'));
      if (!code.value.trim()) return renderSetup(t('pairNeedsCode'));
      try {
        const token = await api.pair(baseUrl, code.value.trim());
        state.conn = { baseUrl, token };
        await saveConnection(state.conn);
        await chrome.runtime.sendMessage({ type: 'ensure-offscreen' }).catch(() => {});
        go('home');
      } catch (err) {
        renderSetup(await describePairFailure(err, baseUrl));
      }
    } },
    el('div', { class: 'hero' }, el('img', { src: '../icons/icon128.png', alt: '' }), el('h1', {}, t('welcomeTitle')), el('p', {}, t('welcomeIntro')), el('p', { class: 'welcome-sites' }, t('welcomeAllSites'))),
    modeSwitch('local'),
    message,
    finding,
    // Last resort, folded: the address and a one-time code from Timon › Settings › Chrome.
    advanced,
  );
  advanced.append(
    el('summary', {}, t('welcomeAdvanced')),
    el('p', { class: 'sg-intro' }, t('setupIntro')),
    el('label', {}, t('daemonAddress'), address),
    el('label', {}, t('pairingCode'), code),
    el('button', { class: 'btn', type: 'submit' }, t('connect')));
  show(el('header', { class: 'topbar' }, brand()), island(form));
  look();
}
