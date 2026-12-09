'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const bulk = fs.readFileSync(path.join(root, 'public/bulk-import.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');

test('cards are drawn in time slices and a newer render cancels an older one', () => {
  assert.match(bulk, /const token = \+\+state\.renderToken;/);
  assert.match(bulk, /const FIRST_BATCH = 20;/);
  assert.match(bulk, /if \(next < filtered\.length\) setTimeout\(step, 0\);/);
  // index lookup is a Map, not indexOf inside the loop
  assert.match(bulk, /const indexOf = new Map\(state\.parsedQuestions\.map\(\(q, i\) => \[q, i\]\)\);/);
  // the error list finishes drawing before it scrolls to a card
  assert.match(bulk, /if \(state\.finishCardRender\) state\.finishCardRender\(\);\n        const cardEl = document\.getElementById\('bqCard_' \+ idx\);/);
});

test('card maths is rendered only when the card is near the screen', () => {
  assert.match(bulk, /new IntersectionObserver\(entries => \{/);
  assert.match(bulk, /\{ rootMargin: '900px 0px' \}/);
  assert.match(bulk, /const observer = state\.lazyCardMath \? getLazyMathObserver\(\) : null;\n    if \(!observer\) return renderCardNodeNow\(text\);/);
});

test('the duplicate check redraws cards only when something changed', () => {
  assert.match(bulk, /if \(before !== after\) renderCards\(\);\n    else updateStats\(\);/);
});

test('line numbers are rebuilt only when the number of lines changes', () => {
  assert.match(bulk, /if \(count !== lineNumberCount \|\| ln\.textContent === ''\) \{/);
});

test('imports are saved in batches of 50 and a stopped import resumes safely', () => {
  assert.match(bulk, /const IMPORT_BATCH_SIZE = 50;/);
  assert.match(bulk, /body: JSON\.stringify\(createPayload\.slice\(start, end\)\),/);
  assert.match(bulk, /batchError\.savedCount = start;/);
  // already-saved copies are skipped on retry, counted per identical question
  assert.match(bulk, /const savedToSkip = new Map\(state\.partiallySaved\);/);
  assert.match(bulk, /state\.partiallySaved\.set\(key, \(state\.partiallySaved\.get\(key\) \|\| 0\) \+ 1\);/);
  // a Grand Test that stopped part-way keeps its GT name on retry
  assert.match(bulk, /const paper = state\.partiallySaved\.size && state\.partialGrandTestPaper\n          \? state\.partialGrandTestPaper\n          : await fetchGrandTestPaperName\(true\);/);
  assert.match(bulk, /Click Import again to save the rest - the saved ones will be skipped\./);
});

test('removed difficulty-slider exports no longer throw on page load', () => {
  assert.match(html, /if \(typeof onDiffSlider === 'function'\) window\.onDiffSlider = onDiffSlider;/);
  assert.doesNotMatch(html, /^window\.onDiffSlider\s+= onDiffSlider;/m);
});
