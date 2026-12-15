'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '../../public/index.html'), 'utf8');
const bulk = fs.readFileSync(path.join(__dirname, '../../public/bulk-import.js'), 'utf8');

test('bulk edit Question Type dropdown lists every type the parser produces', () => {
  const select = html.slice(html.indexOf('<select id="bqEditQType"'), html.indexOf('</select>', html.indexOf('<select id="bqEditQType"')));
  for (const type of ['mcq_single', 'mcq_multiple', 'statement_based', 'assertion_reason', 'match', 'numerical', 'integer', 'matrix', 'true_false', 'case_study']) {
    assert.match(select, new RegExp(`<option value="${type}">`), type);
  }
});

test('an unknown type gets its own option instead of showing blank, and save never blanks the type', () => {
  assert.match(bulk, /some\(opt => opt\.value === qType\)[\s\S]{0,200}createElement\('option'\)/);
  assert.match(bulk, /const newType = gVal\('bqEditQType'\) \|\| state\.parsedQuestions\[idx\]\?\.qType \|\| 'mcq_single';/);
});
