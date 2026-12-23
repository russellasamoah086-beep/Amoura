'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

for (const relativePath of ['app.js', path.join('amoura', 'public', 'app.js')]) {
  test(`profile and notification settings are separate in ${relativePath}`, () => {
    const source = fs.readFileSync(path.join(root, relativePath), 'utf8');
    const profile = source.match(/async function renderMe\(main\) \{([\s\S]*?)\n\}/)?.[1];
    const settings = source.match(/function renderSettings\(main\) \{([\s\S]*?)\n\}/)?.[1];

    assert.ok(profile, 'My profile view should exist');
    assert.ok(settings, 'Settings view should exist');
    assert.doesNotMatch(profile, /notificationBox|deviceAccessBox/);
    assert.match(settings, /notificationBox\(\)/);
    assert.match(settings, /deviceAccessBox\(\)/);
    assert.match(source, /tab\('settings', 'Settings'\)/);
    assert.match(source, /^function vibrationEnabled\(\)/m);
    assert.match(source, /^async function requestMediaPermission\(kind\)/m);
    assert.match(source, /^function deviceAccessBox\(\)/m);
  });
}
