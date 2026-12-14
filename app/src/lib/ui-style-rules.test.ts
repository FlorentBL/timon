import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { MENU_DIMMED, MENU_FOLLOWS } from './menu-colours';

/**
 * UI rules set by the maintainer (08/10/2026, amended 14/10/2026), AGENTS.md rule 16:
 *
 * - **No monospace type** outside code (code blocks, editors, terminals,
 *   command lines). Not for titles, labels, timers, counts or badges:
 *   `tabular-nums` keeps digits steady in the product font.
 * - **No hard horizontal separator lines**: no `divide-y`, no `border-t` /
 *   `border-b` rule between two blocks, no `<hr>`, no `<Separator>`, no element
 *   one pixel tall (`h-px`, `h-[1px]`). Space, grouping and surface contrast
 *   set things apart. Every `h-px` in the tree on 31/10/2026 was a separator
 *   (TODO #744), so that pattern has no exclusion.
 * - **No hard vertical separator lines** between two zones side by side: no
 *   `divide-x`, no `border-l` / `border-r` (nor `border-x`, `border-s`,
 *   `border-e`) drawn between a sidebar and its content, no element one pixel
 *   wide (`w-px`, `w-[1px]`). Split zones are islands on the chrome backdrop
 *   (`.timon-island`, `.timon-island-backdrop`, `--timon-island-gap` in
 *   `styles/globals.css`), the gutter is the divider.
 *
 * The debt frozen in a per-file baseline when the rules came in (446
 * monospace, 113 horizontal, 16 vertical) was paid off on 30/10/2026 (TODO
 * #516), so the ratchet became a ban: no file may hold any of the three.
 *
 * Monospace that IS code carries `code-font: <reason>` on its line or on one
 * of the two lines above. There is no marker for separators.
 *
 * Added on 20/11/2026, same ban, no marker either:
 *
 * - **A picto in a menu item never keeps a colour of its own.** The item
 *   changes its background and its text when hovered, focused or highlighted,
 *   and `--accent` is the primary colour in every theme: a picto left in
 *   `text-muted-foreground` or `text-primary` turns unreadable there. A picto
 *   either carries no text colour (it inherits the item's), or adds the
 *   variants that hand it over to the item (`MENU_FOLLOWS` / `MENU_DIMMED` of
 *   `lib/menu-colours.ts`: `group-hover:`, `group-focus:`,
 *   `group-data-[highlighted]:`), which only work if the item is a `group`.
 *
 * That check reads the syntax tree, not lines (see `menuPictoOffences`):
 * - a menu item is an element with `role="menuitem…"`, or one named like a
 *   menu's item (`DropdownMenuItem`, `ContextMenuItem`, `Dropdown.Item`,
 *   `MenuActionItem`, `…SubTrigger`), in JSX or as an `h()` call;
 * - a picto is, anywhere inside, an `<svg>`, a childless component
 *   (`<Trash2 />`, `<Icon />`), or an element that only wraps those;
 * - class names are read from string literals, and from the constants of the
 *   same file (`const ITEM_ICON = '… text-muted-foreground'`).
 * Out of sight: a picto coloured inside another component (`<MachineIcon />`
 * paints its own), a class string imported from another file, an item that
 * is a `group` through a class it receives. Secondary text (a hint, a count)
 * is not counted: fix it the same way where the highlight recolours the text.
 *
 * What the vertical count leaves out, because it is not a line between two
 * zones (the check reads one line at a time, so a `cn()` spread over several
 * lines escapes the exclusions as well as the count):
 * - a side's colour or style (`border-l-transparent`, `border-r-primary`):
 *   it only styles a border counted on its own, like the horizontal rule;
 * - an explicit width on the left / start side (`border-l-2`, `border-s-4`):
 *   that is an accent bar on a callout, a quote or a pending item;
 * - a line that also rounds the element (`rounded…`, not `rounded-none`):
 *   the outline of a card, a field or a button, not a rule across the page;
 * - a line that makes the side transparent (`border-l border-l-transparent`,
 *   the scrollbar track): nothing is drawn;
 * - focus-only borders (`focus:` / `focus-visible:` / `focus-within:`), the
 *   job of focus rings;
 * - CSS written as CSS (`border-left: …` in a stylesheet or a `<style>`);
 * - a timeline spine drawn on a `before:` pseudo-element (`before:w-px`): it
 *   threads the items of one list, it does not split two zones;
 * - a `w-px` on a resize handle's line (`cursor-col-resize`): the hairline is
 *   the visible part of a control the user drags (TODO #747).
 * A `rounded` class does not excuse `w-px`: a rounded one-pixel bar is still a
 * bar, and that class may belong to another element of the line.
 * Everything else counts, spines drawn with a border, calendar grid lines and
 * drawer edges included: over-counting only asks for a look at the line,
 * under-counting would let a separator through.
 */

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const EXAMPLES = join(SRC, '..', '..', 'examples');
const PLUGINS = join(SRC, '..', '..', 'plugins');

type Kind = 'mono' | 'separator' | 'vseparator';
const KINDS = ['mono', 'separator', 'vseparator'] as const;
type Offences = Record<Kind, Record<string, number>>;

const PATTERNS: Record<Kind, RegExp[]> = {
  mono: [/\bfont-mono\b/g, /monospace/g],
  separator: [
    /\bdivide-y\b/g,
    // `border-t` / `border-b` alone or with a width; a colour such as
    // `border-t-transparent` only styles a rule counted on its own.
    /\bborder-[tb](?![-\w])/g,
    /\bborder-[tb]-[0-9]\b/g,
    /<hr\b/g,
    /<(?:DropdownMenu)?Separator\b/g,
    /\b(?:DropdownMenuSeparator|Separator)\)/g,
    // `min-h-px` and `max-h-px` bound a size, they draw nothing.
    /(?<![-\w])h-(?:px\b|\[1px\])/g,
  ],
  vseparator: [
    /\bdivide-x(?![-\w])/g,
    /\bdivide-x-[0-9]\b/g,
    /(?<![-\w]|focus:|focus-visible:|focus-within:)border-[lrxse](?![-\w])/g,
    // An explicit width on the right / both sides is still a rule; on the
    // left / start side it is an accent bar (see the exclusions above).
    /(?<![-\w]|focus:|focus-visible:|focus-within:)border-[rxe]-[0-9]\b/g,
  ],
};

// A line matching this draws no separator between two zones.
const NOT_A_ZONE_RULE = /\brounded(?:(?![-\w])|-(?![\w-]*none\b))|\bborder-[lrxse]-transparent\b/;

// `min-w-px` and `max-w-px` bound a size, they draw nothing.
const ONE_PIXEL_WIDE = /(?<![-\w]|before:)w-(?:px\b|\[1px\])/g;
const RESIZE_HANDLE = /\bcursor-col-resize\b/;

function sourceFiles(dir: string, ext: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(path, ext);
    return ext.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

function key(path: string): string {
  return relative(join(SRC, '..', '..'), path).split(sep).join('/');
}

function count(text: string, kind: Kind): number {
  const lines = text.split('\n');
  let total = 0;
  lines.forEach((line, i) => {
    if (kind === 'mono' && lines.slice(Math.max(0, i - 2), i + 1).some((l) => l.includes('code-font:'))) return;
    if (kind === 'vseparator' && !RESIZE_HANDLE.test(line)) total += line.match(ONE_PIXEL_WIDE)?.length ?? 0;
    if (kind === 'vseparator' && NOT_A_ZONE_RULE.test(line)) return;
    for (const pattern of PATTERNS[kind]) total += line.match(pattern)?.length ?? 0;
  });
  return total;
}

/** Cheap filter: only a file that can hold a menu item is parsed. */
const MAY_HOLD_MENU_ITEM = /menuitem|Menu\w*(?:Item|SubTrigger)|(?:Menu|Dropdown)\w*\.\w*(?:Item|SubTrigger)/;
const MENU_ITEM_TAG = /^(?:\w+\.)?(?:\w*Menu\w*(?:Item|SubTrigger)|MenuItem)$|^\w*(?:Menu|Dropdown)\w*\.(?:\w*Item|SubTrigger)$/;
/** Items of `components/ui/` that are a `group` on their own. */
const GROUP_ITEM_TAG = /^(?:\w+\.)?(?:DropdownMenu(?:Item|CheckboxItem|RadioItem|SubTrigger)|MenuActionItem)$/;
const CREATE_ELEMENT = /^(?:h|createElement|React\.createElement)$/;
/** `text-…` utilities that set a size, an alignment or a wrap, not a colour. */
const NOT_A_COLOUR = /^(?:xs|sm|base|lg|xl|\dxl|left|center|right|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip|current|inherit|transparent|opacity-\d+|\[(?:length:|[\d.]|calc\(|clamp\().*\])$/;
/** A colour under one of these is not the resting colour. */
const STATE_VARIANT = /^(?:group|peer|hover|focus|active|disabled|data-|aria-)/;
const FOLLOW_VARIANT = /^group-(?:hover|focus|focus-visible|focus-within|data-\[highlighted\]|data-\[state=open\])(?:\/[\w-]+)?$/;
const SHARED_CLASSES: Record<string, string> = { MENU_DIMMED, MENU_FOLLOWS };

/** `dark:group-hover:text-current` → variants `dark`, `group-hover` and utility `text-current`. */
function splitClass(token: string): { variants: string[]; utility: string } {
  const parts: string[] = [];
  let depth = 0;
  let part = '';
  for (const char of token) {
    if (char === '[') depth += 1;
    if (char === ']') depth -= 1;
    if (char === ':' && depth === 0) { parts.push(part); part = ''; } else part += char;
  }
  return { variants: parts, utility: part.replace(/^!/, '') };
}

type TextColours = { fixed: string[]; follows: boolean };

function textColours(classes: string): TextColours {
  const out: TextColours = { fixed: [], follows: false };
  for (const token of classes.split(/\s+/)) {
    const { variants, utility } = splitClass(token);
    if (!utility.startsWith('text-')) continue;
    if (variants.some((v) => FOLLOW_VARIANT.test(v))) out.follows = true;
    if (NOT_A_COLOUR.test(utility.slice('text-'.length))) continue;
    if (!variants.some((v) => STATE_VARIANT.test(v))) out.fixed.push(token);
  }
  return out;
}

type Props = ts.NodeArray<ts.JsxAttributeLike> | ts.NodeArray<ts.ObjectLiteralElementLike>;
/** An element, in JSX or as an `h()` call. */
type El = { node: ts.Node; tag: string; props: Props | null; children: readonly ts.Node[] };

function elementOf(node: ts.Node): El | null {
  if (ts.isJsxElement(node)) {
    const open = node.openingElement;
    return { node, tag: open.tagName.getText(), props: open.attributes.properties, children: node.children };
  }
  if (ts.isJsxSelfClosingElement(node)) {
    return { node, tag: node.tagName.getText(), props: node.attributes.properties, children: [] };
  }
  if (ts.isCallExpression(node) && CREATE_ELEMENT.test(node.expression.getText()) && node.arguments[0]) {
    const [tag, props, ...children] = node.arguments;
    const quoted = ts.isStringLiteralLike(tag) ? tag.text : tag.getText();
    return { node, tag: quoted, props: props && ts.isObjectLiteralExpression(props) ? props.properties : null, children };
  }
  return null;
}

/**
 * The picto offences of one source file: `line N: <Tag> text-…` for every
 * picto of a menu item that keeps a text colour of its own.
 */
function menuPictoOffences(text: string, fileName = 'file.tsx'): string[] {
  if (!MAY_HOLD_MENU_ITEM.test(text)) return [];
  const kind = /\.(?:tsx|jsx|m?js)$/.test(fileName) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
  const constants = new Map<string, ts.Expression>();
  const collect = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) constants.set(node.name.text, node.initializer);
    ts.forEachChild(node, collect);
  };
  collect(source);

  /** Every piece of text an expression can put in a class name. */
  const strings = (node: ts.Node, out: string[] = [], depth = 0): string[] => {
    const visit = (n: ts.Node): void => {
      if (ts.isStringLiteralLike(n)) { out.push(n.text); return; }
      if (ts.isTemplateExpression(n)) out.push(n.head.text, ...n.templateSpans.map((span) => span.literal.text));
      if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
        const shared = SHARED_CLASSES[n.text];
        const local = constants.get(n.text);
        if (shared) out.push(shared);
        else if (local && depth < 3) strings(local, out, depth + 1);
        return;
      }
      ts.forEachChild(n, visit);
    };
    visit(node);
    return out;
  };
  const prop = (el: El, name: string): string => {
    for (const p of el.props ?? []) {
      if (ts.isJsxAttribute(p) && p.name.getText() === name && p.initializer) return strings(p.initializer).join(' ');
      if (ts.isPropertyAssignment(p) && p.name.getText().replace(/['"]/g, '') === name) return strings(p.initializer).join(' ');
    }
    return '';
  };

  const isPictoTag = (tag: string): boolean => tag === 'svg' || /^[A-Z]/.test(tag) || tag.includes('.');
  const isPicto = (el: El): boolean => {
    if (el.tag === 'svg') return true;
    const kids = el.children.filter((child) => !(ts.isJsxText(child) && !child.text.trim()));
    if (kids.length === 0) return isPictoTag(el.tag);
    // A wrapper: nothing inside but pictos, or an expression named like one.
    return kids.every((child) => {
      const inner = elementOf(child);
      if (inner) return isPicto(inner);
      return ts.isJsxExpression(child) && !!child.expression && /icon|glyph|picto/i.test(child.expression.getText());
    });
  };

  const offences: string[] = [];
  const inspectItem = (item: El): void => {
    const grouped = GROUP_ITEM_TAG.test(item.tag) || /(?:^|\s)group(?:\/[\w-]+)?(?:\s|$)/.test(prop(item, 'className'));
    const visit = (node: ts.Node): void => {
      const el = elementOf(node);
      if (el && isPicto(el)) {
        const colours = textColours(prop(el, 'className'));
        if (colours.fixed.length > 0 && !(colours.follows && grouped)) {
          const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
          const why = colours.follows ? ' (the item is not a `group`)' : '';
          offences.push(`line ${line}: <${el.tag}> ${colours.fixed.join(' ')}${why}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    item.children.forEach(visit);
  };
  const walk = (node: ts.Node): void => {
    const el = elementOf(node);
    if (el && el.children.length > 0 && (MENU_ITEM_TAG.test(el.tag) || /(?:^|\s)menuitem/.test(prop(el, 'role')))) inspectItem(el);
    ts.forEachChild(node, walk);
  };
  walk(source);
  return offences;
}

function scanMenuPictos(): string[] {
  const files = [
    ...sourceFiles(SRC, /\.tsx?$/),
    ...sourceFiles(EXAMPLES, /\.(?:m?js|tsx?)$/),
    ...(existsSync(PLUGINS) ? readdirSync(PLUGINS).flatMap((name) => {
      const src = join(PLUGINS, name, 'src');
      return existsSync(src) ? sourceFiles(src, /\.tsx?$/) : [];
    }) : []),
  ];
  return files.flatMap((file) => menuPictoOffences(readFileSync(file, 'utf8'), file).map((offence) => `${key(file)}: picto, ${offence}`));
}

function scan(): Offences {
  const files = [...sourceFiles(SRC, /\.tsx?$/), ...sourceFiles(EXAMPLES, /\.(?:m?js|tsx?)$/)];
  const out: Offences = { mono: {}, separator: {}, vseparator: {} };
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const kind of KINDS) {
      const n = count(text, kind);
      if (n > 0) out[kind][key(file)] = n;
    }
  }
  return out;
}

/*
 * A menu entry that removes something keeps its red text when it is
 * highlighted, so its highlight has to be red as well: red on the accent
 * highlight is unreadable in both themes (TODO #1136). Use
 * `<DropdownMenuItem variant="destructive">`, or `DESTRUCTIVE_MENU_ITEM` from
 * `components/ui/dropdown-menu` on a menu made of buttons.
 *
 * Read on each opening tag of a menu entry (a Radix item, or any element with
 * `role="menuitem"`), across lines: classes held in a constant elsewhere are
 * not seen, which is why the variant and the constant exist.
 */
const OPENING_TAG = /<([A-Za-z][\w.]*)((?:=>|[^>])*)>/g;
const DESTRUCTIVE_ITEM_TAG = /(?:Menu|^Dropdown)[\w.]*Item$/;
const MENU_ITEM_ROLE = /\brole=["']menuitem["']/;
const RED_TEXT = /(?<![-\w])text-destructive\b/;
const RED_HIGHLIGHT = /\b(?:hover|focus|focus-visible|data-\[highlighted\]):bg-destructive\b/;

function unreadableDestructiveItems(text: string): number {
  let total = 0;
  for (const [, name = '', attributes = ''] of text.matchAll(OPENING_TAG)) {
    if (!DESTRUCTIVE_ITEM_TAG.test(name) && !MENU_ITEM_ROLE.test(attributes)) continue;
    if (RED_TEXT.test(attributes) && !RED_HIGHLIGHT.test(attributes)) total += 1;
  }
  return total;
}

test('a destructive menu entry is highlighted in red, not with the accent', () => {
  const offenders = [...sourceFiles(SRC, /\.tsx$/), ...sourceFiles(EXAMPLES, /\.(?:m?js|tsx)$/)]
    .map((file) => [key(file), unreadableDestructiveItems(readFileSync(file, 'utf8'))] as const)
    .filter(([, n]) => n > 0)
    .map(([file, n]) => `${file}: ${n}`);
  assert.deepEqual(
    offenders,
    [],
    'Red text on a menu entry needs a red highlight: `<DropdownMenuItem variant="destructive">`, or `DESTRUCTIVE_MENU_ITEM` on a menu made of buttons.',
  );
});

test('the destructive menu entry rule catches what it is meant to catch', () => {
  assert.equal(unreadableDestructiveItems('<DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => void remove()}>'), 1);
  assert.equal(unreadableDestructiveItems('<DropdownMenuItem key={g} onSelect={run[g]}\n  className={g === "delete" ? "text-destructive focus:text-destructive" : undefined}>'), 1);
  assert.equal(unreadableDestructiveItems('<Dropdown.Item className="text-destructive">'), 1);
  assert.equal(unreadableDestructiveItems('<ContextMenuItem className="text-destructive">'), 1);
  assert.equal(unreadableDestructiveItems('<button type="button" role="menuitem" className={cn(ITEM, danger && \'text-destructive hover:text-destructive\')}>'), 1);
  assert.equal(unreadableDestructiveItems('<DropdownMenuItem variant="destructive" onSelect={() => remove()}>'), 0);
  assert.equal(unreadableDestructiveItems('<Dropdown.Item className="text-destructive focus:bg-destructive/10 focus:text-destructive">'), 0);
  assert.equal(unreadableDestructiveItems('<button role="menuitem" className="text-destructive hover:bg-destructive/10">'), 0);
  // Red text outside a menu entry is not this rule's business.
  assert.equal(unreadableDestructiveItems('<p role="alert" className="text-xs text-destructive">'), 0);
  assert.equal(unreadableDestructiveItems('<button className="hover:text-destructive">'), 0);
});

test('no monospace type outside code, no hard separator line', () => {
  const now = scan();
  const offenders = KINDS.flatMap((kind) => Object.entries(now[kind]).map(([file, n]) => `${file}: ${kind} ${n}`));
  assert.deepEqual(
    offenders,
    [],
    'AGENTS.md rule 16: monospace only for code (mark it `code-font: <reason>`), no horizontal separator lines, and no vertical ones: zones side by side are islands (`.timon-island` on `.timon-island-backdrop`, styles/globals.css).',
  );
});

test('the rule catches what it is meant to catch', () => {
  assert.equal(count('<p className="font-mono text-xs">13m12s</p>', 'mono'), 1);
  assert.equal(count('// code-font: shell command\n<code className="font-mono">', 'mono'), 0);
  assert.equal(count('<ul className="divide-y divide-border">', 'separator'), 1);
  assert.equal(count('<div className="border-t border-border p-1">', 'separator'), 1);
  assert.equal(count('<div className="border-b-2 border-t-transparent">', 'separator'), 1);
  assert.equal(count('<div className="border border-border rounded-xl">', 'separator'), 0);
  assert.equal(count('h(DropdownMenuSeparator)', 'separator'), 1);
  // A one-pixel-tall element is the same line, under any spelling.
  assert.equal(count('<span className="h-px flex-1 bg-border/60" />', 'separator'), 1);
  assert.equal(count('<Dropdown.Separator className="my-1 h-px bg-border" />', 'separator'), 1);
  assert.equal(count('<div className="after:h-px after:bg-border">', 'separator'), 1);
  assert.equal(count('"h-[1px] w-full"', 'separator'), 1);
  assert.equal(count('<div className="min-h-px max-h-px">', 'separator'), 0);
  assert.equal(count('<div className="h-2 w-px">', 'separator'), 0);

  assert.equal(count('<div className="flex divide-x divide-border">', 'vseparator'), 1);
  assert.equal(count('<aside className="w-56 border-r border-border bg-card">', 'vseparator'), 1);
  assert.equal(count('<aside className="md:w-72 md:border-r">', 'vseparator'), 1);
  assert.equal(count('<td className="border-x-2">', 'vseparator'), 1);
  // A side's colour only styles a border counted on its own.
  assert.equal(count('<div className="border-l-primary border-r-sky-500">', 'vseparator'), 0);
  // An accent bar on the left / start side.
  assert.equal(count('<blockquote className="border-l-4 pl-3">', 'vseparator'), 0);
  // The outline of a rounded card, field or button.
  assert.equal(count('<div className="rounded-md border border-l-4">', 'vseparator'), 0);
  assert.equal(count('<div className="rounded-b-xl border-x border-b">', 'vseparator'), 0);
  assert.equal(count('<aside className="rounded-none border-r">', 'vseparator'), 1);
  // A transparent side draws nothing (scrollbar track).
  assert.equal(count('"h-full w-2.5 border-l border-l-transparent p-[1px]"', 'vseparator'), 0);
  // Focus is the focus ring's job.
  assert.equal(count('<input className="focus-visible:border-l">', 'vseparator'), 0);
  // CSS written as CSS is not a utility class.
  assert.equal(count('border-left: 2px solid hsl(var(--border));', 'vseparator'), 0);
  // A one-pixel-wide element is the same line, under any spelling.
  assert.equal(count('<span className="h-3 w-px bg-border" />', 'vseparator'), 1);
  assert.equal(count('"h-4 w-[1px] shrink-0"', 'vseparator'), 1);
  assert.equal(count('<div className="after:w-px after:bg-border">', 'vseparator'), 1);
  assert.equal(count('<span className="h-4 w-px rounded-full bg-border" />', 'vseparator'), 1);
  assert.equal(count('<div className="rounded-xl"><span className="h-4 w-px bg-border" /></div>', 'vseparator'), 1);
  assert.equal(count('<div className="min-w-px max-w-px">', 'vseparator'), 0);
  // A timeline spine and the hairline of a resize handle split no zones.
  assert.equal(count('<ol className="relative before:absolute before:w-px before:bg-border">', 'vseparator'), 0);
  assert.equal(count('<div className="cursor-col-resize after:absolute after:w-px">', 'vseparator'), 0);
});

test('a picto in a menu item never keeps a colour of its own', () => {
  assert.deepEqual(
    scanMenuPictos(),
    [],
    'A picto in a menu item inherits the item\'s colour, or hands its own over when the item is hovered, focused or highlighted: drop the `text-…` class, or add `MENU_FOLLOWS` (use `MENU_DIMMED` for a dimmed picto) from `lib/menu-colours.ts`, on an item that is a `group`.',
  );
});

test('the menu picto rule catches what it is meant to catch', () => {
  const offences = (source: string) => menuPictoOffences(source).length;
  // The Agents page menu as it shipped on 19/11/2026: the label turned to the
  // accent colour on hover, the picto stayed grey.
  assert.deepEqual(menuPictoOffences(`
    function Item({ label, icon: Icon, action, className }) {
      return <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        onClick={action}
        className={cn('flex min-h-9 w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-start text-sm outline-none hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground', className)}
      >
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        {label}
      </button>;
    }`), ['line 10: <Icon> text-muted-foreground']);

  // The shared constants are read with their real value.
  assert.match(MENU_FOLLOWS, /group-hover:text-current/);
  assert.match(MENU_FOLLOWS, /group-focus:text-current/);
  assert.match(MENU_FOLLOWS, /group-data-\[highlighted\]:text-current/);
  assert.ok(MENU_DIMMED.includes(MENU_FOLLOWS));

  // Any fixed colour counts, named ones and opacities included.
  assert.equal(offences('<DropdownMenuItem><Check className="size-4 text-primary" />{label}</DropdownMenuItem>'), 1);
  assert.equal(offences('<DropdownMenuItem><Pin className="text-foreground/60" />{label}</DropdownMenuItem>'), 1);
  assert.equal(offences('<ContextMenuItem><Trash2 className="dark:text-rose-400" />{label}</ContextMenuItem>'), 1);
  assert.equal(offences('<Dropdown.SubTrigger className={ITEM}><ChevronRight className="text-[hsl(var(--muted-foreground))]" /></Dropdown.SubTrigger>'), 1);
  assert.equal(offences('<button role={menuItem ? "menuitem" : undefined}><svg className="text-muted-foreground"><path /></svg>{label}</button>'), 1);
  assert.equal(offences('<div role="menuitemradio"><Circle className="text-primary" />{label}</div>'), 1);
  // A class kept in a constant of the file, and a conditional one.
  assert.equal(offences('const ITEM_ICON = "mr-2 size-3.5 text-muted-foreground";\nconst a = <DropdownMenuItem><Pencil className={ITEM_ICON} />{label}</DropdownMenuItem>;'), 1);
  assert.equal(offences('<DropdownMenuItem><GitBranch className={cn("size-3", here ? "text-primary" : "text-muted-foreground/40")} />{label}</DropdownMenuItem>'), 1);
  // A picto deeper in the item, and a wrapper that only holds one.
  assert.equal(offences('<DropdownMenuItem asChild><Link href="/x"><Bot className="text-muted-foreground" />{label}</Link></DropdownMenuItem>'), 1);
  assert.equal(offences('<button role="menuitem"><span className="grid size-4 text-muted-foreground">{icon}</span>{label}</button>'), 1);
  assert.equal(offences('<DropdownMenuItem>{selected && <Check className="text-primary" />}{label}</DropdownMenuItem>'), 1);
  // Written with `h()`, as the plugin templates are.
  assert.equal(offences("h('button', { role: 'menuitem', tabIndex: -1 }, h(Icon, { className: 'size-4 text-muted-foreground' }), 'Open')"), 1);
  assert.equal(offences("h(DropdownMenuItem, { onSelect }, h(Icon, { className: 'text-primary' }), label)"), 1);

  // No colour of its own: the picto inherits the item's.
  assert.equal(offences('<DropdownMenuItem><Check className="size-4 opacity-60" />{label}</DropdownMenuItem>'), 0);
  assert.equal(offences('<DropdownMenuItem className="text-destructive focus:text-destructive"><Trash2 className="size-3.5" />{label}</DropdownMenuItem>'), 0);
  assert.equal(offences('<button role="menuitem"><Icon className="size-4 text-current" />{label}</button>'), 0);
  // A size, an alignment or a state colour is not a resting colour.
  assert.equal(offences('<DropdownMenuItem><Icon className="text-xs text-[11px] text-center" />{label}</DropdownMenuItem>'), 0);
  assert.equal(offences('<DropdownMenuItem><Icon className="group-data-[disabled]:text-muted-foreground" />{label}</DropdownMenuItem>'), 0);
  // Handed over to the item, which is a `group`.
  assert.equal(offences('<DropdownMenuItem><Check className={cn("size-4 text-primary", MENU_FOLLOWS)} />{label}</DropdownMenuItem>'), 0);
  assert.equal(offences('<DropdownMenuItem><Pencil className={`mr-2 ${MENU_DIMMED}`} />{label}</DropdownMenuItem>'), 0);
  assert.equal(offences('<MenuActionItem icon={<Plus />}><Star className="text-amber-500 group-hover:text-current" />{label}</MenuActionItem>'), 0);
  assert.equal(offences('<button role="menuitem" className="group flex hover:bg-accent"><Icon className="text-muted-foreground group-hover:text-current group-focus:text-current" />{label}</button>'), 0);
  assert.equal(offences('const ITEM = "group flex focus:bg-muted";\nconst a = <Dropdown.Item className={ITEM}><Pin className={cn("size-3 text-muted-foreground/70", MENU_FOLLOWS)} /></Dropdown.Item>;'), 0);
  // The variants do nothing on an item that is no `group`: still a fixed colour.
  assert.deepEqual(
    menuPictoOffences('<Dropdown.Item className="flex focus:bg-muted"><Pin className="text-muted-foreground group-focus:text-current" /></Dropdown.Item>'),
    ['line 1: <Pin> text-muted-foreground (the item is not a `group`)'],
  );

  // Text is not a picto, and a picto outside a menu item is not this rule's.
  assert.equal(offences('<DropdownMenuItem><span className="text-[10.5px] text-muted-foreground">{hint}</span></DropdownMenuItem>'), 0);
  assert.equal(offences('<DropdownMenuItem><Icon /><span className="text-muted-foreground">{label}</span></DropdownMenuItem>'), 0);
  assert.equal(offences('<DropdownMenuLabel><Info className="text-muted-foreground" />{title}</DropdownMenuLabel>'), 0);
  assert.equal(offences('<button className="hover:bg-muted"><Icon className="text-muted-foreground" />{/* not a menuitem */}</button>'), 0);
});
