'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '../../public/index.html'), 'utf8');
const bulk = fs.readFileSync(path.join(__dirname, '../../public/bulk-import.js'), 'utf8');

test('bulk edit Question Type dropdown lists every type the parser produces', () => {
  const select = html.slice(html.indexOf('<select id="bqEditQType"'), html.indexOf('</select>', html.indexOf('<select id="bqEditQType"')));
  for (const type of ['mcq_single', 'mcq_multiple', 'statement_based', 'assertion_reason', 'match', 'numerical', 'true_false', 'case_study']) {
    assert.match(select, new RegExp(`<option value="${type}">`), type);
  }
});

test('Matrix is combined with Match Following and Integer with Numerical', () => {
  const vm = require('node:vm');
  const values = { bqImportMode: 'chapter', bqMetaSubject: 'Chemistry', bqMetaExam: 'JEE' };
  const window = { QPMatchDisplay: require('../../public/match-display'), BULK_NCERT_CHAPTERS: {} };
  vm.runInNewContext(bulk, { window, console, setTimeout, clearTimeout,
    document: { getElementById: id => (values[id] ? { value: values[id], options: [] } : null), querySelectorAll: () => [] } });
  const matching = type => `${type}1. Match the elements\nColumn I\n(A) Sodium\n(B) Calcium\nColumn II\n(1) Group 1\n(2) Group 2\nAnswer: A → 1; B → 2\nSolution: Done.`;
  for (const type of ['@type: Matrix Match\n', '@type: Match Following\n', '']) {
    const [q] = window.parseText(matching(type));
    assert.equal(q.qType, 'match');
    assert.deepEqual([...q.columnA], ['Sodium', 'Calcium']);
    assert.equal(q.answer, 'A → 1; B → 2');
  }
  for (const type of ['@type: Integer Type\n', '@type: Numerical\n', '']) {
    const [q] = window.parseText(`${type}1. Calculate the value of x here.\nAnswer: 41\nSolution: Done.`);
    assert.equal(q.qType, 'numerical');
    assert.equal(q.numAnswer, '41');
  }
  assert.doesNotMatch(html, /<option value="(?:matrix|integer)">/);
});

test('an unknown type gets its own option instead of showing blank, and save never blanks the type', () => {
  assert.match(bulk, /some\(opt => opt\.value === qType\)[\s\S]{0,200}createElement\('option'\)/);
  assert.match(bulk, /const newType = gVal\('bqEditQType'\) \|\| state\.parsedQuestions\[idx\]\?\.qType \|\| 'mcq_single';/);
});
