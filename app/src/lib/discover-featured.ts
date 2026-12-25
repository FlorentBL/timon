/**
 * The plugins Discover puts forward while the catalog designates none. Edit this
 * list to change them; the first one takes the large card. A plugin named here
 * that is neither installed nor in the catalog reads "Coming soon": nothing of
 * it is claimed.
 */
export type ShippedFeature = {
  /** The plugin's id, as installed and as the catalog lists it. */
  id: string;
  /** A product name: the same in every language. */
  name: string;
  /** The sentence under the name, a key of the locales. */
  textKey: string;
  /** A mail client drawn by the app, with invented names. */
  preview?: 'mailbox';
  /** Files of `app/public`, one per mode; nothing is loaded from elsewhere. */
  image?: { light: string; dark: string };
};

export const SHIPPED_FEATURES: readonly ShippedFeature[] = [
  { id: 'timon-mail', name: 'Timon Mail', textKey: 'pluginsDiscover.featuredText.mail', preview: 'mailbox' },
  {
    id: 'growth-studio',
    name: 'Growth Studio',
    textKey: 'pluginsDiscover.featuredText.growth',
    image: { light: '/discover/growth-studio-light.svg', dark: '/discover/growth-studio-dark.svg' },
  },
];
