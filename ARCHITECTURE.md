# Architecture Map — swarmsine

How every layer of swarmsine connects. Use this when something is unclear.

## High-level

```
┌──────────────────────────────────────────────────────────────────────┐
│                         User (you)                                    │
└──────────────┬──────────────────────────────────────┬─────────────────┘
               │ runs                                  │ watches
               ▼                                       ▼
   ┌─────────────────────────┐           ┌──────────────────────────┐
   │  opencode TUI           │           │  Dashboard (web :7777)  │
   │  + plugins              │◄──────────│  + TUI (terminal)        │
   │                         │  events   │                          │
   └──────────┬──────────────┘  reads     └──────────┬───────────────┘
              │ writes                              │ reads
              ▼                                     ▼
   ┌──────────────────────────────────────────────────────────────────┐
   │              .opencode/blackboard/  (per project)                  │
   │  events.jsonl · board.json · chaos.jsonl · chain.json             │
   │  snapshots/ · escalations.jsonl · postmortems/                    │
   │  priors.md · ledger.md · specs/                                   │
   └──────────────────────────────────────────────────────────────────┘
              ▲
              │ reads
              │
   ┌──────────┴──────────────────────────────────────────────────────┐
   │              lib/  (package, shared across projects)                │
   │  agents/ · commands/ · plugins/ · skills/ · constitution/         │
   │  AGENTS.md (base constitution)                                    │
   └──────────────────────────────────────────────────────────────────┘
```

## The 5 layers, each with what it owns

| Layer | Owns | Triggered by | What it produces |
|---|---|---|---|
| **1. Verify** | tier classification, retry policy, chaos/antifragility | every tool call (tier-gate, retry-budget); on schedule (chaos-runner) | tier-gate decision events; chaos.jsonl; antifragility-gate.json |
| **2. Self-heal** | snapshots, drift detection, tamper-evident events | session.compacting (snapshot-manager, provenance); on demand | snapshots/snap-*.json; chain.json (HMAC chain) |
| **3. Learn** | priors, postmortems, tech-debt ledger | session.compacting (consolidator); on failure (postmortem); on T1/T2 build (ledger) | priors.md; postmortems/pm-*.md; ledger.md |
| **4. Harden** | escalation routing, antifragility CI gate | T2 actions (escalation); commits during fragile state (escalation) | escalations.jsonl |
| **5. Operate** | the CLI, the dashboard, the tests | user-invoked | every user-facing interaction |

## Plugins and their hooks

| Plugin | Hooks used | Writes to events.jsonl as | State file |
|---|---|---|---|
| `blackboard-writer` | `tool.execute.after` | `{tool, args, ts, ...}` | (none — append-only) |
| `tier-gate` | `tool.execute.before` | `{agent: "tier-gate", event: "tier-gate.decision", tier, decision}` | (none) |
| `retry-budget` | `tool.execute.after` (on `task` tool) | `{agent: "retry-budget", event: "retry-budget.retry\|exhausted", tier, attempts}` | (none) |
| `chaos-runner` | `setInterval` + `session.compacting` | `{agent: "chaos-runner", event: "chaos.complete", H, verdict}` | `chaos.jsonl` |
| `antifragility-gate` | `tool.execute.before` (on commits) + `session.compacting` | `{agent: "antifragility-gate", event: "antifragility-gate.snapshot\|block-merge", H, verdict}` | `antifragility-gate.json` |
| `snapshot-manager` | `session.compacting` | `{agent: "snapshot-manager", event: "snapshot.complete", id, scope, files, bytes}` | `snapshots/snap-*.json` |
| `provenance` | `tool.execute.after` + `session.compacting` | signed event with `{prev, sig, event}` (HMAC chain) | `chain.json` |
| `consolidator` | `setInterval` + `session.compacting` | `{agent: "consolidator", event: "consolidation.complete", priors_added, priors_updated}` | updates `priors.md` |
| `escalation` | `tool.execute.after` (on git push/commit during fragile state) | `{agent: "escalation", event: "escalation.raised", severity, source, title}` | `escalations.jsonl` |

## Agent roster (16 agents)

| Agent | Mode | Model | Triggered by |
|---|---|---|---|
| `build` | primary | sonnet-4-6 | `/ship` command, default |
| `test` | subagent | haiku-4-5 | orchestrator, after build |
| `review` | subagent | haiku-4-5 | orchestrator, after test |
| `invariant-check` | subagent | haiku-4-5 | T1/T2 builds |
| `security` | subagent | haiku-4-5 | T1/T2 builds |
| `differential` | subagent | haiku-4-5 | T2 builds, when budget allows |
| `snapshot` | subagent | haiku-4-5 | T1/T2 build.complete |
| `rollback` | subagent | haiku-4-5 | explicit request, or T2 drift |
| `baseline-shadow` | subagent | haiku-4-5 | on schedule, after T1/T2 builds |
| `postmortem` | subagent | sonnet-4-6 | after 3+ failed cycles |
| `ledger` | subagent | haiku-4-5 | T1/T2 build.complete |
| `red-team` | subagent | sonnet-4-6 | after review passes |
| `consolidator` | subagent | sonnet-4-6 | on idle / session.compacting |
| `spec-writer` | deterministic | (no LLM) | `/ship` step 1, `ao pipeline` |
| `coordinator` | subagent | haiku-4-5 | **not yet wired to `/ship`** — defined in registry for future swarm orchestration; currently runs only via `ao agents spawn coordinator` |
| `chaos-runner` | deterministic | (no LLM) | `setInterval` (every 5 min) via `chaos-runner.ts` plugin |


## Trigger flow (the /ship pipeline)

```
user runs "/ship add hello endpoint"
    │
    ▼
[1] spec-writer     → writes .opencode/blackboard/specs/ship-*.md
    │   fires: spec-written event
    ▼
[2] tier-classifier → reads spec, classifies
    │   fires: tier-*.classified event
    ▼
[3] build (sonnet) → writes code, runs tests
    │   fires: build.complete event (artifacts, ok, tier)
    ▼
[4] test (haiku)    → runs test suite
    │   fires: test.complete event (passed, failed)
    │   if failed: loop to (3), max 3 cycles
    ▼
[5] invariant-check (haiku) → static check
    │   fires: invariant.complete event
    │   if violations: loop to (3)
    ▼
[6] security (haiku) → pattern check
    │   fires: security.complete event
    │   if issues: loop to (3)
    ▼
[7] review (haiku)  → reads diff, returns issues
    │   fires: review.complete event
    │   if blockers: loop to (3)
    ▼
[8] differential (haiku) → cross-model verification (T2 only)
    │   fires: differential.complete event
    │   if disagreement: wait_human
    ▼
[9] ledger (haiku)  → tech-debt entries
    │   fires: ledger.update event
    ▼
[10] snapshot (haiku) → content-addressed snapshot
    │   fires: snapshot.complete event
    ▼
[11] pipeline.complete → done
```

## Data flow

```
input (user/agent)
    ↓
tool.execute.before
    ↓ tier-gate classifies → logs decision
    ↓
tool executes
    ↓
tool.execute.after
    ↓ blackboard-writer logs event
    ↓ retry-budget tracks attempts
    ↓ provenance signs event (HMAC)
    ↓ escalation checks for fragile commit
    ↓
events.jsonl (append-only, signed chain)
    ↓ derived
board.json (snapshot, last 200)
    ↓ projected to
dashboard web (port 7777) + TUI
```

## State files (per project)

| File | Written by | Read by | Lifetime |
|---|---|---|---|
| `events.jsonl` | every plugin, every agent | dashboard, consolidator, all agents | append-only, never deleted |
| `board.json` | dashboard (derived) | dashboard, TUI | last 200 events |
| `chaos.jsonl` | chaos-runner | antifragility-gate | append-only |
| `chain.json` | provenance | provenance (next event) | head of HMAC chain |
| `antifragility-gate.json` | antifragility-gate | build agent | current gate state |
| `snapshots/snap-*.json` | snapshot-manager | rollback, baseline-shadow | last 50, content-addressed |
| `escalations.jsonl` | escalation | dashboard (TUI banner) | append-only |
| `postmortems/pm-*.md` | postmortem agent | consolidator, red-team | forever |
| `priors.md` | consolidator, agents | all agents | forever (curated) |
| `ledger.md` | ledger agent | build agent | forever |
| `specs/*.md` | spec-writer (ship) | all agents | forever |
| `opencode.json` | `ao init` | opencode | until `ao init` re-runs |
| `AGENTS.md` | `ao init` (template) + user | opencode (loaded every session) | until user edits |

## Invariants enforced

The build agent checks these on every change (see `lib/agents/invariant-check.md`):
1. No destructive ops without backup
2. Secrets stay out of code
3. Public APIs have tests
4. Schema changes are reversible
5. Tests must pass before merge
6. One thing at a time
7. No silent failures
8. Cite line numbers
9. No hallucinated references
10. Reproducibility for ML

The constitution (loaded every session) sets these.

## The "antifragile" property

H = [f(a-Δ) + f(a+Δ)] / 2 - f(a)
- H < 0: fragile (perturbation hurts)
- H = 0: robust
- H > 0: antifragile

`chaos-runner` measures H. `antifragility-gate` reads it. If H < 0, commits are flagged and the build agent is told to stabilize before shipping.

The test suite asserts H is computable, the gate can read it, and the chaos runs end-to-end.

## What runs autonomously

After `ao init` in a project:

1. opencode loads → all 9 plugins attach to hooks → events start flowing
2. Dashboard server starts → serves the blackboard
3. Chaos runner schedules itself (every 5 min by default)
4. Consolidator schedules itself (every 10 min by default)
5. Every tool call gets tier-classified and signed
6. Every session.compacting takes a snapshot and updates priors
7. User runs `/ship` → full pipeline (10 stages) → pipeline.complete event

No manual intervention needed between sessions. The system self-heals, self-tests, self-documents, and self-improves (via priors).

## The CLI

```
ao init [path]      create thin .opencode/ in target project
ao start            dashboard + opencode (foreground)
ao stop             stop dashboard (never opencode)
ao status           show state
ao tui              terminal dashboard
ao test             run all tests
ao help             this message
```

## Tests (43 total)

| Suite | Tests | Time | What it proves |
|---|---|---|---|
| `tests/dashboard.test.ts` | 18 | ~25s | Dashboard boots, serves API, survives idle, can be stopped |
| `tests/architecture.test.ts` | 25 | ~5s | All 4 phases work end-to-end, plugins classify correctly, snapshots are content-addressed, provenance is tamper-evident |

`npm test` runs both. ~30s total. No manual steps.
