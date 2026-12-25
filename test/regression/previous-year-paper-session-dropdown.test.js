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
    'const GT_PAPER_NAME_RE = /^(?:(?:NEET|JEE|KCET)\\s+)?GT\\s*(\\d+)$/i;',
    'const MAX_CHAPTER_FILTERS = 50;',
    "const SAVED_QUESTION_EXAMS = ['NEET', 'JEE', 'KCET', 'NEET/JEE'];",
    fnSource(questions, 'function examFilterValues('),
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
  { paper: 'JEE MAINS', year: '2026', session: '24 JAN MORNING', coverage: 'PCM', klass: '11', chapter: 'Gravitation', concept: 'Orbits', exams: ['JEE'] },
  { paper: 'JEE MAINS', year: '2026', session: '24 JAN EVENING', coverage: 'PCM', klass: '12', chapter: 'Optics', concept: 'Lenses', exams: ['JEE'] },
  { paper: 'JEE MAINS', year: '2025', session: '', coverage: 'PCM', klass: '11', chapter: 'Kinematics', concept: '', exams: ['JEE'] },
];
const neetRow = { paper: 'NEET', year: '2025', session: 'Q1', coverage: 'PCB', klass: '12', chapter: 'Genetics', concept: 'DNA', exams: ['NEET'] };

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

test('Dropdown shows only the session and the selection carries paper, year and session', () => {
  assert.match(frontend, /option\.value=isPreviousYearSet\?JSON\.stringify\(\{paper,year,session\}\):paper;/);
  assert.match(frontend, /:sessionCounts\[session\.toLowerCase\(\)\]>1\s*\?session\+' · '\+paperWithYear\s*:session;/);
  assert.match(frontend, /if\(selected\.paper&&typeof selected\.session==='string'\)params\.set\('paperSession',selected\.session\);/);
});

test('Paper list follows the selected exam type and year', async () => {
  const { readPaperFacets } = loadServerHelpers([...rows, neetRow]);
  const names = (facets) => Array.from(facets.papers, item => `${item.paper}|${item.year}|${item.session}`);
  const all = await readPaperFacets('', 'previous_year', {});
  assert.equal(all.papers.length, 4);
  assert.deepEqual(names(await readPaperFacets('', 'previous_year', { exam: 'NEET' })), ['NEET|2025|Q1']);
  assert.deepEqual(names(await readPaperFacets('', 'previous_year', { exam: 'JEE', year: '2026' })),
    ['JEE MAINS|2026|24 JAN EVENING', 'JEE MAINS|2026|24 JAN MORNING']);
  assert.deepEqual(names(await readPaperFacets('', 'previous_year', { exam: 'JEE', year: '2025' })), ['JEE MAINS|2025|']);
  assert.deepEqual([...(await readPaperFacets('', 'previous_year', { exam: 'NEET' })).paperConcepts], ['DNA']);
});

test('Exam type is sent for paper sets, years follow it, and a new exam/year clears the paper', () => {
  assert.match(frontend, /if\(facetExam\)params\.set\('exam',facetExam\);/);
  assert.match(questions, /await readPreviousYearFacetYears\(subject, req\.query\.exam\)/);
  assert.match(frontend, /\['fExam','fYear'\]\.forEach[\s\S]{0,300}paperSelect\.value='';/);
});

test('Saved Questions filters are in the order Exam Type -> Year -> Paper', () => {
  const order = ['id="fQuestionSet"', 'id="fExam"', 'id="fYear"', 'id="fPaper"', 'id="fSubject"'].map(id => frontend.indexOf(id));
  assert.ok(order.every((pos, i) => pos > 0 && (i === 0 || pos > order[i - 1])), JSON.stringify(order));
});
