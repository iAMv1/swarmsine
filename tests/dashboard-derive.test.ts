// tests/dashboard-derive.test.ts
// Tests for the dashboard derive functions. Pure-function tests only —
// no I/O, no file reads. The dashboard-server.ts I/O layer is tested
// separately via the existing dashboard test.

import {
  buildCommandCenter, deriveSessions, latestH, parseChaosLog,
  computeTrustScore, deriveAlerts, derivePipeline, currentTier,
  hashConstitution, extractRules, parsePriorsMd, parseLedgerMd,
  parseSnapshotIndex, KNOWN_AGENTS
} from "../lib/dashboard/derive.js"
import type { AoEvent } from "../lib/dashboard/derive.js"

let passed = 0
let failed = 0
function pass(msg: string) { console.log(`  \x1b[32m✓\x1b[0m ${msg}`); passed++ }
function fail(msg: string): never { console.log(`  \x1b[31m✗\x1b[0m ${msg}`); failed++; throw new Error(msg) }
function eq<T>(actual: T, expected: T, label: string) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) fail(`${label}: expected ${e}, got ${a}`)
  pass(label)
}
function truthy(v: unknown, label: string) {
  if (!v) fail(`${label}: expected truthy, got ${JSON.stringify(v)}`)
  pass(label)
}

// ---------- deriveSessions ----------

function testDeriveSessions() {
  console.log(`\n  \x1b[1m─── deriveSessions ───\x1b[0m`)
  const events: AoEvent[] = [
    { ts: "2026-06-28T12:00:00.000Z", type: "tool", tool: "read", sessionID: "s1" },
    { ts: "2026-06-28T12:00:01.000Z", type: "tool", tool: "write", sessionID: "s1" },
    { ts: "2026-06-28T12:00:02.000Z", type: "tool", tool: "read", sessionID: "s2" },
    { ts: "2026-06-28T12:00:03.000Z", type: "tool", tool: "bash", sessionID: "s2" },
    { ts: "2026-06-28T12:00:04.000Z", type: "tool", tool: "edit", sessionID: "s2" },
    { ts: "2026-06-28T12:00:05.000Z", type: "tool", tool: "read" } // no sessionID
  ]
  const sessions = deriveSessions(events)
  eq(sessions.length, 3, "3 sessions (s1, s2, no-session)")
  const s1 = sessions.find(s => s.id === "s1")
  const s2 = sessions.find(s => s.id === "s2")
  const s0 = sessions.find(s => s.id === "no-session")
  truthy(s1 && s2 && s0, "all three session IDs present")
  eq(s1?.count, 2, "s1 has 2 events")
  eq(s2?.count, 3, "s2 has 3 events")
  eq(s0?.count, 1, "no-session has 1 event")
  eq(s2?.last_tool, "edit", "s2 last tool is edit")
  // Newest first
  eq(sessions[0].id, "no-session", "newest session first (no-session at 12:00:05)")
}

// ---------- latestH / parseChaosLog ----------

function testLatestH() {
  console.log(`\n  \x1b[1m─── latestH ───\x1b[0m`)
  const records = parseChaosLog(`
{"ts":"2026-06-28T10:00:00.000Z","H":0.1,"verdict":"robust"}
{"ts":"2026-06-28T10:05:00.000Z","H":0.2,"verdict":"antifragile"}
{"ts":"2026-06-28T10:10:00.000Z","H":-0.1,"verdict":"fragile"}
`.trim())
  eq(records.length, 3, "parseChaosLog: 3 records")
  const h = latestH(records)
  eq(h.value, -0.1, "latest H value")
  eq(h.verdict, "fragile", "latest verdict")
  truthy(h.ts, "latest ts present")
  eq(latestH([]).verdict, "unknown", "empty → unknown")
}

// ---------- computeTrustScore ----------

function testComputeTrustScore() {
  console.log(`\n  \x1b[1m─── computeTrustScore ───\x1b[0m`)
  // Perfect: H=+1, 100% pass, 100% diff, 0 escalations
  const perfect = computeTrustScore({ h: 1, testPassRate: 1, diffAgreement: 1, escalationCount: 0 })
  eq(perfect.value, 1.0, "perfect score = 1.0")
  // Worst: H=-1, 0% pass, 0% diff, 5+ escalations
  const worst = computeTrustScore({ h: -1, testPassRate: 0, diffAgreement: 0, escalationCount: 5 })
  eq(worst.value, 0, "worst score = 0")
  // Mid: H=0, 50% pass, 50% diff, 2 escalations
  const mid = computeTrustScore({ h: 0, testPassRate: 0.5, diffAgreement: 0.5, escalationCount: 2 })
  truthy(mid.value > 0.4 && mid.value < 0.6, "mid score is between 0.4 and 0.6")
}

// ---------- deriveAlerts ----------

function testDeriveAlerts() {
  console.log(`\n  \x1b[1m─── deriveAlerts ───\x1b[0m`)
  const events: AoEvent[] = [
    { ts: "2026-06-28T12:00:00.000Z", type: "agent", agent: "tier-gate", event: "tier-gate.decision", decision: "block", tier: 2, tool: "bash" },
    { ts: "2026-06-28T12:00:01.000Z", type: "agent", agent: "invariant-check", event: "invariant.complete", violations: [
      { severity: "blocker", rule: "no-eval", file: "x.ts", line: 42, evidence: "eval(" },
      { severity: "major", rule: "innerHTML", file: "y.ts", line: 10, evidence: ".innerHTML =" }
    ] },
    { ts: "2026-06-28T12:00:02.000Z", type: "agent", agent: "chaos-runner", event: "chaos.complete", H: -0.15, verdict: "fragile" },
    { ts: "2026-06-28T12:00:03.000Z", type: "agent", agent: "escalation", event: "escalation.raised", severity: "error", title: "fragile state" },
    { ts: "2026-06-28T12:00:04.000Z", type: "agent", agent: "build", event: "build.complete", ok: true } // no alert
  ]
  const alerts = deriveAlerts(events)
  truthy(alerts.length >= 5, "at least 5 alerts (tier-block, blocker, major, fragile, escalation)")
  // All should be sorted newest first
  for (let i = 1; i < alerts.length; i++) {
    if (alerts[i].ts > alerts[i - 1].ts) fail(`alerts not sorted: ${alerts[i-1].ts} < ${alerts[i].ts}`)
  }
  pass("alerts sorted newest first")
  // Check we have at least one of each severity
  const errors = alerts.filter(a => a.severity === "error")
  const warns = alerts.filter(a => a.severity === "warn")
  truthy(errors.length > 0, "has error-level alerts")
  truthy(warns.length > 0, "has warn-level alerts")
}

// ---------- derivePipeline ----------

function testDerivePipeline() {
  console.log(`\n  \x1b[1m─── derivePipeline ───\x1b[0m`)
  const events: AoEvent[] = [
    { ts: "2026-06-28T12:00:00.000Z", type: "agent", agent: "build", event: "build.complete", ok: true },
    { ts: "2026-06-28T12:00:01.000Z", type: "agent", agent: "test", event: "test.complete", ok: true, passed: 5, failed: 0 },
    { ts: new Date(Date.now() - 5_000).toISOString(), type: "agent", agent: "review", event: "review.complete", ok: false }, // recent, failed
    { ts: "2026-06-28T11:00:00.000Z", type: "agent", agent: "invariant-check", event: "invariant.complete", ok: true } // old, passed
  ]
  const pipeline = derivePipeline(events)
  eq(pipeline.length, KNOWN_AGENTS.length, `${KNOWN_AGENTS.length} agent statuses`)
  const build = pipeline.find(p => p.agent === "build")
  const test = pipeline.find(p => p.agent === "test")
  const review = pipeline.find(p => p.agent === "review")
  const invariant = pipeline.find(p => p.agent === "invariant-check")
  const spec = pipeline.find(p => p.agent === "spec-writer")
  eq(build?.status, "passed", "build is passed (old + ok)")
  eq(test?.status, "passed", "test is passed")
  eq(review?.status, "failed", "review is failed (recent + !ok)")
  eq(invariant?.status, "passed", "invariant is passed")
  eq(spec?.status, "idle", "spec-writer is idle (no events)")
}

// ---------- currentTier ----------

function testCurrentTier() {
  console.log(`\n  \x1b[1m─── currentTier ───\x1b[0m`)
  const events: AoEvent[] = [
    { ts: "2026-06-28T12:00:00.000Z", type: "tool", tool: "read" },
    { ts: "2026-06-28T12:00:01.000Z", type: "agent", agent: "build", event: "build.complete", ok: true },
    { ts: "2026-06-28T12:00:02.000Z", type: "agent", agent: "tier-gate", event: "tier-gate.decision", tier: 2, decision: "ask", tool: "bash" },
    { ts: "2026-06-28T12:00:03.000Z", type: "tool", tool: "edit" } // most recent, not tier-gate
  ]
  const tier = currentTier(events)
  eq(tier.tier, 2, "last tier-gate tier is 2")
  eq(tier.decision, "ask", "last tier-gate decision is ask")
  eq(tier.tool, "bash", "last tier-gate tool is bash")
  const noTier = currentTier([{ ts: "2026-06-28T12:00:00.000Z", type: "tool", tool: "read" }])
  eq(noTier.tier, null, "no tier-gate → tier is null")
}

// ---------- hashConstitution ----------

function testHashConstitution() {
  console.log(`\n  \x1b[1m─── hashConstitution ───\x1b[0m`)
  const a = hashConstitution("hello world")
  const b = hashConstitution("hello world")
  const c = hashConstitution("hello world!")
  if (a !== b) fail("same input → different hash")
  pass("deterministic")
  if (a === c) fail("different input → same hash")
  pass("different input → different hash")
  if (!/^[0-9a-f]{16}$/.test(a)) fail(`hash not 16-hex: ${a}`)
  pass("16 hex chars")
}

// ---------- extractRules ----------

function testExtractRules() {
  console.log(`\n  \x1b[1m─── extractRules ───\x1b[0m`)
  const md = `# Constitution

## Invariants

1. No destructive shell ops
2. No hardcoded secrets
3. No SQL string concatenation
4. No eval()

## Tier classification

- T0: cosmetic
- T1: internal
- T2: schema/auth/money
`
  const rules = extractRules(md)
  eq(rules.length, 4, "4 rules extracted")
  eq(rules[0].index, 1, "rule 1")
  eq(rules[0].text, "No destructive shell ops", "rule 1 text")
  eq(rules[3].index, 4, "rule 4")
  // Tier classification section has bullet items, not numbered, so they're not counted
}

// ---------- parsePriorsMd ----------

function testParsePriorsMd() {
  console.log(`\n  \x1b[1m─── parsePriorsMd ───\x1b[0m`)
  const empty = parsePriorsMd("")
  eq(empty.count, 0, "empty → 0")
  eq(empty.lines.length, 0, "empty → no lines")
  const p = parsePriorsMd("- Don't use eval()\n- Always run tests\n- Snapshot before migrations")
  eq(p.count, 3, "3 lines")
  truthy(p.lines[0].includes("eval"), "first line includes eval")
}

// ---------- parseLedgerMd ----------

function testParseLedgerMd() {
  console.log(`\n  \x1b[1m─── parseLedgerMd ───\x1b[0m`)
  const l = parseLedgerMd("## Tech debt\n- Fix the foo\n- Refactor bar")
  eq(l.count, 3, "3 lines")
}

// ---------- parseSnapshotIndex ----------

function testParseSnapshotIndex() {
  console.log(`\n  \x1b[1m─── parseSnapshotIndex ───\x1b[0m`)
  const valid = parseSnapshotIndex('{"id":"snap-1","ts":"2026-06-28T12:00:00.000Z","scope":"files","files":{"a.ts":{"sha256":"abc","size":100}},"total_files":1,"total_size":100}')
  eq(valid?.id, "snap-1", "valid snapshot id")
  eq(valid?.scope, "files", "valid snapshot scope")
  eq(valid?.files, 1, "valid snapshot files count")
  eq(valid?.bytes, 100, "valid snapshot bytes")
  eq(parseSnapshotIndex("not json"), null, "invalid → null")
}

// ---------- buildCommandCenter (integration) ----------

function testBuildCommandCenter() {
  console.log(`\n  \x1b[1m─── buildCommandCenter (integration) ───\x1b[0m`)
  const now = Date.parse("2026-06-28T12:00:00.000Z")
  const events: AoEvent[] = [
    { ts: "2026-06-28T11:00:00.000Z", type: "lifecycle", event: "session.created", sessionID: "s1" },
    { ts: "2026-06-28T11:30:00.000Z", type: "agent", agent: "build", event: "build.complete", ok: true, artifacts: ["a.ts"] },
    { ts: "2026-06-28T11:35:00.000Z", type: "agent", agent: "test", event: "test.complete", ok: true, passed: 5, failed: 0 },
    { ts: "2026-06-28T11:40:00.000Z", type: "agent", agent: "invariant-check", event: "invariant.complete", ok: true, violations: [] },
    { ts: "2026-06-28T11:45:00.000Z", type: "agent", agent: "orchestrator", event: "pipeline.complete", ok: true }
  ]
  const chaos = [
    { ts: "2026-06-28T10:00:00.000Z", H: 0.1, verdict: "antifragile" as const }
  ]
  const cc = buildCommandCenter({ events, chaos, now })
  truthy(cc.generated_at, "has generated_at")
  eq(cc.elapsed_seconds, 3600, "elapsed = 60min (11:00 → 12:00)")
  truthy(cc.uptime_started_at, "has uptime_started_at")
  eq(cc.h.value, 0.1, "H value from chaos")
  eq(cc.h.verdict, "antifragile", "H verdict from chaos")
  truthy(cc.trust.value > 0, "trust score > 0")
  truthy(cc.trust.value <= 1, "trust score <= 1")
  truthy(cc.sessions.length >= 1, "at least one session")
  truthy(cc.alerts.length === 0, "no alerts (clean run)")
  eq(cc.pipeline.length, KNOWN_AGENTS.length, `${KNOWN_AGENTS.length} pipeline statuses`)
  eq(cc.counters.total_events, 5, "5 total events")
  eq(cc.counters.tests_passed, 5, "5 tests passed")
  eq(cc.counters.tests_failed, 0, "0 tests failed")
  eq(cc.counters.sessions, cc.sessions.length, "counters.sessions matches")
  // cost: tracked=false in v0
  eq(cc.cost.tracked, false, "cost not tracked in v0")
}

function testBuildCommandCenterMultiSession() {
  console.log(`\n  \x1b[1m─── buildCommandCenter (multi-session) ───\x1b[0m`)
  const events: AoEvent[] = [
    { ts: "2026-06-28T10:00:00.000Z", type: "lifecycle", event: "session.created", sessionID: "alpha" },
    { ts: "2026-06-28T10:00:01.000Z", type: "tool", tool: "read", sessionID: "alpha" },
    { ts: "2026-06-28T10:00:02.000Z", type: "tool", tool: "write", sessionID: "alpha" },
    { ts: "2026-06-28T11:00:00.000Z", type: "lifecycle", event: "session.created", sessionID: "beta" },
    { ts: "2026-06-28T11:00:01.000Z", type: "tool", tool: "read", sessionID: "beta" },
    { ts: "2026-06-28T11:00:02.000Z", type: "tool", tool: "bash", sessionID: "beta" },
    { ts: "2026-06-28T11:00:03.000Z", type: "tool", tool: "edit", sessionID: "beta" }
  ]
  const cc = buildCommandCenter({ events, chaos: [] })
  eq(cc.sessions.length, 2, "2 sessions tracked")
  const alpha = cc.sessions.find(s => s.id === "alpha")
  const beta = cc.sessions.find(s => s.id === "beta")
  eq(alpha?.count, 3, "alpha: 3 events (1 lifecycle + 2 tool)")
  eq(beta?.count, 4, "beta: 4 events (1 lifecycle + 3 tool)")
  // Newest first
  eq(cc.sessions[0].id, "beta", "beta is the most recent")
  eq(cc.counters.sessions, 2, "counters.sessions = 2")
}

// ---------- main ----------

async function main() {
  const t0 = Date.now()
  console.log(`\n\x1b[1mdashboard-derive test suite\x1b[0m`)

  testDeriveSessions()
  testLatestH()
  testComputeTrustScore()
  testDeriveAlerts()
  testDerivePipeline()
  testCurrentTier()
  testHashConstitution()
  testExtractRules()
  testParsePriorsMd()
  testParseLedgerMd()
  testParseSnapshotIndex()
  testBuildCommandCenter()
  testBuildCommandCenterMultiSession()

  const ms = Date.now() - t0
  console.log(`\n${failed === 0 ? "\x1b[32m" : "\x1b[31m"}─── ${passed} passed, ${failed} failed (${ms}ms) ───\x1b[0m`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((e) => {
  console.error(`\x1b[31mfatal:\x1b[0m ${(e as Error).message}`)
  if (process.env["DEBUG"]) console.error(e)
  process.exit(1)
})
