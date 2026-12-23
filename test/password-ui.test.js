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
    assert.match(source, /class: 'glasses-icon'/);
    assert.match(source, /classList\.toggle\('password-visible', !showing\)/);
    assert.match(source, /aria-label': 'Show password'/);
    assert.match(source, /input\.type = showing \? 'password' : 'text'/);
    assert.match(source, /Recovery email \/ Gmail address/);
    assert.match(source, /email: email\.value/);
    assert.match(source, /code will be sent to \$\{recipient\}/);
    assert.match(source, /function applyViewportFit\(\)/);
    assert.match(source, /visualViewport/);
  });
}

for (const cssFile of [
  path.join(root, 'styles.css'),
  path.join(root, 'amoura', 'public', 'styles.css'),
]) {
  test(`password glasses change lens color in ${path.relative(root, cssFile)}`, () => {
    const css = fs.readFileSync(cssFile, 'utf8');
    assert.match(css, /\.glasses-lens\s*\{/);
    assert.match(css, /\.password-visible \.glasses-lens\s*\{/);
    assert.match(css, /\.password-toggle:hover,\s*\.password-toggle:active\s*\{\s*transform:\s*translateY\(-50%\)/);
    assert.match(css, /#58baff/);
  });
}

for (const htmlFile of [
  path.join(root, 'index.html'),
  path.join(root, 'amoura', 'public', 'index.html'),
]) {
  test(`mobile viewport permits zoom in ${path.relative(root, htmlFile)}`, () => {
    const html = fs.readFileSync(htmlFile, 'utf8');
    assert.match(html, /name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/);
    assert.doesNotMatch(html, /maximum-scale=|user-scalable=no/);
  });
}
