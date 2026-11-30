#!/usr/bin/env node

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const JUST_BIN = process.env.JUST_BIN || 'just';
const PINNED = Boolean(process.env.JUST_BIN);
const versionResult = spawnSync(JUST_BIN, ['--version'], { encoding: 'utf8' });
const version = versionResult.status === 0 ? versionResult.stdout.trim() : '';
const EXACT_JUST = version === 'just 1.58.0';
const executableSkip = EXACT_JUST
  ? false
  : PINNED
    ? false
    : `exact just 1.58.0 unavailable (found ${version || 'no just executable'})`;

const GENERATED_RECIPES = [
  'backpressure-stats',
  'doctor',
  'doctor-scan',
  'doctor-write',
  'guard',
  'heal',
  'heal-fix',
  'history',
  'session-end',
  'session-end-context',
  'session-start',
  'session-start-context',
  'validate',
  'validate-baseline',
  'validate-fix',
];
const REPOSITORY_RECIPES = [
  'check',
  'lint',
  'pack-check',
  'test',
  'test-installer',
  'version-docs-check',
];
const FIXED_COMMANDS = new Map([
  ['validate', 'node harness-scripts/harness.mjs validate'],
  ['validate-fix', 'node harness-scripts/harness.mjs validate --fix'],
  ['validate-baseline', 'node harness-scripts/harness.mjs validate --baseline'],
  ['heal', 'node harness-scripts/harness.mjs heal'],
  ['heal-fix', 'node harness-scripts/harness.mjs heal --fix'],
  ['history', 'node harness-scripts/harness.mjs tracking history --all --format markdown'],
  ['doctor', 'node harness-scripts/harness.mjs doctor'],
  ['doctor-scan', 'node harness-scripts/harness.mjs doctor --scan'],
  ['doctor-write', 'node harness-scripts/harness.mjs doctor --scan --write'],
  ['guard', 'node harness-scripts/harness.mjs guard'],
  ['session-start', 'node harness-scripts/harness.mjs session-start'],
  ['session-start-context', 'node harness-scripts/harness.mjs session-start --emit=additional-context'],
  ['session-end', 'node harness-scripts/harness.mjs session-end'],
  ['session-end-context', 'node harness-scripts/harness.mjs session-end --emit=additional-context'],
  ['backpressure-stats', 'node harness-scripts/harness.mjs backpressure-stats'],
]);
const SCRIPT_BY_VERB = {
  validate: 'validate-harness.mjs',
  heal: 'heal-harness.mjs',
  tracking: 'tracking.mjs',
  doctor: 'doctor.mjs',
  guard: 'guard.mjs',
  'session-start': 'session-start.mjs',
  'session-end': 'session-end.mjs',
  'backpressure-stats': 'backpressure-stats.mjs',
};

const temps = [];
process.on('exit', () => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function runJust(args, options = {}) {
  return spawnSync(JUST_BIN, args, {
    cwd: options.cwd || ROOT,
    encoding: 'utf8',
    env: { ...process.env, ...options.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function runPreflight({ justCommand, summaryArgs = ['--summary'], fallbackArgs, cwd, env }) {
  const [command, ...prefixArgs] = justCommand;
  const versionCheck = spawnSync(command, [...prefixArgs, '--version'], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let preflight = versionCheck;
  if (versionCheck.status === 0 && versionCheck.stdout.trim() === 'just 1.58.0') {
    preflight = spawnSync(command, [...prefixArgs, ...summaryArgs], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }
  if (preflight.status === 0 && versionCheck.status === 0
    && versionCheck.stdout.trim() === 'just 1.58.0') return { preflight, fallback: null };
  return {
    preflight,
    fallback: spawnSync(process.execPath, ['harness-scripts/harness.mjs', ...fallbackArgs], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  };
}

function summary(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim().split(/\s+/).filter(Boolean).sort();
}

function fixture({ repositoryRecipes = true, tempDir = tmpdir() } = {}) {
  const root = realpathSync.native(mkdtempSync(join(tempDir, 'justfile-interface-')));
  temps.push(root);
  copyFileSync(join(ROOT, 'harness.just'), join(root, 'harness.just'));
  copyFileSync(join(ROOT, 'justfile'), join(root, 'justfile'));
  if (repositoryRecipes) copyFileSync(join(ROOT, 'just.repo.just'), join(root, 'just.repo.just'));
  mkdirSync(join(root, 'harness-scripts'), { recursive: true });
  copyFileSync(join(ROOT, 'harness-scripts', 'harness.mjs'), join(root, 'harness-scripts', 'harness.mjs'));

  const probe = [
    "import { appendFileSync, realpathSync } from 'node:fs';",
    "import { basename } from 'node:path';",
    "import { fileURLToPath } from 'node:url';",
    "const record = { script: basename(fileURLToPath(import.meta.url)), args: process.argv.slice(2), cwd: realpathSync.native(process.cwd()) };",
    "if (process.env.HARNESS_PROBE_FILE) appendFileSync(process.env.HARNESS_PROBE_FILE, JSON.stringify(record) + '\\n');",
    "if (process.env.HARNESS_PROBE_STDOUT) process.stdout.write(process.env.HARNESS_PROBE_STDOUT);",
    "if (process.env.HARNESS_PROBE_STDERR) process.stderr.write(process.env.HARNESS_PROBE_STDERR);",
    "process.exitCode = Number(process.env.HARNESS_PROBE_EXIT || 0);",
    '',
  ].join('\n');
  for (const script of [
    'validate-harness.mjs',
    'heal-harness.mjs',
    'tracking.mjs',
    'doctor.mjs',
    'guard.mjs',
    'session-start.mjs',
    'session-end.mjs',
    'backpressure-stats.mjs',
  ]) writeFileSync(join(root, 'harness-scripts', script), probe);
  return root;
}

function records(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
}

function readText(path) {
  return readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
}

test('fixture resolves temporary directory aliases', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'justfile-alias-'));
  temps.push(dir);
  const alias = join(dir, 'alias');
  symlinkSync(dir, alias, 'dir');
  const root = fixture({ tempDir: alias });
  assert.equal(dirname(root), realpathSync.native(dir));
});

test('Windows short-path fixtures preserve recipe root and argv', {
  skip: process.platform === 'win32' ? executableSkip : 'Windows only',
}, (t) => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'justfile-alias-')));
  temps.push(dir);
  const result = spawnSync('pwsh', [
    '-NoLogo', '-NoProfile', '-Command',
    '$fso = New-Object -ComObject Scripting.FileSystemObject; $fso.GetFolder($env:HARNESS_ALIAS_DIR).ShortPath',
  ], {
    encoding: 'utf8',
    env: { ...process.env, HARNESS_ALIAS_DIR: dir },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const alias = result.stdout.trim();
  if (alias === dir) {
    t.skip('8.3 directory aliases are unavailable on the temporary volume');
    return;
  }
  const root = fixture({ tempDir: alias });
  assert.equal(dirname(root), dir);
  const nested = join(alias, basename(root), 'nested', 'deeper');
  const probeFile = join(root, 'probe.jsonl');
  mkdirSync(nested, { recursive: true });
  const recipe = runJust(['validate'], {
    cwd: nested,
    env: { HARNESS_PROBE_FILE: probeFile },
  });
  assert.equal(recipe.status, 0, recipe.stderr || recipe.stdout);
  assert.deepEqual(records(probeFile), [{ script: 'validate-harness.mjs', args: [], cwd: root }]);
});

test('generated-safe recipes are fixed and only the selected recipes mutate', () => {
  const source = readText(join(ROOT, 'harness.just'));
  assert.match(source, /^set minimum-version := '1\.58\.0'$/m);
  assert.match(source, /^set default-list := true$/m);
  assert.match(source, /^\[unix\]\nset shell := \['sh', '-cu'\]$/m);
  assert.match(source, /^\[windows\]\nset shell := \['pwsh', '-NoLogo', '-NoProfile', '-Command', "& \{ Invoke-Expression \(\$args -join ' '\); exit \$LASTEXITCODE \}"\]$/m);

  const commands = [...source.matchAll(/^([a-z][a-z-]*):\n  @(.+)$/gm)]
    .map((match) => [match[1], match[2]]);
  assert.deepEqual(commands.map(([name]) => name).sort(), GENERATED_RECIPES);
  assert.deepEqual(new Map(commands), FIXED_COMMANDS);
  assert.deepEqual(
    commands.filter(([, command]) => /(?:--fix|--write)(?:\s|$)/.test(command)).map(([name]) => name).sort(),
    ['doctor-write', 'heal-fix', 'validate-fix'],
  );
});

test('Windows PowerShell dependency is explicit and retains raw recovery', () => {
  const adopting = readText(join(ROOT, 'ADOPTING.md'));
  assert.match(adopting, /PowerShell 7 \(`pwsh`\) on `PATH` is required/);
  assert.match(adopting, /Raw Node commands remain the recovery path when\s+PowerShell 7 is unavailable/);
});


test('command files reject unsafe forwarding and output controls', () => {
  const sources = ['harness.just', 'justfile', 'just.repo.just']
    .map((file) => readText(join(ROOT, file)))
    .join('\n');
  const recipeLines = sources.split('\n').filter((line) => /^\s+[@-]/.test(line));
  assert.doesNotMatch(sources, /^set quiet\b/m);
  assert.doesNotMatch(sources, /^set dotenv-(?:load|required)\b/m);
  assert.doesNotMatch(sources, /\{\{|\*ARGS\b|\+ARGS\b|\bargs\s*:/i);
  assert.ok(recipeLines.every((line) => /^\s+@[^-]/.test(line)), 'recipe lines must use @ without ignored-error prefixes');
  assert.ok(recipeLines.every((line) => !/(?:^|\s)--quiet(?:\s|$)/.test(line)), 'recipes must not enable --quiet');
  assert.ok(recipeLines.every((line) => !/(?:^|\s)(?:[12]?>|[12]?>>|&>)/.test(line)), 'recipes must not redirect output');
});

test('root adapter imports generated-safe and optional source-only recipes', () => {
  assert.equal(readText(join(ROOT, 'justfile')).trimEnd(), "import 'harness.just'\nimport? 'just.repo.just'");
  const source = readText(join(ROOT, 'just.repo.just'));
  const names = [...source.matchAll(/^([a-z][a-z-]*)(?:\s*:[^\n]*)?:/gm)].map((match) => match[1]).sort();
  assert.deepEqual(names, REPOSITORY_RECIPES);
});

test('pinned mode requires an available exact just 1.58.0 binary', { skip: !PINNED }, () => {
  assert.ifError(versionResult.error);
  assert.equal(versionResult.status, 0, versionResult.stderr || versionResult.stdout);
  assert.equal(version, 'just 1.58.0');
});

test('root and standalone command files parse and list exact public recipes', { skip: executableSkip }, () => {
  const rootRecipes = summary(runJust(['--summary']));
  assert.deepEqual(rootRecipes, [...GENERATED_RECIPES, ...REPOSITORY_RECIPES].sort());
  const standaloneRecipes = summary(runJust(['--justfile', join(ROOT, 'harness.just'), '--summary']));
  assert.deepEqual(standaloneRecipes, GENERATED_RECIPES);
});

test('no-argument invocation lists recipes without running a body', { skip: executableSkip }, () => {
  const root = fixture();
  const probeFile = join(root, 'probe.jsonl');
  const result = runJust([], { cwd: root, env: { HARNESS_PROBE_FILE: probeFile } });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const output = `${result.stdout}${result.stderr}`;
  for (const recipe of [...GENERATED_RECIPES, ...REPOSITORY_RECIPES]) assert.match(output, new RegExp(`\\b${recipe}\\b`));
  assert.equal(existsSync(probeFile), false);
});

test('optional source-only import may be absent', { skip: executableSkip }, () => {
  const root = fixture({ repositoryRecipes: false });
  assert.deepEqual(summary(runJust(['--summary'], { cwd: root })), GENERATED_RECIPES);
});

test('nested invocation runs recipe bodies from the command-file repository root', { skip: executableSkip }, () => {
  const root = fixture();
  const nested = join(root, 'nested', 'deeper');
  const probeFile = join(root, 'probe.jsonl');
  mkdirSync(nested, { recursive: true });
  const result = runJust(['validate'], { cwd: nested, env: { HARNESS_PROBE_FILE: probeFile } });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.deepEqual(records(probeFile), [{ script: 'validate-harness.mjs', args: [], cwd: root }]);
});

test('dry runs expose the exact fixed argv for every generated-safe recipe', { skip: executableSkip }, () => {
  for (const [recipe, command] of FIXED_COMMANDS) {
    const result = runJust(['--justfile', join(ROOT, 'harness.just'), '--dry-run', recipe]);
    assert.equal(result.status, 0, `${recipe}: ${result.stderr || result.stdout}`);
    assert.equal(`${result.stdout}${result.stderr}`.trim(), command, recipe);
  }
});

test('every generated-safe recipe dispatches its fixed argv', { skip: executableSkip }, () => {
  const root = fixture();
  const probeFile = join(root, 'probe.jsonl');
  for (const [recipe, command] of FIXED_COMMANDS) {
    if (existsSync(probeFile)) writeFileSync(probeFile, '');
    const [, , verb, ...args] = command.split(' ');
    const result = runJust([recipe], { cwd: root, env: { HARNESS_PROBE_FILE: probeFile } });
    assert.equal(result.status, 0, `${recipe}: ${result.stderr || result.stdout}`);
    assert.deepEqual(records(probeFile), [{ script: SCRIPT_BY_VERB[verb], args, cwd: root }], recipe);
  }
});

test('child stdout and stderr remain visible and semantic exit 1 executes once', { skip: executableSkip }, () => {
  const root = fixture();
  const probeFile = join(root, 'probe.jsonl');
  const result = runJust(['validate'], {
    cwd: root,
    env: {
      HARNESS_PROBE_FILE: probeFile,
      HARNESS_PROBE_STDOUT: 'VALIDATOR_STDOUT\n',
      HARNESS_PROBE_STDERR: 'VALIDATOR_STDERR\n',
      HARNESS_PROBE_EXIT: '1',
    },
  });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /VALIDATOR_STDOUT/);
  assert.match(result.stderr, /VALIDATOR_STDERR/);
  assert.equal(records(probeFile).length, 1);
});

test('structured exit 2 output remains visible and executes once', { skip: executableSkip }, () => {
  const root = fixture();
  const probeFile = join(root, 'probe.jsonl');
  const heal = runJust(['heal'], {
    cwd: root,
    env: {
      HARNESS_PROBE_FILE: probeFile,
      HARNESS_PROBE_STDOUT: 'REPAIR_JSON: {"check":"probe"}\n',
      HARNESS_PROBE_EXIT: '2',
    },
  });
  assert.equal(heal.status, 2);
  assert.match(heal.stdout, /REPAIR_JSON:/);
  assert.equal(records(probeFile).length, 1);

  writeFileSync(probeFile, '');
  const guard = runJust(['guard'], {
    cwd: root,
    env: {
      HARNESS_PROBE_FILE: probeFile,
      HARNESS_PROBE_STDOUT: 'GUARD: probe\n',
      HARNESS_PROBE_STDERR: 'GUARD_JSON: {"guard":"probe"}\n',
      HARNESS_PROBE_EXIT: '2',
    },
  });
  assert.equal(guard.status, 2);
  assert.match(guard.stdout, /GUARD: probe/);
  assert.match(guard.stderr, /GUARD_JSON:/);
  assert.equal(records(probeFile).length, 1);
});

test('healthy silent child stays silent because command echo is suppressed', { skip: executableSkip }, () => {
  const root = fixture();
  const result = runJust(['validate'], { cwd: root });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});

test('missing just preflight invokes the matching dispatcher fallback once', () => {
  const root = fixture();
  const probeFile = join(root, 'probe.jsonl');
  const { preflight, fallback } = runPreflight({
    justCommand: [join(root, 'missing-just')],
    fallbackArgs: ['heal', '--fix'],
    cwd: root,
    env: {
      HARNESS_PROBE_FILE: probeFile,
      HARNESS_PROBE_STDOUT: 'REPAIR_JSON: {"check":"missing-just"}\n',
      HARNESS_PROBE_STDERR: 'FALLBACK_STDERR\n',
      HARNESS_PROBE_EXIT: '2',
    },
  });
  assert.notEqual(preflight.status, 0);
  assert.equal(fallback.status, 2);
  assert.match(fallback.stdout, /REPAIR_JSON:.*missing-just/);
  assert.match(fallback.stderr, /FALLBACK_STDERR/);
  assert.deepEqual(records(probeFile), [{ script: 'heal-harness.mjs', args: ['--fix'], cwd: root }]);
});

test('incompatible just preflight invokes the matching dispatcher fallback once', () => {
  const root = fixture();
  const probeFile = join(root, 'probe.jsonl');
  const justProbeFile = join(root, 'just-probe.jsonl');
  const incompatibleJust = join(root, 'incompatible-just.mjs');
  writeFileSync(incompatibleJust, [
    "import { appendFileSync } from 'node:fs';",
    "appendFileSync(process.env.JUST_PROBE_FILE, JSON.stringify(process.argv.slice(2)) + '\\n');",
    "process.stdout.write('just 1.57.0\\n');",
    '',
  ].join('\n'));

  const { preflight, fallback } = runPreflight({
    justCommand: [process.execPath, incompatibleJust],
    fallbackArgs: ['validate', '--baseline'],
    cwd: root,
    env: {
      JUST_PROBE_FILE: justProbeFile,
      HARNESS_PROBE_FILE: probeFile,
      HARNESS_PROBE_STDOUT: 'VALIDATOR_FALLBACK_STDOUT\n',
      HARNESS_PROBE_STDERR: 'VALIDATOR_FALLBACK_STDERR\n',
      HARNESS_PROBE_EXIT: '1',
    },
  });
  assert.equal(preflight.status, 0);
  assert.equal(preflight.stdout.trim(), 'just 1.57.0');
  assert.deepEqual(records(justProbeFile), [['--version']]);
  assert.equal(fallback.status, 1);
  assert.match(fallback.stdout, /VALIDATOR_FALLBACK_STDOUT/);
  assert.match(fallback.stderr, /VALIDATOR_FALLBACK_STDERR/);
  assert.deepEqual(records(probeFile), [{ script: 'validate-harness.mjs', args: ['--baseline'], cwd: root }]);
});

test('invalid applicable command file fails preflight before a recipe body executes', { skip: executableSkip }, () => {
  const root = fixture();
  const probeFile = join(root, 'probe.jsonl');
  appendFileSync(join(root, 'harness.just'), '\nthis is not valid just syntax ???\n');
  const { preflight, fallback } = runPreflight({
    justCommand: [JUST_BIN],
    summaryArgs: ['--summary'],
    fallbackArgs: ['validate'],
    cwd: root,
    env: {
      HARNESS_PROBE_FILE: probeFile,
      HARNESS_PROBE_STDOUT: 'PARSE_FALLBACK_STDOUT\n',
      HARNESS_PROBE_EXIT: '1',
    },
  });
  assert.notEqual(preflight.status, 0);
  assert.equal(fallback.status, 1);
  assert.match(fallback.stdout, /PARSE_FALLBACK_STDOUT/);
  assert.deepEqual(records(probeFile), [{ script: 'validate-harness.mjs', args: [], cwd: root }]);
});