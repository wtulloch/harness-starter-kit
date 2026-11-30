#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONFIG, TRACKING_CONFIG, TRACKING_RECORDS, changeSubject, completionAction, createSession,
  createSubject, inspectTracking, newId, selectSession, selectedSession,
} from './tracking-store.mjs';
import { applyMigration, previewMigration } from './tracking-migrate.mjs';

function findRepoRoot(start) {
  let directory = start;
  while (true) {
    if (existsSync(join(directory, '.git')) || existsSync(join(directory, 'AGENTS.md'))) return directory;
    const parent = dirname(directory);
    if (parent === directory) return resolve(start, '..');
    directory = parent;
  }
}

const ROOT = findRepoRoot(dirname(fileURLToPath(import.meta.url)));
const usage = `Usage: node harness-scripts/tracking.mjs <command> [options]

  init                                      Initialize a new, non-legacy store
  session-create --contributor NAME --label LABEL
  session-select --id UUID                  Select a committed session locally
  session-current                           Show the selected session
  feature-create --title TITLE [--priority PRIORITY] [--owner OWNER]
  attempt-create --feature ID --title TITLE
  criterion-add --feature ID --text TEXT
  change --subject ID --action JSON         Append an explicit JSON action
  complete --feature ID                     Claim the current acceptance scope
  relate --subject ID --target ID --kind KIND --rationale TEXT
  overview                                  Show current state, not a session selection
  overlaps                                  Show advisory overlap evidence
  history (--all | --feature ID) [--format markdown]
                                            Show a read-only causal history
  render --write                            Generate ignored, non-authoritative root views
  validate [--baseline-ref GIT_REF]         Validate, optionally against trusted history
  migrate [--preview]
  migrate --apply --expected-hash SHA256    Apply the exact preview after approval

Every mutating command is explicit. Feature, subject, and target flags accept
preserved legacy feature references; JSON actions use canonical UUIDs.
`;

function optionsFor(args) {
  const options = {};
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument ${arg}`);
    const separator = arg.indexOf('=');
    const name = arg.slice(2, separator === -1 ? undefined : separator);
    if (!name || Object.hasOwn(options, name)) throw new Error(`Invalid or repeated option ${arg}`);
    if (separator !== -1) options[name] = arg.slice(separator + 1);
    else if (index + 1 < args.length && !args[index + 1].startsWith('--')) options[name] = args[++index];
    else options[name] = true;
  }
  return options;
}

function required(options, key) {
  if (typeof options[key] !== 'string' || !options[key].trim()) throw new Error(`--${key} is required`);
  return options[key];
}

function assertOptions(options, allowed) {
  for (const key of Object.keys(options)) {
    if (!allowed.includes(key)) throw new Error(`Unknown option --${key}`);
  }
}

function stateOrThrow() {
  const state = inspectTracking(ROOT);
  if (!state.enabled) throw new Error(state.errors.join('\n') || 'Independent tracking is not initialized');
  if (state.errors.length) throw new Error(state.errors.join('\n'));
  return state;
}

function entityId(state, reference, type) {
  const id = state.aliases.get(reference) ?? reference;
  const entity = state.entities.get(id);
  if (!entity || (type && entity.type !== type)) throw new Error(`Unknown ${type ?? 'subject'} ${reference}`);
  return id;
}

function reportRecord(record, extra = {}) {
  console.log(JSON.stringify({ subjectId: record.subject.id, updateId: record.id, ...extra }, null, 2));
  const state = inspectTracking(ROOT);
  if (state.errors.length) {
    for (const error of state.errors) console.error(`FAIL: tracking — ${error}`);
    console.error('The record was saved; explicitly resolve the reported tracking issues.');
    process.exitCode = 1;
  }
  for (const warning of state.warnings) console.error(`WARN: tracking — ${warning}`);
}

function entityComparator(state) {
  const positions = new Map();
  state.order.forEach((record, index) => {
    if (record.type === 'create' || record.type === 'import') positions.set(record.subject.id, index);
  });
  const rank = (entity) => entity.type === 'feature' ? (entity.legacyOrder === undefined ? 1 : 0)
    : entity.type === 'attempt' ? 2 : 3;
  return (left, right) => rank(left) - rank(right)
    || (left.legacyOrder ?? 0) - (right.legacyOrder ?? 0)
    || positions.get(left.id) - positions.get(right.id)
    || left.id.localeCompare(right.id);
}

function markdownText(value) {
  return String(value)
    .replace(/\r\n|\r|\n/g, ' [newline] ')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/([\\`*_{}\[\]()#|~])/g, '\\$1');
}

function historySubject(state, id) {
  const entity = state.entities.get(id);
  if (!entity) throw new Error(`Unknown history subject ${id}`);
  const type = entity.type[0].toUpperCase() + entity.type.slice(1);
  const reference = entity.legacyId
    ? `${markdownText(entity.legacyId)} (\`${id}\`)`
    : `\`${id}\``;
  const field = entity.type === 'session' ? 'label' : 'title';
  return `${type} ${reference} (current ${field}: "${markdownText(entity[field])}")`;
}

function historyAction(state, action) {
  if (action.op === 'resolve') {
    const claims = action.claims.map((id) => `\`${id}\``).join(', ');
    return `Resolved conflicting updates ${claims}; chosen action: ${historyAction(state, action.action)}`;
  }
  if (action.op === 'set') {
    return `Set ${markdownText(action.field)} to "${markdownText(action.value)}".`;
  }
  if (['add', 'revise', 'remove'].includes(action.op)) {
    const verbs = { add: 'Added', revise: 'Revised', remove: 'Removed' };
    const collections = {
      criteria: 'acceptance criterion', references: 'reference',
      dependencies: 'dependency', artifacts: 'artifact',
    };
    const value = action.op === 'remove' ? '' : `: "${markdownText(action.value)}"`;
    return `${verbs[action.op]} ${collections[action.collection]} \`${action.itemId}\`${value}.`;
  }
  if (action.op === 'complete') {
    const scope = action.scope.map((entry) =>
      `\`${entry.id}\` (revisions ${entry.revisions.map((id) => `\`${id}\``).join(', ')})`).join('; ');
    return `Claimed feature completion for acceptance scope: ${scope}.`;
  }
  if (action.op === 'relate') {
    return `Assessed ${historySubject(state, action.targetId)} as ${markdownText(action.kind)}. `
      + `Rationale: "${markdownText(action.rationale)}".`;
  }
  if (action.op === 'review-dependency') {
    return `Reviewed dependency \`${action.itemId}\` for duplicate relationship \`${action.relationId}\`: `
      + `${markdownText(action.decision)}. Rationale: "${markdownText(action.rationale)}".`;
  }
  throw new Error(`Unsupported history action ${action.op}`);
}

function historyCreation(state, record) {
  const { data } = record;
  if (record.type === 'import') {
    return `Imported legacy feature ${markdownText(data.legacyId)} with status "${markdownText(data.status)}".`;
  }
  if (record.subject.type === 'session') return `Created session "${markdownText(data.label)}".`;
  if (record.subject.type === 'feature') {
    const owner = data.owner ? `, owner "${markdownText(data.owner)}"` : '';
    return `Created feature "${markdownText(data.title)}" with status "planned", `
      + `priority "${markdownText(data.priority ?? 'medium')}"${owner}.`;
  }
  return `Created attempt "${markdownText(data.title)}" for ${historySubject(state, data.featureId)} `
    + 'with status "planned".';
}

function historyImports(lines, record) {
  const { data } = record;
  lines.push(`- Original feature-list position: ${data.legacyOrder + 1}`);
  if (data.priority) lines.push(`- Imported priority: "${markdownText(data.priority)}"`);
  if (data.owner) lines.push(`- Imported owner: "${markdownText(data.owner)}"`);
  if (data.notes) lines.push(`- Legacy notes: ${markdownText(data.notes)}`);
  for (const [collection, label] of [
    ['criteria', 'acceptance criteria'], ['dependencies', 'dependencies'],
    ['references', 'references'], ['artifacts', 'artifacts'],
  ]) {
    if (!data[collection].length) continue;
    lines.push(`- Imported ${label} (original order):`);
    for (const item of data[collection]) {
      lines.push(`  - \`${item.id}\`: ${markdownText(item.value)}`);
    }
  }
  if (data.history.length) {
    lines.push('- Legacy history (original order):');
    for (const entry of data.history) lines.push(`  - ${entry.date}: ${markdownText(entry.change)}`);
  }
}

function renderHistory(state, featureId) {
  const subjects = featureId ? new Set([
    featureId,
    ...[...state.entities.values()].filter((entity) =>
      entity.type === 'attempt' && entity.featureId === featureId).map((entity) => entity.id),
  ]) : null;
  // Imports are causal roots, so their original list order can be restored safely.
  const imports = state.order.filter((record) => record.type === 'import')
    .sort((left, right) => left.data.legacyOrder - right.data.legacyOrder || left.id.localeCompare(right.id));
  const records = [...imports, ...state.order.filter((record) => record.type !== 'import')]
    .filter((record) => {
      if (!subjects || subjects.has(record.subject.id)) return true;
      const action = record.action?.op === 'resolve' ? record.action.action : record.action;
      return action?.op === 'relate' && subjects.has(action.targetId);
    });
  const lines = [
    '# Tracking history', '',
    featureId
      ? `Scope: ${historySubject(state, featureId)}, its attempts, and incoming assessments.`
      : 'Scope: All features, attempts, and sessions.',
    '',
    'Updates follow a deterministic causal order, not timestamp order. Imports appear first in',
    'original feature-list order; that placement does not establish a causal relationship.',
    'Concurrent or unknown updates have no recorded causal order and are not necessarily simultaneous.',
    'Current titles and session labels are identified as current, not historical.',
    'This report reflects available records; no trusted Git baseline was checked.',
    'Run `validate --baseline-ref GIT_REF` separately to check previously committed history.', '',
  ];
  if (state.warnings.length) {
    lines.push('## Tracking warnings', '');
    for (const warning of state.warnings) lines.push(`- ${markdownText(warning)}`);
    lines.push('');
  }
  if (!records.length) lines.push('No tracking updates exist.', '');
  const heads = new Map();
  let previous;
  for (const [index, record] of records.entries()) {
    const ancestors = state.graph.ancestors.get(record.id);
    // Keep incomparable subject heads even when updates for other subjects appear between them.
    const unorderedHeads = (heads.get(record.subject.id) ?? []).filter((id) => !ancestors.has(id));
    heads.set(record.subject.id, [...unorderedHeads, record.id]);
    lines.push(`## ${index + 1}. ${historySubject(state, record.subject.id)}`, '');
    lines.push(`- Update: \`${record.id}\``);
    lines.push(`- Recorded: ${record.at ? `\`${record.at}\`` : 'unknown (legacy import)'}`);
    lines.push(`- Contributor: ${record.contributor ? markdownText(record.contributor) : 'unknown (legacy import)'}`);
    lines.push(`- Session: ${record.sessionId ? historySubject(state, record.sessionId) : 'unknown (legacy import)'}`);
    if (previous && !ancestors.has(previous.id)) {
      lines.push(`- Order: No recorded causal order with previous displayed update \`${previous.id}\`.`);
    }
    if (unorderedHeads.length) {
      lines.push(`- Concurrent or unknown for this subject: ${unorderedHeads.map((id) => `\`${id}\``).join(', ')}.`);
    }
    lines.push(`- Change: ${record.type === 'change' ? historyAction(state, record.action) : historyCreation(state, record)}`);
    if (record.type === 'import') historyImports(lines, record);
    lines.push('');
    previous = record;
  }
  return `${lines.join('\n')}\n`;
}

function renderViews(root, state) {
  const { session, error } = selectedSession(root, state);
  if (error) throw new Error(error);
  const gitignore = join(root, '.gitignore');
  const ignored = existsSync(gitignore) ? new Set(readFileSync(gitignore, 'utf8').split(/\r?\n/)) : new Set();
  if (!ignored.has('/PROGRESS.md') || !ignored.has('/features.yml')) {
    throw new Error('Add /PROGRESS.md and /features.yml to .gitignore before rendering optional views');
  }
  const featureMarker = '# Generated independent-tracking view; do not edit.';
  const progressMarker = '<!-- Generated independent-tracking view; do not edit. -->';
  const outputs = [
    { path: join(root, 'features.yml'), marker: featureMarker },
    { path: join(root, 'PROGRESS.md'), marker: progressMarker },
  ];
  for (const output of outputs) {
    if (existsSync(output.path) && !readFileSync(output.path, 'utf8').startsWith(output.marker)) {
      throw new Error(`Refusing to overwrite an existing non-generated file: ${output.path}`);
    }
  }
  const features = [...state.entities.values()].filter((item) => item.type === 'feature')
    .sort(entityComparator(state));
  const lines = [
    featureMarker, '# Snapshot only; validate committed records before relying on this view.',
    'schema_version: 1', 'status_legend:', '  planned: Not started', '  in_progress: In progress',
    '  blocked: Blocked', '  deferred: Deferred', '  done: Complete',
    features.length ? 'features:' : 'features: []',
  ];
  for (const feature of features) {
    lines.push(`  - id: ${feature.id}`, `    title: ${JSON.stringify(feature.title)}`, `    status: ${feature.status}`);
    if (feature.legacyId) lines.push(`    legacy_id: ${JSON.stringify(feature.legacyId)}`);
    lines.push(feature.criteria.length ? '    acceptance:' : '    acceptance: []');
    for (const item of feature.criteria) lines.push(`      - ${JSON.stringify(item.value)}`);
  }
  outputs[0].content = `${lines.join('\n')}\n`;
  outputs[1].content = [
    progressMarker, '# Generated session progress', '', 'This snapshot is not authoritative. Validate the committed records.',
    '', `Session: ${session.id}`, '', '## Current focus', '', session.focus || '(none)',
    '', '## Next steps', '', session.next || '(none)', '', '## Blockers', '', session.blockers || '(none)', '',
  ].join('\n');
  for (const output of outputs) writeFileSync(output.path, output.content);
}

function parseAction(options) {
  if (options.action && options['action-file']) throw new Error('Choose --action or --action-file, not both');
  const source = options['action-file']
    ? readFileSync(required(options, 'action-file'), 'utf8')
    : required(options, 'action');
  let action;
  try {
    action = JSON.parse(source);
  } catch (error) {
    throw new Error(`Action is not valid JSON: ${error.message}`);
  }
  if (!action || typeof action !== 'object' || Array.isArray(action)) throw new Error('Action must be a JSON object');
  if (action.op === 'add' && !action.itemId) action.itemId = newId();
  return action;
}

function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || ['help', '--help', '-h'].includes(command)) {
    process.stdout.write(usage);
    if (!command) process.exitCode = 1;
    return;
  }
  const options = optionsFor(args);
  if (command === 'init') {
    assertOptions(options, []);
    if (existsSync(join(ROOT, 'features.yml')) || existsSync(join(ROOT, 'PROGRESS.md'))) {
      throw new Error('Legacy tracking files exist; preview and explicitly approve migration instead');
    }
    if (existsSync(join(ROOT, TRACKING_CONFIG)) || existsSync(join(ROOT, TRACKING_RECORDS))) {
      throw new Error('Tracking already exists; no files were changed');
    }
    mkdirSync(dirname(join(ROOT, TRACKING_CONFIG)), { recursive: true });
    writeFileSync(join(ROOT, TRACKING_CONFIG), `${JSON.stringify(CONFIG, null, 2)}\n`, { flag: 'wx' });
    console.log('Initialized independent tracking. Create or select a session explicitly.');
  } else if (command === 'session-create') {
    assertOptions(options, ['contributor', 'label']);
    const record = createSession(ROOT, { contributor: required(options, 'contributor'), label: required(options, 'label') });
    selectSession(ROOT, record.subject.id);
    reportRecord(record);
  } else if (command === 'session-select') {
    assertOptions(options, ['id']);
    selectSession(ROOT, required(options, 'id'));
    console.log(`Selected session ${options.id}.`);
  } else if (command === 'session-current') {
    assertOptions(options, []);
    const state = stateOrThrow();
    const { session, error } = selectedSession(ROOT, state);
    if (error) throw new Error(error);
    console.log(JSON.stringify(session, null, 2));
  } else if (command === 'feature-create') {
    assertOptions(options, ['title', 'priority', 'owner', 'contributor']);
    const data = { title: required(options, 'title'), priority: options.priority ?? 'medium' };
    if (options.owner) data.owner = options.owner;
    reportRecord(createSubject(ROOT, { type: 'feature', data, contributor: options.contributor }));
  } else if (command === 'attempt-create') {
    assertOptions(options, ['feature', 'title', 'contributor']);
    const state = stateOrThrow();
    const featureId = entityId(state, required(options, 'feature'), 'feature');
    const prior = [...state.entities.values()].filter((item) =>
      item.type === 'attempt' && item.featureId === featureId);
    if (prior.length) console.error(`WARN: ${prior.length} existing attempt(s); review their provenance with overlaps.`);
    reportRecord(createSubject(ROOT, {
      type: 'attempt', data: { featureId, title: required(options, 'title') }, contributor: options.contributor,
    }));
  } else if (command === 'criterion-add') {
    assertOptions(options, ['feature', 'text', 'contributor']);
    const itemId = newId();
    const record = changeSubject(ROOT, {
      subjectId: required(options, 'feature'), contributor: options.contributor,
      action: { op: 'add', collection: 'criteria', itemId, value: required(options, 'text') },
    });
    reportRecord(record, { criterionId: itemId });
  } else if (command === 'change') {
    assertOptions(options, ['subject', 'action', 'action-file', 'contributor']);
    reportRecord(changeSubject(ROOT, {
      subjectId: required(options, 'subject'), action: parseAction(options), contributor: options.contributor,
    }));
  } else if (command === 'complete') {
    assertOptions(options, ['feature', 'contributor']);
    const state = stateOrThrow();
    const subjectId = required(options, 'feature');
    reportRecord(changeSubject(ROOT, { subjectId, action: completionAction(state, subjectId), contributor: options.contributor }));
  } else if (command === 'relate') {
    assertOptions(options, ['subject', 'target', 'kind', 'rationale', 'contributor']);
    const state = inspectTracking(ROOT);
    const targetId = entityId(state, required(options, 'target'));
    reportRecord(changeSubject(ROOT, {
      subjectId: required(options, 'subject'), contributor: options.contributor,
      action: { op: 'relate', targetId, kind: required(options, 'kind'), rationale: required(options, 'rationale') },
    }));
  } else if (command === 'overview' || command === 'overlaps') {
    assertOptions(options, []);
    const state = stateOrThrow();
    const result = command === 'overlaps' ? state.candidates : {
      entities: [...state.entities.values()].sort(entityComparator(state)).map(({ legacyRaw, ...entity }) => entity),
      updateOrder: state.order.map((record) => record.id),
      warnings: state.warnings,
      baseline: 'Not checked unless validate --baseline-ref is run.',
    };
    console.log(JSON.stringify(result, null, 2));
    if (command === 'overlaps') console.error('Candidates are advisory, not proof of duplicate implementation.');
  } else if (command === 'history') {
    assertOptions(options, ['all', 'feature', 'format']);
    const all = Object.hasOwn(options, 'all');
    const feature = Object.hasOwn(options, 'feature');
    if (all === feature) throw new Error('Choose exactly one of --all or --feature ID');
    if (all && options.all !== true) throw new Error('--all does not accept a value');
    if (options.format !== undefined && options.format !== 'markdown') {
      throw new Error('Only --format markdown is supported');
    }
    const state = stateOrThrow();
    const featureId = feature ? entityId(state, required(options, 'feature'), 'feature') : null;
    process.stdout.write(renderHistory(state, featureId));
  } else if (command === 'render') {
    assertOptions(options, ['write']);
    if (options.write !== true) throw new Error('Rendering requires the explicit --write flag');
    renderViews(ROOT, stateOrThrow());
    console.log('Generated ignored, non-authoritative root views.');
  } else if (command === 'validate') {
    assertOptions(options, ['baseline-ref']);
    const state = inspectTracking(ROOT, { baselineRef: options['baseline-ref'] });
    if (!state.enabled && !state.errors.length) throw new Error('Independent tracking is not initialized');
    for (const error of state.errors) console.error(`FAIL: tracking — ${error}`);
    for (const warning of state.warnings) console.error(`WARN: tracking — ${warning}`);
    if (state.candidates.length) console.error(`WARN: tracking-overlap — ${state.candidates.length} candidate(s); run overlaps for evidence.`);
    if (state.errors.length) process.exitCode = 1;
  } else if (command === 'migrate') {
    assertOptions(options, ['preview', 'apply', 'expected-hash']);
    if (options.preview && options.apply) throw new Error('Choose either --preview or --apply');
    if (options.apply) console.log(JSON.stringify(applyMigration(ROOT, required(options, 'expected-hash')), null, 2));
    else {
      if (options['expected-hash']) throw new Error('--expected-hash is used only with --apply');
      console.log(JSON.stringify(previewMigration(ROOT).summary, null, 2));
    }
  } else {
    throw new Error(`Unknown command ${command}\n${usage}`);
  }
}

try {
  main();
} catch (error) {
  console.error(`FAIL: tracking — ${error.message}`);
  process.exitCode = 1;
}
