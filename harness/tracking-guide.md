---
title: Concurrent Team Tracking
description: "Operate independent feature, attempt, update, and session records without a shared mutable ledger."
---

## Authority and safety

When `harness/tracking/config.json` declares `independent-records`, the committed
JSON files in `harness/tracking/records/` are authoritative. Each file is an
immutable update named for its random UUID. Append corrections; never edit or
delete historical records. A feature is an outcome, an attempt is one effort
targeting a feature, and a session is an independent resume context.

The local selection in `.harness-local/tracking-session.json` is private and
non-authoritative. Explicitly create or select a session. Never choose one by
timestamp or contributor, and do not silently replace a stale selection. Create
a separate session for parallel work, even for the same contributor. A handoff
can continue a deliberately selected session.

Keep session focus, next steps, and blockers concise. Do not commit credentials,
machine-local paths, or raw conversation transcripts. The optional root
`features.yml` and `PROGRESS.md` views are generated, ignored, and never
authoritative. Original tracked legacy files must be preserved, not overwritten.
After explicitly selecting a session, `render --write` creates or refreshes
these views only when both ignore rules exist and neither target is a preserved
non-generated file. The views are snapshots; validate records before use.

## Everyday commands

The executable layer uses Node.js 22 or later and no packages. Commands below
write records only when explicitly named as mutations.

```text
node harness-scripts/tracking.mjs session-create --contributor "Name" --label "Work session"
node harness-scripts/tracking.mjs feature-create --title "Desired outcome"
node harness-scripts/tracking.mjs criterion-add --feature FEATURE_ID --text "Observable condition"
node harness-scripts/tracking.mjs overlaps
node harness-scripts/tracking.mjs attempt-create --feature FEATURE_ID --title "Implementation effort"
node harness-scripts/tracking.mjs overview
node harness-scripts/tracking.mjs validate
```

Capture the UUIDs printed by each command. Before starting an attempt, review
known candidates with `overlaps`; repeat the review after integrating branches.
Candidates show matching titles, criteria, references, artifacts, and attempt
provenance. Attempts remain candidates after completion or abandonment so that
merged branches can reveal repeated work. Similarity or a shared artifact is
not proof of duplicate implementation, and unpublished offline work cannot be
discovered.

Use `session-current` to read the selected context and `session-select --id UUID`
to choose a different one. `change --subject UUID --action JSON` appends an
action; `--action-file PATH` reads the same JSON from a file instead. For
example, a session focus action is:

```json
{"op":"set","field":"focus","value":"Investigate the feature"}
```

Feature fields are `title`, `priority`, `owner`, and `status`; attempt fields
are `title` and `status`; session fields are `label`, `focus`, `next`, and
`blockers`. Feature status accepts `planned`, `in_progress`, `blocked`, or
`deferred`. Attempt status also accepts `done` and `abandoned`. Finishing an
attempt does not finish its feature. Use `complete --feature ID` to claim the
current acceptance criteria and their revisions. Later or concurrent changes to
that scope cannot silently inherit completion.

Collections are `criteria`, `references`, `dependencies`, and `artifacts`.
Use an `add`, `revise`, or `remove` action, not whole-list replacement. An add
accepts an optional random `itemId`; the CLI supplies one if absent. For a
dependency, `value` is the UUID of another feature. A revision or removal
identifies the existing `itemId`:

```json
{"op":"revise","collection":"criteria","itemId":"CRITERION_UUID","value":"Revised condition"}
```

Record a human assessment with `relate --subject ID --target ID --kind KIND
--rationale TEXT`. Feature kinds are `duplicate`, `partial`, and `dismissed`;
attempt kinds are `duplicate`, `parallel`, and `dismissed`. Both identities and
histories remain. A duplicate feature does not automatically satisfy or redirect
dependencies. Retarget or remove each affected dependency, or append a
`review-dependency` action naming its `itemId`, the duplicate relationship's
`relationId`, `decision: "retain"`, and a rationale.

Conflicting claims fail validation. A resolution explicitly names the competing
update IDs and the chosen action:

```json
{"op":"resolve","claims":["UPDATE_UUID_1","UPDATE_UUID_2"],"action":{"op":"set","field":"title","value":"Agreed title"}}
```

A resolution cannot dispose of an unlisted or previously unseen claim. Missing
references, invalid records, causal cycles, dependency cycles, and duplicate
relationship cycles also fail the gate. Suspected overlaps remain advisory.
Readers refuse to present an overview as clean when the gate is invalid.

Use `validate --baseline-ref GIT_REF` with an explicitly trusted Git commit to
detect edits or deletion of previously committed records and the mode marker.
Without that baseline, a standalone reader cannot prove that absent history once
existed. The initial format has no history deletion or compaction operation.

## Readable change history

The read-only history report validates the independent records and does not
require a selected session. It shows recorded changes to features, acceptance
criteria, attempts, relationships, and conflict resolutions. A feature-specific
report includes its attempts and incoming assessments:

```text
node harness-scripts/tracking.mjs history --feature F-046 --format markdown
node harness-scripts/tracking.mjs history --all --format markdown
```

Replace `F-046` with a preserved legacy reference or a feature UUID. Markdown is
the default and the only supported output format.
The report includes recorded assessments, not unrecorded overlap candidates.
Run `overlaps` separately to review current advisory candidates.

To print the all-work report using the fixed recipe, first verify that
`just --version` prints exactly `just 1.58.0` and that the applicable command
file parses:

```text
just --summary
just history
```

For generated or brownfield repositories without the root adapter, use
`just --justfile harness.just --summary` and
`just --justfile harness.just history`. If this preflight fails because `just`
is missing or the wrong version, or the command file is missing or unparseable,
select the dispatcher fallback before running a recipe:

```text
node harness-scripts/harness.mjs tracking history --all --format markdown
```

You can redirect either report to a file, for example
`just history > .harness-local/tracking-history.md`. Create `.harness-local/`
first if it does not exist. The saved report is a snapshot, not an authoritative
record.

The report orders updates by recorded causal relationships, not by timestamps.
An unordered label means no causal order was recorded; it does not prove that
work happened simultaneously. Imported legacy entries retain their original
feature-list positions and history-list order, without invented contributors,
sessions, or precise times. Titles and session labels in headings describe
their current values; each change reports the value recorded at that update.
The history command validates current records, but does not check a trusted Git
baseline unless you run the separate validation command above.

## Existing repositories

Existing `features.yml` and `PROGRESS.md` remain authoritative until a separate
migration is approved. Installing or updating the harness does not migrate them.
Preview first, inspect the reported hash and feature references, then explicitly
approve that exact preview:

```text
node harness-scripts/tracking.mjs migrate --preview
node harness-scripts/tracking.mjs migrate --apply --expected-hash PREVIEW_SHA256
```

Migration preserves original files, legacy references, dates, feature-list and
history-list order. It does not invent contributor identities, precise times,
or causal relationships for old entries. It rejects ambiguous references and
unsupported YAML instead of guessing. Repeating an unchanged approved import is
a no-op. Coordinate a pause in legacy writes during migration; if inputs change
during staging, the apply stops and requires a new preview. The original
progress file remains available; create or select a new session rather than
assigning its old text to an invented contributor.

## No Node.js

Use the same committed records, not another mutable ledger. Generate fresh
random version-4 UUIDs with a locally available tool, such as
`[guid]::NewGuid().ToString()` in PowerShell or `uuidgen` where it produces
version-4 UUIDs. Use UTC timestamps in the form
`2026-01-02T03:04:05.000Z`. Store one pretty-printed JSON object per
`harness/tracking/records/UPDATE_UUID.json`; never reuse the example UUIDs below.

Each new record has this envelope:

```json
{
  "version": 1,
  "id": "UPDATE_UUID",
  "type": "create",
  "subject": {"type": "session", "id": "SESSION_UUID"},
  "sessionId": "SESSION_UUID",
  "contributor": "Contributor",
  "at": "2026-01-02T03:04:05.000Z",
  "parents": [],
  "data": {"label": "Session label"}
}
```

Replace placeholders with distinct UUIDs. A session creation uses its own
subject ID as `sessionId` and has no parents. A feature creation uses
`subject.type: "feature"` and `data` with a `title` and optional string
`priority` and `owner`. An attempt creation uses `subject.type: "attempt"` and
`data` with a `title` and the target feature's UUID as `featureId`.

For later updates use `type: "change"` and replace `data` with one `action`
object. Before each write, read all records and list the known causal heads for
both the affected subject and the session in `parents`. Include the target
feature's creation when adding a dependency or attempt, the peer's creation
when recording a relationship, and the relationship update when reviewing a
dependency. A criterion add needs a fresh `itemId`. A completion action contains
`scope`, an array of `{"id":"CRITERION_UUID","revisions":["UPDATE_UUID"]}`
entries covering every current criterion and all of its current revision heads.

If needed, explicitly select a session by writing the ignored local file as
`{"version":1,"sessionId":"SESSION_UUID"}`. Do not infer a selection.
Report deterministic validation, conflict detection, baseline comparison, and
rendering as **not run**. Inspecting records manually does not prove a clean
gate. Preserve invalid or conflicting history and request explicit resolution
rather than overwriting it.
