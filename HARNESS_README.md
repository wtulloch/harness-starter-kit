# Starter Engineering Harness

A starter **AI-agent engineering harness** — a ready-to-adopt baseline that both
hosts its own harness and can emit the same shape into any target repository.
(The repo directory and tracking slug remain `meta-harness`.)

## What is a harness?

A harness is the durable, version-controlled context and capability layer around a
repository — an [AGENTS.md](AGENTS.md) brief, custom instructions, skills, a
knowledge base, reusable prompts, and session/progress tracking — that lets AI
coding agents work reliably, repeatably, and with minimal re-explanation each
session. It is **not** a hardware harness or a software *test* harness; here the
"device under test" is the agent's plan → act → verify loop.

## Three roles

1. **Self-hosting** — this repo uses its own harness (see `AGENTS.md`,
  `.github/skills/scaffold-harness/references/starter-harness/`, and
  `harness/state/`) to build and maintain itself.
2. **Generator** — the canonical `build-harness` Agent Skill scaffolds this same
  shape into other repos from VS Code Chat or GitHub Copilot CLI.
3. **Installer** — the dependency-free `starter-harness` CLI installs and updates
  the catalog-defined fixed core from the GitHub starter-kit package without
  adding a dependency to the target repository or publishing to npm.

## Directory map

| Path | Purpose |
|------|---------|
| `AGENTS.md` | Single always-on agent brief (agent-facing contract) |
| `ADOPTING.md` | Adoption quickstart for consuming this generator |
| `PROGRESS.md` | This repository's legacy resume file, retained until explicit migration |
| `features.yml` | This repository's legacy feature inventory, retained until explicit migration |
| `LICENSE` | MIT license |
| `.github/instructions/` | Path-scoped + on-demand rules |
| `.github/prompts/` | Thin VS Code-specific prompt adapters, when needed |
| `.github/skills/` | Canonical shared workflows (`build-harness`, `maintain-harness`, `scaffold-harness`, `review-session`) |
| `.github/agents/` | Optional personas (the `harness-builder` scaffolder) |
| `.github/skills/scaffold-harness/references/starter-harness/` | Starter-owned architecture, conventions, glossary, and index |
| `knowledge-base/` | Project-owned generator output; absent in this source repo |
| `.github/skills/scaffold-harness/assets/templates/` | Source templates the scaffold skill emits into target repos |
| `installer/` | Package CLI, catalog planner, ownership manifest, and transactional executor |
| `package.json` | Private Git package and `starter-harness` executable contract |
| `harness.just` | Generated-safe fixed recipe menu for humans and coding agents |
| `justfile` | Source root adapter; installer-managed only when created in a greenfield target |
| `just.repo.just` | Source-only lint, test, and package recipes; never emitted to generated targets |
| `harness-scripts/` | Optional executable layer (Node built-ins, fail-open): `validate`, `heal`, `doctor`, `guard`, session banners, `harness.mjs` verb dispatcher |
| `harness/` | Committed manifests, incident history, team-tracking guide, and optional project-owned state |
| `tests/` | Automated `node:test` suites plus their acceptance-procedure docs |
| `project-notes/` | Durable decision log, work summaries, and assessments |
| `.harness-local/` | Ignored, non-authoritative executable runtime state |

## How to use it

- **Track team work**: new harnesses use independent committed records, explicit
  session selection, and advisory overlap review. See
  [the tracking guide](harness/tracking-guide.md). Existing ledgers remain in
  use until a separate, previewed migration is approved.
- **Install the fixed harness core**: use Node.js `>=22` and Git on `PATH`, then
  plan first with the canonical semantic-version package spec:
  `npx --yes github:wtulloch/harness-starter-kit#v0.9.0 plan --target .`.
  The immutable release tag is published from `package.json`; acceptance also
  records its resolved target SHA for byte-exact provenance. After reviewing the
  plan, initialize with the same package spec and append the installer's `--yes`.
  The leading `npx --yes` accepts npm's
  remote-package prompt; a trailing `--yes` after `init` or `update` authorizes
  the installer mutation. Brownfield migration of
  `.github/copilot-instructions.md` is separate consent: add
  `--migrate-instructions` to both `plan` and `init`, for example
  `plan --target . --migrate-instructions`, then
  `init --target . --migrate-instructions --yes`.
- **Install the generator without copying files**: use the same pinned package
  with `init --target . --profile full --yes`. Open the disposable target in VS
  Code Chat or start GitHub Copilot CLI there, then invoke the canonical Agent
  Skill with `/build-harness project-slug=<slug> profile=full overwrite=false`.
  The optional `harness-builder` agent may refine the experience, but it does not
  own the workflow. `.github/prompts` is a VS Code-specific adapter surface and
  is not a Copilot CLI workflow surface.
- **Try mutable main**: after remote acceptance, the convenience form
  `npx --yes github:wtulloch/harness-starter-kit plan --target .`
  follows mutable `main` and is not reproducible. Public repositories need no Git
  credentials; private access uses your Git HTTPS credential helper, personal
  access token, or SSH key, not npm registry authentication. The remote channel
  remains provisional until its target commit passes Phase 4 acceptance.
- **Adopt the harness into your repo**: see [ADOPTING.md](ADOPTING.md) — a
  quickstart for the full GitHub package workflow, authentication, pinning, and
  clone or explicit `npm exec --package` troubleshooting fallbacks.
- **Scaffold a harness into a repo**: after a full-profile installation, run the
  `/build-harness` Agent Skill in VS Code Chat or GitHub Copilot CLI. It walks a
  resumable, idempotent 6-phase flow
  (detect & resume → gather → confirm → scaffold → validate → summarize) and only
  creates missing files unless you opt in to overwrite.
- **Maintain an existing harness**: invoke the `maintain-harness` skill to audit
  for bloat, prune `AGENTS.md`, verify `applyTo` globs, audit any project-owned
  knowledge-base links, and archive completed tracking artifacts.
- **Validate the scaffold flow**: after the command preflight below, run
  `just test`, or use raw `node --test` for CI/bootstrap parity. You can also
  follow [tests/scaffold-new-project.test.md](tests/scaffold-new-project.test.md),
  an end-to-end acceptance procedure that scaffolds this harness into a throwaway
  target repo and asserts the doc harness, optional executable layer, deterministic
  validator, and non-destructive re-run all behave.

## Command interface

Fixed `just` recipes are the preferred interactive command interface for humans
and coding agents. Before the first recipe in a session, require exact output
`just 1.58.0` from `just --version`, then run `just --summary` for this source
root or an installer-created root adapter. In a generated or brownfield target,
parse and invoke the managed menu directly:

```bash
just --justfile harness.just --summary
just --justfile harness.just validate
```

The general direct form is `just --justfile harness.just <recipe>`.

The menu includes read-only `validate`, `heal`, `doctor`, `guard`, `history`,
session, and backpressure recipes. `just history` prints independent-tracking
changes as Markdown; see the [tracking guide](harness/tracking-guide.md) for
feature filters and ordering details. Mutation is explicit through
`validate-fix`, `heal-fix`, and `doctor-write`; no variadic recipe forwards
arbitrary arguments.

Choose fallback only during preflight when `just` is absent or wrong-version, or
the applicable command file is absent or unparseable. Use
`node harness-scripts/harness.mjs <verb>` in that case. Exit 1 from a recipe is a
failed gate and exit 2 requests agent re-engagement; never rerun either through
fallback. Recipe stdout and stderr remain visible, including repair and guard
records. Raw Node remains the CI, local-hook, host-hook, installer-delegation,
bootstrap, compatibility, and missing-dispatcher recovery contract.

## For agents

Humans start here. **Agents should read [AGENTS.md](AGENTS.md) first**, then follow
its session start protocol.

## License

MIT — see [LICENSE](LICENSE). Copy the harness into your own repositories freely.
