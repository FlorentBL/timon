# plugin-quota-monitor

The product's LLM quota monitor, written **entirely with the SDK**. Guide:
[UI kit, Reading usage](../../public-docs/docs/plugins/ui-kit.md#reading-usage); compatibility rules:
[Manifest](../../public-docs/docs/plugins/manifest.md).

It is the **proof of the open-core contract**: this feature first shipped as a
bundled module (a daemon route, a catalogue entry, an aggregator in
`usage.ts`), which a community author could not have reproduced. It is now an
ordinary package: if something were missing from the SDK, this file would not
compile.

## Two surfaces, one identity

| Slot | What it shows |
|---|---|
| `cockpit.widget` | **one** widget that takes the shape of its zone: in a compact zone, its rings (side by side on the top bar's row, `topbar.widget`, where it starts; stacked in a sidebar) and, on click, the details in the platform's anchored popover (`AnchoredPopover`); in a wide zone (cockpit, chat column), the tile |
| `settings.section` | a settings category: visible providers and thresholds |

The registration carries `bar: true` (admitted on the bar's row),
`placedByDefault` (placed in the bar on every view, even a layout saved
before) and `formerKeys: ['']` (the earlier tile, with no key, gives way if the
user had placed it). The component reads `compact` and `orientation` from its
props.

The compact popover (`472 px` wide) keeps its heading at the top and the
seven-day **Trend** pinned at the bottom while measured providers scroll in a
two-column tile grid with bottom-aligned quota bars above compact unprobed
rows; in a wide zone, the seven-day trend sits above the same provider tiles.
Each provider shows concentric usage rings — short-term hourly or daily quota
inside and weekly or monthly quota outside, or a single ring when one window is
reported — around a scaled brand mark (including fallbacks for Mistral Vibe and
other known backends), and the borderless chart pairs a high-contrast
dual-theme palette and visible point markers with a hover-only time guide and
usage tooltip.

## Capabilities used

- `usage:read`: `ctx.usage.list()`, one `UsageEntry` per active backend,
  never exposing a token or a path;
- `storage`: 90 days of history in `ctx.storage.kv`, one 15-minute slice per
  backend, purged beyond the retention;
- `settings`: warning and critical thresholds, hidden providers and retention,
  declared in the manifest and editable from `/settings` as well as from the
  plugin's category.

The plugin's own routes (`ctx.router()`, mounted on
`/api/plugins/quota-monitor/`): `/all`, `/history`, `/providers`.

## Another person signs in

The browser half is not loaded again when the account signed in on the page
changes, and `ctx.usage.list()` answers for the caller's own accounts. So the
store that feeds both surfaces listens to `onAccountChange` from `@timon/ui`
(client API 20): it drops what it read, ignores a reading still in flight for
the previous account, and reads again. The manifest stays at API 17: the
signal is read from the module as a namespace (`import * as platform`) and
tested before use, so an older Timon still loads the plugin and simply waits
for its next poll.

## Try it

```bash
TIMON_HOME=$(mktemp -d) timon plugin add ./examples/plugin-quota-monitor
```

The package has **no build step**: native ESM, with React and `@timon/ui`
imported from the platform (never bundled).
