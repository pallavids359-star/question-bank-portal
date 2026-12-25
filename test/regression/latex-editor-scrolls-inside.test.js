'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '../../public/index.html'), 'utf8');

test('line numbers never stretch the LaTeX box, so it scrolls on its own beside the preview', () => {
  assert.match(html, /<div id="bqLineNumbers" style="contain:size;flex:none;[^"]*width:40px;[^"]*overflow:hidden;/);
});
