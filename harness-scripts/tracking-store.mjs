import {
  existsSync, linkSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

export const TRACKING_CONFIG = 'harness/tracking/config.json';
export const TRACKING_RECORDS = 'harness/tracking/records';
export const TRACKING_SELECTION = '.harness-local/tracking-session.json';
export const CONFIG = Object.freeze({ schemaVersion: 1, mode: 'independent-records' });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TYPES = new Set(['feature', 'attempt', 'session']);
const FEATURE_STATUSES = new Set(['planned', 'in_progress', 'blocked', 'deferred']);
const ATTEMPT_STATUSES = new Set(['planned', 'in_progress', 'blocked', 'done', 'abandoned']);
const FIELDS = {
  feature: new Set(['title', 'priority', 'owner', 'status']),
  attempt: new Set(['title', 'status']),
  session: new Set(['label', 'focus', 'next', 'blockers']),
};
const COLLECTIONS = new Set(['criteria', 'references', 'dependencies', 'artifacts']);
const LOCAL_PATH = /(?:^|[\s("'`])(?:[A-Za-z]:[\\/]|\/(?:home|Users|tmp|private|var|etc)\/)/;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isUuid = (value) => typeof value === 'string' && UUID.test(value);
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
const sorted = (values) => [...values].sort();
const canonical = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
};

export function hasTracking(root) {
  return existsSync(join(root, TRACKING_CONFIG));
}

function readConfig(root, errors) {
  const file = join(root, TRACKING_CONFIG);
  if (!existsSync(file)) return false;
  try {
    const config = JSON.parse(readFileSync(file, 'utf8'));
    if (!isObject(config) || config.schemaVersion !== 1 || config.mode !== CONFIG.mode) {
      errors.push(`${TRACKING_CONFIG}: expected schemaVersion 1 and mode independent-records`);
    }
  } catch (error) {
    errors.push(`${TRACKING_CONFIG}: ${error.message}`);
  }
  return true;
}

function readRecords(root, errors) {
  const dir = join(root, TRACKING_RECORDS);
  if (!existsSync(dir)) return [];
  const records = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = `${TRACKING_RECORDS}/${entry.name}`;
    if (!entry.isFile() || !entry.name.endsWith('.json') || !isUuid(entry.name.slice(0, -5))) {
      errors.push(`${path}: expected a regular file named <UUID>.json`);
      continue;
    }
    try {
      const record = JSON.parse(readFileSync(join(dir, entry.name), 'utf8'));
      if (!isObject(record) || record.id !== entry.name.slice(0, -5)) {
        errors.push(`${path}: record id must match its filename`);
      } else {
        records.push(record);
      }
    } catch (error) {
      errors.push(`${path}: ${error.message}`);
    }
  }
  return records;
}

function checkBaseline(root, ref, errors) {
  if (!ref) return;
  let commit;
  let paths;
  try {
    commit = execFileSync('git', ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    paths = execFileSync('git', ['ls-tree', '-r', '-z', '--name-only', commit, '--', TRACKING_CONFIG, TRACKING_RECORDS], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).split('\0').filter(Boolean);
  } catch (error) {
    errors.push(`tracking baseline ${ref}: cannot read trusted Git baseline (${error.message})`);
    return;
  }
  for (const path of paths) {
    try {
      const before = execFileSync('git', ['show', `${commit}:${path}`], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
      if (!existsSync(join(root, path))) {
        errors.push(`${path}: committed tracking history was deleted relative to ${ref}`);
      } else if (!before.equals(readFileSync(join(root, path)))) {
        errors.push(`${path}: committed tracking history was modified relative to ${ref}`);
      }
    } catch (error) {
      errors.push(`${path}: cannot compare tracking history with ${ref} (${error.message})`);
    }
  }
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)) return false;
  const parsed = new Date(value);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString() === value;
}

function structure(records, errors) {
  const byId = new Map();
  for (const record of records) {
    const where = `record ${record.id ?? '(missing id)'}`;
    if (!isUuid(record.id) || byId.has(record.id)) {
      errors.push(`${where}: invalid or duplicate immutable record id`);
      continue;
    }
    byId.set(record.id, record);
    if (record.version !== 1 || !['create', 'change', 'import'].includes(record.type)) {
      errors.push(`${where}: unsupported version or record type`);
    }
    if (!isObject(record.subject) || !TYPES.has(record.subject.type) || !isUuid(record.subject.id)) {
      errors.push(`${where}: invalid subject`);
    }
    if (!Array.isArray(record.parents) || record.parents.some((id) => !isUuid(id))
      || new Set(record.parents).size !== record.parents.length || record.parents.includes(record.id)) {
      errors.push(`${where}: parents must be distinct update UUIDs`);
    }
    if (record.type === 'import') {
      if (record.subject?.type !== 'feature' || !isObject(record.data) || record.parents?.length !== 0
        || !/^[0-9a-f]{64}$/.test(record.sourceHash ?? '')) {
        errors.push(`${where}: invalid legacy import`);
      }
    } else {
      if (!isUuid(record.sessionId) || !nonempty(record.contributor) || !validDate(record.at)) {
        errors.push(`${where}: new records require a session, contributor, and UTC timestamp`);
      }
      if (record.type === 'create' && !isObject(record.data)) errors.push(`${where}: creation data is missing`);
      if (record.type === 'change' && !isObject(record.action)) errors.push(`${where}: action is missing`);
    }
  }
  for (const record of byId.values()) {
    if (!Array.isArray(record.parents)) continue;
    for (const id of record.parents) {
      if (!byId.has(id)) errors.push(`record ${record.id}: missing causal predecessor ${id}`);
    }
  }
  if (errors.length) return { byId, order: [], ancestors: new Map() };

  const remaining = new Map([...byId].map(([id, record]) => [id, record.parents.length]));
  const children = new Map([...byId.keys()].map((id) => [id, []]));
  for (const record of byId.values()) {
    for (const parent of record.parents) children.get(parent).push(record.id);
  }
  const ready = sorted([...remaining].filter(([, count]) => count === 0).map(([id]) => id));
  const order = [];
  const ancestors = new Map();
  while (ready.length) {
    const id = ready.shift();
    const record = byId.get(id);
    const known = new Set();
    for (const parent of record.parents) {
      known.add(parent);
      for (const ancestor of ancestors.get(parent)) known.add(ancestor);
    }
    ancestors.set(id, known);
    order.push(record);
    for (const child of children.get(id)) {
      remaining.set(child, remaining.get(child) - 1);
      if (remaining.get(child) === 0) {
        ready.push(child);
        ready.sort();
      }
    }
  }
  if (order.length !== byId.size) errors.push('tracking records contain a causal cycle');
  return { byId, order, ancestors };
}

function heads(claims) {
  return claims.filter((claim) => !claims.some((other) => other !== claim && other.covers.has(claim.id)));
}

function distinctValues(claims) {
  return new Set(claims.map((claim) => canonical(claim.value))).size;
}

function pathCycle(graph) {
  const active = new Set();
  const visited = new Set();
  function visit(id) {
    if (active.has(id)) return true;
    if (visited.has(id)) return false;
    active.add(id);
    for (const next of graph.get(id) ?? []) if (visit(next)) return true;
    active.delete(id);
    visited.add(id);
    return false;
  }
  return [...graph.keys()].some(visit);
}

function scopeFromCriteria(criteria) {
  return criteria.map((criterion) => ({ id: criterion.id, revisions: sorted(criterion.revisions) }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function candidateWords(text) {
  return new Set(String(text).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
}

function similarity(left, right) {
  const normalizedLeft = String(left).trim().toLowerCase().replace(/\s+/g, ' ');
  const normalizedRight = String(right).trim().toLowerCase().replace(/\s+/g, ' ');
  if (normalizedLeft.length >= 3 && normalizedLeft === normalizedRight) return true;
  const a = candidateWords(left);
  const b = candidateWords(right);
  const common = [...a].filter((word) => b.has(word));
  return common.length >= 2 && common.length / new Set([...a, ...b]).size >= 0.6;
}

function overlapCandidates(entities) {
  const features = [...entities.values()].filter((item) => item.type === 'feature').sort((a, b) => a.id.localeCompare(b.id));
  const attempts = [...entities.values()].filter((item) => item.type === 'attempt');
  const candidates = [];
  for (let i = 0; i < features.length; i++) {
    for (let j = i + 1; j < features.length; j++) {
      const left = features[i];
      const right = features[j];
      const evidence = [];
      if (similarity(left.title, right.title)) evidence.push({ type: 'title', left: left.title, right: right.title });
      for (const a of left.criteria) {
        for (const b of right.criteria) {
          if (similarity(a.value, b.value)) evidence.push({ type: 'criterion', left: a.value, right: b.value });
        }
      }
      for (const reference of left.references) {
        if (right.references.some((item) => item.value === reference.value)) {
          evidence.push({ type: 'reference', value: reference.value });
        }
      }
      for (const artifact of left.artifacts) {
        if (right.artifacts.some((item) => item.value === artifact.value)) {
          evidence.push({ type: 'artifact', value: artifact.value });
        }
      }
      if (evidence.length) {
        const assessment = left.relations.find((item) => item.targetId === right.id)
          ?? right.relations.find((item) => item.targetId === left.id) ?? null;
        candidates.push({ type: 'features', left: left.id, right: right.id, evidence, assessment });
      }
    }
  }
  for (const feature of features) {
    const work = attempts.filter((item) => item.featureId === feature.id);
    for (let i = 0; i < work.length; i++) {
      for (let j = i + 1; j < work.length; j++) {
        const left = work[i];
        const right = work[j];
        const assessment = left.relations.find((item) => item.targetId === right.id)
          ?? right.relations.find((item) => item.targetId === left.id) ?? null;
        candidates.push({
          type: 'attempts', feature: feature.id, left: left.id, right: right.id,
          evidence: [
            { type: 'shared-feature', feature: feature.id },
            { type: 'provenance', left: left.provenance, right: right.provenance },
            { type: 'status', left: left.status, right: right.status },
          ],
          assessment,
        });
      }
    }
  }
  return candidates;
}

function replay(records, graph, errors, warnings) {
  const creations = new Map();
  const aliases = new Map();
  for (const record of graph.order) {
    if (record.type !== 'create' && record.type !== 'import') continue;
    const id = record.subject.id;
    if (creations.has(id)) {
      errors.push(`record ${record.id}: subject ${id} has more than one creation`);
      continue;
    }
    creations.set(id, record);
    if (graph.byId.has(id)) errors.push(`record ${record.id}: subject id ${id} is also an update id`);
    if (record.type === 'import') {
      const alias = record.data.legacyId;
      if (!nonempty(alias)) errors.push(`record ${record.id}: legacy feature reference is missing`);
      else if (aliases.has(alias)) errors.push(`record ${record.id}: ambiguous legacy reference ${alias}`);
      else aliases.set(alias, id);
    }
  }

  const claimsBySubject = new Map();
  const itemOwners = new Map();
  const claimIndex = new Map();
  const fieldClaims = (subject, key) => {
    if (!claimsBySubject.has(subject)) claimsBySubject.set(subject, new Map());
    const fields = claimsBySubject.get(subject);
    if (!fields.has(key)) fields.set(key, []);
    return fields.get(key);
  };
  const addClaim = (record, key, value, covers = new Set()) => {
    const claim = { id: record.id, key, subject: record.subject.id, value, covers };
    fieldClaims(record.subject.id, key).push(claim);
    claimIndex.set(`${record.subject.id}:${key}:${record.id}`, claim);
  };
  const ownItem = (itemId, subject, collection, recordId) => {
    if (!isUuid(itemId)) {
      errors.push(`record ${recordId}: ${collection} item id must be a UUID`);
      return false;
    }
    if (creations.has(itemId) || graph.byId.has(itemId)) {
      errors.push(`record ${recordId}: item id ${itemId} is already a subject or update id`);
      return false;
    }
    const owner = itemOwners.get(itemId);
    if (owner) {
      errors.push(`record ${recordId}: item id ${itemId} was already created by ${owner.recordId}`);
      return false;
    }
    itemOwners.set(itemId, { subject, collection, recordId });
    return true;
  };

  for (const record of graph.order) {
    const { id, subject, type } = record;
    const known = graph.ancestors.get(id);
    const creation = creations.get(subject.id);
    if (!creation || creation.subject.type !== subject.type) {
      errors.push(`record ${id}: unknown or mismatched subject ${subject.id}`);
      continue;
    }
    if (type === 'change' && !known.has(creation.id)) {
      errors.push(`record ${id}: subject creation is not a causal predecessor`);
      continue;
    }
    if (type !== 'import') {
      const session = creations.get(record.sessionId);
      if (!session || session.subject.type !== 'session'
        || (id !== session.id && !known.has(session.id))) {
        errors.push(`record ${id}: session ${record.sessionId} is missing from its causal history`);
        continue;
      }
    }

    if (type === 'create' || type === 'import') {
      const data = record.data;
      if (!nonempty(data.title) && subject.type !== 'session') errors.push(`record ${id}: title is required`);
      if (subject.type === 'session') {
        if (record.sessionId !== subject.id || !nonempty(data.label) || record.parents.length) {
          errors.push(`record ${id}: a session creation requires its own id, label, and no parents`);
        }
        addClaim(record, 'field:label', data.label);
        for (const field of ['focus', 'next', 'blockers']) addClaim(record, `field:${field}`, '');
      } else if (subject.type === 'feature') {
        if ((data.priority !== undefined && !nonempty(data.priority))
          || (data.owner !== undefined && typeof data.owner !== 'string')) {
          errors.push(`record ${id}: feature priority and owner must be strings`);
        }
        addClaim(record, 'field:title', data.title);
        addClaim(record, 'field:priority', data.priority ?? 'medium');
        addClaim(record, 'field:owner', data.owner ?? '');
        const importedCriteria = type === 'import' ? data.criteria : [];
        if (!Array.isArray(importedCriteria)) {
          errors.push(`record ${id}: imported criteria must be an array`);
        } else {
          for (const item of importedCriteria) {
            if (!isObject(item) || !nonempty(item.value)) {
              errors.push(`record ${id}: invalid imported criterion`);
              continue;
            }
            if (!ownItem(item.id, subject.id, 'criteria', id)) continue;
            addClaim(record, `criteria:${item.id}`, item.value);
          }
        }
        const importedStatus = type === 'import' ? data.status : 'planned';
        if (importedStatus === 'done') {
          const scope = (Array.isArray(importedCriteria) ? importedCriteria : []).filter(isObject)
            .map((item) => ({ id: item.id, revisions: [id] }))
            .sort((a, b) => a.id.localeCompare(b.id));
          addClaim(record, 'field:status', { state: 'done', scope });
        } else {
          if (!FEATURE_STATUSES.has(importedStatus)) errors.push(`record ${id}: invalid feature status ${importedStatus}`);
          addClaim(record, 'field:status', importedStatus);
        }
        if (type === 'import') {
          for (const collection of ['dependencies', 'references', 'artifacts']) {
            if (!Array.isArray(data[collection])) {
              errors.push(`record ${id}: imported ${collection} must be an array`);
              continue;
            }
            for (const item of data[collection]) {
              if (!isObject(item) || !nonempty(item.value)) {
                errors.push(`record ${id}: invalid imported ${collection} item`);
                continue;
              }
              if (!ownItem(item.id, subject.id, collection, id)) continue;
              addClaim(record, `${collection}:${item.id}`, item.value);
            }
          }
          if (!Number.isInteger(data.legacyOrder) || data.legacyOrder < 0 || !nonempty(data.raw)) {
            errors.push(`record ${id}: imported list position and original feature text are required`);
          }
          if (!Array.isArray(data.history) || data.history.some((entry) =>
            !isObject(entry) || !/^\d{4}-\d\d-\d\d$/.test(entry.date) || !nonempty(entry.change))) {
            errors.push(`record ${id}: invalid imported history`);
          }
        }
      } else {
        const feature = creations.get(data.featureId);
        if (!feature || feature.subject.type !== 'feature' || !known.has(feature.id)) {
          errors.push(`record ${id}: attempt must reference a causally known feature`);
        }
        addClaim(record, 'field:title', data.title);
        addClaim(record, 'field:status', 'planned');
      }
      continue;
    }

    const outer = record.action;
    const resolving = outer.op === 'resolve';
    const action = resolving ? outer.action : outer;
    if (!isObject(action) || !nonempty(action.op)) {
      errors.push(`record ${id}: invalid action`);
      continue;
    }
    let key;
    let value;
    if (action.op === 'set') {
      if (!FIELDS[subject.type].has(action.field) || typeof action.value !== 'string'
        || (['title', 'label', 'priority'].includes(action.field) && !nonempty(action.value))) {
        errors.push(`record ${id}: invalid ${subject.type} field or value`);
        continue;
      }
      if (subject.type === 'feature' && action.field === 'status' && !FEATURE_STATUSES.has(action.value)) {
        errors.push(`record ${id}: feature completion requires a scoped complete action`);
        continue;
      }
      if (subject.type === 'attempt' && action.field === 'status' && !ATTEMPT_STATUSES.has(action.value)) {
        errors.push(`record ${id}: invalid attempt status`);
        continue;
      }
      if (subject.type === 'session' && ['focus', 'next', 'blockers'].includes(action.field)
        && (action.value.length > 2000 || LOCAL_PATH.test(action.value))) {
        errors.push(`record ${id}: session context must be concise and exclude machine-local paths`);
        continue;
      }
      key = `field:${action.field}`;
      value = action.value;
    } else if (['add', 'revise', 'remove'].includes(action.op)) {
      if (subject.type !== 'feature' || !COLLECTIONS.has(action.collection) || !isUuid(action.itemId)) {
        errors.push(`record ${id}: invalid collection or item id`);
        continue;
      }
      const item = itemOwners.get(action.itemId);
      if (action.op === 'add') {
        if (resolving || !ownItem(action.itemId, subject.id, action.collection, id)) continue;
      } else if (!item || item.subject !== subject.id || item.collection !== action.collection
        || !known.has(item.recordId)) {
        errors.push(`record ${id}: collection item ${action.itemId} is not causally known`);
        continue;
      }
      if (action.op !== 'remove' && !nonempty(action.value)) {
        errors.push(`record ${id}: collection value is required`);
        continue;
      }
      if (action.collection === 'dependencies' && action.op !== 'remove') {
        const target = creations.get(action.value);
        if (!target || target.subject.type !== 'feature' || action.value === subject.id || !known.has(target.id)) {
          errors.push(`record ${id}: dependency must reference a causally known different feature`);
          continue;
        }
      }
      key = `${action.collection}:${action.itemId}`;
      value = action.op === 'remove' ? null : action.value;
    } else if (action.op === 'complete') {
      if (subject.type !== 'feature' || !Array.isArray(action.scope) || action.scope.length === 0
        || action.scope.some((entry) => !isObject(entry) || !isUuid(entry.id)
          || !Array.isArray(entry.revisions) || entry.revisions.length === 0
          || entry.revisions.some((revision) => !isUuid(revision)))
        || new Set(action.scope.map((entry) => entry.id)).size !== action.scope.length) {
        errors.push(`record ${id}: completion requires identified acceptance criteria and revisions`);
        continue;
      }
      const scope = action.scope.map((entry) => ({ id: entry.id, revisions: sorted(new Set(entry.revisions)) }))
        .sort((a, b) => a.id.localeCompare(b.id));
      for (const entry of scope) {
        const item = itemOwners.get(entry.id);
        if (!item || item.subject !== subject.id || item.collection !== 'criteria'
          || entry.revisions.some((revision) => !known.has(revision)
            || !claimIndex.has(`${subject.id}:criteria:${entry.id}:${revision}`))) {
          errors.push(`record ${id}: completion scope references unknown criterion revisions`);
        }
      }
      key = 'field:status';
      value = { state: 'done', scope };
    } else if (action.op === 'relate') {
      const target = creations.get(action.targetId);
      const kinds = subject.type === 'feature' ? ['duplicate', 'partial', 'dismissed'] : ['duplicate', 'parallel', 'dismissed'];
      if (subject.type === 'session' || !target || target.subject.type !== subject.type
        || action.targetId === subject.id || !known.has(target.id)
        || !kinds.includes(action.kind) || !nonempty(action.rationale)) {
        errors.push(`record ${id}: relationship needs a causally known peer, kind, and rationale`);
        continue;
      }
      key = `relation:${action.targetId}`;
      value = { kind: action.kind, targetId: action.targetId, rationale: action.rationale };
    } else if (action.op === 'review-dependency') {
      const item = itemOwners.get(action.itemId);
      const relation = graph.byId.get(action.relationId);
      if (subject.type !== 'feature' || !item || item.subject !== subject.id || item.collection !== 'dependencies'
        || !known.has(item.recordId) || !relation || !known.has(relation.id)
        || relation.action?.op !== 'relate' || relation.action.kind !== 'duplicate'
        || action.decision !== 'retain' || !nonempty(action.rationale)) {
        errors.push(`record ${id}: dependency review needs a known dependency, duplicate relation, and rationale`);
        continue;
      }
      key = `review:${action.itemId}:${action.relationId}`;
      value = { decision: action.decision, rationale: action.rationale };
    } else {
      errors.push(`record ${id}: unknown action ${action.op}`);
      continue;
    }

    const prior = heads(fieldClaims(subject.id, key).filter((claim) => known.has(claim.id)));
    let superseded = prior;
    if (resolving) {
      if (!Array.isArray(outer.claims) || outer.claims.length < 2
        || new Set(outer.claims).size !== outer.claims.length) {
        errors.push(`record ${id}: a resolution must name at least two distinct competing updates`);
        continue;
      }
      superseded = prior.filter((claim) => outer.claims.includes(claim.id));
      if (superseded.length !== outer.claims.length || distinctValues(superseded) < 2) {
        errors.push(`record ${id}: resolution must name causally known competing claims for the same item`);
        continue;
      }
    } else if (distinctValues(prior) > 1) {
      errors.push(`record ${id}: ${key} has competing claims; use an explicit resolution`);
      continue;
    }
    const covered = new Set();
    for (const claim of superseded) {
      covered.add(claim.id);
      for (const previous of claim.covers) covered.add(previous);
    }
    addClaim(record, key, value, covered);
  }

  const orderPositions = new Map(graph.order.map((record, index) => [record.id, index]));
  const entities = new Map();
  for (const [id, creation] of creations) {
    const fields = claimsBySubject.get(id) ?? new Map();
    const entity = {
      id, type: creation.subject.type,
      provenance: creation.type === 'import'
        ? { legacy: creation.data.legacyId }
        : { contributor: creation.contributor, sessionId: creation.sessionId, updateId: creation.id },
      criteria: [], references: [], dependencies: [], artifacts: [], relations: [], reviews: [],
    };
    if (creation.type === 'import') {
      entity.legacyId = creation.data.legacyId;
      entity.legacyOrder = creation.data.legacyOrder;
      entity.legacyStatus = creation.data.status;
      if (creation.data.notes) entity.legacyNotes = creation.data.notes;
      entity.history = creation.data.history;
      entity.legacyRaw = creation.data.raw;
    }
    if (entity.type === 'attempt') entity.featureId = creation.data.featureId;
    for (const [key, list] of fields) {
      const current = heads(list);
      if (distinctValues(current) > 1) {
        errors.push(`subject ${id}: unresolved conflict in ${key} (${sorted(current.map((claim) => claim.id)).join(', ')})`);
        continue;
      }
      if (!current.length) continue;
      const value = current[0].value;
      const revisions = sorted(current.map((claim) => claim.id));
      const separator = key.indexOf(':');
      const category = key.slice(0, separator);
      const name = key.slice(separator + 1);
      if (category === 'field') entity[name] = value;
      else if (COLLECTIONS.has(category) && value !== null) entity[category].push({ id: name, value, revisions });
      else if (category === 'relation') entity.relations.push({ ...value, revisions });
      else if (category === 'review') entity.reviews.push({ key: name, ...value, revisions });
    }
    for (const collection of ['criteria', 'references', 'dependencies', 'artifacts']) {
      const positions = creation.type === 'import' && Array.isArray(creation.data[collection])
        ? new Map(creation.data[collection].map((item, index) => [item?.id, index]))
        : new Map();
      entity[collection].sort((a, b) =>
        orderPositions.get(itemOwners.get(a.id).recordId) - orderPositions.get(itemOwners.get(b.id).recordId)
        || (positions.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (positions.get(b.id) ?? Number.MAX_SAFE_INTEGER)
        || a.id.localeCompare(b.id));
    }
    if (entity.type === 'feature' && isObject(entity.status) && entity.status.state === 'done') {
      if (canonical(scopeFromCriteria(entity.criteria)) === canonical(entity.status.scope) && entity.criteria.length) {
        entity.status = 'done';
      } else {
        entity.status = 'in_progress';
        warnings.push(`feature ${id}: completion does not cover the current acceptance scope`);
      }
    }
    entities.set(id, entity);
  }

  const dependencies = new Map();
  const duplicates = new Map();
  for (const entity of entities.values()) {
    if (entity.type !== 'feature') continue;
    dependencies.set(entity.id, []);
    duplicates.set(entity.id, []);
    for (const dependency of entity.dependencies) {
      const target = entities.get(dependency.value);
      if (!target || target.type !== 'feature' || target.id === entity.id) {
        errors.push(`feature ${entity.id}: dependency ${dependency.id} has an invalid target`);
      } else {
        dependencies.get(entity.id).push(target.id);
      }
    }
    for (const relation of entity.relations) {
      if (relation.kind === 'duplicate') duplicates.get(entity.id).push(relation.targetId);
    }
  }
  if (pathCycle(dependencies)) errors.push('feature dependencies contain a cycle');
  if (pathCycle(duplicates)) errors.push('duplicate-feature relationships contain a cycle');
  for (const entity of entities.values()) {
    if (entity.type !== 'feature') continue;
    for (const dependency of entity.dependencies) {
      const target = entities.get(dependency.value);
      for (const relation of target?.relations ?? []) {
        if (relation.kind !== 'duplicate') continue;
        for (const revision of relation.revisions) {
          if (!entity.reviews.some((review) => review.key === `${dependency.id}:${revision}`)) {
            errors.push(`feature ${entity.id}: dependency ${dependency.id} points to duplicate ${target.id}; retarget it or explicitly review relation ${revision}`);
          }
        }
      }
    }
  }
  return { entities, aliases, candidates: overlapCandidates(entities) };
}

export function inspectTracking(root, options = {}) {
  const errors = [];
  const warnings = [];
  const enabled = readConfig(root, errors);
  if (options.baselineRef) checkBaseline(root, options.baselineRef, errors);
  if (!enabled && existsSync(join(root, TRACKING_RECORDS))) {
    errors.push(`${TRACKING_CONFIG}: missing while independent tracking records exist`);
  }
  if (!enabled) return { enabled: false, errors, warnings, records: [], order: [], entities: new Map(), aliases: new Map(), candidates: [] };
  const records = [...readRecords(root, errors), ...(options.additionalRecords ?? [])];
  const graph = structure(records, errors);
  if (errors.length) {
    return { enabled, errors, warnings, records, order: graph.order, entities: new Map(), aliases: new Map(), candidates: [], graph };
  }
  const derived = replay(records, graph, errors, warnings);
  return { enabled, errors, warnings, records, order: graph.order, graph, ...derived };
}

function currentHeads(state, subjectId, sessionId) {
  const relevant = state.records.filter((record) =>
    record.subject?.id === subjectId || record.sessionId === sessionId);
  return sorted(relevant.filter((record) => !relevant.some((other) =>
    other.id !== record.id && state.graph.ancestors.get(other.id)?.has(record.id))).map((record) => record.id));
}

function addTargetParents(state, parents, action) {
  const inner = action?.op === 'resolve' ? action.action : action;
  const targetId = inner?.op === 'relate' ? inner.targetId
    : inner?.collection === 'dependencies' && inner?.op !== 'remove' ? inner.value : null;
  if (targetId) {
    const creation = state.records.find((record) => record.subject?.id === targetId
      && ['create', 'import'].includes(record.type));
    if (creation) parents.add(creation.id);
  }
  if (inner?.op === 'review-dependency' && inner.relationId) parents.add(inner.relationId);
}

export function appendRecord(root, record) {
  const before = inspectTracking(root);
  if (!before.enabled) throw new Error('Independent tracking is not initialized');
  if (!before.graph || before.order.length !== before.records.length) {
    throw new Error(`Tracking records are structurally invalid:\n${before.errors.join('\n')}`);
  }
  const after = inspectTracking(root, { additionalRecords: [record] });
  const existing = new Set(before.errors);
  const pendingDependencyReview = record.action?.op === 'relate' && record.action.kind === 'duplicate';
  const introduced = after.errors.filter((error) => !existing.has(error)
    && !(pendingDependencyReview && /dependency .+ points to duplicate/.test(error))
    && !(record.action?.op === 'resolve' && error.startsWith(`subject ${record.subject.id}: unresolved conflict in `)));
  if (introduced.length) throw new Error(introduced.join('\n'));
  const dir = join(root, TRACKING_RECORDS);
  const local = join(root, '.harness-local');
  mkdirSync(dir, { recursive: true });
  mkdirSync(local, { recursive: true });
  const temporary = join(local, `tracking-write-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' });
    linkSync(temporary, join(dir, `${record.id}.json`));
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
  return record;
}

export function createSession(root, { contributor, label }) {
  if (!nonempty(contributor) || !nonempty(label)) throw new Error('Session contributor and label are required');
  const sessionId = randomUUID();
  return appendRecord(root, {
    version: 1, id: randomUUID(), type: 'create', subject: { type: 'session', id: sessionId },
    sessionId, contributor, at: new Date().toISOString(), parents: [], data: { label },
  });
}

export function selectSession(root, id) {
  const state = inspectTracking(root);
  const session = state.entities.get(id);
  if (!session || session.type !== 'session') throw new Error(`Unknown session ${id}; create or select a valid session explicitly`);
  const path = join(root, TRACKING_SELECTION);
  mkdirSync(join(root, '.harness-local'), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ version: 1, sessionId: id }, null, 2)}\n`);
}

export function selectedSession(root, state = inspectTracking(root)) {
  const path = join(root, TRACKING_SELECTION);
  if (!existsSync(path)) return { session: null, error: 'No session selected; create or select one explicitly' };
  let selection;
  try {
    selection = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    return { session: null, error: `Invalid session selection: ${error.message}` };
  }
  const session = selection?.version === 1 ? state.entities.get(selection.sessionId) : null;
  if (!session || session.type !== 'session') {
    return { session: null, error: `Stale session selection ${selection?.sessionId ?? '(missing)'}; select explicitly` };
  }
  return { session, error: null };
}

export function createSubject(root, { type, data, contributor }) {
  if (!['feature', 'attempt'].includes(type)) throw new Error('Only features and attempts can be created here');
  const state = inspectTracking(root);
  if (state.errors.length) throw new Error(state.errors.join('\n'));
  const { session, error } = selectedSession(root, state);
  if (error) throw new Error(error);
  const subjectId = randomUUID();
  const parents = new Set(currentHeads(state, subjectId, session.id));
  if (type === 'attempt') {
    const feature = state.entities.get(data.featureId);
    if (!feature || feature.type !== 'feature') throw new Error('Attempt feature must exist');
    for (const parent of currentHeads(state, feature.id, session.id)) parents.add(parent);
  }
  return appendRecord(root, {
    version: 1, id: randomUUID(), type: 'create', subject: { type, id: subjectId },
    sessionId: session.id, contributor: contributor || session.provenance.contributor,
    at: new Date().toISOString(), parents: sorted(parents), data,
  });
}

export function changeSubject(root, { subjectId, action, contributor }) {
  const state = inspectTracking(root);
  const { session, error } = selectedSession(root, state);
  if (error) throw new Error(error);
  const subject = state.entities.get(state.aliases.get(subjectId) ?? subjectId);
  if (!subject) throw new Error(`Unknown subject ${subjectId}`);
  const parents = new Set(currentHeads(state, subject.id, session.id));
  addTargetParents(state, parents, action);
  return appendRecord(root, {
    version: 1, id: randomUUID(), type: 'change', subject: { type: subject.type, id: subject.id },
    sessionId: session.id, contributor: contributor || session.provenance.contributor,
    at: new Date().toISOString(), parents: sorted(parents), action,
  });
}

export function completionAction(state, subjectId) {
  const feature = state.entities.get(state.aliases.get(subjectId) ?? subjectId);
  if (!feature || feature.type !== 'feature') throw new Error(`Unknown feature ${subjectId}`);
  if (!feature.criteria.length) throw new Error('A completion claim requires at least one acceptance criterion');
  return { op: 'complete', scope: scopeFromCriteria(feature.criteria) };
}

export function newId() {
  return randomUUID();
}
