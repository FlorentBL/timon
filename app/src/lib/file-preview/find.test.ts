// french-ok-file: accented words, what accent-insensitive search is tested on
/**
 * Find in the file preview over the DOM the Office readers draw: which text
 * matches, across which nodes, and what is never searched.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { findInElement, foldForFind, matchOffsets, stepMatch } from './find';

function root(html: string): Element {
  const dom = new JSDOM(`<div id="r">${html}</div>`);
  return dom.window.document.getElementById('r')!;
}

test('case and accents are set aside, one unit for one unit', () => {
  assert.equal(foldForFind('Été CAFÉ'), 'ete cafe');
  assert.equal(foldForFind('Été').length, 'Été'.length);
  // A letter whose lower case is longer keeps its place.
  assert.equal(foldForFind('İx').length, 2);
  assert.deepEqual(matchOffsets('aaaa', 'aa'), [0, 2]);
  assert.deepEqual(matchOffsets('abc', ''), []);
});

test('a word split over several runs is found, and its range covers both', () => {
  const r = root('<p><span>Bud</span><span>get</span> 2026</p><p>budget</p>');
  const ranges = findInElement(r, 'BUDGET');
  assert.equal(ranges.length, 2);
  assert.equal(ranges[0]!.toString(), 'Budget');
  assert.equal(ranges[1]!.toString(), 'budget');
});

test('two cells side by side are not one word', () => {
  const r = root('<table><tbody><tr><td>ab</td><td>cd</td></tr></tbody></table>');
  assert.equal(findInElement(r, 'bc').length, 0);
  assert.equal(findInElement(r, 'cd').length, 1);
});

test('what the viewer adds is not searched, and an empty query finds nothing', () => {
  const r = root('<div data-find-skip>Sheet A</div><table><thead data-find-skip><tr><th>A</th></tr></thead><tbody><tr><td>a cell</td></tr></tbody></table>');
  assert.equal(findInElement(r, 'a').length, 1);
  assert.equal(findInElement(r, '   ').length, 0);
  assert.equal(findInElement(r, 'Résumé').length, 0);
  assert.equal(findInElement(root('<p>resume</p>'), 'Résumé').length, 1);
});

test('next and previous wrap around', () => {
  assert.equal(stepMatch(-1, 3, 1), 0);
  assert.equal(stepMatch(2, 3, 1), 0);
  assert.equal(stepMatch(0, 3, -1), 2);
  assert.equal(stepMatch(-1, 3, -1), 2);
  assert.equal(stepMatch(0, 0, 1), -1);
});
