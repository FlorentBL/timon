'use client';

/**
 * The client halves shipped with the app, in no particular order: what a
 * module puts on screen is ranked by the slot entry itself (`order`), never
 * by its position in this table.
 */

import type { BundledClientPlugin } from './types';
import { uiLayoutClient } from './ui-layout';
import { uiThemeClient } from './ui-theme';
import { vaultClient } from './vault';
import { companyClient } from './company';
import { agentsProjectsClient } from './agents-projects';
import { botsClient } from './bots';
import { coreAgentsClient } from './agents';
import { coreMissionsClient } from './missions';
import { projectsClient } from './projects';
import { dockerSignalClient, gitSignalClient, grepaiSignalClient } from './project-signals';
import { kanbanClient } from './kanban';
import { todoOutcomesClient } from './todo-outcomes';
import { routinesClient } from './routines';
import { triggersClient } from './triggers';
import { memoryClient } from './memory';
import { dreamsClient } from './dreams';
import { mcpAppsClient } from './mcp-apps';
import { remoteAccessClient } from './mcp-remote-access';
import { googleConnectorClient } from './google-connector';
import { agentChatClient } from './agent-chat';
import { coreSettingsClient } from './settings';
import { coreSecretsClient } from './secrets-vault';
import { coreBackendsClient } from './backends';
import { providerClaudeClient } from './provider-claude';
import { providerAcpClient } from './provider-acp';
import { corePluginsClient } from './plugins';
import { marketplaceClient } from './marketplace';
import { workflowsClient } from './workflows';
import { notificationsClient } from './notifications';
import { notificationSoundsClient } from './notification-sounds';
import { localDictationClient } from './local-dictation';
import { terminalWebClient } from './terminal-web';
import { filesWidgetClient } from './files-widget';
import { widgetCardIslandClient } from './widget-card-island';
import { browserEmbeddedClient } from './browser-embedded';
import { browserRecordingClient } from './browser-recording';
import { browserAnnotationsClient } from './browser-annotations';
import { uiDocumentsClient } from './ui-documents';
import { machinesClient } from './machines';
import { chromeExtensionClient } from './chrome-extension';
import { telemetryClient } from './telemetry';
import { updatesClient } from './updates';

export const BUNDLED_CLIENT_PLUGINS: readonly BundledClientPlugin[] = [
  uiThemeClient,
  uiLayoutClient,
  vaultClient,
  coreAgentsClient,
  agentsProjectsClient,
  botsClient,
  companyClient,
  coreMissionsClient,
  projectsClient,
  gitSignalClient,
  dockerSignalClient,
  grepaiSignalClient,
  kanbanClient,
  todoOutcomesClient,
  triggersClient,
  routinesClient,
  memoryClient,
  dreamsClient,
  remoteAccessClient,
  mcpAppsClient,
  googleConnectorClient,
  agentChatClient,
  coreSettingsClient,
  coreSecretsClient,
  coreBackendsClient,
  providerClaudeClient,
  providerAcpClient,
  corePluginsClient,
  marketplaceClient,
  workflowsClient,
  notificationsClient,
  notificationSoundsClient,
  localDictationClient,
  terminalWebClient,
  filesWidgetClient,
  browserEmbeddedClient,
  browserRecordingClient,
  browserAnnotationsClient,
  widgetCardIslandClient,
  uiDocumentsClient,
  machinesClient,
  chromeExtensionClient,
  telemetryClient,
  updatesClient,
];
