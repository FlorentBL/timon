import { createRoot } from 'react-dom/client';
import { AgentsClient } from '@/app/agents/agents-client';
import { ConstellationCanvasStyle } from '@/app/agents/canvas-constellation-style';
import { ProductWorkspaceWheel } from '@/plugins-client/agents-workspace-wheel';
import { WidgetHost } from '@/components/widget-host/widget-host';
import { answerConfirmsForTests } from '@/components/confirm-dialog/confirm-dialog-context';
import { AGENTS_CANVAS_STYLE_SLOT, AGENTS_WORKSPACE_SELECTOR_SLOT, declareSlot, register } from '@/lib/plugin-host/slots';
import { TIMON_THEME_TOKENS_CSS } from '@/plugins-client/theme-timon-floor';
import { THEME_TOKENS_CSS } from '@/plugins-client/ui-theme-tokens';
import { registerLocale, t } from '@/lib/i18n';
import english from '../../public/locales/en.json';
import { witnessResponses } from './canvas-witness.mjs';

const { agents, projects, workspaces } = witnessResponses();
const reads = new Map([
  ['/api/ui/agents', { agents }],
  ['/api/ui/projects', { projects }],
  ['/api/ui/workspaces', { workspaces }],
  ['/api/ui/agents/active', { agents: [] }],
  ['/api/ui/missions', { missions: [] }],
  ['/api/ui/auth/me', { user: null }],
]);
window.EventSource = undefined;
window.fetch = async (url, options) => {
  const data = reads.get(String(url).split('?')[0]);
  return data && (!options?.method || options.method === 'GET')
    ? Response.json(data) : new Response(null, { status: 404 });
};

// The question proves the app accepted the drop. Never change the next run's topology.
window.drops = 0;
answerConfirmsForTests(() => { window.drops++; return false; });
registerLocale('en', english);
const theme = document.createElement('style');
theme.textContent = THEME_TOKENS_CSS + TIMON_THEME_TOKENS_CSS;
document.head.append(theme);

const product = { pluginId: '@timon/agents', fallback: true };
declareSlot(AGENTS_CANVAS_STYLE_SLOT, 'keyed');
register({ ...product, slot: AGENTS_CANVAS_STYLE_SLOT, key: 'constellation' }, ConstellationCanvasStyle);
declareSlot(AGENTS_WORKSPACE_SELECTOR_SLOT, 'single');
register({ ...product, slot: AGENTS_WORKSPACE_SELECTOR_SLOT }, ProductWorkspaceWheel);
window.unfold = () => [...document.querySelectorAll('button')].find(
  (button) => button.ariaLabel === t('agentsPage.unfoldAllAgents'),
)?.click();
createRoot(document.getElementById('root')).render(<WidgetHost><AgentsClient /></WidgetHost>);

window.__bench = {
  start() {
    this.stamps = [];
    this.tasks = [];
    this.observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) this.tasks.push(entry.duration);
    });
    this.observer.observe({ type: 'longtask' });
    const tick = (t) => {
      this.stamps.push(t);
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  },
  stop() {
    cancelAnimationFrame(this.frame);
    for (const entry of this.observer.takeRecords()) this.tasks.push(entry.duration);
    this.observer.disconnect();
    return { stamps: this.stamps, tasks: this.tasks };
  },
  target() {
    const current = document.querySelectorAll('#halos .ws-halo.amplified');
    const halo = current[0];
    const glow = halo?.querySelector('.ws-halo-glow');
    const ring = document.querySelector('#attach-ring .attach-ring');
    const bounds = glow?.getBoundingClientRect();
    return {
      count: current.length, workspace: halo?.__data__.key,
      visible: !!bounds && bounds.width > 0 && bounds.right > 0 && bounds.left < innerWidth
        && bounds.bottom > 0 && bounds.top < innerHeight && Number(getComputedStyle(halo).opacity) > 0,
      transition: glow && getComputedStyle(glow).transitionDuration,
      ring: !!ring, animation: ring && getComputedStyle(ring).animationName,
      blend: halo && getComputedStyle(halo).mixBlendMode, drops: window.drops,
    };
  },
};
window.__benchCenter = (id) => {
  const g = document.querySelector('svg g.node[data-id="' + CSS.escape(id) + '"]');
  if (!g) return null;
  const r = (g.querySelector('.node-core') ?? g).getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
};
window.__benchEmpty = () => {
  const svg = document.querySelector('svg g.node')?.ownerSVGElement;
  if (!svg) return null;
  const box = svg.getBoundingClientRect();
  for (let fy = 0.5; fy < 0.75; fy += 0.07) for (let fx = 0.25; fx < 0.75; fx += 0.07) {
    const x = box.x + box.width * fx, y = box.y + box.height * fy;
    const el = document.elementFromPoint(x, y);
    if (el && svg.contains(el) && !el.closest('g.node, button, [role=dialog], a')) return { x, y };
  }
  return null;
};
