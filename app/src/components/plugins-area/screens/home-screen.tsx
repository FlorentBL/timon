'use client';

/** `/plugins`: Discover while the marketplace is on, else what is installed. */
import type { ReactElement } from 'react';
import { usePluginsArea } from '../area-data';
import { Loading, Screen } from '../screen-parts';
import { DiscoverScreen } from './discover-screen';
import { InstalledScreen } from './installed-screen';

export function HomeScreen(): ReactElement {
  const { installed, catalogOn } = usePluginsArea();
  if (installed === null) return <Screen testId="plugins-home"><Loading /></Screen>;
  return catalogOn ? <DiscoverScreen /> : <InstalledScreen />;
}
