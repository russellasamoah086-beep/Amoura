'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');

for (const relativePath of ['styles.css', path.join('amoura', 'public', 'styles.css')]) {
  test(`phone layouts keep tabs and chat controls reachable in ${relativePath}`, () => {
    const css = fs.readFileSync(path.join(root, relativePath), 'utf8');

    assert.match(css, /#root\s*\{[^}]*overflow-y:\s*auto/);
    assert.match(css, /@media\s*\(max-width:\s*720px\)[\s\S]*?grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
    assert.match(css, /\.chat header\s*\{[^}]*flex-wrap:\s*wrap/);
    assert.match(css, /\.composer\s*\{[^}]*flex-wrap:\s*wrap/);
    assert.match(css, /touch-action:\s*pan-x pan-y pinch-zoom/);
    assert.match(css, /\.site-zoom-controls/);
  });
}

for (const relativePath of ['app.js', path.join('amoura', 'public', 'app.js')]) {
  test(`kept chat media can be saved and attributed in ${relativePath}`, () => {
    const source = fs.readFileSync(path.join(root, relativePath), 'utf8');

    assert.match(source, /\/api\/live-media-settings/);
    assert.match(source, /Save kept chat media to Live Media/);
    assert.match(source, /Specify selected/);
    assert.match(source, /Sent by \$\{sender\.name\}/);
  });

  test(`site-wide zoom controls are available in ${relativePath}`, () => {
    const source = fs.readFileSync(path.join(root, relativePath), 'utf8');

    assert.match(source, /document\.documentElement\.style\.zoom/);
    assert.match(source, /function siteZoomBox\(\)/);
    assert.match(source, /Zoom out on the whole site/);
    assert.match(source, /Zoom in on the whole site/);
  });
}

for (const relativePath of ['index.html', path.join('amoura', 'public', 'index.html')]) {
  test(`mobile browser zoom remains enabled in ${relativePath}`, () => {
    const source = fs.readFileSync(path.join(root, relativePath), 'utf8');

    assert.match(source, /name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/);
    assert.doesNotMatch(source, /maximum-scale=|user-scalable=no/);
  });
}
