# Agents canvas style

This browser-only plugin adds a **Rows** style to the Agents canvas. It
registers one entry in the keyed slot `agents.canvas.style` (API 23) and uses
the same `view: { label, icon, order }` metadata as an Agents page view. Timon
ships one style, the reporting graph: the **Canvas style** menu appears beside
**Fit view** once this plugin adds a second one.

The selected component calls `useAgentsCanvasStyle()` with a stable style.
Its pure `layout` receives the resolved hierarchy and live node states and
returns coordinates for each visible node. An optional `paint` callback can
draw regions in the SVG layer behind the avatars. The canvas handles camera
movement, dragging, folds, pins and node menus.

See [Slots](../../public-docs/docs/plugins/slots.md#special-surfaces) for
the contract and [Testing](../../public-docs/docs/plugins/testing.md) for
installation on a test instance.
