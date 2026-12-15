'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '../..');
const questions = fs.readFileSync(path.join(root, 'routes', 'questions.js'), 'utf8');
const frontend = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');

function fnSource(src, signature) {
  const start = src.indexOf(signature);
  assert.ok(start >= 0, signature);
  return src.slice(start, src.indexOf('\n}\n', start) + 3);
}

function loadServerHelpers(rows) {
  const code = [
    'const GT_PAPER_NAME_RE = /^GT\\s*(\\d+)$/i;',
    'const MAX_CHAPTER_FILTERS = 50;',
    fnSource(questions, 'function isPaperQuestionSet('),
    fnSource(questions, 'function parseChapterList('),
    fnSource(questions, 'function paperSetMetadataFilters('),
    fnSource(questions, 'function paperMetadataOf('),
    fnSource(questions, 'function matchesPaperSetMetadata('),
    fnSource(questions, 'function paperSortKey('),
    fnSource(questions, 'async function readPaperFacets('),
    'async function readPaperFacetRows() { return ROWS; }',
    'module.exports = { paperSetMetadataFilters, matchesPaperSetMetadata, readPaperFacets };',
  ].join('\n');
  const sandbox = { module: { exports: null }, ROWS: rows };
  vm.runInNewContext(code, sandbox);
  return sandbox.module.exports;
}

const rows = [
  { paper: 'JEE MAINS', year: '2026', session: '24 JAN MORNING', coverage: 'PCM', klass: '11', chapter: 'Gravitation', concept: 'Orbits' },
  { paper: 'JEE MAINS', year: '2026', session: '24 JAN EVENING', coverage: 'PCM', klass: '12', chapter: 'Optics', concept: 'Lenses' },
  { paper: 'JEE MAINS', year: '2025', session: '', coverage: 'PCM', klass: '11', chapter: 'Kinematics', concept: '' },
];

test('Previous Year paper options are listed per paper + year + session, with coverage', async () => {
  const { readPaperFacets } = loadServerHelpers(rows);
  const facets = await readPaperFacets('', 'previous_year', {});
  const papers = JSON.parse(JSON.stringify(facets.papers));
  assert.deepEqual(papers, [
    { paper: 'JEE MAINS', year: '2026', session: '24 JAN EVENING', coverage: 'PCM' },
    { paper: 'JEE MAINS', year: '2026', session: '24 JAN MORNING', coverage: 'PCM' },
    { paper: 'JEE MAINS', year: '2025', session: '', coverage: 'PCM' },
  ]);
  // Concepts follow the selected session.
  const morning = await readPaperFacets('', 'previous_year', { paper: 'JEE MAINS', paperYear: '2026', paperSession: '24 JAN MORNING' });
  assert.deepEqual([...morning.paperConcepts], ['Orbits']);
});

test('Selecting a session shows only that session', () => {
  const { paperSetMetadataFilters, matchesPaperSetMetadata } = loadServerHelpers(rows);
  const q = (session) => ({ previousYear: { paper: 'JEE MAINS', year: '2026', session } });
  const filters = paperSetMetadataFilters({ questionSet: 'previous_year', paper: 'JEE MAINS', paperYear: '2026', paperSession: '24 Jan Morning' });
  assert.equal(matchesPaperSetMetadata(q('24 JAN MORNING'), filters), true);
  assert.equal(matchesPaperSetMetadata(q('24 JAN EVENING'), filters), false);
  // Older clients that send no session still see every session of the paper.
  const noSession = paperSetMetadataFilters({ questionSet: 'previous_year', paper: 'JEE MAINS', paperYear: '2026' });
  assert.equal(matchesPaperSetMetadata(q('24 JAN EVENING'), noSession), true);
});

test('Dropdown text is "paper · year · session · coverage" and the selection carries the session', () => {
  assert.match(frontend, /option\.value=isPreviousYearSet\?JSON\.stringify\(\{paper,year,session\}\):paper;/);
  assert.match(frontend, /\[paper,year&&!paper\.includes\(year\)\?year:'',session,coverage\]\.filter\(Boolean\)\.join\(' · '\)/);
  assert.match(frontend, /if\(selected\.paper&&typeof selected\.session==='string'\)params\.set\('paperSession',selected\.session\);/);
});
