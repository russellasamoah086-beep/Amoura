'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

test('the main app keeps alerts and device access in the Settings part of You', () => {
  const source = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const settings = source.match(/const settings = \(\) => \[([\s\S]*?)\n  \];/)?.[1];

  assert.ok(settings, 'Settings section should exist');
  assert.match(settings, /notificationBox\(\)/);
  assert.match(settings, /keptMediaBox\(\)/);
  assert.match(settings, /deviceAccessBox\(\)/);
  assert.match(source, /\['settings', 'Settings'\]/);
});

for (const relativePath of [path.join('amoura', 'public', 'app.js')]) {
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
