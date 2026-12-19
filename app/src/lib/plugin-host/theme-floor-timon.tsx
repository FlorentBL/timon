'use client';

import React, { useCallback, useSyncExternalStore, type ReactElement } from 'react';
import { chromeTheme, subscribePluginSync } from './loader';
import { TIMON_THEME_GLOW_CSS, TIMON_THEME_PLUGIN, TIMON_THEME_TOKENS_CSS } from '@/plugins-client/theme-timon-floor';

/** Stable id, next to the floor's own (`THEME_FLOOR_STYLE_ID`). */
export const TIMON_THEME_FLOOR_STYLE_ID = 'timon-theme-floor-timon';

/**
 * The Timon theme's part of the floor: its tokens and its glows, in the
 * floor's layer, after the product's tokens so they win there.
 *
 * `initialTheme` is the account's theme as the server read it, for the first
 * paint. The theme can change afterwards without a reload (Settings >
 * Appearance), and the glows are a body background no other theme resets: so
 * once the plugin loader has read the account's prefs, this part follows
 * them, and leaves the page with the theme it came with.
 */
export function TimonThemeFloor({ initialTheme }: { initialTheme?: string }): ReactElement | null {
  const fromServer = useCallback((): string | null => initialTheme ?? null, [initialTheme]);
  const current = useSyncExternalStore(subscribePluginSync, chromeTheme, fromServer) ?? initialTheme;
  if (current !== TIMON_THEME_PLUGIN) return null;
  return (
    <style
      id={TIMON_THEME_FLOOR_STYLE_ID}
      dangerouslySetInnerHTML={{ __html: `@layer timon-floor {${TIMON_THEME_TOKENS_CSS}${TIMON_THEME_GLOW_CSS}}` }}
    />
  );
}
