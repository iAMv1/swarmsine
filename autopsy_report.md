# 🔬 Workspace Autopsy — `agent-orchestrator` (v0.3.0)

> Full gap analysis across every aspect of the project: architecture, code, tests, docs, DX, security, observability, and roadmap.

---

## 1. Project Identity & Positioning

| Attribute | Status |
|---|---|
| `package.json` name | `ao-orchestrator` |
| npm name conflict | `agent-orchestrator` is taken — README acknowledges it, install path says use git URL |
| Version | `0.3.0` (package.json) but README/CLI says `0.2.0` |
| GitHub repo URL | `github.com/ao-orchestrator/ao-orchestrator` — **no public repo exists** |

### 🚨 Gap 1.1 — Version Mismatch
`package.json` says `0.3.0`, but `README.md` and `ao --version` both say `ao 0.2.0`. The CLI prints the package.json version, but README wasn't updated.

### 🚨 Gap 1.2 — Repo URL is a Placeholder
The `repository.url`, `homepage`, and `bugs.url` in `package.json` all point to `github.com/ao-orchestrator/ao-orchestrator` which appears to be a placeholder — no public repo is linked.

---

## 2. Architecture Gaps

### 🚨 Gap 2.1 — Dual-Write / Split Truth in `.opencode/` vs `lib/`
`ao init` copies agents and commands from `lib/agents/` to `.opencode/agent/` and `lib/commands/` to `.opencode/command/`. These are now **two copies** of the truth. Any update to `lib/` is NOT automatically reflected in `.opencode/` until `ao init` is re-run. The README acknowledges this for `opencode.json` but not for agent prompts. This is a silent divergence footgun.

### 🚨 Gap 2.2 — `tsconfig.json` Doesn't Cover Source
```json
"include": [".opencode/plugin/**/*", ".opencode/dashboard/**/*", "sandbox/**/*"]
```
`src/**/*`, `lib/**/*`, and `tests/**/*` are **not in the tsconfig include**. `npm run typecheck` types only the sandbox and opencode plugin copies — it does not typecheck the main library. The actual source code has **zero typecheck coverage** from this configuration.

### ⚠️ Gap 2.3 — `spec-writer` Agent Uses Wrong Prompt File
In `src/agents/registry.ts` line 21:
```typescript
{ name: "spec-writer", promptFile: "lib/agents/build.md", ... }
```
`spec-writer` is pointing to **`build.md`** — there is no `lib/agents/spec-writer.md`. The spec-writer is deterministic and falls through to its `runDeterministic` case so it doesn't crash, but the prompt file test in `agents.test.ts` passes the wrong `.md` file to spec-writer.

### ⚠️ Gap 2.4 — Coordinator Agent Defined but Not Wired
`coordinator` is in the registry (`src/agents/registry.ts` line 36) pointing to `lib/agents/coordinator.md`. The swarm logic in `src/agents/swarm.ts` does not invoke the coordinator agent — it handles parallelism itself. The coordinator is never triggered by the `/ship` pipeline.

### ⚠️ Gap 2.5 — Dashboard Port Hardcoded in `start.ts`
`start.ts` line 24 has `const PORT = 7777` hardcoded, but `dashboard-server.ts` reads `AO_DASHBOARD_PORT`. If a user sets `AO_DASHBOARD_PORT`, `start.ts` will poll port 7777 while the server binds to a different port, causing a 20-second timeout.

---

## 3. Code Quality Gaps

### 🚨 Gap 3.1 — `prompt()` in `init.ts` Uses `require()` Inside ESM
`src/commands/init.ts` line 43:
```typescript
const buf = require("node:fs").readFileSync(0, "utf-8").trim().toLowerCase()
```
The entire package is `"type": "module"`, so `require()` is not available. This throws `ReferenceError: require is not defined` **at runtime whenever `ao init` is run in a directory where `.opencode/` already exists**. Fresh inits work; re-inits are broken.

### 🚨 Gap 3.2 — `pipeline.ts` Calls `.readdirSync()` on `promises` import
`src/commands/pipeline.ts` line 70:
```typescript
const files = (await import("node:fs/promises")).readdirSync(SPECS)
```
`fs/promises` does **not export `readdirSync`** — that's a sync method on `node:fs`. This is a runtime crash if `specPath` is empty (no description given and existing specs exist). It would throw `TypeError: ... is not a function`.

### ⚠️ Gap 3.3 — `start.ts` Mixed CRLF/LF Line Endings
Lines 108–186 in `start.ts` alternate between `\r\n` (CRLF) and `\n` (LF). While harmless on Windows, this indicates the file was edited in two environments without `.editorconfig` enforcement.

### ⚠️ Gap 3.4 — `skills/runner.ts` Has Typed Hole in `parseSkill`
In `src/skills/runner.ts` line 106, `_match` is added to the matches array but is not in the declared interface. TypeScript is quiet because tsconfig doesn't check this file. The `_match` field is accessed on line 136 without a proper type guard.

### ⚠️ Gap 3.5 — `init.ts` `prompt()` signature is misleading
The `prompt()` function takes a `question: string` parameter but doesn't use it — it reads directly from stdin. The question text is displayed by the `info()` call above. Confusing and misleading API.

### ⚠️ Gap 3.6 — Error Handling Swallowed in Plugins
Multiple plugins (e.g., `provenance.ts` lines 88, 98) catch all exceptions silently:
```typescript
try { await signAndAppend(event) } catch {}
```
Silent failures mean HMAC chain gaps won't surface — exactly the kind of "silent failure" the constitution says to never do (Invariant 7).

---

## 4. Testing Gaps

### 🚨 Gap 4.1 — `ao init` Re-init Path Has No Test
The `prompt()` crash in `init.ts` is not covered by any test. `ao init` is tested only for the happy path of a fresh directory. Re-initializing an existing directory is untested.

### 🚨 Gap 4.2 — Test Runner Is Sequential String Chain — No Framework
`package.json` test script runs 11 test files as `tsx a.ts && tsx b.ts && ...`. If any file exits non-zero, subsequent tests are skipped. There is **no test framework** (no Vitest, Jest, node:test). No parallel execution, no pretty output, no `--watch` mode, no coverage. The "43+ tests" count is from manual `pass++` counters in each file.

### 🚨 Gap 4.3 — Tests Share Port 7777 — Race Condition
Both `tests/dashboard.test.ts` and `tests/architecture.test.ts` bind to port 7777. The `err.log` currently shows `[dashboard] port 7777 in use; another instance is already running` — meaning tests will fail with a timeout right now.

### ⚠️ Gap 4.4 — No Tests for `ao init`, `ao stop`, `ao status`, `ao tui`
These four CLI commands have zero test coverage. `ao init` is the most critical first-run experience.

### ⚠️ Gap 4.5 — Architecture Test Duplicates Logic from Source
`phase1_tierClassification()` in `architecture.test.ts` duplicates the tier classification logic inline (the `classifyTierPure` function on line 216) instead of importing from the actual `tier-gate.ts` plugin. If production logic changes, the test won't catch it.

### ⚠️ Gap 4.6 — Chaos/Antifragility Test Is Synthetic
`phase1_chaosAntifragility()` writes fake events instead of exercising the real `chaos-runner.ts` plugin. It tests the file format but not the actual measurement logic.

---

## 5. Documentation Gaps

### ⚠️ Gap 5.1 — README Claims 43 Tests But Suites Show More
README says "43+ tests" and lists only 3 suites. But there are now **11 test files**. The test count and suite table in README are outdated.

### ⚠️ Gap 5.2 — Agent Count Inconsistency
- README introduction: "13 specialized AI agents"
- CLI help: "list, show, and spawn the **16** agents"
- `ARCHITECTURE.md` table: 13 agents
- `registry.ts`: **16 entries** (13 + spec-writer + baseline-shadow + chaos-runner + coordinator)

### ⚠️ Gap 5.3 — `CHANGELOG.md` Not Updated for v0.3.0
The latest entry is `[0.2.0] - 2026-06-28`. Since `package.json` is at `0.3.0`, there should be a `[0.3.0]` section.

### ⚠️ Gap 5.4 — `sandbox/README.md` Is a Stub
The sandbox README says only "place sandbox files here." No example project, no hello-world, no end-to-end demonstration.

---

## 6. Security Gaps

### 🚨 Gap 6.1 — HMAC Key Derived from Filesystem Path (Weak Secret)
`lib/plugins/provenance.ts` line 36:
```typescript
const KEY = createHash("sha256").update(root + salt).digest()
```
The salt is a `randomBytes(32)` stored as plaintext in `.opencode/blackboard/.salt`. Anyone who can read `.salt` can forge chain entries. More critically, `.salt` is NOT in `.gitignore`.

### 🚨 Gap 6.2 — `.salt` File Not in `.gitignore`
The `.gitignore` at the root does **not** exclude `.opencode/blackboard/.salt`. If a user commits their project with `ao init` run, the HMAC signing key is in the repo.

### ⚠️ Gap 6.3 — No CSRF Protection on Dashboard POST Endpoints
The server binds to `127.0.0.1:7777` with zero CSRF protection on POST endpoints. Any browser tab open while the user is logged in can POST to `/api/agents/:name/spawn` or `/api/skills/:name/run`. This is a CSRF vulnerability for browser-based attacks.

### ⚠️ Gap 6.4 — `start.ts` `killOnPort` Kills ANY Process on 7777
`src/commands/start.ts` lines 43–54: `killOnPort` uses `taskkill /F /T /PID` on anything listening on port 7777 — it does NOT verify the process is a dashboard instance (unlike `architecture.test.ts` which checks `isDashboardProcess`). On Windows, if something else is on 7777, `ao start` will silently kill it.

---

## 7. Observability Gaps

### ⚠️ Gap 7.1 — OTel Parent-Span Attribution Is Not Implemented
`OTEL_MAPPING.md` documents it: "In v0, we just attach them to the session root — refining the parent-finding logic is a future improvement." The `ao otel-export` command emits flat spans. No span hierarchy (build → test → review chain) is visible in a real OTel backend.

### ⚠️ Gap 7.2 — Token Usage, Model Parameters Not Captured
No event schema includes `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.request.temperature`, etc. These are core OTel GenAI conventions.

### ⚠️ Gap 7.3 — H Score in Dashboard Is Stale (No Staleness Indicator)
The H (antifragility) score is only updated when `chaos-runner` fires (every 5 minutes). The big-number tile for "H Score" could be stale for up to 5 minutes with no indicator.

---

## 8. Developer Experience Gaps

### 🚨 Gap 8.1 — `ao start` Fails Silently If opencode Not Installed
`src/commands/start.ts` spawns `npx opencode` with `stdio: "inherit"`. If `opencode` is not installed, `npx` will prompt interactively, but the prompt is invisible since the dashboard is already running in the foreground. The user sees the dashboard but opencode never starts.

### ⚠️ Gap 8.2 — `ao test` Has No Command Handler
There is no `src/commands/test.ts` file. `ao test` will print "unknown command: test". The CLI help says `ao test: run the test suite` — it will not work. (The intent is `npm test` which is the package's own suite, not a CLI command.)

### ⚠️ Gap 8.3 — `ao stop` Cannot Gracefully Signal Dashboard
No PID file is written by `ao start`, so `ao stop` has to brute-force kill anything on port 7777.

### ⚠️ Gap 8.4 — No `.editorconfig`, `prettier`, or `eslint` Config
Code style is inconsistent (mixed CRLF/LF, 2-space vs 4-space indent). No enforcement.

---

## 9. Missing Features (Self-Documented Gaps)

| Gap | Status | Notes |
|---|---|---|
| Cross-provider live differential | Not built | Wired to same provider in v0 |
| Slack/email escalation channels | Not built | Only `escalations.jsonl` |
| TPM-backed signing | Not built | Software HMAC only (and key leaks, see 6.2) |
| Co-evolution / agent genomes | Not started | Phase 5 in wireframe |
| Web UI for `/ship` | Partial | Dashboard exists but no real-time `/ship` progress |
| `<exec>` skill tags | Defined, not built | Mentioned in `skills/runner.ts` comment |
| Token usage in OTel | Not built | Gap 7.2 |
| Span hierarchy in OTel | Not built | Gap 7.1 |

---

## 10. Live State Snapshot (Current Runtime)

From `err.log` and the running `opencode` terminal process:
- Dashboard is **already running** on port 7777
- `err.log` contains: `[dashboard] port 7777 in use; another instance is already running`
- Running any test that tries to bind port 7777 will fail immediately

**Blackboard state** (`.opencode/blackboard/`):
- `events.jsonl` — 26 KB, actively written
- `board.json` — 9.9 KB, derived
- `ledger.md` — 105 bytes (stub)
- No `priors.md`, `chain.json`, `chaos.jsonl`, `escalations.jsonl` — these are never created by `ao pipeline`; only by opencode plugins

This confirms Layer 1 (`ao pipeline`) works in isolation but **Layer 2 state (priors, HMAC chain, chaos measurements) has never been written** in this workspace — the plugins only run when opencode's hooks fire.

---

## Priority Matrix

| Priority | Gap | Impact | Fix Complexity |
|---|---|---|---|
| 🔴 Critical | 3.1 — `require()` in ESM breaks `ao init` re-init | Breaks any user re-initializing | Trivial |
| 🔴 Critical | 3.2 — `readdirSync` on `fs/promises` | Crashes `ao pipeline` spec fallback | Trivial |
| 🔴 Critical | 6.2 — `.salt` not gitignored | HMAC key leaks in repos | Trivial |
| 🔴 Critical | 2.2 — `tsconfig` doesn't cover source | Zero typecheck on library | Medium |
| 🟠 High | 2.3 — spec-writer points to wrong prompt | Wrong prompt file in tests | Trivial |
| 🟠 High | 1.1 — Version mismatch (0.2.0 vs 0.3.0) | Confusing to users | Trivial |
| 🟠 High | 8.1 — silent opencode install failure | Bad first-run DX | Medium |
| 🟠 High | 6.4 — `killOnPort` kills any process | Could kill user's dev server | Medium |
| 🟡 Medium | 2.5 — PORT hardcoded in `start.ts` | `AO_DASHBOARD_PORT` doesn't work end-to-end | Easy |
| 🟡 Medium | 4.2 — No test framework | Hard to scale testing | Large |
| 🟡 Medium | 4.4 — `ao init`/`stop`/`status` untested | Core DX paths untested | Medium |
| 🟡 Medium | 6.3 — CSRF on dashboard POST endpoints | Security risk for browser users | Medium |
| 🟡 Medium | 7.1 — Flat OTel spans | Poor observability in backends | Medium |
| 🟢 Low | 3.3 — Mixed CRLF/LF | Code style debt | Trivial |
| 🟢 Low | 5.1–5.4 — Stale docs (counts, changelog, version) | Misleading | Low effort |
