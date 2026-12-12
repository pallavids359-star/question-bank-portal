'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.resolve(__dirname, '../../public/index.html'), 'utf8');

test('Grand Test / Previous Year cards show their own class, chapter and concept like chapter-wise cards', () => {
  assert.match(html, /const paperMeta=previousYear\|\|grandTest;/);
  assert.match(html, /const cardClass=\(paperMeta&&paperMeta\.klass\)\?paperMeta\.klass:q\.klass;/);
  assert.match(html, /const cardChapter=\(paperMeta&&paperMeta\.chapter\)\?paperMeta\.chapter:q\.chapter;/);
  assert.match(html, /const cardConcept=paperMeta\?\(paperMeta\.concept\|\|''\):q\.topic;/);
  assert.match(html, /Class \$\{escapeHtml\(String\(cardClass\|\|''\)\.replace\(\/\^class\\s\*\/i,''\)\)\} · \$\{escapeHtml\(chapterDisplayName\(q\.subject,cardClass,cardChapter\)\)\}/);
  assert.match(html, /conceptLabel\.textContent='Concept: '\+cardConcept;/);
  // the paper line only names the paper (no repeated class/chapter/concept)
  assert.match(html, /gtMeta\.textContent='Grand Test · '\+\(grandTest\.paper\|\|'Paper'\)\+\(grandTest\.year\?' · '\+grandTest\.year:''\)\+' · '\+grandTest\.coverage;/);
});
