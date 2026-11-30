---
description: "Harness tracking conventions for independent team records and legacy root ledgers, optional phase-aware state, and non-destructive updates."
applyTo: '**/harness/state/**'
---

# Harness Tracking Conventions

These rules auto-activate whenever a file under the committed initiative-state
tree (`harness/state/`) is created or modified.

When independent team tracking is enabled, session resume context and feature
history live in the records described by
[the tracking guide](../../harness/tracking-guide.md). A phase-aware state file
is an optional project-owned workflow artifact, not a substitute shared ledger.
Preserve any existing state file; do not infer historical authors or causality.
The legacy rules below continue to apply before explicit tracking migration.

## Legacy two-tier model + routing rule

Until independent tracking is explicitly enabled, follow the legacy
**two-committed-tier model** — one home per concept, so nothing has to be
reconciled across files:

- **`features.yml`** (durable ledger): per-feature `status` + `history[]`
  (date + change) + `artifacts[]` + `depends_on`. The source of truth for *what is
  done*.
- **`PROGRESS.md`** (volatile pointer): current focus, next steps, blockers, phase
  snapshot. Read-first / write-last. Its "Done recently" list is a short **rolling
  window** (lossy — prune freely); it is *not* the durable done-record.
- **`harness/state/<slug>/state.md`** (opt-in third tier): add **only** when an
  initiative spans multiple sessions and needs phase-aware resume.

Decision gate for the third tier: create `state.md` only if the initiative is
multi-session **and** needs phase-aware resumption. Otherwise `PROGRESS.md` +
`features.yml` are sufficient.

## Slug directory (opt-in)

When an initiative opts into the third tier, all of its per-initiative state lives
under committed `harness/state/<project-slug>/` — do not scatter initiative
artifacts outside a slug directory. Create the directory only when opting in; a
two-tier initiative needs no slug directory at all.

## state.md update protocol (when one exists)

When an initiative has a `state.md`, it is YAML-in-markdown with: `project`
(name/slug/created/initial_request), `current` (phase/step), `transition_log`,
`session_log`, and `artifacts`.

- Record every phase change as a `transition_log` entry (from_phase → to_phase +
  rationale + date).
- Append a `session_log` entry per working session.
- Keep `artifacts` current with produced files (path + type).
- Write state at the end of every phase so any interruption is resumable.

## Non-destructive default

Scaffolding and tracking writes are create-missing-only by default. Overwriting an
existing tracking file requires an explicit user opt-in.

## Resume before acting

On resume with independent tracking, validate and read the selected session and
team overview before reading any applicable project-owned state file. Without
the independent marker, re-read `PROGRESS.md` and `features.yml`, then the
relevant `state.md` when one exists. Summarize the recovered context and confirm
with the user before advancing phases.
