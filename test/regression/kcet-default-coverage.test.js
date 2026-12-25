'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const assert = require('node:assert/strict');

const html = fs.readFileSync(path.resolve(__dirname, '../../public/index.html'), 'utf8').replace(/\r\n/g, '\n');

function setup(mode) {
  const makeSelect = value => ({
    value, options: [], handlers: [],
    set innerHTML(_) { this.options = []; this.value = ''; },
    appendChild(option) { this.options.push(option.value); },
    addEventListener(_, fn) { this.handlers.push(fn); },
  });
  const els = { bqMetaExam: makeSelect('NEET'), bqMetaCoverage: makeSelect('PCB'), bqImportMode: { value: mode } };
  const fnStart = html.indexOf('function updateGrandTestCoverageOptions()');
  const fn = html.slice(fnStart, html.indexOf('\n}\n', fnStart) + 3);
  const start = html.indexOf("  if (bulkExamEl) bulkExamEl.addEventListener('change', function() {");
  const handler = html.slice(start, html.indexOf('\n  });\n', start) + 7);
  vm.runInNewContext(fn + '\n' + handler, {
    document: { getElementById: id => els[id] || null, createElement: () => ({}) },
    window: {}, bulkExamEl: els.bqMetaExam, bulkCoverageEl: els.bqMetaCoverage,
    updateGrandTestSubjectOptions() {}, updateGrandTestSubjectVisibility() {},
  });
  const coverage = els.bqMetaCoverage;
  return {
    coverage,
    select(exam) { els.bqMetaExam.value = exam; els.bqMetaExam.handlers.forEach(h => h()); return coverage.value; },
  };
}

test('Selecting KCET changes coverage to PCMB from NEET or JEE; other exams are unchanged', () => {
  for (const mode of ['grand_test', 'previous_year']) {
    const page = setup(mode);
    assert.equal(page.select('KCET'), 'PCMB');
    assert.equal(page.select('JEE'), 'PCM');
    assert.equal(page.select('KCET'), 'PCMB');
    assert.equal(page.select('NEET'), 'PCB');
    page.select('KCET');
    assert.ok(page.coverage.options.includes('PCM') && page.coverage.options.includes('PCB'));
  }
});
