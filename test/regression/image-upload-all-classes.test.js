'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (rel) => fs.readFileSync(path.join(__dirname, '../..', rel), 'utf8');

test('server uploads Grand Test / Previous Year images to their own Cloudinary folder', () => {
  const uploads = read('routes/image-uploads.js');
  assert.doesNotMatch(uploads, /currently enabled only for Physics, Chemistry, Biology and Mathematics Classes 11 and 12/);
  assert.match(uploads, /full-syllabus/);
  assert.match(uploads, /folderSubject,\s*folderClass,/);
  // Class 11/12 folders unchanged.
  assert.match(uploads, /isCloudinaryMigratedShard\(subject, klass\)\s*\?\s*normalizedClass/);
});

test('frontend uploads every image and only falls back to inline base64 outside classes 11/12', () => {
  const html = read('public/index.html');
  const start = html.indexOf('async function storeQuestionImage(');
  const body = html.slice(start, html.indexOf('function noteUserInteraction()', start));
  assert.match(body, /dataUrl = await enhanceQuestionImage\(dataUrl\);/);
  assert.match(body, /apiReq\('\/api\/uploads\/image'/);
  assert.match(body, /if \(isMigratedShard\) throw error;[\s\S]*return dataUrl;/);
});

test('bulk import pastes with no card open use the subject/class picked on the page', () => {
  const html = read('public/index.html');
  const bulk = read('public/bulk-import.js');
  assert.equal((html.match(/getEditingQuestionMeta\?\.\(\) \|\| window\.BulkModule\?\.getImportImageMeta\?\.\(\)/g) || []).length, 2);
  assert.match(bulk, /getImportImageMeta: \(\) => \{[\s\S]*?meta\.isPaperSet \? 'Full Syllabus'/);
});
