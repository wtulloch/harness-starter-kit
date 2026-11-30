import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyMigration, parseLegacyFeatures, previewMigration } from '../harness-scripts/tracking-migrate.mjs';
import { inspectTracking, selectedSession } from '../harness-scripts/tracking-store.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const legacy = `schema_version: 1
project: example
status_legend:
  planned: Not started
  done: Complete
features:
  - id: F-001
    title: "First feature"
    status: done
    priority: high
    owner: agent
    depends_on: []
    acceptance:
      - "First criterion"
    artifacts:
      - README.md
    notes: "A note"
    history:
      - date: 2020-01-03
        change: "Created"
      - date: 2020-01-01
        change: "Recorded later despite an earlier date"
  - id: F-002
    title: "Second feature"
    status: planned
    priority: medium
    owner: person
    depends_on: [F-001]
    acceptance:
      - "Second criterion"
    artifacts: []
    history:
      - date: 2020-01-05
        change: "Created"
`;

function fixture(t, text = legacy) {
  const root = mkdtempSync(join(tmpdir(), 'harness-migration-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'features.yml'), text);
  writeFileSync(join(root, 'PROGRESS.md'), '# Existing progress\n\nKeep this file unchanged.\n');
  return root;
}

test('preview is read-only and migration requires approval of its exact source hash', (t) => {
  const root = fixture(t);
  const preview = previewMigration(root);
  assert.equal(preview.summary.featureCount, 2);
  assert.equal(existsSync(join(root, 'harness')), false);
  assert.throws(() => applyMigration(root), /requires --expected-hash/);
  assert.throws(() => applyMigration(root, 'incorrect'), /requires --expected-hash/);
  assert.equal(existsSync(join(root, 'harness')), false);
});

test('migration preserves legacy identifiers, source files, dates, and list order without invented authors', (t) => {
  const root = fixture(t);
  const beforeProgress = readFileSync(join(root, 'PROGRESS.md'), 'utf8');
  const preview = previewMigration(root);
  const result = applyMigration(root, preview.sourceHash);
  assert.equal(result.applied, true);
  assert.equal(readFileSync(join(root, 'features.yml'), 'utf8'), legacy);
  assert.equal(readFileSync(join(root, 'PROGRESS.md'), 'utf8'), beforeProgress);
  const state = inspectTracking(root);
  assert.deepEqual(state.errors, []);
  const first = state.entities.get(state.aliases.get('F-001'));
  const second = state.entities.get(state.aliases.get('F-002'));
  assert.equal(first.status, 'done');
  assert.equal(first.legacyStatus, 'done');
  assert.equal(first.legacyNotes, 'A note');
  assert.deepEqual(first.history.map((entry) => entry.date), ['2020-01-03', '2020-01-01']);
  assert.deepEqual([first.legacyOrder, second.legacyOrder], [0, 1]);
  assert.equal(second.dependencies[0].value, first.id);
  assert.ok(state.records.every((record) => record.type === 'import'
    && !Object.hasOwn(record, 'contributor') && !Object.hasOwn(record, 'at') && record.parents.length === 0));
  assert.match(selectedSession(root, state).error, /No session selected/);
  const repeated = applyMigration(root, preview.sourceHash);
  assert.equal(repeated.alreadyApplied, true);
  assert.deepEqual(inspectTracking(root).records, state.records);
});

test('imported collections retain their original order in derived state', (t) => {
  const text = legacy.replace('      - "First criterion"', '      - "Zebra condition"\n      - "Alpha condition"')
    .replace('      - README.md', '      - z-last.md\n      - a-first.md')
    .replaceAll('    artifacts: []', '    artifacts: [z-last.md, a-first.md]');
  const root = fixture(t, text);
  const preview = previewMigration(root);
  applyMigration(root, preview.sourceHash);
  const state = inspectTracking(root);
  const first = state.entities.get(state.aliases.get('F-001'));
  const second = state.entities.get(state.aliases.get('F-002'));
  assert.deepEqual(first.criteria.map((item) => item.value), ['Zebra condition', 'Alpha condition']);
  assert.deepEqual(first.artifacts.map((item) => item.value), ['z-last.md', 'a-first.md']);
  assert.deepEqual(second.artifacts.map((item) => item.value), ['z-last.md', 'a-first.md']);
});

test('changed legacy inputs cannot be silently re-imported', (t) => {
  const root = fixture(t);
  const before = previewMigration(root);
  writeFileSync(join(root, 'features.yml'), legacy.replace('First feature', 'Changed feature'));
  assert.throws(() => applyMigration(root, before.sourceHash), /current preview/);
  const after = previewMigration(root);
  applyMigration(root, after.sourceHash);
  writeFileSync(join(root, 'PROGRESS.md'), '# Changed progress\n');
  assert.throws(() => applyMigration(root, previewMigration(root).sourceHash), /source changed/);
});

test('ambiguous references and unsupported YAML stop migration without changing files', (t) => {
  const duplicate = legacy.replace('id: F-002', 'id: F-001');
  const root = fixture(t, duplicate);
  assert.throws(() => previewMigration(root), /ambiguous legacy reference/);
  assert.equal(readFileSync(join(root, 'features.yml'), 'utf8'), duplicate);
  assert.equal(existsSync(join(root, 'harness')), false);
  assert.throws(() => parseLegacyFeatures(legacy.replace('depends_on: [F-001]', 'depends_on: [F-999]')), /unknown dependency/);
  assert.throws(() => parseLegacyFeatures(legacy.replace('title: "First feature"', 'title: |\n      Multi-line')), /unsupported/);
  assert.throws(() => parseLegacyFeatures(legacy.replace('schema_version: 1', 'schema_version: 2')), /schema_version 1/);
  assert.throws(() => parseLegacyFeatures(legacy.replace('acceptance:\n      - "First criterion"', 'acceptance: []\n    acceptance: []')), /duplicate acceptance/);
});

test('the repository legacy ledger can be imported in a temporary fixture', (t) => {
  const source = readFileSync(join(ROOT, 'features.yml'), 'utf8');
  const root = fixture(t, source);
  const preview = previewMigration(root);
  const result = applyMigration(root, preview.sourceHash);
  const state = inspectTracking(root);
  assert.equal(result.featureCount, preview.features.length);
  assert.ok(state.aliases.has('F-063'));
  assert.equal(state.entities.get(state.aliases.get('F-063')).history.length,
    preview.features.find((item) => item.id === 'F-063').history.length);
  assert.deepEqual(state.errors, []);
  assert.equal(readFileSync(join(root, 'features.yml'), 'utf8'), source);
});
