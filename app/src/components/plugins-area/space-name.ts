/** What the area calls each of its spaces in a sentence: MCP is always written. */
import type { AreaSpace } from '@/lib/area-spaces';
import { t } from '@/lib/i18n';

export function spaceName(space: AreaSpace): string {
  return space === 'connectors' ? t('pluginsArea.types.mcp') : t(`nav.${space}`);
}
