---
description: "Tracking conventions for independent team records and legacy root ledgers. USE FOR: features, attempts, session context, migration, and history. DO NOT USE FOR: project-owned workflow artifacts."
applyTo: 'PROGRESS.md,features.yml,**/harness/tracking/**,**/project-notes/**'
---

# Root Tracking Files

## Independent team tracking

When `harness/tracking/config.json` declares `independent-records`, follow
[the tracking guide](../../harness/tracking-guide.md). The independently named
JSON records are authoritative. Append updates with causal predecessors; never
rewrite history. Explicitly select a session, review advisory overlaps, and
resolve incompatible claims by naming them. Feature completion identifies the
criterion revisions covered; completing an attempt is separate.

`PROGRESS.md` and `features.yml` are optional ignored generated views in new
harnesses, not a second ledger. Preserve any original tracked legacy files.
Without Node, read and author the same records and report deterministic checks
and rendering as not run. Installing an update does not authorize migration.

## Legacy root tracking

The rules below apply only while independent tracking is not enabled. Existing
harnesses keep this model until an explicit, previewed migration is approved.

One home per concept — never reconcile the same fact across files.

## Routing rule

| File | Role | Holds |
|------|------|-------|
| `features.yml` | Durable ledger | What is **done**: per-feature `status`, `history[]`, `artifacts[]` |
| `PROGRESS.md` | Volatile pointer | What is **next**: current focus, next steps, blockers |
| `project-notes/decisions-log.md` | Rationale | The **why** behind a choice, not what changed |

A fact belongs in exactly one of these. If it is a completed change, it goes in
`features.yml` `history[]` — not in `PROGRESS.md`.

## `features.yml` schema

Top level: `schema_version`, `project`, `updated`, `status_legend`, `features`.
Each feature: `id` (`F-NNN`), `title`, `status` (one of the `status_legend` keys),
`priority`, `owner`, `depends_on[]`, `acceptance[]`, `artifacts[]` (paths that must
exist), and `history[]` entries of `date` + `change`.

- Bump `updated` when you change any feature.
- Append to `history[]`; never rewrite past entries.
- Every `artifacts[]` path is validated — only list files that exist.

## `PROGRESS.md` is lossy

"Done recently" is a short **rolling window** — prune it freely. It is not the
done-record; `features.yml` is. Read `PROGRESS.md` first at session start, write it
last at session end.

## `project-notes/` is decisions-only

Instance-specific rationale (`D-NN` entries): the tradeoff considered and why one
option won. Not a changelog, not a status board, and not part of the generic shape
the generator emits into target repos.

## Non-destructive default

Tracking writes are create-missing-only. Overwriting an existing tracking file
requires an explicit user opt-in.
