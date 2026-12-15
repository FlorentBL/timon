/**
 * Logo drafts drawn by a text agent: only square drawings made of a closed
 * list of elements leave the daemon, as `data:` URLs; everything that loads,
 * runs or styles is refused, and the prompt carries the person's words.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LOGO_DRAFT_COUNT, LOGO_DRAFT_MAX_BYTES, generatedSvgProblem, logoDraftPrompt, parseLogoDrafts,
} from './logo-drafts.js';

const svg = (inner: string, attrs = 'viewBox="0 0 256 256"') => `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${inner}</svg>`;
const decode = (url: string) => Buffer.from(url.replace(/^data:image\/svg\+xml;base64,/, ''), 'base64').toString('utf8');

test('a square drawing of allowed elements passes', () => {
  assert.equal(generatedSvgProblem(svg('<rect width="256" height="256" rx="48" fill="#2563eb"/><circle cx="128" cy="128" r="64" fill="#fff"/>')), null);
  assert.equal(generatedSvgProblem(svg('<defs><linearGradient id="g"><stop offset="0" stop-color="#000"/></linearGradient></defs><rect width="256" height="256" fill="url(#g)"/><use href="#g"/>')), null);
  assert.equal(generatedSvgProblem(svg('<text x="128" y="128">A</text>')), null);
});

test('what loads, runs, styles or is not square is refused', () => {
  const refused: Record<string, string> = {
    script: svg('<script>alert(1)</script>'),
    image: svg('<image href="https://example.com/x.png"/>'),
    foreign: svg('<foreignObject><div/></foreignObject>'),
    style: svg('<style>rect{fill:red}</style>'),
    styleAttr: svg('<rect style="fill:red" width="1" height="1"/>'),
    filter: svg('<filter id="f"/>'),
    event: svg('<rect onclick="x()" width="1" height="1"/>'),
    externalUse: svg('<use href="https://example.com/a.svg#x"/>'),
    externalUrl: svg('<rect fill="url(https://example.com/x)" width="1" height="1"/>'),
    cdata: svg('<![CDATA[ x ]]>'),
    doctype: `<!DOCTYPE svg>${svg('')}`,
    pi: svg('<?php echo 1 ?>'),
    noViewBox: svg('<rect width="1" height="1"/>', 'width="256" height="256"'),
    wide: svg('<rect width="1" height="1"/>', 'viewBox="0 0 256 128"'),
    huge: svg(`<path d="${'M0 0'.repeat(LOGO_DRAFT_MAX_BYTES)}"/>`),
  };
  for (const [why, text] of Object.entries(refused)) assert.notEqual(generatedSvgProblem(text), null, why);
});

test('an answer yields its valid drafts, namespaced, deduplicated, at most three', () => {
  const ok = (fill: string) => `<svg viewBox="0 0 256 256"><rect width="256" height="256" fill="${fill}"/></svg>`;
  const reply = [
    'Here are your icons:',
    '```svg', ok('#111'), '```',
    ok('#111'),
    svg('<script>x</script>'),
    ok('#222'), ok('#333'), ok('#444'),
  ].join('\n');
  const drafts = parseLogoDrafts(reply);
  assert.equal(drafts.length, LOGO_DRAFT_COUNT);
  assert.ok(drafts.every((url) => url.startsWith('data:image/svg+xml;base64,')));
  assert.ok(decode(drafts[0]!).startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox'), 'the namespace an <img> needs is added');
  assert.deepEqual(drafts.map((url) => /fill="(#\d+)"/.exec(decode(url))?.[1]), ['#111', '#222', '#333']);
  assert.deepEqual(parseLogoDrafts('no drawing at all'), []);
});

test('the prompt names the app and carries the person\'s description and style', () => {
  const prompt = logoDraftPrompt({ name: 'Acme Mail', pluginLabel: 'Mail', description: '  an inbox for my team ', style: 'monogram' });
  assert.match(prompt, /Application name: Acme Mail/);
  assert.match(prompt, /in the words of its user: an inbox for my team\n/);
  assert.match(prompt, /Style: monogram/);
  assert.doesNotMatch(logoDraftPrompt({ name: 'X', pluginLabel: 'X' }), /Style:|words of its user/);
});
