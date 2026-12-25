'use client';

import dynamic from 'next/dynamic';
import { AlignHorizontalDistributeCenter, ChartNetwork, CircleDotDashed, Network, Waypoints } from 'lucide-react';
import { t } from '@/lib/i18n';
import { AGENTS_LEFT_ZONE, AGENTS_RIGHT_ZONE } from '@/app/agents/agents-widget-rails';
import { registerWidget } from './widget';
import { SKILL_ISLAND_KEY, parseSkillIslandParams } from '@/lib/skill-island-content';
import type { IslandParams, TabId } from '@/lib/island-tree';
import { ISLAND_ICON_SKILL } from '@/lib/island-tab-icons';
import { isNavSurfaceAllowed, isPageSurfaceAllowed } from '@/lib/capabilities';
import { registerNavItem } from './nav';
import type { BundledClientPlugin } from './types';
import { widgetPicto } from './widget-pictos';
import { TOPBAR_CENTER_ZONE } from '@/components/widget-host/widget-catalog';
import { WorkingAgentsWidget } from './working-agents/working-agents-widget';
import {
  AGENT_FOLDERS_SLOT, AGENT_LOOK_STYLER_SLOT, AGENT_MASCOT_SLOT, AGENTS_CANVAS_STYLE_SLOT, AGENTS_VIEW_SLOT,
  CONNECTORS_ACCESS_SLOT, ITEMS_PAGE_SLOT, ITEMS_ROW_SLOT, ITEMS_TILE_SLOT, PROJECT_SETTINGS_SLOT, SKILLS_HOLDERS_SLOT, SKILLS_RECIPIENTS_SLOT,
} from '@/lib/plugin-host/slots';
import { AGENTS_ACTION_MENU_SLOT } from '@/lib/agents-actions';
import { ProductAgentsActionMenu } from './agents-action-menu';
import { AGENTS_NODE_CARD_SLOT } from '@/lib/agents-node-card';
import { ProductWorkspaceWheel } from './agents-workspace-wheel';
import { AGENTS_WORKSPACE_SELECTOR_SLOT } from '@/lib/agents-workspace-selector';
import { ProductAgentMascot } from '@/components/mascot/agent-mascot';
import { ProductLookStyler } from '@/components/mascot/look-styler/look-styler';

// Loaded on demand (docs/BUNDLE-SIZE.md): statically imported, every page of the app paid for it.
// The skill viewer embeds the file editor (CodeMirror, markdown): first skill tab only.
const SkillIsland = dynamic(() => import('@/components/skills/skill-island').then((m) => m.SkillIsland), { ssr: false });
// Lazy like the island itself: the draft store lives with the editor chunk, and
// a tab restored before it ever loaded has no draft to ask about.
const confirmDocumentClose = (params: IslandParams, tabId: TabId) =>
  import('@/components/chat/file-island').then((m) => m.confirmDocumentClose(params, tabId));
const forgetDocumentDraft = (params: IslandParams, tabId: TabId) => {
  void import('@/components/chat/file-island').then((m) => m.forgetDocumentDraft(params, tabId));
};
// The canvas (d3, the node menus, the agent editor) is the heaviest view of the app: `/agents` only.
const AgentsClient = dynamic(() => import('@/app/agents/agents-client').then((m) => m.AgentsClient), { ssr: false });

const ProductAgentNodeCard = dynamic(() => import('./agents-node-card').then((m) => m.ProductAgentNodeCard), { ssr: false });
const ConstellationCanvasStyle = dynamic(() => import('@/app/agents/canvas-constellation-style').then((m) => m.ConstellationCanvasStyle), { ssr: false });
const CircleCanvasStyle = dynamic(() => import('@/app/agents/canvas-arrangement-styles').then((m) => m.CircleCanvasStyle), { ssr: false });
const LineCanvasStyle = dynamic(() => import('@/app/agents/canvas-arrangement-styles').then((m) => m.LineCanvasStyle), { ssr: false });
const OrgChartCanvasStyle = dynamic(() => import('@/app/agents/canvas-arrangement-styles').then((m) => m.OrgChartCanvasStyle), { ssr: false });
const QueueRail = dynamic(() => import('@/app/agents/queue-rail').then((m) => m.QueueRail), { ssr: false });
const NotificationRail = dynamic(() => import('@/app/agents/notification-rail').then((m) => m.NotificationRail), { ssr: false });
const AgentInjectionsCard = dynamic(() => import('./agent-injections/agent-injections-card').then((m) => m.AgentInjectionsCard), { ssr: false });
const ProductAgentFolders = dynamic(() => import('@/components/agent-folders/agent-folders-section').then((m) => m.ProductAgentFolders), { ssr: false });
// The card connectors and skills share: the Plugins area only.
const ProductItemTile = dynamic(() => import('@/components/plugins-area/items/pieces').then((m) => m.ProductItemTile), { ssr: false });
const ProductItemRow = dynamic(() => import('@/components/plugins-area/items/pieces').then((m) => m.ProductItemRow), { ssr: false });
const ProductItemPage = dynamic(() => import('@/components/plugins-area/items/pieces').then((m) => m.ProductItemPage), { ssr: false });
// The pieces several skill screens share.
const ProductConnectorAccess = dynamic(() => import('@/components/plugins-area/connectors/access-piece').then((m) => m.ProductConnectorAccess), { ssr: false });
const ProductSkillRecipients = dynamic(() => import('@/components/skills/skill-recipients').then((m) => m.ProductSkillRecipients), { ssr: false });
const ProductHolderList = dynamic(() => import('@/components/skills/holder-list').then((m) => m.ProductHolderList), { ssr: false });
const ProjectAgentFoldersSetting =dynamic(() => import('@/components/agent-folders/project-agent-folders-setting').then((m) => m.ProjectAgentFoldersSetting), { ssr: false });
const AgentTrashPanel = dynamic(() => import('./agent-trash/agent-trash-panel').then((m) => m.AgentTrashPanel), { ssr: false });

export const coreAgentsClient: BundledClientPlugin = {
  module: '@timon/agents',
  apply(ctx) {
    // Default occupant of `agent.mascot` (a boot slot, docs/AGENT-MASCOT.md):
    // the agent's meerkat, wherever a screen mounts `AgentMascotHost`. A plugin
    // that takes the slot replaces it everywhere at once; with the module off,
    // each host still paints the product's drawing.
    ctx.register({ slot: AGENT_MASCOT_SLOT, fallback: true }, ProductAgentMascot);
    // Default occupant of `agent.lookstyler` (a boot slot, docs/AGENT-AVATAR.md):
    // the mascot configurator of the onboarding and of the editor's Avatar tab.
    // A plugin that takes the slot changes both at once.
    ctx.register({ slot: AGENT_LOOK_STYLER_SLOT, fallback: true }, ProductLookStyler);
    // Default occupant of `agent.folders` (a boot slot): an agent's extra
    // folders on its page, and the project's in its settings. A plugin that
    // takes the slot changes both at once.
    ctx.register({ slot: AGENT_FOLDERS_SLOT, fallback: true }, ProductAgentFolders);
    // Default occupants of `items.tile`, `items.row` and `items.page` (boot
    // slots): the card of a connector and of a skill in the Plugins area. Skills
    // and MCP servers are routes of this module.
    ctx.register({ slot: ITEMS_TILE_SLOT, fallback: true }, ProductItemTile);
    ctx.register({ slot: ITEMS_ROW_SLOT, fallback: true }, ProductItemRow);
    ctx.register({ slot: ITEMS_PAGE_SLOT, fallback: true }, ProductItemPage);
    // Default occupants of `skills.recipients` and `skills.holders` (boot
    // slots): who receives a skill, and the agents it can be given to, on every
    // screen that shows them.
    ctx.register({ slot: SKILLS_RECIPIENTS_SLOT, fallback: true }, ProductSkillRecipients);
    ctx.register({ slot: SKILLS_HOLDERS_SLOT, fallback: true }, ProductHolderList);
    // Default occupant of `connectors.access`: who gets an MCP server.
    ctx.register({ slot: CONNECTORS_ACCESS_SLOT, fallback: true }, ProductConnectorAccess);
    // The extra folders of the project's agents, in the project's settings: a
    // row that counts them and opens their list (TODO #505).
    ctx.register({ slot: PROJECT_SETTINGS_SLOT, key: 'agent-folders', order: 30 }, ProjectAgentFoldersSetting);
    // The top bar's agent tabs, and the former "Agents list" card: one
    // widget, its options say what it lists (TODO #479). It was on screen
    // before it was a widget, so it lands in the middle of the top bar on
    // every view that never placed nor removed it (`placedByDefault`). No
    // `formerKeys: ['team']`: inheriting the list card's place took the strip
    // out of the bar, into a cockpit rail or a hidden chat tab, on every view
    // that had kept that card — the bar is what everyone had on screen.
    registerWidget(ctx, {
      key: 'working',
      widget: {
        title: t('widgetCatalog.workingAgents.title'), icon: widgetPicto('workingAgents'), description: t('widgetCatalog.workingAgents.description'),
        zone: TOPBAR_CENTER_ZONE, height: 300, minHeight: 120, frame: 'none', bar: true, placedByDefault: true,
      },
      Component: WorkingAgentsWidget,
    });
    registerWidget(ctx, { key: 'notifications', zone: 'agents.notifications', widget: { title: t('widgetCatalog.notificationCenter.title'), icon: widgetPicto('notificationCenter'), description: t('widgetCatalog.notificationCenter.description'), zone: AGENTS_LEFT_ZONE, height: 520, minHeight: 200, frame: 'none' }, Component: NotificationRail });
    registerWidget(ctx, { key: 'tasks', widget: { title: t('widgetCatalog.taskQueue.title'), icon: widgetPicto('taskQueue'), description: t('widgetCatalog.taskQueue.description'), zone: AGENTS_RIGHT_ZONE, height: 400, minHeight: 180, frame: 'none' }, Component: QueueRail });
    registerWidget(ctx, { key: 'injections', widget: { title: t('widgetCatalog.injections.title'), icon: widgetPicto('injections'), description: t('widgetCatalog.injections.description'), zone: 'droite', height: 420, minHeight: 200, frame: 'none' }, Component: AgentInjectionsCard });
    registerNavItem(ctx, { href: '/agents', labelKey: 'nav.agents', icon: Waypoints, order: 30, activeRoutes: ['/chat'] });
    // The views of `/agents` this module brings (`agents.view`, keyed; the
    // selector at the bottom left of the page lists the slot). The canvas is
    // the one the page opens on: `fallback` says so, `/agents` is its address.
    if (isPageSurfaceAllowed(ctx.caps, '/agents')) {
      ctx.register({ slot: AGENTS_ACTION_MENU_SLOT, fallback: true }, ProductAgentsActionMenu);
      // The card of a canvas node (`agents.node.card`): loaded with the canvas, on demand.
      ctx.register({ slot: AGENTS_NODE_CARD_SLOT, fallback: true }, ProductAgentNodeCard);
      // The canvas's workspace selector (`agents.workspace.selector`, single): the wheel of cards, which a plugin replaces.
      ctx.register({ slot: AGENTS_WORKSPACE_SELECTOR_SLOT, fallback: true }, ProductWorkspaceWheel);
      ctx.register({ slot: AGENTS_VIEW_SLOT, fallback: true, key: 'canvas', view: { label: 'agentsViews.canvas', Icon: Waypoints, order: 10 } }, AgentsClient);
      // The canvas's styles (`agents.canvas.style`, keyed). The reporting graph is the fallback, so a plugin's
      // style is listed beside it and a remembered choice that no longer exists lands on it.
      ctx.register({ slot: AGENTS_CANVAS_STYLE_SLOT, fallback: true, key: 'constellation', view: { label: 'agentsPage.graph.constellation', Icon: ChartNetwork, order: 10 } }, ConstellationCanvasStyle);
      // The three arrangements: styles like any other, offered as buttons beside the workspace wheel rather than in
      // the style menu (their keys are `ARRANGEMENTS`). Selecting the pressed one again goes back to the fallback.
      ctx.register({ slot: AGENTS_CANVAS_STYLE_SLOT, key: 'circle', view: { label: 'agentsArrangement.circle', Icon: CircleDotDashed, order: 20 } }, CircleCanvasStyle);
      ctx.register({ slot: AGENTS_CANVAS_STYLE_SLOT, key: 'line', view: { label: 'agentsArrangement.line', Icon: AlignHorizontalDistributeCenter, order: 21 } }, LineCanvasStyle);
      ctx.register({ slot: AGENTS_CANVAS_STYLE_SLOT, key: 'orgchart', view: { label: 'agentsArrangement.orgChart', Icon: Network, order: 22 } }, OrgChartCanvasStyle);
    }
    // Deleted agents, under the trash settings (TODO #476). Same curtain as the
    // Agents page: a viewer who may not open it has no trash to see either.
    if (isNavSurfaceAllowed(ctx.caps, '/agents')) ctx.register({ slot: 'settings.agenttrash' }, AgentTrashPanel);
    // A skill opens in the island workspace, under the same curtain as its space:
    // the permission, not the nav zone a layout may hide.
    if (isNavSurfaceAllowed(ctx.caps, '/skills')) {
      ctx.register({
        slot: 'island.content',
        key: SKILL_ISLAND_KEY,
        island: {
          title: t('islands.skill.title'),
          icon: ISLAND_ICON_SKILL,
          parseParams: parseSkillIslandParams,
          params: {
            id: { type: 'string', required: true, maxLength: 128, description: 'Id of the skill, as listed by `skill_list` (letters, digits, `.`, `_`, `:`, `-`). The daemon resolves it to its file.' },
            mode: { type: 'string', enum: ['preview', 'edit'], description: 'Opens the skill previewed (default) or in the editor; a read-only skill stays previewed.' },
            source: { type: 'string', enum: ['timon', 'claude-user', 'project', 'plugin'], description: 'Opens the entry of this source, even when another source of the same id masks it (`shadowed` in `skill_list`). Absent: the entry that wins.' },
            format: { type: 'string', enum: ['timon', 'claude-skill', 'claude-cmd'], description: 'With `source`: a skill folder or a command of that source, when it has both under the id.' },
          },
          // A masked entry is another document than the winner of its id.
          singletonBy: ['id', 'source', 'format'],
          minWidth: 360,
          // Unsaved changes ask before the tab closes (TIM-0128).
          beforeClose: confirmDocumentClose,
          onClose: forgetDocumentDraft,
        },
      }, SkillIsland);
    }
  },
};
