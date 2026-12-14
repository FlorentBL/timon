import { createTranslator, useAgentsCanvasStyle } from '@timon/ui';

const t = createTranslator({
  en: { label: 'Rows' },
  fr: { label: 'Rangées' },
});

const icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M4 12h16M4 18h16"/></svg>';

/** @type {import('@timon/ui').AgentsCanvasStyle} */
const rows = {
  showLinks: false,
  precise: true,
  layout(scene, frame) {
    const nodes = scene.nodes.filter((node) => !node.hidden);
    const spacing = 120;
    const cols = Math.min(Math.max(1, nodes.length), Math.max(1, Math.floor(frame.width / spacing)));
    const left = frame.x + (frame.width - (cols - 1) * spacing) / 2;
    return {
      positions: new Map(nodes.map((node, i) => [node.id, {
        x: left + (i % cols) * spacing,
        y: frame.y + 120 + Math.floor(i / cols) * spacing,
      }])),
    };
  },
};

function Rows() {
  useAgentsCanvasStyle(rows);
  return null;
}

export function apply(ctx) {
  return ctx.slots.register(
    { slot: 'agents.canvas.style', key: 'example-rows', view: { label: t('label'), icon, order: 100 } },
    Rows,
  );
}
