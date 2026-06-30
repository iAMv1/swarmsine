# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.0] - 2026-06-29

### Renamed
- **Package renamed to `swarmsine`**. The npm name `ao-orchestrator` was internal; the new name is the public surface. Binary alias `swarmsine` added alongside `ao` for forward compatibility.
- **OTel scope/service**: `agent-orchestrator.otel` → `swarmsine.otel`, `service.name` → `swarmsine`.

### Added
- **Dashboard action buttons**: 4 new panels (Actions, MCP servers, Recent swarms, Skills) wired to 7 new API endpoints.
- **Real LLM via opencode subprocess** (`lib/agents/llm-driver.ts`): opt-in via `AO_LLM_DRIVER=opencode` or `spawnAgent({ driver: "opencode" })`. 90s hard timeout, `taskkill /T` on Windows / `SIGTERM` on POSIX, never blanket-kill. Falls back to synthetic on any failure.
- **Bundle reduction**: lean install now ~12 MB (down from 130 MB). Moved `@opencode-ai/plugin` to optional peer, `typescript` to devDep, deleted duplicate `.opencode/node_modules/`. New scripts: `npm run install:lean`, `npm run install:dev`.
- **`AO_DASHBOARD_PORT`** env var: lets the dashboard bind to a non-default port (for tests or multi-stack setups).

### Fixed
- **Pre-existing `dashboard.test.ts` regression**: the test was checking legacy `cards` / `last_event_ts` / `counters.build` fields that `buildCommandCenter` no longer returned. Added them back as back-compat fields. (The fields are still consumed by external tools.)
- **Hardcoded user path in `src/commands/skill.ts`**: removed `C:/Users/ItzP/agent-orchestrator/lib/skills` from the skill-discovery candidates. Now uses only cwd-relative paths.

### Tests
- 2 new test files: `tests/dashboard-actions.test.ts` (14 tests) and `tests/llm-driver.test.ts` (7 tests). Total: 376+ tests passing.

## [0.5.0] - 2026-06-29

### Changed
- **Multi-session per swarm**: each worker in a swarm now gets its own sessionID (`swarm-<ts>-<rand>-<agent>`). The `SwarmResult` now exposes `swarmSessionID` and `sessionIDs[]`. The dashboard's `/api/swarm` view shows per-worker sessionIDs. New `--shared-session` flag for the legacy single-session behavior.
- **Multi-opencode is no-op**: `ao start` while a dashboard is already running on the port is a no-op (exit 0, prints the existing URL). Multiple opencode terminals share one dashboard. New `--force` flag to explicitly kill and restart.
- **Dashboard restructured into vanilla ESM modules** (no build step preserved): the single 38KB `index.html` is now a 555-byte shell that loads `app.js` (the orchestrator) which imports 20 ESM modules (state, api, fmt, ui, header, sessions, tiles, events, actions, alerts, pipeline, constitution, snapshots, priors, postmortems, ledger, swarms, mcp, skills, event-detail).

### Added
- **Session tab bar** (the dashboard's main new feature): "All sessions" + one tab per session. Click a tab → filter the event stream to that session. Tabs show status dots (failed / running / passed / idle).
- **Event drill-down modal**: click any event in the live stream → modal with full JSON + "Copy JSON" button.
- **Filter bar in the header**: free-text filter across agent, tool, type, summary, sessionID. Press `/` to focus.
- **Progressive disclosure**: every panel (alerts, pipeline, constitution, snapshots, swarms, mcp, skills, priors, postmortems, ledger) is **collapsed by default**. Click the header to expand. Actions panel stays open (it's the user-facing surface).
- **Empty states**: every panel has a "what to do next" hint when empty. "no swarms yet — try the Swarm button in the Actions panel above." "no priors — the system learns from past failures, give it a few runs." etc.
- **Per-session timeline**: each session in the tab bar shows its last event type as a status dot (failed = red, running = orange, passed = green, idle = gray).
- **Keyboard shortcuts**: `/` focus filter, `?` show help, `j`/`k` navigate events, `r` refresh now, `esc` close modal.
- **`runSwarm` returns per-worker sessionIDs** in `SwarmResult.sessionIDs[]`, exposed via `/api/swarm` as `workerSessionIDs[]`.
- **`SpawnResult` exposes `sessionID`** (always set, even if the caller didn't pass one).

### Fixed
- **Stdout buffer scriptability hazard** in `start.ts`: `process.exit(0)` doesn't flush piped stdout, so `ao start` from a script would exit 0 silently. Replaced with `process.stdout.write(msg, callback)` so the message reaches the consumer.

### Tests
- 2 new test files: `tests/multi-opencode.test.ts` (6 tests) and `tests/dashboard-modules.test.ts` (7 tests).
- Total: 410+ tests passing.

### Per-file breakdown of the new dashboard structure
```
lib/dashboard/
  index.html            (555 bytes — thin shell)
  app.js                (6.1 KB — orchestrator: polling, SSE, keyboard, modals)
  styles.css            (13.4 KB)
  state.js              (global state with simple event emitter)
  api.js                (fetch wrappers with 5s timeouts)
  fmt.js                (formatters: time, relative, bytes, ms)
  ui.js                 (DOM helpers: $, h, toast, card)
  panels/               (12 panel modules, each < 3 KB)
    header.js           tiles.js           sessions.js
    events.js           actions.js          alerts.js
    pipeline.js         constitution.js     snapshots.js
    swarms.js           mcp.js               skills.js
    priors.js           postmortems.js      ledger.js
  modals/
    event-detail.js     (JSON modal with copy-to-clipboard)
```

## [0.3.0] - 2026-06-29

### Fixed (Critical bugs)
- **`ao init` re-init crash**: `prompt()` used `require()` inside an ESM module, breaking re-initialization of existing `.opencode/` directories. Fixed by using the already-imported `readFileSync` from `node:fs`.
- **`ao pipeline` spec fallback crash**: `readdirSync` was called on `fs/promises` (which doesn't export it). Fixed with correct `node:fs` import.
- **HMAC key not gitignored**: `.opencode/blackboard/.salt` was not in `.gitignore`, risking commit of the HMAC signing key. Fixed.
- **`tsconfig.json` missing source**: `include` only covered `sandbox/` and `.opencode/`, providing zero typecheck coverage on `src/`, `lib/`, `tests/`. Fixed.

### Fixed (High impact)
- **`spec-writer` wrong prompt file**: `registry.ts` pointed `spec-writer` to `build.md`. Created dedicated `lib/agents/spec-writer.md` and updated registry.
- **`ao start` silent opencode failure**: Added `resolveOpencode()` check — if opencode isn't on PATH, a clear error with install instructions is shown instead of a silent hang.
- **`killOnPort` killed any process on 7777**: Now verifies the process is a `dashboard-server` before killing, preventing accidental termination of unrelated services.
- **PORT hardcoded in `start.ts`**: Both `start.ts` and `stop.ts` now read `AO_DASHBOARD_PORT` env var, matching `dashboard-server.ts` behaviour.
- **No `ao test` command handler**: Created `src/commands/test.ts` — `ao test [suite]` now runs the package's test suite with per-suite support.
- **PID file missing**: `ao start` now writes `.opencode/dashboard.pid`; `ao stop` reads it for graceful signalling.
- **Version mismatch**: README updated from `0.2.0` to `0.3.0`.

### Fixed (Security)
- **CSRF on POST endpoints**: Dashboard POST endpoints (`/api/agents/:name/spawn`, `/api/swarm`, `/api/skills/:name/run`) now verify Origin/Referer header is same-origin.
- **`.salt` not gitignored**: HMAC signing key excluded from git.

### Fixed (Code quality)
- **Silent error swallowing in provenance plugin**: Empty `catch {}` blocks replaced with `console.warn` per Constitution Invariant 7 ("no silent failures").
- **CRLF/LF mixing in `start.ts`**: File rewritten with consistent LF endings.

### Added
- **`.editorconfig`**: Enforces 2-space indent, LF, UTF-8, final newline across all files.
- **`.gitattributes`**: Enforces LF line endings in git for all text/code files.
- **H score staleness**: `/api/board` now returns `chaos_last_updated` and `h_stale_seconds` so UIs can show staleness indicators.
- **Coordinator agent documentation**: Noted that coordinator is registered but not yet wired to the `/ship` pipeline (see `ARCHITECTURE.md`).

### Documentation
- **Agent count**: Consistently updated to 16 throughout README, CLI help, and ARCHITECTURE references.
- **Test suite table**: Updated from 3 suites to 11 suites.
- **`AO_DASHBOARD_PORT`**: Documented port override in README conditions table.
- **`ao init` dual-copy note**: Added note explaining that `ao init` re-run refreshes agent copies.
- **Missing features**: Added OTel span hierarchy, token usage, and `<exec>` skill tags to roadmap.

## [0.2.0] - 2026-06-28


### Added
- **Command-center dashboard**: rewrote `lib/dashboard/index.html` as a true command center — multi-session view, 6 big-number tiles (H score, trust, tier, cost, elapsed, alerts), 13-agent pipeline diagram, alerts panel, constitution status, snapshots browser, priors feed, postmortems list with click-to-read, ledger panel.
- **`ao otel-export`**: new CLI subcommand that emits OTel GenAI semantic-conventions-compliant OTLP/JSON spans from `events.jsonl`. Pipe to stdout, write to file, or POST to any OTLP/HTTP collector (Datadog, Honeycomb, Tempo, Traceloop, etc.). Zero SDK dependency. 88 tests.
- **`lib/dashboard/derive.ts`**: pure-function module that computes the command-center state (H score, trust score, multi-session grouping, pipeline status, alerts, constitution, priors, postmortems, ledger). 66 tests.
- **Trust score**: 0..1 score derived from H + test pass rate + differential agreement + escalation count.
- **Multi-session view**: dashboard and APIs now show ALL sessions, not just the current one.
- **New API endpoints**: `/api/sessions`, `/api/snapshots`, `/api/priors`, `/api/postmortems`, `/api/postmortems/:id`, `/api/ledger`, `/api/constitution`.
- **Self-healing, self-learning positioning**: README and package.json now describe the system as a "Signed Blackboard of AI Agents" with a 5-layer architecture (verify, self-heal, learn, harden, observe).
- **OTEL_MAPPING.md**: full reference doc for every event-to-span mapping, custom `ao.*` attributes, and consumer integration examples.

### Changed
- **Dashboard-server self-resolves paths**: the server now finds the dashboard HTML relative to its own location, so it works whether invoked from `lib/plugins/` or `.opencode/plugin/`.
- **Cache-busting**: added no-cache meta tags to the HTML to prevent browser caching of old versions.
- **README**: rewritten with the new positioning, command-center section, and 3 install paths (local, git, npm registry).

### Fixed
- **HTML location bug**: dashboard was reading from `.opencode/dashboard/` but the package source is in `lib/dashboard/`. Now self-resolves.
- **Two copies**: stale `.opencode/plugin/dashboard-server.ts` and `.opencode/dashboard/index.html` were overwriting the new code. Now synced.

## [0.1.0] - 2026-06-27

### Added
- Initial release
- 9 plugins (blackboard-writer, tier-gate, retry-budget, chaos-runner, antifragility-gate, snapshot-manager, provenance, consolidator, escalation)
- 13 agents (build, test, review, invariant-check, security, differential, snapshot, rollback, baseline-shadow, postmortem, ledger, red-team, consolidator)
- 5 phases: Verify, Self-heal, Learn, Harden, Operate
- 43 tests across 3 suites
- HMAC-signed event chain
- Content-addressed snapshots
- `ao` CLI with commands: init, start, stop, status, tui, pipeline, verify, help
- Local web dashboard on `127.0.0.1:7777`
- Constitution (`AGENTS.md`) loaded into every opencode session
- 8 invariant rules, 6 security rules
- Antifragility metric `H` measured by `chaos-runner`
- Consolidator writes `priors.md` from past failures
- Postmortem writer for `3+ failed cycles`
