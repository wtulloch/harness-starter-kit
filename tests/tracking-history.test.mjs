import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  CONFIG, TRACKING_CONFIG, TRACKING_RECORDS, appendRecord, changeSubject, completionAction,
  createSession, createSubject, inspectTracking, newId, selectSession,
} from '../harness-scripts/tracking-store.mjs';
import { applyMigration, previewMigration } from '../harness-scripts/tracking-migrate.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const JUST_BIN = process.env.JUST_BIN || 'just';
const justVersion = spawnSync(JUST_BIN, ['--version'], { encoding: 'utf8' });
const JUST_SKIP = justVersion.status === 0 && justVersion.stdout.trim() === 'just 1.58.0'
  ? false
  : 'exact just 1.58.0 is unavailable';

const legacy = `schema_version: 1
project: history-test
status_legend:
  planned: Not started
features:
  - id: F-001
    title: Legacy First
    status: planned
    acceptance:
      - "Original criterion"
    history:
      - date: 2024-03-01
        change: "First recorded change"
      - date: 2020-01-01
        change: "Second recorded change with an earlier date"
  - id: F-002
    title: Unrelated Legacy Feature
    status: planned
    acceptance: []
    history: []
`;

function fixture(t, legacyText) {
  const root = mkdtempSync(join(tmpdir(), 'harness-history-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'AGENTS.md'), '# Fixture\n');
  mkdirSync(join(root, 'harness-scripts'), { recursive: true });
  for (const file of ['harness.mjs', 'tracking.mjs', 'tracking-store.mjs', 'tracking-migrate.mjs']) {
    copyFileSync(join(ROOT, 'harness-scripts', file), join(root, 'harness-scripts', file));
  }
  copyFileSync(join(ROOT, 'harness.just'), join(root, 'harness.just'));
  if (legacyText) {
    writeFileSync(join(root, 'features.yml'), legacyText);
    writeFileSync(join(root, 'PROGRESS.md'), '# Legacy progress\n');
    applyMigration(root, previewMigration(root).sourceHash);
  } else {
    mkdirSync(join(root, 'harness', 'tracking'), { recursive: true });
    writeFileSync(join(root, TRACKING_CONFIG), `${JSON.stringify(CONFIG, null, 2)}\n`);
  }
  return root;
}

function tracking(root, ...args) {
  return spawnSync(process.execPath, [join(root, 'harness-scripts', 'tracking.mjs'), ...args], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function snapshot(root) {
  const dir = join(root, TRACKING_RECORDS);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).sort().map((name) => [name, readFileSync(join(dir, name), 'utf8')]);
}

function session(root, label) {
  const record = createSession(root, { contributor: label, label });
  selectSession(root, record.subject.id);
  return record;
}

function change(root, subjectId, action) {
  return changeSubject(root, { subjectId, action });
}

function fork(t, root) {
  const other = mkdtempSync(join(tmpdir(), 'harness-history-branch-'));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  cpSync(root, other, { recursive: true, force: true });
  return other;
}

function mergeRecords(source, target) {
  for (const name of readdirSync(join(source, TRACKING_RECORDS))) {
    const from = join(source, TRACKING_RECORDS, name);
    const to = join(target, TRACKING_RECORDS, name);
    if (existsSync(to)) assert.equal(readFileSync(to, 'utf8'), readFileSync(from, 'utf8'));
    else copyFileSync(from, to);
  }
}

test('history preserves migrated feature references and legacy list order without inventing attribution', (t) => {
  const root = fixture(t, legacy);
  const before = snapshot(root);
  const report = tracking(root, 'history', '--feature', 'F-001', '--format', 'markdown');
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /^# Tracking history/m);
  assert.match(report.stdout, /F-001/);
  assert.match(report.stdout, /Legacy First/);
  assert.match(report.stdout, /2024-03-01: First recorded change[\s\S]*2020-01-01: Second recorded change/);
  assert.match(report.stdout, /unknown \(legacy import\)/i);
  assert.doesNotMatch(report.stdout, /Unrelated Legacy Feature/);
  const all = tracking(root, 'history', '--all', '--format', 'markdown');
  assert.equal(all.status, 0, all.stderr);
  assert.match(all.stdout, /Legacy First/);
  assert.match(all.stdout, /Unrelated Legacy Feature/);
  assert.ok(all.stdout.indexOf('Legacy First') < all.stdout.indexOf('Unrelated Legacy Feature'));
  assert.equal(tracking(root, 'history', '--all', '--format', 'markdown').stdout, all.stdout);
  assert.deepEqual(snapshot(root), before);
  assert.equal(existsSync(join(root, '.harness-local', 'tracking-session.json')), false);
});

test('feature history describes attempts, acceptance changes, completion and incoming relationships', (t) => {
  const root = fixture(t);
  session(root, 'Alice');
  const feature = createSubject(root, { type: 'feature', data: { title: 'Alpha <script>', priority: 'high' } });
  const criterionId = newId();
  const added = change(root, feature.subject.id, {
    op: 'add', collection: 'criteria', itemId: criterionId, value: 'First *criterion*\n## Spoofed heading',
  });
  const revised = change(root, feature.subject.id, {
    op: 'revise', collection: 'criteria', itemId: criterionId, value: 'Revised criterion',
  });
  const removedCriterionId = newId();
  change(root, feature.subject.id, {
    op: 'add', collection: 'criteria', itemId: removedCriterionId, value: 'Temporary criterion',
  });
  const removed = change(root, feature.subject.id, {
    op: 'remove', collection: 'criteria', itemId: removedCriterionId,
  });
  const attempt = createSubject(root, {
    type: 'attempt', data: { featureId: feature.subject.id, title: 'Implement it' },
  });
  const attemptDone = change(root, attempt.subject.id, { op: 'set', field: 'status', value: 'done' });
  const completed = change(root, feature.subject.id, completionAction(inspectTracking(root), feature.subject.id));
  const peer = createSubject(root, { type: 'feature', data: { title: 'Peer feature' } });
  const relation = change(root, peer.subject.id, {
    op: 'relate', targetId: feature.subject.id, kind: 'partial', rationale: 'Shared scope',
  });
  const peerAttempt = createSubject(root, {
    type: 'attempt', data: { featureId: peer.subject.id, title: 'Peer effort' },
  });
  const attemptRelation = change(root, peerAttempt.subject.id, {
    op: 'relate', targetId: attempt.subject.id, kind: 'parallel', rationale: 'Related effort',
  });
  change(root, feature.subject.id, {
    op: 'add', collection: 'criteria', itemId: newId(), value: 'Additional scope',
  });
  const before = snapshot(root);
  const report = tracking(root, 'history', '--feature', feature.subject.id, '--format', 'markdown');
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /&lt;script&gt;/);
  assert.doesNotMatch(report.stdout, /<script>/);
  assert.doesNotMatch(report.stdout, /^## Spoofed heading$/m);
  assert.match(report.stdout, /Added acceptance criterion/);
  assert.match(report.stdout, /Revised acceptance criterion/);
  assert.match(report.stdout, /Removed acceptance criterion/);
  assert.match(report.stdout, /Created attempt/);
  assert.match(report.stdout, /Set status to "done"/);
  assert.match(report.stdout, /Claimed feature completion/);
  assert.match(report.stdout, /Assessed .* as partial/);
  assert.match(report.stdout, /Shared scope/);
  assert.match(report.stdout, /Related effort/);
  assert.match(report.stdout, /completion does not cover the current acceptance scope/);
  assert.match(report.stdout, /Alice/);
  assert.match(report.stdout, /no trusted Git baseline was checked/);
  for (const record of [feature, added, revised, removed, attempt, attemptDone, completed, relation, attemptRelation]) {
    assert.match(report.stdout, new RegExp(`Update: \`${record.id}\``));
  }
  for (const unrelated of [peer, peerAttempt]) {
    assert.doesNotMatch(report.stdout, new RegExp(`Update: \`${unrelated.id}\``));
  }
  assert.deepEqual(snapshot(root), before);
});

test('history includes duplicate dependency reviews and collection changes', (t) => {
  const root = fixture(t);
  session(root, 'Reviewer');
  const dependent = createSubject(root, { type: 'feature', data: { title: 'Dependent' } });
  const duplicate = createSubject(root, { type: 'feature', data: { title: 'Duplicate' } });
  const canonical = createSubject(root, { type: 'feature', data: { title: 'Canonical' } });
  const dependency = newId();
  const addedDependency = change(root, dependent.subject.id, {
    op: 'add', collection: 'dependencies', itemId: dependency, value: duplicate.subject.id,
  });
  const reference = newId();
  change(root, dependent.subject.id, {
    op: 'add', collection: 'references', itemId: reference, value: '[unsafe](https://example.invalid)',
  });
  const revisedReference = change(root, dependent.subject.id, {
    op: 'revise', collection: 'references', itemId: reference, value: 'Updated reference',
  });
  const artifact = change(root, dependent.subject.id, {
    op: 'add', collection: 'artifacts', itemId: newId(), value: 'Relevant artifact',
  });
  const relation = change(root, duplicate.subject.id, {
    op: 'relate', targetId: canonical.subject.id, kind: 'duplicate', rationale: 'Same outcome',
  });
  const review = change(root, dependent.subject.id, {
    op: 'review-dependency', itemId: dependency, relationId: relation.id,
    decision: 'retain', rationale: 'The original outcome is still required',
  });
  const report = tracking(root, 'history', '--feature', dependent.subject.id);
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /Added dependency/);
  assert.match(report.stdout, /Revised reference/);
  assert.match(report.stdout, /Added artifact/);
  assert.match(report.stdout, /Reviewed dependency.*retain/);
  assert.match(report.stdout, /\\\[unsafe\\\]\\\(https:\/\/example\.invalid\\\)/);
  assert.doesNotMatch(report.stdout, /\[unsafe\]\(https:\/\/example\.invalid\)/);
  for (const record of [addedDependency, revisedReference, artifact, review]) {
    assert.match(report.stdout, new RegExp(`Update: \`${record.id}\``));
  }
  const incoming = tracking(root, 'history', '--feature', canonical.subject.id);
  assert.equal(incoming.status, 0, incoming.stderr);
  assert.match(incoming.stdout, new RegExp(`Update: \`${relation.id}\``));
  assert.match(incoming.stdout, /as duplicate/);
});

test('concurrent claims and their resolution are shown in causal order, not timestamp order', (t) => {
  const root = fixture(t);
  const aliceSession = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const bobSession = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const featureId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const aliceCreate = {
    version: 1, id: '00000000-0000-4000-8000-000000000001', type: 'create',
    subject: { type: 'session', id: aliceSession }, sessionId: aliceSession, contributor: 'Alice',
    at: '2024-01-01T00:00:00.000Z', parents: [], data: { label: 'Alice session' },
  };
  const bobCreate = {
    version: 1, id: '00000000-0000-4000-8000-000000000002', type: 'create',
    subject: { type: 'session', id: bobSession }, sessionId: bobSession, contributor: 'Bob',
    at: '2024-01-01T00:00:00.000Z', parents: [], data: { label: 'Bob session' },
  };
  const featureCreate = {
    version: 1, id: '00000000-0000-4000-8000-000000000003', type: 'create',
    subject: { type: 'feature', id: featureId }, sessionId: aliceSession, contributor: 'Alice',
    at: '2024-01-01T00:00:00.000Z', parents: [aliceCreate.id], data: { title: 'Original' },
  };
  for (const record of [aliceCreate, bobCreate, featureCreate]) appendRecord(root, record);
  const other = fork(t, root);
  const aliceClaim = {
    version: 1, id: '10000000-0000-4000-8000-000000000001', type: 'change',
    subject: { type: 'feature', id: featureId }, sessionId: aliceSession, contributor: 'Alice',
    at: '2099-01-01T00:00:00.000Z', parents: [featureCreate.id],
    action: { op: 'set', field: 'title', value: 'Alice title' },
  };
  const bobClaim = {
    version: 1, id: 'f0000000-0000-4000-8000-000000000002', type: 'change',
    subject: { type: 'feature', id: featureId }, sessionId: bobSession, contributor: 'Bob',
    at: '2000-01-01T00:00:00.000Z', parents: [featureCreate.id, bobCreate.id],
    action: { op: 'set', field: 'title', value: 'Bob title' },
  };
  appendRecord(root, aliceClaim);
  appendRecord(root, {
    version: 1, id: '80000000-0000-4000-8000-000000000003', type: 'change',
    subject: { type: 'session', id: aliceSession }, sessionId: aliceSession, contributor: 'Alice',
    at: '2025-01-01T00:00:00.000Z', parents: [aliceClaim.id],
    action: { op: 'set', field: 'focus', value: 'Interleaved session update' },
  });
  appendRecord(other, bobClaim);
  mergeRecords(other, root);
  const invalid = tracking(root, 'history', '--feature', featureId);
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /unresolved conflict/);
  selectSession(root, aliceSession);
  const resolution = change(root, featureId, {
    op: 'resolve', claims: [aliceClaim.id, bobClaim.id],
    action: { op: 'set', field: 'title', value: 'Agreed title' },
  });
  const report = tracking(root, 'history', '--all', '--format', 'markdown');
  assert.equal(report.status, 0, report.stderr);
  const position = (id) => report.stdout.indexOf(`Update: \`${id}\``);
  const alicePosition = position(aliceClaim.id);
  const bobPosition = position(bobClaim.id);
  const resolutionPosition = position(resolution.id);
  assert.ok(alicePosition >= 0 && alicePosition < bobPosition && bobPosition < resolutionPosition);
  const bobSectionEnd = report.stdout.indexOf('\n## ', bobPosition);
  const bobSection = report.stdout.slice(bobPosition, bobSectionEnd === -1 ? undefined : bobSectionEnd);
  assert.match(bobSection, new RegExp(`Concurrent or unknown for this subject: \`${aliceClaim.id}\``));
  assert.match(report.stdout, /Resolved conflicting updates/);
  assert.match(report.stdout, /current title: "Agreed title"/);
  assert.match(report.stdout, /Set title to "Alice title"/);
  assert.match(report.stdout, /Set title to "Bob title"/);
  assert.match(report.stdout, /Contributor: Alice/);
  assert.match(report.stdout, /Contributor: Bob/);
  assert.match(report.stdout, /2099-01-01T00:00:00\.000Z[\s\S]*2000-01-01T00:00:00\.000Z/);
  const filtered = tracking(root, 'history', '--feature', featureId);
  assert.equal(filtered.status, 0, filtered.stderr);
  assert.doesNotMatch(filtered.stdout, /Interleaved session update/);
  const resolutionSection = filtered.stdout.slice(filtered.stdout.indexOf(`Update: \`${resolution.id}\``));
  assert.doesNotMatch(resolutionSection, /No recorded causal order|Concurrent or unknown for this subject/);
});

test('history rejects ambiguous options and works read-only without a selected session', (t) => {
  const root = fixture(t);
  const empty = tracking(root, 'history', '--all');
  assert.equal(empty.status, 0, empty.stderr);
  assert.match(empty.stdout, /No tracking updates/);
  assert.equal(existsSync(join(root, '.harness-local')), false);
  assert.equal(existsSync(join(root, '.harness-local', 'tracking-session.json')), false);
  for (const args of [
    ['history'],
    ['history', '--all', '--feature', 'F-001'],
    ['history', '--all', '--format', 'json'],
    ['history', '--all=anything'],
    ['history', '--feature', 'F-404'],
  ]) {
    const result = tracking(root, ...args);
    assert.notEqual(result.status, 0, args.join(' '));
    assert.match(result.stderr, /FAIL: tracking/);
  }
  assert.deepEqual(snapshot(root), []);
});

test('the generated-safe just history recipe runs the real tracking CLI', { skip: JUST_SKIP }, (t) => {
  const root = fixture(t, legacy);
  const before = snapshot(root);
  const result = spawnSync(JUST_BIN, ['--justfile', join(root, 'harness.just'), 'history'], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^# Tracking history/m);
  assert.match(result.stdout, /Legacy First/);
  assert.deepEqual(snapshot(root), before);
});
