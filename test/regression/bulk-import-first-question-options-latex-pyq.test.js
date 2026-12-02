'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const renderer = require('../../public/content-renderer');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const questionsRoute = fs.readFileSync(path.join(root, 'routes/questions.js'), 'utf8');

function loadImporter(values) {
  let src = fs.readFileSync(path.join(root, 'public/bulk-import.js'), 'utf8');
  src = src.replace('_global.validateAll = validateAll;', '_global.validateAll = validateAll; _global.__bqState = state;');
  const field = id => (Object.prototype.hasOwnProperty.call(values, id)
    ? { value: values[id], options: [{ value: '11' }, { value: '12' }] } : null);
  const document = { getElementById: field, querySelector: () => null, querySelectorAll: () => [] };
  const window = { QPMatchDisplay: require('../../public/match-display'), BULK_NCERT_CHAPTERS: {} };
  vm.runInNewContext(src, { window, document, globalThis: window, console, setTimeout, clearTimeout,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} } });
  window.__bqState.autoGrandTestPaper = 'GT7';
  return text => { const qs = window.parseText(text); window.validateAll(qs); return qs; };
}
const paperValues = (mode, extra = {}) => ({
  bqImportMode: mode, bqMetaSubject: 'Chemistry', bqMetaClass: 'Full Syllabus', bqMetaChapter: '',
  bqMetaExam: 'NEET', bqMetaLanguage: 'English', bqMetaMarks: '4', bqMetaNegMarks: '1',
  bqMetaDiff: 'Medium', bqMetaCoverage: 'Subject-wise', ...extra,
});

const NUMERICAL = `@subject: Chemistry
@class: 11
@chapter: Hydrocarbons
@concept: Alkynes
@type: numerical
@difficulty: Medium

1. Molar mass of the major product (Y) formed is ____ $g\\,mol^{-1}$.

Ans: 118

Solution:

Step (i): $Br_2$ adds to styrene.`;

test('a pasted code fence or bold metadata does not break the first question', () => {
  const parse = loadImporter(paperValues('grand_test'));
  for (const text of ['```\n' + NUMERICAL + '\n```', NUMERICAL.replace('@class: 11', '**@class: 11**')]) {
    const qs = parse(text);
    assert.equal(qs.length, 1);
    assert.equal(qs[0].paperClass, '11');
    assert.equal(qs[0].paperChapter, 'Hydrocarbons');
    assert.equal(JSON.stringify(qs[0].errors), '[]');
  }
});

test('numerical: steps after "Ans:" are the solution; "Ans:" after the solution is the answer', () => {
  const parse = loadImporter(paperValues('grand_test'));
  const after = parse(NUMERICAL.replace('Solution:\n\n', ''))[0];
  assert.equal(after.numAnswer, '118');
  assert.match(after.solutionText, /^Step \(i\)/);
  assert.doesNotMatch(after.question, /Step/);
  const before = parse(NUMERICAL.replace('Ans: 118\n\n', '') + '\n\nAns: 118')[0];
  assert.equal(before.numAnswer, '118');
  assert.equal(JSON.stringify(before.errors), '[]');
});

test('options that are really solution steps are flagged, not imported silently', () => {
  const parse = loadImporter(paperValues('grand_test'));
  const q = parse(NUMERICAL.replace('@type: numerical', '@type: Standard MCQ').replace(/Ans: 118[\s\S]*$/,
    'A: $Br_2$ adds to styrene.\nB: Excess $NaNH_2$ removes HBr.\nC: $CH_3I$ alkylates.\nD: Molar mass is 118. Therefore, option B is correct.\n\nAnswer: B'))[0];
  assert.ok(q.errors.some(e => /looks like solution text/.test(e)), q.errors.join(' | '));
});

test('match: the "choose the correct answer" instruction is not part of Column B', () => {
  const parse = loadImporter(paperValues('grand_test'));
  const text = `@subject: Chemistry
@class: 12
@chapter: Alcohols, Phenols and Ethers
@concept: Chemical Reactions of Alcohols
@type: match
@difficulty: Medium

21. Match the LIST-I with LIST-II

Column A

a. Cyclohexanol
b. Phenol

Column B

(i) Lucas test
(ii) Phthalein dye test the correct answer from the options given below:

(A) a-(i), b-(ii)
(B) a-(ii), b-(i)
(C) a-(i), b-(i)
(D) a-(ii), b-(ii)

Answer: A`;
  assert.equal(JSON.stringify(parse(text)[0].columnB), JSON.stringify(['Lucas test', 'Phthalein dye test']));
});

test('LaTeX: balanced $...$ is never given an extra "$" (centroid question)', () => {
  const line = String.raw`and R be a point on the line $x+y=5$ such that the centroid of the triangle PQR is $\left(2 + \cos\alpha,\ 3 + \frac{2}{3}\sin\alpha\right)$.`;
  assert.equal(renderer.ensureMathDelimiters(line), line);
  const spaced = 'on the line $x + y = 5$ such that the centroid of the triangle $PQR$ is';
  assert.equal(renderer.ensureMathDelimiters(spaced), spaced);
  // genuine orphans are still repaired
  assert.equal(renderer.ensureMathDelimiters('The line y = 5$ meets the curve'), 'The line $y = 5$ meets the curve');
});

test('LaTeX: a bare equation line between $-delimited text is wrapped', () => {
  const out = renderer.ensureMathDelimiters('Let R = $(x_R, y_R)$. Equate:\n\\frac{3\\cos\\alpha + h + x_R}{3} = 2 + \\cos\\alpha\nDone.');
  assert.match(out, /\n\$\\frac\{3\\cos\\alpha \+ h \+ x_R\}\{3\} = 2 \+ \\cos\\alpha\$\n/);
  // prose lines with a LaTeX word are left alone
  const prose = 'Using $F=ma$:\nThe \\textbf{force} is applied on the block because the surface is rough.';
  assert.equal(renderer.ensureMathDelimiters(prose), prose);
});

test('Previous Year: Paper / Year / Session-Series boxes override the @ header and are saved', () => {
  const header = '@paper: NEET\n@year: 2024\n@series: Q2\n\n' + NUMERICAL;
  const fromHeader = loadImporter(paperValues('previous_year'))(header)[0];
  assert.equal(fromHeader.source, 'NEET');
  assert.equal(fromHeader.previousYear.session, 'Q2');
  const fromBoxes = loadImporter(paperValues('previous_year', {
    bqMetaExam: 'JEE', bqPyqPaper: 'JEE Main', bqPyqYear: '2023', bqPyqSession: 'Session 2, Shift 1',
  }))(header)[0];
  assert.equal(fromBoxes.source, 'JEE Main');
  assert.equal(fromBoxes.year, '2023');
  assert.equal(fromBoxes.previousYear.session, 'Session 2, Shift 1');
  assert.equal(JSON.stringify(fromBoxes.errors), '[]');
  const missing = loadImporter(paperValues('previous_year'))(NUMERICAL)[0];
  assert.ok(missing.errors.some(e => /Paper name is required/.test(e)));
  assert.ok(missing.errors.some(e => /Year must be a four-digit year/.test(e)));
});

test('Previous Year boxes: page markup, Session/Series label and saved-paper identity', () => {
  assert.match(html, /<input id="bqPyqPaper"/);
  assert.match(html, /<input id="bqPyqYear"/);
  assert.match(html, /<input id="bqPyqSession"/);
  assert.match(html, /if \(label\) label\.textContent = isJee \? 'Session' : 'Series';/);
  assert.match(html, /\.\.\.\(editingPreviousYear\.session\?\{session:editingPreviousYear\.session\}:\{\}\)/);
  assert.match(questionsRoute, /const key = `\$\{paper\.toLowerCase\(\)\}\\u0000\$\{year\}\\u0000\$\{session\.toLowerCase\(\)\}`;/);
});

test('superscripts: algebra like x^2+y^2 is not turned into an ion charge', () => {
  const start = html.indexOf('function normalizeLatexExpr(');
  const end = html.indexOf('\nfunction renderMathMixed(', start);
  const normalizeLatexExpr = new Function(`${html.slice(start, end)}; return normalizeLatexExpr;`)();
  assert.equal(normalizeLatexExpr('x^2+y^2-14x-14y+82=0'), 'x^2+y^2-14x-14y+82=0');
  assert.equal(normalizeLatexExpr('x^2-1'), 'x^2-1');
  assert.equal(normalizeLatexExpr('Fe^3+'), 'Fe^{3+}');
  assert.equal(normalizeLatexExpr('Cu^2+ + 2e^-'), 'Cu^{2+} + 2e^-');
  assert.equal(normalizeLatexExpr('SO_4^2-'), 'SO_4^{2-}');
  assert.match(html, /\(\?\!\[A-Za-z0-9\\\\\(\{\]\)\|\(\[\+-\]\[0-9\]\+\)\)\/g, \(match, charge, signed\) => '\^\{' \+ \(charge \|\| signed\) \+ '\}'\);/);
});
