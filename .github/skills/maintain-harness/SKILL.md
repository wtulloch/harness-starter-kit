---
name: maintain-harness
description: "Audit and maintain an AI-agent engineering harness. USE FOR: keeping AGENTS.md lean, pruning bloated instructions, verifying applyTo globs, checking frontmatter validity, refreshing knowledge-base links, checking workflow customization scope, and checking that only one always-on file ships. DO NOT USE FOR: scaffolding a new harness (use scaffold-harness) or general coding tasks."
---

# Maintain Harness

Keep the harness healthy: lean, valid, and non-decaying. A bloated or stale
harness makes agents *ignore* real instructions, so maintenance is a discipline,
not a nicety.

## When to use

- AGENTS.md feels long or agents are missing instructions.
- After adding/removing customization files.
- Before a release, or on a periodic health check.
- When `applyTo` globs may be stale after tree changes.

## Procedure

### 1. Audit for bloat

- Read AGENTS.md. For each line ask: *"Would removing this cause the agent to make
  mistakes?"* If not, mark it for pruning.
- When Node is present, `node harness-scripts/validate-harness.mjs` enforces a
  deterministic line budget on AGENTS.md (200 lines by default) so runaway growth
  fails loud instead of being a purely subjective call.
- Confirm exactly one always-on file exists (root `AGENTS.md`); flag any
  `.github/copilot-instructions.md` shipped alongside it as an anti-pattern.
- Check that "sometimes relevant" content lives in skills/instructions/KB, not in
  the always-on brief.

### 2. Prune

- Remove low-signal lines from AGENTS.md; move occasional context into the
  knowledge base, a skill, or an instruction and **link** to it.
- Keep emphasis (IMPORTANT / YOU MUST) only where adherence genuinely matters.

### 3. Verify frontmatter and globs

- Every `*.instructions.md`, `*.prompt.md`, `*.agent.md`, and `SKILL.md` has valid
  YAML frontmatter between `---` markers; descriptions with colons are quoted.
- Each skill folder name matches its `name` field.
- `applyTo` globs are specific — flag unintended `applyTo: "**"`.
- Every primitive has a keyword-rich `description`.
- Use the `get_errors` tool across changed files to surface Problems-tab issues.

### 4. Refresh knowledge-base links

- If the project has a `knowledge-base/`, confirm its index and internal links
  resolve and cover the project's current docs. Its shape is project-owned; the
  directory may be absent.
- Retire stale gotchas; link out to canonical docs instead of copying frequently
  changing content.

### 5. Check development workflow scope

- Preserve project-owned development workflow rules and authoritative artifact
  paths. Do not introduce a lifecycle when the project selected no formal
  workflow.
- Keep concise repository-wide rules in `AGENTS.md`; move substantial phase or
  path behavior into a specifically scoped instruction. Use a skill only for a
  reusable multi-step procedure.
- Confirm `.harness-local/` contains only non-authoritative executable state.

### 6. Refresh committed tracking

- When independent tracking is enabled, append the selected session context and
  relevant work updates; review overlap candidates without rewriting history.
- Otherwise update legacy `PROGRESS.md`, `features.yml`, and any active
  `harness/state/<slug>/state.md`. Preserve legacy files until a separately
  approved migration.
- If the current agent/tool exposes host memory, confirm nothing *required*
  (onboarding steps, build/test commands) lives only there — it must also be in
  committed tracking or the knowledge base (see architecture.md's "Host agent
  memory" subsection).

### 7. Run the deterministic validator (done-gate)

The deterministic parts of the prose checks in §3–§5 map onto the optional Layer
1 validator, which makes them
tokenless and objective. When Node is present, a maintenance change is **not done
until the validator confirms it**:

- Before the first recipe in a session, require exact `just 1.58.0` with
  `just --version`, then parse the applicable command file with `just --summary`
  or `just --justfile harness.just --summary`.
- After preflight, run `just validate` (direct generated/brownfield form:
  `just --justfile harness.just validate`). Silent + exit 0 = pass; exit 1 and
  each loud `FAIL:` line mean fix before considering the work complete. Never
  rerun exit 1 or 2 through fallback.
- If `just` is absent or wrong-version, or the applicable command file is absent
  or unparseable, select `node harness-scripts/harness.mjs validate` before recipe
  execution. Use `node harness-scripts/validate-harness.mjs` only as raw recovery
  when the dispatcher is absent.
- The same script runs in CI (`local == CI`), so a green local run predicts a green
  gate.
- **Encode every mistake as a rule.** When a new failure class slips past (a silent
  frontmatter corruption, a broken committed link, an "I read the state"
  hallucination), add a new deterministic check to the validator so that class can
  never recur unnoticed. Do not rely on LLM self-report as the enforcer. To *detect*
  runtime struggles (repeated errors, retries, thrash) and capture them before
  hardening, use the review-session skill as the front-end to this rule.

Layer self-audit (which layer each check defends):

| Maintenance check | Layer |
|-------------------|-------|
| Frontmatter / skill-name / `applyTo` / features schema / links | L1 Constraint (validator) |
| AGENTS.md leanness (line budget), KB freshness, progressive disclosure | L1 Constraint (line budget) + L2 Context (freshness) |
| Secret-scan (committed credentials) | L1 Constraint (validator) |
| Agent `tools:` scope, subagent boundaries | L3 Execution |
| Validator as done-gate; silent-pass/loud-fail | L4 Verification |
| Session protocols, state accuracy, resume | L5 Lifecycle |

If Node is absent, use the agent-driven §3–§5 checks (fail-open).

## Output

Report per category: what was audited, what was pruned/fixed, and any blocking
issues left for the user. Do not create Markdown files to document the changes
unless explicitly asked.

## References

- Starter conventions: .github/skills/scaffold-harness/references/starter-harness/conventions.md
- Starter architecture: .github/skills/scaffold-harness/references/starter-harness/architecture.md
- Runtime-incident detection + capture: .github/skills/review-session/SKILL.md
