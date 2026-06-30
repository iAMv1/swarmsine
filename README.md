# swarmsine

> **Self-healing, event-sourced, tier-gated agent harness with a signed blackboard.**
> 16 agents · 7 skills · MCP · swarm · OTel. Works without an API key. Runs as one binary, no build step.

[![npm version](https://img.shields.io/npm/v/swarmsine.svg)](https://www.npmjs.com/package/swarmsine)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node 18+](https://img.shields.io/badge/node-%3E%3D18-brightgreen)](package.json)

## What this is

A **self-healing, event-sourced agent harness** that coordinates a swarm of AI agents over a **signed blackboard** (HMAC-chained append-only event log). Every action is classified **T0 / T1 / T2**, every T2 action is gated, every event is content-addressed, and the system **learns from its own failures** (priors, postmortems, ledger) and **heals from drift** (snapshots, rollback, baseline-shadow).

**Two layers, one binary:**

| Layer | What | Needs AI? | Cost | When to use |
|---|---|---|---|---|
| **Layer 1: Core** | 9 plugins, blackboard, command-center dashboard, CLI, `ao pipeline`, `ao verify`, `ao otel-export` | **No** — pure Node + filesystem | **Free** | Always. System always works. |
| **Layer 2: Smart** | 16 agents, 7 skills, `/ship` LLM pipeline, swarm, MCP, real-LLM driver | **Yes** — uses opencode's model | Pay-as-you-go | When you have a model configured. |

**Layer 1 is always on.** You can `ao init` + `ao pipeline` + `ao verify` + `ao start` in any project, without any AI service, without any API key.

**Layer 2 is opt-in.** When you also run `npx opencode` (or set `AO_LLM_DRIVER=opencode`), the 16 agents and `/ship` command become available. The system is a thin layer on top of opencode — it inherits opencode's model config, doesn't hold its own API key.

## Why this exists

The 2026 agentic landscape is crowded with frameworks (LangChain, AutoGen, CrewAI, Mastra, AG2, …). What it isn't crowded with:

1. **Self-healing harnesses.** A system that takes content-addressed snapshots, detects drift, rolls back, and re-spawns the failed stage from a snapshot. Most "agents" today lose state on a crash.
2. **Tier-gated LLM access.** A formal T0 / T1 / T2 classification of every action, with T2 actions (schema, auth, money, irreversible) blocked unless explicitly approved. Most frameworks have no concept of "this action is dangerous."
3. **Event-sourced, replayable runs.** Every tool call, every agent event, every decision is an immutable, HMAC-signed event. The blackboard can be replayed, audited, and forked.
4. **Signed blackboard / cryptographic proof.** A shared signed state, not a chat log. Agents can't forge each other's events.

Swarmsine implements all four. The blackboard is the API: agents read it, write to it, and the system makes sure no one lies.

## Install

```bash
npm install -g swarmsine
```

```powershell
# Windows / PowerShell
npm install -g swarmsine
```

### Lean install (smaller disk footprint)

The runtime install only needs `tsx` (~12 MB). The full development install (with `typescript` and `@opencode-ai/plugin` for type-checking) is ~89 MB.

```bash
# Skip devDeps (~12 MB, no typecheck)
npm install --omit=dev

# Or after the fact:
npm run install:lean   # npm prune --omit=dev

# Restore the full dev install:
npm run install:dev    # npm install --include=dev
```

`@opencode-ai/plugin` is an **optional peer dependency** — it isn't pulled into the runtime install. You only need it if you're running opencode plugins (Layer 2) or typechecking the lib.

## Quickstart

```bash
# Layer 1 only (no AI, no API key)
cd my-project                       # any project, any state
ao init                             # thin .opencode/ (no AI needed)
ao pipeline "add hello endpoint"    # runs deterministically
ao verify                           # quick sanity check
ao start                            # dashboard on http://127.0.0.1:7777
ao tui                              # terminal ticker (separate terminal)
ao stop                             # cleanup
```

```bash
# Layer 2 (opt-in AI)
npx opencode auth                   # one-time
ao init
npx opencode                        # in the TUI:
                                    #   /ship add hello endpoint
```

The `ao pipeline` runs (no AI):

1. **spec** — reads or generates a spec
2. **build** — runs the project's build command (or no-op)
3. **test** — runs the test suite, captures pass/fail
4. **invariant check** — regex-based static analysis (8 rules: no `rm -rf`, no `eval`, no hardcoded secrets, no SQLi, etc.)
5. **security check** — pattern-based security scan
6. **snapshot** — content-addressed file snapshot (sha256)
7. **pipeline.complete** — final event

All 7 events are written to `.opencode/blackboard/events.jsonl` with the same schema the LLM agents would use. The dashboard, postmortem, ledger, consolidator, escalation all work unchanged.

## The command center dashboard

`http://127.0.0.1:7777` — a multi-session, single-page view of the entire orchestrator state. **Not** a glorified log viewer; it's a control panel.

What you see at a glance:

- **Big-number tiles** for H score (antifragility), trust score, current tier, run cost, elapsed time, alert count
- **Active alerts panel** — invariant violations, security issues, fragile state, retry exhaustion, escalations, tier-gate blocks
- **Pipeline diagram** — all 16 agents with live status pills
- **Constitution status** — hash, last changed, rules count, the rules themselves
- **Snapshots browser** — last 5 snapshots, click for diff
- **Multi-session view** — every `sessionID` the orchestrator has seen
- **Priors feed** — rules the system learned from past runs
- **Postmortems list** — blameless incident records, click to read
- **Ledger** — tech-debt items
- **Live event stream** — filtered, real-time via SSE

### Action buttons (new in 0.4.0)

The dashboard has wired buttons for the new CLI commands:

- **Spawn agent** — pick any of the 16 agents, give it a task, fire it
- **Swarm (3)** — run build + test + review in parallel on the same task
- **Run skill** — execute any skill in `lib/skills/` or `.opencode/skill/`
- **MCP status** — see configured MCP servers

Set `AO_DASHBOARD_PORT` to override the default port (7777) — useful for tests or running multiple stacks.

## CLI

| Command | What it does | Layer |
|---|---|---|
| `ao init [path]` | Create thin `.opencode/` in a target project | 1 + 2 setup |
| `ao start` | Launch dashboard + opencode in cwd | 1 + 2 |
| `ao stop` | Stop the dashboard. **Never touches opencode.** | 1 |
| `ao status` | Show orchestrator state. Read-only. | 1 |
| `ao tui` | Run the terminal dashboard (polls localhost:7777) | 1 |
| `ao agents` | List, show, and spawn the 16 agents | 2 |
| `ao swarm` | Run multiple agents in parallel on the same task | 2 |
| `ao skill` | List, show, and run skills (with `<ask>`, `<fetch>`, `<set>`, `<note>`) | 2 |
| `ao mcp` | List, inspect, and call MCP (Model Context Protocol) servers | 2 |
| `ao pipeline [desc]` | Run the **deterministic** pipeline (no AI, no API key) | **1** |
| `ao verify` | Run just the deterministic verifiers (no AI) | **1** |
| `ao otel-export` | Emit OpenTelemetry GenAI spans from `events.jsonl` (OTLP/JSON) | **1** |
| `ao test` | Run the package's test suite | 1 |
| `ao help` | Show usage | 1 |

## Real LLM via opencode subprocess (opt-in)

By default, the runner is **synthetic** (emits a placeholder; the opencode TUI provides the real response). To force a real LLM call via the `opencode` CLI subprocess:

```bash
# Global
export AO_LLM_DRIVER=opencode
ao agents spawn build "add hello endpoint"

# Per-call (programmatic)
spawnAgent("build", { task: "...", driver: "opencode" })

# Custom binary path (e.g. local dev build)
spawnAgent("build", { task: "...", driver: "opencode", opencodePath: "/path/to/opencode" })
```

Subprocess discipline: 90s hard timeout (configurable via `AO_LLM_TIMEOUT_MS`), graceful `taskkill /T` on Windows / `SIGTERM` on POSIX, **never** blanket-kill by image name. On any failure (binary not found, non-zero exit, timeout), the runner falls back to synthetic and emits a `*.llm_fallback` event so the system is never blocked.

## Architecture (the four gaps filled)

### 1. Self-healing harness

Every pipeline run takes a **content-addressed snapshot** before mutation. The H score (antifragility) is measured by `chaos-runner`: H = [f(a-Δ) + f(a+Δ)] / 2 - f(a). H < 0 means fragile, H > 0 means antifragile. `antifragility-gate` blocks commits during fragile state. The system **rolls back** to a prior snapshot on T2 drift.

### 2. Tier-gated actions

Every tool call is classified T0 (cosmetic, auto-approve), T1 (internal logic, 1 verifier + 1 review), or T2 (schema, auth, money, irreversible, 3+ verifiers + differential + human gate). The classification is in the constitution (`AGENTS.md`) and overridable per-project. The `tier-gate` plugin writes every decision to the blackboard.

### 3. Event-sourced, replayable

Every action is an HMAC-signed event. The chain head is in `chain.json`. Any state can be re-derived by replaying the log. The `provenance` plugin signs each event with the previous event's hash — tampering breaks the chain and is detected on read.

### 4. Signed blackboard

`events.jsonl` is the single source of truth. Multiple agents write concurrently; the HMAC chain serializes them. No agent can forge another agent's events without breaking the chain. The dashboard, the consolidator, the postmortem agent, the ledger agent — all read from the same log.

## OTel-native observability

Every event in `events.jsonl` can be exported as an OpenTelemetry GenAI semantic-conventions-compliant span. The exporter is pure OTLP/JSON — no SDK dependency, no external service for the core.

```bash
# Stream to stdout
ao otel-export > traces.ndjson

# Write to a file
ao otel-export --out file --file traces.ndjson

# POST to any OTLP/HTTP collector
ao otel-export --endpoint http://localhost:4318/v1/traces
```

See `OTEL_MAPPING.md` for the full event-to-span table.

## Tests (376+ total, all autonomous)

```bash
npm test
```

| Suite | Tests | What it proves |
|---|---|---|
| `tests/dashboard.test.ts` | 18 | Dashboard boots, serves API, survives idle, can be stopped |
| `tests/architecture.test.ts` | 25 | All 4 layers work end-to-end, plugins classify correctly, snapshots are content-addressed, provenance is tamper-evident |
| `tests/dashboard-actions.test.ts` | 14 | New agent / swarm / mcp / skill endpoints work, path-traversal protected |
| `tests/llm-driver.test.ts` | 7 | opencode subprocess driver: success, failure, timeout, no-orphan-PIDs |
| *(+ 6 more suites)* | 312 | otel-export, derive, agents, swarm, skill-runner, mcp, orchestrator |

All assertions pass. The libuv `STATUS_STACK_BUFFER_OVERRUN` (0xC0000409) on Windows at the end of `npm test` is a teardown race in async handle cleanup, not a test failure.

## Why "swarmsine"

A **sine wave** is a signal that oscillates between two states. In swarmsine, that oscillation is between the **deterministic core** (Layer 1, no AI) and the **LLM layer** (Layer 2, optional). The blackboard is the carrier. The **swarm** is the 16 agents. The **sine** is the rhythm: spec → build → test → review → ship → snapshot → drift → rollback → ship.

## License

MIT
