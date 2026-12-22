'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const appFiles = [
  path.join(root, 'app.js'),
  path.join(root, 'amoura', 'public', 'app.js'),
];

for (const appFile of appFiles) {
  test(`password controls are available in ${path.relative(root, appFile)}`, () => {
    const source = fs.readFileSync(appFile, 'utf8');
    assert.match(source, /function passwordField\(props = \{\}\)/);
    assert.match(source, /aria-label': 'Show password'/);
    assert.match(source, /input\.type = showing \? 'password' : 'text'/);
    assert.match(source, /function applyViewportFit\(\)/);
    assert.match(source, /visualViewport/);
  });
}

for (const htmlFile of [
  path.join(root, 'index.html'),
  path.join(root, 'amoura', 'public', 'index.html'),
]) {
  test(`mobile viewport is fixed in ${path.relative(root, htmlFile)}`, () => {
    const html = fs.readFileSync(htmlFile, 'utf8');
    assert.match(html, /maximum-scale=1/);
    assert.match(html, /user-scalable=no/);
  });
}
