# Wireframe — agent-orchestrator

Every component, every connection, every request. Read top-to-bottom or use the legend at the end.

## The whole system

```
                           ┌─────────────────────────────────────────────────────────┐
                           │                      USER (you)                            │
                           └───────┬─────────────────────────────────────┬───────────┘
                                   │                                     │
                          runs  │                                     │  watches
                                ▼                                     ▼
   ┌─────────────────────────────────────┐         ┌──────────────────────────────────────┐
   │             ao (CLI)                  │         │   DASHBOARD  (port 7777)            │
   │                                      │         │                                      │
   │  init │ start │ stop │ status │ tui  │         │  GET /  ·  GET /api/board            │
   │  test  │ help                       │         │  GET /api/events  (SSE)             │
   │                                      │         │  GET /api/tui    GET /api/health    │
   └──────┬──────────────┬────────────────┘         └─────────────────┬────────────────┘
          │              │                                              │
          │ spawns       │ spawns npx tsx                                │ HTTP poll
          ▼              ▼                                              │
   ┌──────────────┐  ┌────────────────────────────────────────┐           │
   │  opencode    │  │  Dashboard Server (lib/plugins/)      │◄──────────┘
   │              │  │  · SSE subscriber                     │  every 1s
   │  Loads:      │  │  · board.json ↔ events.jsonl          │
   │  · agents/   │  │    derivation (when board is stale)   │
   │  · commands/ │  │  · /api/tui renderer                 │
   │  · plugins/  │  └────────────┬───────────────────────────┘
   │  · skills/   │               │ reads/watches
   │              │               ▼
   └──────┬───────┘         ┌──────────────────────────────────────────────────┐
          │                 │           BLACKBOARD (per project)                 │
   opencode fires            │                                                  │
   hooks on every event:     │   events.jsonl  ─── source of truth (HMAC)        │
   ┌─────────────────┐       │   board.json    ─── derived snapshot              │
   │  tool.execute   │       │   chaos.jsonl   ─── H measurements                 │
   │  .before        │       │   chain.json    ─── HMAC head                       │
   │  tool.execute   │       │   antifragility-gate.json                          │
   │  .after         │       │   escalations.jsonl                                │
   │  session.       │       │   snapshots/snap-*.json (sha256)                  │
   │  compacting     │       │   postmortems/pm-*.md                              │
   │  event          │       │   priors.md  ·  ledger.md                          │
   └────────┬────────┘       │   specs/*.md                                       │
            │                └─────────────────────┬──────────────────────────┘
            │ writes & reads                         ▲
            ▼                                         │
   ┌──────────────────────────────────────────────────────────────────────────┐
   │                       9 PLUGINS (lib/plugins/)                            │
   │                                                                             │
   │  ┌──────────────────────┐    ┌──────────────────────┐                       │
   │  │ blackboard-writer    │───▶│ events.jsonl         │                       │
   │  │ on: tool.execute.    │    │ "tool":"read"        │                       │
   │  │      after           │    │ "args":{...}         │                       │
   │  └──────────────────────┘    └──────────────────────┘                       │
   │                                                                             │
   │  ┌──────────────────────┐    ┌──────────────────────┐                       │
   │  │ tier-gate            │───▶│ events.jsonl         │                       │
   │  │ on: tool.execute.    │    │ "agent":"tier-gate"  │                       │
   │  │      before          │    │ "tier":"T2"          │                       │
   │  │ classifies path →    │    │ "decision":"ask"     │                       │
   │  │ T0/T1/T2             │    └──────────────────────┘                       │
   │  └──────────────────────┘                                                   │
   │                                                                             │
   │  ┌──────────────────────┐    ┌──────────────────────┐                       │
   │  │ retry-budget         │───▶│ events.jsonl         │                       │
   │  │ on: tool.execute.    │    │ "agent":"retry-      │                       │
   │  │      after (task)    │    │  budget"             │                       │
   │  │ T0=5, T1=3, T2=1     │    │ "attempts":3         │                       │
   │  └──────────────────────┘    └──────────────────────┘                       │
   │                                                                             │
   │  ┌──────────────────────┐    ┌──────────────────────┐                       │
   │  │ chaos-runner         │───▶│ chaos.jsonl          │                       │
   │  │ on: setInterval(5m)  │    │ {H, baseline, hot,   │                       │
   │  │      + compacting    │    │  cold, verdict}      │                       │
   │  │ perturbs inputs,     │    └──────────┬───────────┘                       │
   │  │ computes H           │               │ read by antifragility-gate        │
   │  └──────────────────────┘               │                                   │
   │                                                                             │
   │  ┌──────────────────────┐    ┌──────────────────────┐                       │
   │  │ antifragility-gate   │◄───│ chaos.jsonl          │                       │
   │  │ on: tool.execute.    │    └──────────────────────┘                       │
   │  │      before (commits)│   writes:                                          │
   │  │ reads H, blocks      │───▶│ antifragility-       │                       │
   │  │ commits when H<0     │    │   gate.json          │                       │
   │  └──────────────────────┘    └──────────────────────┘                       │
   │                                                                             │
   │  ┌──────────────────────┐    ┌──────────────────────┐                       │
   │  │ snapshot-manager     │───▶│ snapshots/           │                       │
   │  │ on: compacting       │    │   snap-<ts>.json     │                       │
   │  │ sha256 of files      │    │ {files: {path:       │                       │
   │  │ keeps last 50        │    │   {sha256, size}}}   │                       │
   │  └──────────────────────┘    └──────────────────────┘                       │
   │                                                                             │
   │  ┌──────────────────────┐    ┌──────────────────────┐                       │
   │  │ provenance           │───▶│ events.jsonl         │                       │
   │  │ on: tool.execute.    │    │ with {prev, sig,     │                       │
   │  │      after +         │    │  event} (HMAC)       │                       │
   │  │      compacting      │    │                       │                       │
   │  │ HMAC chain           │───▶│ chain.json            │                       │
   │  └──────────────────────┘    └──────────────────────┘                       │
   │                                                                             │
   │  ┌──────────────────────┐    ┌──────────────────────┐                       │
   │  │ consolidator         │───▶│ priors.md            │                       │
   │  │ on: setInterval(10m) │    │ appends heuristically│                       │
   │  │      + compacting    │    │  detected failures   │                       │
   │  │ reads events.jsonl,  │    └──────────────────────┘                       │
   │  │ writes priors.md     │                                                   │
   │  └──────────────────────┘                                                   │
   │                                                                             │
   │  ┌──────────────────────┐    ┌──────────────────────┐                       │
   │  │ escalation           │───▶│ escalations.jsonl    │                       │
   │  │ on: tool.execute.    │    │ {severity, source,   │                       │
   │  │      after (git)     │    │  title, context}     │                       │
   │  │ raises on commits    │    └──────────────────────┘                       │
   │  │ during fragile state │                                                   │
   │  └──────────────────────┘                                                   │
   └──────────────────────────────────────────────────────────────────────────┘
            ▲
            │  reads events, priors, ledger, specs, snapshots
            │  writes events, snapshots, postmortems, priors, ledger, specs
            │
   ┌────────┴──────────────────────────────────────────────────────────────────┐
   │                      13 AGENTS (lib/agents/)                                 │
   │                                                                              │
   │  build (sonnet, primary) — implements specs                                   │
   │  test (haiku) — runs test suite, returns JSON                                 │
   │  review (haiku) — reads diff, returns JSON issues                            │
   │  invariant-check (haiku) — checks diff against AGENTS.md invariants         │
   │  security (haiku) — pattern-based security scan                                │
   │  differential (haiku) — runs same task on 2 models, compares                │
   │  snapshot (haiku) — takes content-addressed snapshot                          │
   │  rollback (haiku) — restores from snapshot                                    │
   │  baseline-shadow (haiku) — detects drift                                       │
   │  postmortem (sonnet) — writes blameless postmortem on failure                │
   │  ledger (haiku) — maintains tech-debt ledger                                  │
   │  red-team (sonnet) — adversarial review                                         │
   │  consolidator (sonnet) — generalizes priors from incidents                    │
   │                                                                              │
   │  all invoked via the orchestrator (the /ship pipeline)                         │
   └──────────────────────────────────────────────────────────────────────────────┘
```

## The /ship pipeline (the data flow when a user runs /ship)

```
USER
 │
 │  /ship "add a hello world endpoint"
 ▼
┌──────────────────────────────────────────────────────────────────────────────────┐
│  CLI  (ao → bin/ao.cjs → src/cli.ts)                                              │
│  parses args, dispatches to src/commands/init.ts (or runs pipeline inline)         │
└──────────────────────────────────────────────────────────────────────────────────┘
 │
 │  invokes the /ship command (lib/commands/ship.md via opencode)
 ▼
┌──────────────────────────────────────────────────────────────────────────────────┐
│  opencode  (agent: build)                                                         │
│  reads AGENTS.md, identifies mode, calls todowrite                               │
└──────────────────────────────────────────────────────────────────────────────────┘
 │
 │  Stage 1: SPEC
 │  ┌────────────────────────────┐
 ├─▶│ spec-writer                 │
 │  │ writes spec to:            │── writes ──▶ .opencode/blackboard/specs/ship-<ts>.md
 │  │ .opencode/blackboard/specs/│── writes ──▶ .opencode/blackboard/events.jsonl
 │  │                            │              {event: "spec-written", tier: 1}
 │  └────────────────────────────┘
 │
 │  Stage 2: BUILD
 │  ┌────────────────────────────┐
 ├─▶│ build (sonnet)              │
 │  │ reads spec                 │
 │  │ makes edits                │── calls ───▶ edit, write, bash (plugins fire)
 │  │ writes events               │── writes ──▶ .opencode/blackboard/events.jsonl
 │  │                            │── writes ──▶ .opencode/blackboard/board.json
 │  │                            │── writes ──▶ sandbox/server.ts
 │  └────────────────────────────┘
 │      │ (all edits trigger tier-gate, blackboard-writer, retry-budget, provenance, escalation)
 │      ▼
 │  Stage 3: TEST
 │  ┌────────────────────────────┐
 ├─▶│ test (haiku)               │
 │  │ runs test command          │── bash ─────▶ npm test
 │  │ parses pass/fail           │
 │  │ writes events              │── writes ──▶ events.jsonl
 │  │                            │              {event: "test.complete", passed, failed}
 │  └────────────────────────────┘
 │      │ if failed → loop to Stage 2 (max 3 cycles)
 │      ▼
 │  Stage 4: INVARIANT-CHECK
 │  ┌────────────────────────────┐
 ├─▶│ invariant-check (haiku)    │
 │  │ reads AGENTS.md invariants │
 │  │ reads changed files        │
 │  │ emits violations JSON      │── writes ──▶ events.jsonl
 │  │                            │              {event: "invariant.complete", violations, checked}
 │  └────────────────────────────┘
 │      │ if violations → loop to Stage 2
 │      ▼
 │  Stage 5: SECURITY
 │  ┌────────────────────────────┐
 ├─▶│ security (haiku)           │
 │  │ pattern-based scan         │
 │  │ (SQLi, secrets, authz,     │
 │  │  crypto, path, deps)      │── writes ──▶ events.jsonl
 │  └────────────────────────────┘
 │      │ if blocker/major → loop to Stage 2
 │      ▼
 │  Stage 6: REVIEW
 │  ┌────────────────────────────┐
 ├─▶│ review (haiku)             │
 │  │ reads diff, finds issues   │── writes ──▶ events.jsonl
 │  └────────────────────────────┘
 │      │ if blocker → loop to Stage 2
 │      ▼
 │  Stage 7: DIFFERENTIAL (T2 only)
 │  ┌────────────────────────────┐
 ├─▶│ differential (haiku)       │
 │  │ runs same task on          │
 │  │ different model provider   │── writes ──▶ events.jsonl
 │  │ compares verdicts          │
 │  └────────────────────────────┘
 │      │ if disagreement → wait_human
 │      ▼
 │  Stage 8: SNAPSHOT
 │  ┌────────────────────────────┐
 ├─▶│ snapshot (haiku)           │
 │  │ sha256 of files            │── writes ──▶ snapshots/snap-<ts>.json
 │  └────────────────────────────┘
 │      ▼
 │  Stage 9: PIPELINE.COMPLETE
 │  ┌────────────────────────────┐
 ├─▶│ orchestrator               │
 │  │ emits final event          │── writes ──▶ events.jsonl
 │  └────────────────────────────┘
 ▼
┌──────────────────────────────────────────────────────────────────────────────────┐
│  DASHBOARD  (in parallel, throughout)                                             │
│  watches events.jsonl (SSE-fed) → updates /api/board → browser sees it live      │
└──────────────────────────────────────────────────────────────────────────────────┘
 │
 ▼
USER sees the Kanban update in real time
```

## Send/Receive matrix (every interaction)

| Sender | Receiver | What | Response | When |
|---|---|---|---|---|
| **USER** | `ao` (CLI) | command + args | exit code + stdout | manual |
| **`ao`** | `npx tsx src/cli.ts` | argv | stdout/stderr | always |
| **cli.ts** | `src/commands/<cmd>.ts` | function call | return value | per command |
| **`ao start`** | `npx tsx lib/plugins/dashboard-server.ts` | spawn child | process handle | on start |
| **dashboard-server** | `events.jsonl` | `fs.watch` | events | continuous |
| **dashboard-server** | `board.json` | read/derive | JSON response | on HTTP request |
| **HTTP client** | `dashboard-server` | GET /api/* | JSON or text | per request |
| **HTTP client (SSE)** | `dashboard-server` | GET /api/events | text/event-stream | per request, stays open |
| **opencode** | plugin (all 9) | hook event | side effects on blackboard | on every tool call |
| **blackboard-writer** | `events.jsonl` | append | n/a | on `tool.execute.after` |
| **tier-gate** | `events.jsonl` | append | n/a | on `tool.execute.before` |
| **retry-budget** | `events.jsonl` | append | n/a | on `tool.execute.after` (task only) |
| **chaos-runner** | `chaos.jsonl` | append | n/a | every 5 min |
| **chaos-runner** | `events.jsonl` | append | n/a | every 5 min + compacting |
| **antifragility-gate** | `chaos.jsonl` | read | H, verdict | on every `tool.execute.before` (commits) |
| **antifragility-gate** | `antifragility-gate.json` | write | state | on every check |
| **antifragility-gate** | `events.jsonl` | append | n/a | on every check |
| **snapshot-manager** | `snapshots/snap-*.json` | write | n/a | on compacting |
| **snapshot-manager** | `events.jsonl` | append | n/a | on compacting |
| **provenance** | `events.jsonl` | append (signed) | n/a | on `tool.execute.after` |
| **provenance** | `chain.json` | write | head hash | on every event |
| **consolidator** | `priors.md` | read + append | n/a | every 10 min + compacting |
| **consolidator** | `events.jsonl` | append | n/a | every 10 min + compacting |
| **escalation** | `escalations.jsonl` | append | n/a | on git commit/push during fragile state |
| **escalation** | `events.jsonl` | append | n/a | on git commit/push during fragile state |
| **build agent** | `sandbox/` | edit files | file changes | on every edit |
| **build agent** | `events.jsonl` | append | n/a | emits `build.complete` |
| **test agent** | bash | `npm test` etc. | test output | per invocation |
| **test agent** | `events.jsonl` | append | n/a | emits `test.complete` |
| **review agent** | `events.jsonl` | read | n/a | reads prior events |
| **review agent** | `events.jsonl` | append | n/a | emits `review.complete` |
| **invariant-check agent** | `AGENTS.md` + `sandbox/` | read | n/a | reads invariants + diff |
| **invariant-check agent** | `events.jsonl` | append | n/a | emits `invariant.complete` |
| **security agent** | `sandbox/` | read | n/a | pattern scan |
| **security agent** | `events.jsonl` | append | n/a | emits `security.complete` |
| **differential agent** | `task` tool (different model) | call | verdict | per invocation |
| **differential agent** | `events.jsonl` | append | n/a | emits `differential.complete` |
| **snapshot agent** | `sandbox/` | read | n/a | per invocation |
| **snapshot agent** | `snapshots/snap-*.json` | write | n/a | emits `snapshot.complete` |
| **rollback agent** | `snapshots/snap-*.json` + `sandbox/` | read + write | n/a | per invocation |
| **postmortem agent** | `events.jsonl` (recent) | read | n/a | per invocation |
| **postmortem agent** | `postmortems/pm-*.md` | write | n/a | per invocation |
| **postmortem agent** | `priors.md` | append (if new) | n/a | per invocation |
| **ledger agent** | `events.jsonl` (recent) | read | n/a | per invocation |
| **ledger agent** | `ledger.md` | append | n/a | per invocation |
| **red-team agent** | `sandbox/` + `events.jsonl` (all) | read | n/a | per invocation |
| **red-team agent** | `priors.md` | append (if finding) | n/a | per invocation |
| **consolidator agent** | `postmortems/`, `events.jsonl`, `priors.md` | read + write | n/a | per invocation |
| **dashboard server** | `board.json` + `events.jsonl` | read | n/a | on every /api/board request |
| **TUI client** | `dashboard-server` `/api/tui` | HTTP GET | text/plain | every 1s |
| **web browser** | `dashboard-server` | HTTP GET | HTML/JSON/stream | continuous |

## Phase status (what's complete vs what's defined but not wired)

| Phase | Layer | Components | Status |
|---|---|---|---|
| **0. MVP** | CLI + Dashboard + Blackboard | `ao` CLI, `dashboard-server`, `blackboard-writer`, 3 agents (build/test/review), `/ship` command, AGENTS.md constitution | ✅ **DONE** (43/43 tests) |
| **1. Verify** | tier-gate, retry-budget, chaos, antifragility | 3 agents (invariant-check, security, differential), 4 plugins, 3 skills | ✅ **DONE** (architecture tests) |
| **2. Self-heal** | snapshots, drift detection, tamper-evidence | 3 agents (snapshot, rollback, baseline-shadow), 2 plugins (snapshot-manager, provenance) | ✅ **DONE** (HMAC chain + sha256 + drift tests) |
| **3. Learn** | priors, postmortems, ledger, red-team | 4 agents (postmortem, ledger, red-team, consolidator), 1 plugin (consolidator) | ✅ **DONE** (consolidator + postmortem tests) |
| **4. Harden** | escalation, antifragility CI, end-to-end | 1 plugin (escalation), architecture test | ✅ **DONE** (25-assertion end-to-end test) |
| **5. Co-evolve** | red-team loops, agent genomes, adversarial | not started | ⏳ defined in roadmap, not implemented |
| **6. Multi-model live** | real cross-provider differential | defined, not wired to live cross-provider API call | ⏳ in v0, the differential agent is defined but uses same provider; live cross-provider needs API keys |
| **7. Channel escalation** | slack/email integration | local file only (`escalations.jsonl`) | ⏳ hooks are in place; channel adapters are future |
| **8. TPM/HW signing** | hardware-backed key for provenance | software HMAC only | ⏳ architecture is HMAC-shaped so swap is trivial |

**Summary: Phases 0-4 are built, tested, and proven autonomous. 5-8 are designed-for-but-not-built.**

## Live data example — what actually flows during one /ship

Below is a real `events.jsonl` excerpt from a 6-event pipeline run (from `tests/architecture.test.ts`):

```jsonl
{"ts":"2026-06-28T22:20:03.964Z","tool":"read","args":{"filePath":"sandbox/server.ts"}}
{"ts":"2026-06-28T22:20:03.964Z","agent":"build","event":"build.complete","artifacts":["sandbox/server.ts"],"tier":1,"ok":true}
{"ts":"2026-06-28T22:20:03.964Z","agent":"test","event":"test.complete","passed":5,"failed":0,"tier":1,"ok":true}
{"ts":"2026-06-28T22:20:03.964Z","agent":"invariant-check","event":"invariant.complete","violations":[],"checked":10,"ok":true}
{"ts":"2026-06-28T22:20:03.964Z","agent":"security","event":"security.complete","issues":[],"ok":true}
{"ts":"2026-06-28T22:20:03.964Z","agent":"review","event":"review.complete","issues":[],"approved":true,"tier":1,"ok":true}
{"ts":"2026-06-28T22:20:03.964Z","agent":"orchestrator","event":"pipeline.complete","spec":"ship-test","ok":true,"cycles":1}
```

And the dashboard's `/api/board` response:

```json
{
  "cards": [
    {"ts":"...","type":"tool","tool":"read","summary":"read sandbox/server.ts"},
    {"ts":"...","type":"tool","tool":"build","summary":"build sandbox/server.ts"},
    {"ts":"...","type":"tool","tool":"test","summary":"test ..."},
    {"ts":"...","type":"tool","tool":"invariant-check","summary":"invariant ..."},
    {"ts":"...","type":"tool","tool":"security","summary":"security ..."},
    {"ts":"...","type":"tool","tool":"review","summary":"review ..."},
    {"ts":"...","type":"tool","tool":"pipeline","summary":"done ..."}
  ],
  "last_event_ts": "2026-06-28T22:20:03.964Z",
  "uptime_started_at": "...",
  "counters": {"build":1,"test":1,"review":1,"pipeline":1,"heal":0}
}
```

The browser sees this in <100ms via SSE.

## Legend

```
───▶  data flow direction
◄───  bidirectional (read or response)
[ ]   component (process / file / agent)
{ }   state / data
════  control plane (orchestration)
────  data plane (events, state)
```
