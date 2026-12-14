/**
 * "Generate a logo" for a standalone app: Timon has no image model, so a text
 * agent draws three square SVG variants, and only what passes the checks below
 * reaches the person, who picks one (or none) in the "Install as app" dialog.
 *
 * A model's SVG is untrusted text. Beyond the checks every logo meets
 * (`logo.ts`: no script, no event, no reference out of the document), a
 * generated one is held to a closed list of drawing elements, a square
 * `viewBox`, a small size, and no CDATA or processing instruction: what is
 * left is shapes and colours, nothing that loads or runs.
 *
 * The one-shot runs on the main agent's backend, without a mission, tools or
 * Timon's MCP server (`oneShotPrompt`); the whole input is in the prompt.
 */
import type { AgentConfig } from '../agent-config.js';
import { logoBytesProblem } from './logo.js';

/** The looks a person may ask for, besides a free description. */
export const LOGO_DRAFT_STYLES = ['flat', 'outline', 'gradient', 'monogram'] as const;
export type LogoDraftStyle = (typeof LOGO_DRAFT_STYLES)[number];

/** How many variants are asked for, and at most returned. */
export const LOGO_DRAFT_COUNT = 3;

/** Bound on the person's description of the app. */
export const LOGO_DRAFT_DESCRIPTION_MAX = 300;

/** Bound on one generated SVG: an icon of a few shapes, not an illustration. */
export const LOGO_DRAFT_MAX_BYTES = 16 * 1024;

/** How long the agent gets to answer. */
export const LOGO_DRAFT_TIMEOUT_MS = 120_000;

/** The drawing elements a generated logo may hold; anything else refuses it. */
const ALLOWED_ELEMENTS = new Set([
  'svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon',
  'defs', 'lineargradient', 'radialgradient', 'stop', 'clippath', 'mask', 'use', 'title', 'desc', 'text', 'tspan',
]);

const STYLE_BRIEF: Record<LogoDraftStyle, string> = {
  flat: 'flat: two or three solid colours, bold simple shapes, no gradient',
  outline: 'outline: thick strokes (at least 1/12 of the side) on a solid rounded background',
  gradient: 'gradient: one linear or radial gradient background, a single bold white symbol',
  monogram: 'monogram: one or two letters of the name, very bold, centred on a solid rounded background',
};

export const LOGO_DRAFT_SYSTEM_PROMPT = [
  'You design application icons as SVG.',
  `Answer with exactly ${LOGO_DRAFT_COUNT} complete <svg> documents and nothing else: no prose, no markdown fence.`,
  'Each one: xmlns="http://www.w3.org/2000/svg", viewBox="0 0 256 256", a square icon that stays readable at 16 pixels:',
  'one central symbol, few shapes, strong contrast, a filled background shape (rounded square or circle) covering most of the canvas.',
  'Use only svg, g, path, circle, ellipse, rect, line, polyline, polygon, defs, linearGradient, radialGradient, stop, clipPath, mask, use, title, text and tspan.',
  'Never use script, style, image, foreignObject, filter, an event attribute, an external link or an href other than "#id".',
  'Keep each document under 4000 characters. The three variants must differ in symbol or colours.',
].join('\n');

/** The prompt of one request. `description` is the person's own words, bounded by the route. */
export function logoDraftPrompt(input: { name: string; pluginLabel: string; description?: string; style?: LogoDraftStyle }): string {
  const lines = [
    `Application name: ${input.name}`,
    `It is the page "${input.pluginLabel}" of a plugin, opened in its own window.`,
  ];
  if (input.description?.trim()) lines.push(`What it does, in the words of its user: ${input.description.trim()}`);
  if (input.style) lines.push(`Style: ${STYLE_BRIEF[input.style]}`);
  lines.push(`Draw ${LOGO_DRAFT_COUNT} icon variants for it.`);
  return lines.join('\n');
}

/** Why `svg` cannot be a generated logo, or `null`. */
export function generatedSvgProblem(svg: string): string | null {
  if (Buffer.byteLength(svg, 'utf8') > LOGO_DRAFT_MAX_BYTES) return 'too large';
  if (/<!\[CDATA\[|<\?|<!(?!--)/i.test(svg)) return 'a CDATA section, a processing instruction or a declaration';
  for (const match of svg.matchAll(/<\/?\s*([A-Za-z][\w:.-]*)/g)) {
    const tag = (match[1] ?? '').toLowerCase();
    if (!ALLOWED_ELEMENTS.has(tag)) return `the element <${tag}>`;
  }
  if (/\sstyle\s*=/i.test(svg)) return 'a style attribute';
  const viewBox = /<svg\b[^>]*\sviewBox\s*=\s*["']\s*(-?[\d.]+)[\s,]+(-?[\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/i.exec(svg);
  if (!viewBox) return 'no viewBox';
  const width = Number(viewBox[3]);
  const height = Number(viewBox[4]);
  if (!(width > 0) || width !== height) return 'a viewBox that is not square';
  return logoBytesProblem('svg', Buffer.from(svg, 'utf8'));
}

/** `<svg …>` with the namespace an `<img>` needs to draw it, added when the model left it out. */
function withNamespace(svg: string): string {
  if (/<svg\b[^>]*\sxmlns\s*=/i.test(svg)) return svg;
  return svg.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
}

/**
 * The logos in an agent's answer: each `<svg>…</svg>` document, given its
 * namespace, kept only when it passes `generatedSvgProblem`, as a base64
 * `data:` URL. At most `LOGO_DRAFT_COUNT`, duplicates dropped.
 */
export function parseLogoDrafts(reply: string): string[] {
  const out: string[] = [];
  for (const match of reply.matchAll(/<svg\b[\s\S]*?<\/svg\s*>/gi)) {
    const svg = withNamespace(match[0].trim());
    if (generatedSvgProblem(svg)) continue;
    const url = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
    if (!out.includes(url)) out.push(url);
    if (out.length === LOGO_DRAFT_COUNT) break;
  }
  return out;
}

/** No agent or backend can run the one-shot on this install. */
export class LogoDraftUnavailableError extends Error {}

/** Sends one prompt to a text agent, returns its answer. */
export type LogoDraftRunner = (userMessage: string, systemPrompt: string, timeoutMs: number) => Promise<string>;

/**
 * The default runner: the main agent's backend and model when that backend can
 * run a one-shot, else the first local backend that can, on its default model.
 */
export const runLogoDraftsWithMainAgent: LogoDraftRunner = async (userMessage, systemPrompt, timeoutMs) => {
  const { mainAgentName } = await import('../main-agent.js');
  const { loadConfig } = await import('../agent-config.js');
  const { tryDefaultBackendName } = await import('../backends/index.js');
  const { anyEligibleBackend, titleBackendEligibility } = await import('../mission-title-model.js');
  const { oneShotPrompt } = await import('../summary.js');
  const agent = mainAgentName();
  if (!agent) throw new LogoDraftUnavailableError('no main agent');
  let cfg: AgentConfig = {};
  try { cfg = loadConfig(agent); } catch { cfg = {}; }
  const own = cfg.backend ?? tryDefaultBackendName();
  const backend = own && titleBackendEligibility(own).eligible ? own : anyEligibleBackend();
  if (!backend) throw new LogoDraftUnavailableError('no backend can run a one-shot');
  const model = backend === cfg.backend ? cfg.model : undefined;
  const oneShotCfg: AgentConfig = { ...cfg, backend: backend as AgentConfig['backend'], model, reasoningEffort: undefined };
  return oneShotPrompt(agent, oneShotCfg, userMessage, systemPrompt, undefined, timeoutMs);
};
