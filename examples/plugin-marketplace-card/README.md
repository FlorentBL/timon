# plugin-marketplace-card

Redraws the cards of the plugin catalog (slot `marketplace.card`: the gallery's
Discover tab and a publisher's page) as one compact row each: the plugin's
name, where it stands on this computer, and an Install icon button when it is
offered. It also adds a block to a plugin's page (slot
`marketplace.plugin.section`) that sums up how many permissions it asks for.
The product's cards come back as soon as the plugin is removed.

The components take no props: they read `useMarketplaceCard()` and
`useMarketplacePage()` from `@timon/ui` (client API 35). The card gets `entry`
(what the signed index lists), `card` (the words the product's card draws,
already in the reader's language), `state` (`available`, `installed`,
`update`, `refused`), `open()` and `install()`. The page gets the plugin's
page, its README already sanitised, its versions and the gestures. The host
keeps every read and every gesture: a replacement never calls the daemon and
never loads an address of the catalog.

What a replacement must respect is in [Slots](../../public-docs/docs/plugins/slots.md),
under `marketplace.card`.

The package deliberately ships no `SIGNATURE` file.
