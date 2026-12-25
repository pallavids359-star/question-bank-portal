'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');

const question = (n, text) => `${n}. ${text}\n(A) one\n(B) two\n(C) three\n(D) four\nAnswer: A\nSolution: Because ${n}.`;
const paper = texts => texts.map((text, i) => question(i + 1, text)).join('\n\n');

function load(text) {
  let src = fs.readFileSync(path.join(root, 'public/bulk-import.js'), 'utf8');
  src = src.replace('_global.validateAll = validateAll;', '_global.validateAll = validateAll; _global.__bqState = state;');
  const values = { bqImportMode: 'chapter', bqMetaSubject: 'Physics', bqMetaExam: 'NEET', bqTextarea: text,
    bqEditQType: '', bqEditConcept: '', bqEditDifficulty: '', bqEditQuestion: '', bqEditAnswer: '', bqEditSolution: '',
    bqEditOptA: '', bqEditOptB: '', bqEditOptC: '', bqEditOptD: '', bqEditAssertion: '', bqEditReason: '' };
  const fields = Object.fromEntries(Object.entries(values).map(([id, value]) => [id, { value, options: [], appendChild() {} }]));
  fields.bqEditModal = { style: {}, classList: { add() {}, remove() {} }, querySelectorAll: () => [] };
  const document = { getElementById: id => fields[id] || null, querySelectorAll: () => [], createElement: () => ({}) };
  const window = { QPMatchDisplay: require('../../public/match-display'), BULK_NCERT_CHAPTERS: {} };
  vm.runInNewContext(src, { window, document, console, setTimeout, clearTimeout, performance,
    apiReq: async () => ({ duplicates: [] }), localStorage: { getItem: () => null, setItem() {}, removeItem() {} } });
  window.BulkModule.runParse();
  return { fields, bulk: window.BulkModule, questions: () => window.__bqState.parsedQuestions };
}

const TEXTS = ['First question text', 'Second question text', 'Third question text'];

test('a LaTeX change in one question keeps popup edits and images of the others', () => {
  const page = load(paper(TEXTS));
  assert.equal(page.questions().length, 3);
  page.bulk.openCardEditor(0);
  page.fields.bqEditQuestion.value += ' {{IMG::https://x/1.jpg}}';
  page.bulk.saveCardEditor();
  page.questions()[2].ignored = true;

  page.fields.bqTextarea.value = paper([TEXTS[0], 'Second question CHANGED', TEXTS[2]]);
  page.bulk.runParse();
  const [first, second, third] = page.questions();
  assert.match(first.question, /IMG::https:\/\/x\/1\.jpg/);
  assert.equal(second.question, 'Second question CHANGED');
  assert.equal(third.ignored, true);
});

test('in the changed question the new LaTeX wins only for the changed part', () => {
  const page = load(paper(TEXTS));
  page.bulk.openCardEditor(1);
  page.fields.bqEditSolution.value += ' {{IMG::https://x/2.jpg}}';
  page.fields.bqEditQuestion.value = 'Popup wording';
  page.bulk.saveCardEditor();
  page.fields.bqTextarea.value = paper([TEXTS[0], 'LaTeX wording', TEXTS[2]]);
  page.bulk.runParse();
  assert.equal(page.questions()[1].question, 'LaTeX wording');
  assert.match(page.questions()[1].solutionText, /IMG::https:\/\/x\/2\.jpg/);
});

test('adding a question in the LaTeX does not move edits to a different question', () => {
  const page = load(paper(TEXTS));
  page.bulk.openCardEditor(1);
  page.fields.bqEditOptA.value = 'edited option';
  page.bulk.saveCardEditor();
  page.fields.bqTextarea.value = question(9, 'Brand new question') + '\n\n' + paper(TEXTS);
  page.bulk.runParse();
  assert.deepEqual([...page.questions()].map(q => q.optA), ['one', 'one', 'edited option', 'one']);
});

test('an image that finishes uploading after the popup moved on is not attached', () => {
  const page = load(paper(TEXTS));
  page.bulk.openCardEditor(0);
  const session = page.bulk.beginEditImage();
  page.bulk.closeCardEditor();
  page.bulk.openCardEditor(1);
  assert.equal(page.bulk.endEditImage(session), false);
  assert.match(html, /if \(window\.BulkModule\?\.endEditImage && !window\.BulkModule\.endEditImage\(editSession\)\) return;/);
  assert.match(html, /window\.bqSyncImagePreviews = function\(\)/);
});

test('match questions have Column A and Column B rows in the edit popup', () => {
  assert.match(html, /id="bqEditMatchBlock"/);
  assert.match(html, /id="bqEditColARows"/);
  assert.match(html, /id="bqEditColBRows"/);
});
