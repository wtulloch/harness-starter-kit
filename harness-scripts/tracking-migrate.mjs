import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { CONFIG, TRACKING_CONFIG, TRACKING_RECORDS, inspectTracking } from './tracking-store.mjs';

function scalar(raw, where) {
  const value = raw.trim();
  if (!value) throw new Error(`${where}: empty scalar`);
  if (value.startsWith('"')) {
    try {
      const parsed = JSON.parse(value);
      if (typeof parsed !== 'string') throw new Error('expected a string');
      return parsed;
    } catch (error) {
      throw new Error(`${where}: unsupported quoted YAML scalar (${error.message})`);
    }
  }
  if (value.startsWith("'")) {
    if (!value.endsWith("'") || value.length < 2) throw new Error(`${where}: unterminated quoted scalar`);
    return value.slice(1, -1).replace(/''/g, "'");
  }
  if (/^[|>{[&*!]/.test(value)) throw new Error(`${where}: unsupported YAML scalar; preserve and convert it explicitly`);
  return value.replace(/\s+#.*$/, '').trim();
}

function inlineList(raw, where) {
  const value = raw.trim();
  if (!value.startsWith('[') || !value.endsWith(']')) throw new Error(`${where}: expected an inline list`);
  const body = value.slice(1, -1).trim();
  if (!body) return [];
  const items = [];
  let start = 0;
  let quote = null;
  for (let i = 0; i < body.length; i++) {
    const character = body[i];
    if (quote === '"' && character === '\\') { i++; continue; }
    if (quote === "'" && character === "'" && body[i + 1] === "'") { i++; continue; }
    if (quote && character === quote) quote = null;
    else if (!quote && (character === "'" || character === '"')) quote = character;
    else if (!quote && character === ',') {
      items.push(scalar(body.slice(start, i), where));
      start = i + 1;
    }
  }
  if (quote) throw new Error(`${where}: unterminated inline list`);
  items.push(scalar(body.slice(start), where));
  return items;
}

function parseFeature(block, index) {
  const result = { depends_on: [], acceptance: [], artifacts: [], history: [], raw: block.join('\n') };
  const where = `features.yml feature ${index + 1}`;
  let section = null;
  let currentHistory = null;
  const seenFields = new Set();
  for (let lineNumber = 0; lineNumber < block.length; lineNumber++) {
    const line = block[lineNumber];
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const first = /^  - id:\s*(.+)$/.exec(line);
    if (first) {
      if (seenFields.has('id')) throw new Error(`${where}: duplicate id field`);
      seenFields.add('id');
      result.id = scalar(first[1], where);
      continue;
    }
    const field = /^    ([A-Za-z_]+):(?:\s*(.*))?$/.exec(line);
    if (field) {
      const [, name, raw = ''] = field;
      if (seenFields.has(name)) throw new Error(`${where}: duplicate ${name} field`);
      seenFields.add(name);
      if (['depends_on', 'acceptance', 'artifacts'].includes(name)) {
        result[name] = raw.trim() ? inlineList(raw, `${where} ${name}`) : [];
        section = name;
      } else if (name === 'history') {
        if (raw.trim() && raw.trim() !== '[]') throw new Error(`${where}: history must be a list`);
        section = 'history';
      } else if (['title', 'status', 'priority', 'owner', 'notes'].includes(name)) {
        result[name] = scalar(raw, `${where} ${name}`);
        section = null;
      } else {
        throw new Error(`${where}: unsupported field ${name}; original file was not changed`);
      }
      continue;
    }
    const listItem = /^      -\s+(.+)$/.exec(line);
    if (listItem && ['depends_on', 'acceptance', 'artifacts'].includes(section)) {
      result[section].push(scalar(listItem[1], `${where} ${section}`));
      continue;
    }
    const historyDate = /^      - date:\s*(.+)$/.exec(line);
    if (historyDate && section === 'history') {
      currentHistory = { date: scalar(historyDate[1], `${where} history date`) };
      result.history.push(currentHistory);
      continue;
    }
    const historyChange = /^        change:\s*(.+)$/.exec(line);
    if (historyChange && section === 'history' && currentHistory && !Object.hasOwn(currentHistory, 'change')) {
      currentHistory.change = scalar(historyChange[1], `${where} history change`);
      continue;
    }
    throw new Error(`${where}: unsupported structure at "${line.trim()}"; original file was not changed`);
  }
  for (const field of ['id', 'title', 'status']) {
    if (!result[field]) throw new Error(`${where}: missing ${field}`);
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(result.id)) throw new Error(`${where}: invalid legacy reference ${result.id}`);
  if (result.history.some((entry) => !entry.change || !/^\d{4}-\d\d-\d\d$/.test(entry.date))) {
    throw new Error(`${where}: each history entry needs a date and change`);
  }
  return result;
}

export function parseLegacyFeatures(text) {
  const lines = text.split(/\r?\n/);
  if (!lines.some((line) => /^schema_version:\s*1\s*$/.test(line))) {
    throw new Error('features.yml: migration supports schema_version 1 only');
  }
  const start = lines.findIndex((line) => /^features:\s*(?:\[\])?\s*$/.test(line));
  if (start < 0) throw new Error('features.yml: missing supported top-level features list');
  if (/^features:\s*\[\]\s*$/.test(lines[start])) return [];
  const blocks = [];
  let current = null;
  for (const line of lines.slice(start + 1)) {
    if (/^  - id:\s*/.test(line)) {
      if (current) blocks.push(current);
      current = [line];
    } else if (current) {
      if (/^\S/.test(line) && !line.startsWith('#')) break;
      current.push(line);
    } else if (line.trim() && !/^\s*#/.test(line)) {
      throw new Error('features.yml: unsupported feature list structure');
    }
  }
  if (current) blocks.push(current);
  const features = blocks.map(parseFeature);
  if (!features.length) throw new Error('features.yml: no feature entries found');
  const seen = new Set();
  for (const feature of features) {
    if (seen.has(feature.id)) throw new Error(`features.yml: ambiguous legacy reference ${feature.id}`);
    seen.add(feature.id);
  }
  for (const feature of features) {
    for (const dependency of feature.depends_on) {
      if (!seen.has(dependency)) throw new Error(`features.yml: ${feature.id} has unknown dependency ${dependency}`);
    }
  }
  return features;
}

export function previewMigration(root) {
  const path = join(root, 'features.yml');
  if (!existsSync(path)) throw new Error('features.yml is missing; there is no legacy ledger to migrate');
  const legacy = readFileSync(path, 'utf8');
  const progressPath = join(root, 'PROGRESS.md');
  const progress = existsSync(progressPath) ? readFileSync(progressPath, 'utf8') : '';
  const sourceHash = createHash('sha256').update(legacy).update('\0').update(progress).digest('hex');
  const features = parseLegacyFeatures(legacy);
  return {
    sourceHash, features,
    summary: {
      sourceHash, featureCount: features.length,
      legacyReferences: features.map((feature) => feature.id),
      preserves: ['features.yml', ...(progress ? ['PROGRESS.md'] : [])],
      sessionSelection: 'A new or existing session must be selected explicitly.',
    },
  };
}

export function applyMigration(root, expectedHash) {
  const plan = previewMigration(root);
  if (!expectedHash || expectedHash !== plan.sourceHash) {
    throw new Error('Migration requires --expected-hash from the current preview; source files were not changed');
  }
  const target = join(root, 'harness', 'tracking');
  if (existsSync(target)) {
    const configPath = join(root, TRACKING_CONFIG);
    if (!existsSync(configPath)) throw new Error('harness/tracking already exists without a tracking config; preserve it and resolve the destination');
    let config;
    try {
      config = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch (error) {
      throw new Error(`Existing tracking config is invalid: ${error.message}`);
    }
    const state = inspectTracking(root);
    const imported = state.records.filter((record) => record.type === 'import');
    if (config.migration?.sourceHash === plan.sourceHash && state.errors.length === 0
      && imported.length === plan.features.length
      && imported.every((record) => record.sourceHash === plan.sourceHash)) {
      return { applied: false, alreadyApplied: true, ...plan.summary };
    }
    throw new Error('Independent tracking already exists or the legacy source changed; no files were overwritten');
  }

  const local = join(root, '.harness-local');
  mkdirSync(local, { recursive: true });
  const stage = mkdtempSync(join(local, 'tracking-migration-'));
  try {
    const recordsDir = join(stage, TRACKING_RECORDS);
    mkdirSync(recordsDir, { recursive: true });
    writeFileSync(join(stage, TRACKING_CONFIG), `${JSON.stringify({
      ...CONFIG, migration: { sourceHash: plan.sourceHash, featureCount: plan.features.length },
    }, null, 2)}\n`, { flag: 'wx' });
    const ids = new Map(plan.features.map((feature) => [feature.id, randomUUID()]));
    for (const [index, feature] of plan.features.entries()) {
      const record = {
        version: 1, id: randomUUID(), type: 'import',
        subject: { type: 'feature', id: ids.get(feature.id) }, parents: [], sourceHash: plan.sourceHash,
        data: {
          legacyId: feature.id, legacyOrder: index, title: feature.title, status: feature.status,
          priority: feature.priority ?? 'medium', owner: feature.owner ?? '',
          criteria: feature.acceptance.map((value) => ({ id: randomUUID(), value })),
          dependencies: feature.depends_on.map((value) => ({ id: randomUUID(), value: ids.get(value) })),
          references: [], artifacts: feature.artifacts.map((value) => ({ id: randomUUID(), value })),
          history: feature.history, ...(feature.notes ? { notes: feature.notes } : {}), raw: feature.raw,
        },
      };
      writeFileSync(join(recordsDir, `${record.id}.json`), `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' });
    }
    const validation = inspectTracking(stage);
    if (validation.errors.length) throw new Error(`Migration preview is not valid:\n${validation.errors.join('\n')}`);
    if (previewMigration(root).sourceHash !== expectedHash) {
      throw new Error('Legacy tracking changed during migration; review a new preview before applying');
    }
    mkdirSync(join(root, 'harness'), { recursive: true });
    renameSync(join(stage, 'harness', 'tracking'), target);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  return { applied: true, alreadyApplied: false, ...plan.summary };
}
