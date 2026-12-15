'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

test('CD is prepared but never automatic: manual dispatch, typed confirmation and protected environment (§37)', () => {
  const yml = read('.github/workflows/deploy.yml');
  const publish = yml.slice(yml.indexOf('\n  publish:'));
  assert.match(publish, /if: github\.event_name == 'workflow_dispatch' && github\.event\.inputs\.publish == 'PUBLICAR'/);
  assert.match(publish, /environment: production/);
  assert.match(publish, /needs: test/);
  assert.equal(/github\.event_name != 'pull_request'/.test(yml), false, 'push to main must not publish');
  assert.match(publish, /update-deployment "\$DEPLOYMENT_ID"/, 'the existing deployment (URL) is updated, never recreated');
  assert.equal(/clasp (create|deploy)\b/.test(yml), false);
});

test('credentials are never printed or versioned', () => {
  const yml = read('.github/workflows/deploy.yml');
  assert.equal(/echo[^\n]*(\$\{?(CLASPRC_JSON|CLASP_JSON)|secrets\.)/.test(yml), false);
  assert.match(yml, /rm -f ~\/\.clasprc\.json \.clasp\.json/);
  assert.match(read('.gitignore'), /\.clasprc\.json/);
  assert.match(read('.gitignore'), /\.clasp\.json/);
  assert.equal(fs.existsSync(path.join(root, '.clasprc.json')), false);
  const ignore = read('.claspignore');
  for (const entry of ['tests/**', 'node_modules/**', '.github/**', 'package.json']) assert.ok(ignore.includes(entry), entry);
  assert.equal(ignore.includes('appsscript.json'), false, 'the official manifest must be pushed');
});

test('the publish job is blocked without the official manifest (never invented)', () => {
  const yml = read('.github/workflows/deploy.yml');
  assert.match(yml, /test -f appsscript\.json \|\|/);
});
