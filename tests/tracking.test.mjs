import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  CONFIG, TRACKING_CONFIG, TRACKING_RECORDS, appendRecord, changeSubject, completionAction,
  createSession, createSubject, inspectTracking, newId, selectSession, selectedSession,
} from '../harness-scripts/tracking-store.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'harness-team-tracking-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'harness', 'tracking'), { recursive: true });
  writeFileSync(join(root, TRACKING_CONFIG), `${JSON.stringify(CONFIG, null, 2)}\n`);
  return root;
}

function session(root, label = 'first') {
  const record = createSession(root, { contributor: label, label });
  selectSession(root, record.subject.id);
  return record.subject.id;
}

function feature(root, title = 'Implement the feature') {
  return createSubject(root, { type: 'feature', data: { title, priority: 'medium' } }).subject.id;
}

function change(root, subjectId, action) {
  return changeSubject(root, { subjectId, action });
}

function criterion(root, id, value) {
  const itemId = newId();
  const record = change(root, id, { op: 'add', collection: 'criteria', itemId, value });
  return { itemId, record };
}

function fork(t, root) {
  const other = fixture(t);
  cpSync(root, other, { recursive: true, force: true });
  return other;
}

function mergeRecords(from, into) {
  const source = join(from, TRACKING_RECORDS);
  const target = join(into, TRACKING_RECORDS);
  mkdirSync(target, { recursive: true });
  for (const name of readdirSync(source)) {
    const destination = join(target, name);
    if (existsSync(destination)) assert.deepEqual(readFileSync(destination), readFileSync(join(source, name)));
    else copyFileSync(join(source, name), destination);
  }
}

test('independent sessions and features have separate random immutable identities', (t) => {
  const root = fixture(t);
  assert.match(selectedSession(root).error, /No session selected/);
  const first = session(root, 'same contributor');
  const second = session(root, 'same contributor');
  const one = feature(root, 'One');
  const two = feature(root, 'Two');
  assert.equal(new Set([first, second, one, two]).size, 4);
  const state = inspectTracking(root);
  assert.deepEqual(state.errors, []);
  assert.equal(state.entities.get(one).title, 'One');
  assert.equal(state.entities.get(one).provenance.sessionId, second);
  assert.ok(state.records.every((record) => record.id !== record.subject.id));
});

test('distinct offline additions merge without relying on clocks', (t) => {
  const root = fixture(t);
  session(root);
  const id = feature(root);
  const other = fork(t, root);
  session(root, 'Alice');
  session(other, 'Bob');
  criterion(root, id, 'First accepted condition');
  criterion(other, id, 'Second accepted condition');
  const firstOrder = inspectTracking(root).order.map((record) => record.id);
  mergeRecords(other, root);
  const state = inspectTracking(root);
  assert.deepEqual(state.errors, []);
  assert.equal(state.entities.get(id).criteria.length, 2);
  assert.ok(firstOrder.every((update) => state.order.some((record) => record.id === update)));
  const positions = new Map(state.order.map((record, index) => [record.id, index]));
  for (const record of state.order) {
    for (const parent of record.parents) assert.ok(positions.get(parent) < positions.get(record.id));
  }
  assert.deepEqual(state.order.map((record) => record.id), inspectTracking(root).order.map((record) => record.id));
});

test('derived collections preserve causal insertion order instead of sorting by item UUID', (t) => {
  const root = fixture(t);
  session(root);
  const id = feature(root);
  change(root, id, {
    op: 'add', collection: 'criteria',
    itemId: 'ffffffff-ffff-4fff-8fff-ffffffffffff', value: 'First condition',
  });
  change(root, id, {
    op: 'add', collection: 'criteria',
    itemId: '00000000-0000-4000-8000-000000000000', value: 'Second condition',
  });
  assert.deepEqual(inspectTracking(root).entities.get(id).criteria.map((item) => item.value),
    ['First condition', 'Second condition']);
});

test('concurrent incompatible claims require explicit resolution, including unseen claims', (t) => {
  const root = fixture(t);
  session(root);
  const id = feature(root, 'Initial title');
  const bob = fork(t, root);
  const carol = fork(t, root);
  session(root, 'Alice');
  session(bob, 'Bob');
  session(carol, 'Carol');
  const aliceClaim = change(root, id, { op: 'set', field: 'title', value: 'Alice title' });
  const bobClaim = change(bob, id, { op: 'set', field: 'title', value: 'Bob title' });
  change(carol, id, { op: 'set', field: 'title', value: 'Carol title' });
  mergeRecords(bob, root);
  assert.match(inspectTracking(root).errors.join('\n'), /unresolved conflict in field:title/);
  assert.throws(() => change(root, id, { op: 'set', field: 'title', value: 'Not a resolution' }), /explicit resolution/);
  change(root, id, {
    op: 'resolve',
    claims: [aliceClaim.id, bobClaim.id],
    action: { op: 'set', field: 'title', value: 'Agreed title' },
  });
  assert.deepEqual(inspectTracking(root).errors, []);
  mergeRecords(carol, root);
  assert.match(inspectTracking(root).errors.join('\n'), /unresolved conflict in field:title/);
});

test('completion covers criterion revisions and does not finish an attempt or expanded scope', (t) => {
  const root = fixture(t);
  session(root);
  const id = feature(root);
  const attempt = createSubject(root, { type: 'attempt', data: { featureId: id, title: 'Implement it' } }).subject.id;
  const first = criterion(root, id, 'Criterion one');
  change(root, attempt, { op: 'set', field: 'status', value: 'done' });
  assert.equal(inspectTracking(root).entities.get(id).status, 'planned');
  const other = fork(t, root);
  session(root, 'Alice');
  session(other, 'Bob');
  change(root, id, completionAction(inspectTracking(root), id));
  criterion(other, id, 'Criterion two');
  mergeRecords(other, root);
  let state = inspectTracking(root);
  assert.deepEqual(state.errors, []);
  assert.equal(state.entities.get(id).status, 'in_progress');
  assert.match(state.warnings.join('\n'), /does not cover/);
  change(root, id, completionAction(state, id));
  state = inspectTracking(root);
  assert.equal(state.entities.get(id).status, 'done');
  change(root, id, { op: 'revise', collection: 'criteria', itemId: first.itemId, value: 'Criterion one revised' });
  assert.equal(inspectTracking(root).entities.get(id).status, 'in_progress');
});

test('combined dependency cycles fail even if each offline branch is valid', (t) => {
  const root = fixture(t);
  session(root);
  const one = feature(root, 'One');
  const two = feature(root, 'Two');
  const other = fork(t, root);
  session(root, 'Alice');
  session(other, 'Bob');
  change(root, one, { op: 'add', collection: 'dependencies', itemId: newId(), value: two });
  change(other, two, { op: 'add', collection: 'dependencies', itemId: newId(), value: one });
  assert.deepEqual(inspectTracking(root).errors, []);
  assert.deepEqual(inspectTracking(other).errors, []);
  mergeRecords(other, root);
  assert.match(inspectTracking(root).errors.join('\n'), /dependencies contain a cycle/);
});

test('duplicate features require dependent features to be explicitly retargeted or reviewed', (t) => {
  const root = fixture(t);
  session(root);
  const dependent = feature(root, 'Dependent');
  const duplicate = feature(root, 'Duplicate');
  const canonical = feature(root, 'Canonical');
  const dependency = newId();
  change(root, dependent, { op: 'add', collection: 'dependencies', itemId: dependency, value: duplicate });
  const relation = change(root, duplicate,
    { op: 'relate', targetId: canonical, kind: 'duplicate', rationale: 'Same outcome' });
  let state = inspectTracking(root);
  assert.match(state.errors.join('\n'), /dependency .* points to duplicate .* explicitly review/);
  change(root, dependent, {
    op: 'review-dependency', itemId: dependency, relationId: relation.id,
    decision: 'retain', rationale: 'The original outcome is still required',
  });
  state = inspectTracking(root);
  assert.deepEqual(state.errors, []);
  assert.equal(state.entities.get(dependent).dependencies[0].value, duplicate);
});

test('duplicate links cannot form a cycle after offline branches merge', (t) => {
  const root = fixture(t);
  session(root);
  const one = feature(root, 'One');
  const two = feature(root, 'Two');
  const other = fork(t, root);
  session(root, 'Alice');
  session(other, 'Bob');
  change(root, one, { op: 'relate', targetId: two, kind: 'duplicate', rationale: 'Same outcome' });
  change(other, two, { op: 'relate', targetId: one, kind: 'duplicate', rationale: 'Same outcome' });
  assert.deepEqual(inspectTracking(root).errors, []);
  assert.deepEqual(inspectTracking(other).errors, []);
  mergeRecords(other, root);
  assert.match(inspectTracking(root).errors.join('\n'), /duplicate-feature relationships contain a cycle/);
});

test('overlap evidence and intentional parallel attempts are advisory', (t) => {
  const root = fixture(t);
  session(root);
  const first = feature(root, 'Track duplicate feature work');
  const second = feature(root, 'Track duplicate feature work');
  criterion(root, first, 'Identify repeated feature work');
  criterion(root, second, 'Identify repeated feature work');
  createSubject(root, { type: 'attempt', data: { featureId: first, title: 'First attempt' } });
  createSubject(root, { type: 'attempt', data: { featureId: first, title: 'Second attempt' } });
  const state = inspectTracking(root);
  assert.deepEqual(state.errors, []);
  const featureCandidate = state.candidates.find((item) => item.type === 'features');
  assert.ok(featureCandidate.evidence.some((item) => item.type === 'criterion'));
  assert.ok(state.candidates.some((item) => item.type === 'attempts'
    && item.evidence.some((evidence) => evidence.type === 'provenance')));
  change(root, first, { op: 'relate', targetId: second, kind: 'dismissed', rationale: 'Different outcomes' });
  assert.equal(inspectTracking(root).candidates.find((item) => item.type === 'features').assessment.kind, 'dismissed');
});

test('completed and abandoned attempts remain visible as possible repeated work', (t) => {
  const root = fixture(t);
  session(root);
  const id = feature(root, 'OAuth');
  const sameTitle = feature(root, 'oauth');
  const completed = createSubject(root, { type: 'attempt', data: { featureId: id, title: 'Completed' } }).subject.id;
  const abandoned = createSubject(root, { type: 'attempt', data: { featureId: id, title: 'Abandoned' } }).subject.id;
  change(root, completed, { op: 'set', field: 'status', value: 'done' });
  change(root, abandoned, { op: 'set', field: 'status', value: 'abandoned' });
  const state = inspectTracking(root);
  assert.deepEqual(state.errors, []);
  assert.ok(state.candidates.some((item) => item.type === 'features'
    && [item.left, item.right].includes(id) && [item.left, item.right].includes(sameTitle)));
  const repeated = state.candidates.find((item) => item.type === 'attempts');
  assert.deepEqual(new Set([repeated.left, repeated.right]), new Set([completed, abandoned]));
  assert.deepEqual(new Set([repeated.evidence.at(-1).left, repeated.evidence.at(-1).right]), new Set(['done', 'abandoned']));
});

test('malformed records, missing predecessors, and stale selections are explicit', (t) => {
  const root = fixture(t);
  const id = session(root);
  const recordDir = join(root, TRACKING_RECORDS);
  const invalid = randomUUID();
  writeFileSync(join(recordDir, `${invalid}.json`), '{not json');
  assert.match(inspectTracking(root).errors.join('\n'), /JSON|property name/i);
  rmSync(join(recordDir, `${invalid}.json`));
  const extra = {
    version: 1, id: randomUUID(), type: 'change', subject: { type: 'session', id },
    sessionId: id, contributor: 'person', at: new Date().toISOString(),
    parents: [randomUUID()], action: { op: 'set', field: 'focus', value: 'Investigate' },
  };
  writeFileSync(join(recordDir, `${extra.id}.json`), JSON.stringify(extra));
  assert.match(inspectTracking(root).errors.join('\n'), /missing causal predecessor/);
  rmSync(join(recordDir, `${extra.id}.json`));
  writeFileSync(join(root, '.harness-local', 'tracking-session.json'), JSON.stringify({ version: 1, sessionId: randomUUID() }));
  assert.match(selectedSession(root).error, /Stale session selection/);
});

test('a trusted Git baseline detects historical edits and deletions', (t) => {
  const root = fixture(t);
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Tracking Test'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'tracking-test@example.invalid'], { cwd: root });
  session(root);
  feature(root);
  execFileSync('git', ['add', 'harness'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'baseline'], { cwd: root });
  assert.deepEqual(inspectTracking(root, { baselineRef: 'HEAD' }).errors, []);
  const file = join(root, TRACKING_RECORDS, readdirSync(join(root, TRACKING_RECORDS))[0]);
  writeFileSync(file, `${readFileSync(file, 'utf8')}\n`);
  assert.match(inspectTracking(root, { baselineRef: 'HEAD' }).errors.join('\n'), /modified relative to HEAD/);
  rmSync(file);
  assert.match(inspectTracking(root, { baselineRef: 'HEAD' }).errors.join('\n'), /deleted relative to HEAD/);
});

test('records cannot be silently overwritten or written to an uninitialized store', (t) => {
  const root = fixture(t);
  session(root);
  const existing = inspectTracking(root).records[0];
  assert.throws(() => appendRecord(root, existing), /duplicate immutable record id/);
  rmSync(join(root, TRACKING_CONFIG));
  assert.throws(() => createSession(root, { contributor: 'A', label: 'A' }), /not initialized/);
});
