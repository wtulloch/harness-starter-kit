import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const INSTALLER = join(ROOT, 'installer', 'cli.mjs');
const legacyFeatures = `schema_version: 1
status_legend:
  planned: Not started
features:
  - id: F-001
    title: Existing feature
    status: planned
`;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'harness-tracking-integration-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function run(root, executable, args) {
  const result = spawnSync(executable, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '', error: result.error };
}

function install(root, profile) {
  return run(root, process.execPath, [INSTALLER, 'init', '--target', root, '--profile', profile, '--yes', '--json']);
}

function tracking(root, ...args) {
  return run(root, process.execPath, [join(root, 'harness-scripts', 'tracking.mjs'), ...args]);
}

test('all fresh profiles seed independent tracking and preserve the no-Node contract', (t) => {
  for (const profile of ['doc-only', 'standard', 'full']) {
    const root = fixture(t);
    const result = install(root, profile);
    assert.equal(result.code, 0, `${profile}: ${result.stderr}`);
    const config = JSON.parse(readFileSync(join(root, 'harness', 'tracking', 'config.json'), 'utf8'));
    assert.equal(config.mode, 'independent-records');
    assert.equal(existsSync(join(root, 'features.yml')), false);
    assert.equal(existsSync(join(root, 'PROGRESS.md')), false);
    const ignore = readFileSync(join(root, '.gitignore'), 'utf8');
    assert.match(ignore, /^\/PROGRESS\.md$/m);
    assert.match(ignore, /^\/features\.yml$/m);
    const guide = readFileSync(join(root, 'harness', 'tracking-guide.md'), 'utf8');
    assert.match(guide, /No Node\.js/);
    assert.match(guide, /deterministic validation, conflict detection, baseline comparison, and\s+rendering as \*\*not run\*\*/);
    assert.equal(existsSync(join(root, 'harness-scripts', 'tracking.mjs')), profile !== 'doc-only');
  }
});

test('legacy installations stay legacy until a separate migration is approved', (t) => {
  const root = fixture(t);
  const progress = '# Original progress\n';
  writeFileSync(join(root, 'features.yml'), legacyFeatures);
  writeFileSync(join(root, 'PROGRESS.md'), progress);
  const result = install(root, 'standard');
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /legacy-tracking-preserved/);
  assert.equal(readFileSync(join(root, 'features.yml'), 'utf8'), legacyFeatures);
  assert.equal(readFileSync(join(root, 'PROGRESS.md'), 'utf8'), progress);
  assert.equal(existsSync(join(root, 'harness', 'tracking', 'config.json')), false);
  const ignore = readFileSync(join(root, '.gitignore'), 'utf8');
  assert.doesNotMatch(ignore, /^\/PROGRESS\.md$/m);
  assert.doesNotMatch(ignore, /^\/features\.yml$/m);
  const preview = tracking(root, 'migrate', '--preview');
  assert.equal(preview.code, 0, preview.stderr);
  const updated = run(root, process.execPath, [INSTALLER, 'update', '--target', root, '--yes', '--json']);
  assert.equal(updated.code, 0, updated.stderr);
  assert.equal(readFileSync(join(root, 'features.yml'), 'utf8'), legacyFeatures);
  assert.equal(readFileSync(join(root, 'PROGRESS.md'), 'utf8'), progress);
  assert.equal(existsSync(join(root, 'harness', 'tracking', 'config.json')), false);
});

test('installed CLI and banners use selected sessions and generated views safely', (t) => {
  const root = fixture(t);
  const installed = install(root, 'standard');
  assert.equal(installed.code, 0, installed.stderr);
  const noSession = run(root, process.execPath, [join(root, 'harness-scripts', 'session-start.mjs')]);
  assert.match(noSession.stdout, /No session selected/);
  const created = tracking(root, 'session-create', '--contributor', 'A', '--label', 'Primary');
  assert.equal(created.code, 0, created.stderr);
  const sessionId = JSON.parse(created.stdout).subjectId;
  const feature = tracking(root, 'feature-create', '--title', 'Deliver a useful outcome');
  assert.equal(feature.code, 0, feature.stderr);
  const featureId = JSON.parse(feature.stdout).subjectId;
  const criterion = tracking(root, 'criterion-add', '--feature', featureId, '--text', 'A measurable result');
  assert.equal(criterion.code, 0, criterion.stderr);
  const history = tracking(root, 'history', '--feature', featureId, '--format', 'markdown');
  assert.equal(history.code, 0, history.stderr);
  assert.match(history.stdout, /Deliver a useful outcome/);
  assert.match(history.stdout, /A measurable result/);
  const focus = tracking(root, 'change', '--subject', sessionId,
    '--action', JSON.stringify({ op: 'set', field: 'focus', value: 'Review the acceptance scope' }));
  assert.equal(focus.code, 0, focus.stderr);
  const banner = run(root, process.execPath, [join(root, 'harness-scripts', 'session-start.mjs')]);
  assert.match(banner.stdout, /Review the acceptance scope/);
  const rendered = tracking(root, 'render', '--write');
  assert.equal(rendered.code, 0, rendered.stderr);
  assert.match(readFileSync(join(root, 'PROGRESS.md'), 'utf8'), /Review the acceptance scope/);
  assert.match(readFileSync(join(root, 'features.yml'), 'utf8'), /A measurable result/);
  writeFileSync(join(root, 'PROGRESS.md'), '# Original preserved progress\n');
  const refused = tracking(root, 'render', '--write');
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, /Refusing to overwrite/);
  assert.equal(readFileSync(join(root, 'PROGRESS.md'), 'utf8'), '# Original preserved progress\n');
});

test('validator checks the trusted baseline even when the mode marker is removed', (t) => {
  const root = fixture(t);
  const installed = install(root, 'standard');
  assert.equal(installed.code, 0, installed.stderr);
  let result = run(root, 'git', ['init', '-q']);
  assert.equal(result.code, 0, result.stderr);
  for (const [key, value] of [['user.name', 'Tracking Test'], ['user.email', 'tracking-test@example.invalid']]) {
    result = run(root, 'git', ['config', key, value]);
    assert.equal(result.code, 0, result.stderr);
  }
  result = run(root, 'git', ['add', '.']);
  assert.equal(result.code, 0, result.stderr);
  result = run(root, 'git', ['commit', '-qm', 'trusted baseline']);
  assert.equal(result.code, 0, result.stderr);
  rmSync(join(root, 'harness', 'tracking', 'config.json'));
  const validation = run(root, process.execPath,
    [join(root, 'harness-scripts', 'validate-harness.mjs'), '--tracking-baseline', 'HEAD']);
  assert.notEqual(validation.code, 0);
  assert.match(validation.stderr, /config\.json: committed tracking history was deleted/);
});
