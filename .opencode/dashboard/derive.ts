// lib/dashboard/derive.ts
// Pure functions to compute the "command center" state from
// events.jsonl, chaos.jsonl, snapshots, priors, postmortems, and
// ledger files.
//
// All functions are pure (no I/O on the filesystem) so they're easy
// to test. The dashboard-server.ts module handles the I/O and calls
// these functions with parsed data.
//
// What this gives the dashboard:
//   - Multi-session view (not just the current one)
//   - H score, trust score, current tier, run cost, elapsed time
//   - Active alerts (invariant violations, security issues, escalations)
//   - Pipeline status (all 13 agents with status pills)
//   - Constitution status (hash, last changed, rules count)
//   - Snapshots list
//   - Priors, postmortems, ledger

import { createHash } from "node:crypto"
import { join } from "node:path"

// ---------- types ----------

export type AoEvent = {
  ts: string
  type?: "tool" | "message" | "lifecycle" | "agent"
  tool?: string
  args?: Record<string, unknown>
  title?: string
  result?: string
  role?: "user" | "assistant" | "system"
  text?: string
  agent?: string
  model?: string
  event?: string
  sessionID?: string
  callID?: string
  messageID?: string
  [k: string]: unknown
}

export interface ChaosRecord {
  ts: string
  H: number
  verdict: "antifragile" | "robust" | "fragile"
  baseline?: { success: number; trials: number; avgLatencyMs: number }
  hot?: { success: number; trials: number; avgLatencyMs: number }
  cold?: { success: number; trials: number; avgLatencyMs: number }
}

export interface Snapshot {
  id: string
  ts: string
  scope: string
  files: number
  bytes: number
}

export interface Session {
  id: string
  start: string
  end: string
  count: number
  last_tool: string
  last_event: AoEvent | null
}

export interface Alert {
  id: string
  ts: string
  severity: "info" | "warn" | "error"
  source: string
  title: string
  context: Record<string, unknown>
}

export type AgentStatus = "idle" | "running" | "passed" | "failed" | "skipped"

export interface PipelineStatus {
  agent: string
  status: AgentStatus
  last_run: string | null
  last_duration_ms: number | null
  details: string
}

// The 13 agents in the orchestrator. Used to build the pipeline status grid.
export const KNOWN_AGENTS = [
  "spec-writer", "build", "test", "review", "invariant-check",
  "security", "differential", "snapshot", "rollback", "ledger",
  "postmortem", "red-team", "consolidator"
] as const

// ---------- sessions ----------

/**
 * Group events by sessionID. If an event has no sessionID, it goes
 * into a synthetic "no-session" bucket. Multi-session is the default
 * — there's no concept of "current session" here; the dashboard
 * shows all sessions and lets the user pick.
 */
export function deriveSessions(events: AoEvent[]): Session[] {
  const bySession = new Map<string, AoEvent[]>()
  for (const e of events) {
    const id = String(e.sessionID ?? "no-session")
    const arr = bySession.get(id) ?? []
    arr.push(e)
    bySession.set(id, arr)
  }
  const out: Session[] = []
  for (const [id, evs] of bySession.entries()) {
    const first = evs[0]
    const last = evs[evs.length - 1]
    out.push({
      id,
      start: first?.ts ?? "",
      end: last?.ts ?? "",
      count: evs.length,
      last_tool: String(last?.tool ?? last?.event ?? "?"),
      last_event: last ?? null
    })
  }
  return out.sort((a, b) => (a.start < b.start ? 1 : -1))
}

// ---------- H score ----------

/** Read the latest chaos record. */
export function latestH(records: ChaosRecord[]): { value: number; verdict: "antifragile" | "robust" | "fragile" | "unknown"; ts: string | null } {
  if (records.length === 0) return { value: 0, verdict: "unknown", ts: null }
  const last = records[records.length - 1]
  return { value: last.H, verdict: last.verdict, ts: last.ts }
}

/** Parse a chaos.jsonl file content into records. */
export function parseChaosLog(content: string): ChaosRecord[] {
  const out: ChaosRecord[] = []
  for (const line of content.split("\n").filter(Boolean)) {
    try {
      const r = JSON.parse(line) as ChaosRecord
      if (typeof r.H === "number") out.push(r)
    } catch {}
  }
  return out
}

// ---------- trust score ----------

/**
 * Trust score: 0..1, derived from:
 *   - H score (0.3 weight)
 *   - Recent test pass rate (0.3)
 *   - Differential agreement (0.2) — when we have it
 *   - Inverse escalation count (0.2)
 *
 * This is a v0 formula. Refine as we get real data.
 */
export function computeTrustScore(opts: {
  h: number  // -1..1
  testPassRate: number  // 0..1
  diffAgreement: number  // 0..1, default 1.0
  escalationCount: number  // 0+
}): { value: number; components: { h: number; tests: number; diff: number; escalations: number } } {
  // Map H from [-1, 1] to [0, 1]: (-1 -> 0, 0 -> 0.5, +1 -> 1)
  const hNorm = Math.max(0, Math.min(1, (opts.h + 1) / 2))
  // Inverse escalations: 0 escalations = 1.0, 5+ escalations = 0
  const escNorm = Math.max(0, 1 - opts.escalationCount / 5)

  const value =
    0.3 * hNorm +
    0.3 * opts.testPassRate +
    0.2 * opts.diffAgreement +
    0.2 * escNorm

  return {
    value: Math.round(value * 100) / 100,
    components: {
      h: Math.round(hNorm * 100) / 100,
      tests: Math.round(opts.testPassRate * 100) / 100,
      diff: Math.round(opts.diffAgreement * 100) / 100,
      escalations: Math.round(escNorm * 100) / 100
    }
  }
}

// ---------- alerts ----------

/**
 * Extract active alerts from event stream. An alert is anything
 * the developer should pay attention to RIGHT NOW:
 *   - tier-gate decision = "block" (T2 action gated)
 *   - invariant violation (blocker or major)
 *   - security issue (blocker or major)
 *   - chaos verdict = fragile
 *   - escalation raised
 *   - retry-budget exhausted
 *   - antifragility-gate block-merge
 */
export function deriveAlerts(events: AoEvent[]): Alert[] {
  const alerts: Alert[] = []
  let i = 0
  for (const e of events) {
    const ev = String(e.event ?? "")
    const agent = String(e.agent ?? "")
    const ts = String(e.ts ?? "")

    if (ev === "tier-gate.decision" && e.decision === "block") {
      alerts.push({
        id: `alert-${i++}`,
        ts,
        severity: "error",
        source: "tier-gate",
        title: `T2 action blocked: ${String(e.tool ?? e.title ?? "unknown")}`,
        context: { tier: e.tier, reason: e.reason ?? "" }
      })
    }

    if (ev === "invariant.complete" && e.violations !== undefined) {
      const violations = Array.isArray(e.violations) ? e.violations : []
      const blockers = violations.filter((v: any) => v?.severity === "blocker")
      const majors = violations.filter((v: any) => v?.severity === "major")
      for (const v of blockers) {
        alerts.push({
          id: `alert-${i++}`,
          ts,
          severity: "error",
          source: "invariant-check",
          title: `Blocker: ${String(v.rule ?? "unknown")} at ${String(v.file ?? "?")}:${v.line ?? "?"}`,
          context: { evidence: String(v.evidence ?? "").slice(0, 200) }
        })
      }
      for (const v of majors) {
        alerts.push({
          id: `alert-${i++}`,
          ts,
          severity: "warn",
          source: "invariant-check",
          title: `Major: ${String(v.rule ?? "unknown")} at ${String(v.file ?? "?")}:${v.line ?? "?"}`,
          context: { evidence: String(v.evidence ?? "").slice(0, 200) }
        })
      }
    }

    if (ev === "security.complete" && e.issues !== undefined) {
      const issues = Array.isArray(e.issues) ? e.issues : []
      const blockers = issues.filter((v: any) => v?.severity === "blocker")
      for (const v of blockers) {
        alerts.push({
          id: `alert-${i++}`,
          ts,
          severity: "error",
          source: "security",
          title: `Security: ${String(v.rule ?? "unknown")} at ${String(v.file ?? "?")}:${v.line ?? "?"}`,
          context: { evidence: String(v.evidence ?? "").slice(0, 200) }
        })
      }
    }

    if (ev === "chaos.complete" && e.verdict === "fragile") {
      alerts.push({
        id: `alert-${i++}`,
        ts,
        severity: "warn",
        source: "chaos-runner",
        title: `Antifragility degraded: H=${e.H}`,
        context: { h: e.H }
      })
    }

    if (ev === "escalation.raised") {
      alerts.push({
        id: `alert-${i++}`,
        ts,
        severity: e.severity === "error" ? "error" : "warn",
        source: "escalation",
        title: `Escalation: ${String(e.title ?? "fragile state")}`,
        context: { severity: String(e.severity ?? "warn") }
      })
    }

    if (ev === "retry-budget.exhausted") {
      alerts.push({
        id: `alert-${i++}`,
        ts,
        severity: "error",
        source: "retry-budget",
        title: `Retry budget exhausted for ${String(agent || "?")}`,
        context: { agent, attempts: e.attempts }
      })
    }

    if (ev === "antifragility-gate.block-merge") {
      alerts.push({
        id: `alert-${i++}`,
        ts,
        severity: "error",
        source: "antifragility-gate",
        title: `Commit blocked: H=${e.H} (${e.verdict})`,
        context: { h: e.H, verdict: e.verdict }
      })
    }
  }
  // Sort newest first; cap at 20
  return alerts.sort((a, b) => (a.ts < b.ts ? 1 : -1)).slice(0, 20)
}

// ---------- pipeline status ----------

/**
 * Compute the live status of each known agent. An agent is "running"
 * if its most recent .complete event was in the last 60s AND there
 * is no later event. Otherwise it's "passed" or "failed" based on
 * the most recent .complete event.
 */
export function derivePipeline(events: AoEvent[]): PipelineStatus[] {
  // Find the most recent event per agent
  const byAgent = new Map<string, AoEvent>()
  for (const e of events) {
    const agent = String(e.agent ?? "")
    if (!agent) continue
    const existing = byAgent.get(agent)
    if (!existing || existing.ts < e.ts) byAgent.set(agent, e)
  }

  const now = Date.now()
  const out: PipelineStatus[] = []

  for (const agent of KNOWN_AGENTS) {
    const last = byAgent.get(agent)
    if (!last) {
      out.push({ agent, status: "idle", last_run: null, last_duration_ms: null, details: "no runs yet" })
      continue
    }
    const ageMs = now - Date.parse(last.ts)
    const isRecent = ageMs < 60_000
    const ok = last.ok === true
    const failed = last.ok === false
    const ev = String(last.event ?? "")

    let status: AgentStatus = "idle"
    if (ev.endsWith(".complete") || ev.endsWith(".update")) {
      if (isRecent && !ok) status = "failed"
      else if (isRecent) status = "running"
      else if (ok) status = "passed"
      else if (failed) status = "failed"
    } else if (ev.endsWith(".decision") || ev.endsWith(".raised") || ev.endsWith(".retry") || ev.endsWith(".exhausted")) {
      status = isRecent ? "running" : "passed"
    }

    out.push({
      agent,
      status,
      last_run: last.ts,
      last_duration_ms: null,
      details: ev || "?"
    })
  }

  return out
}

// ---------- current tier ----------

/**
 * The most recent tier-gate decision. Used to show "what tier is
 * the next action?" in the big-number tile.
 */
export function currentTier(events: AoEvent[]): { tier: 0 | 1 | 2 | null; decision: string | null; ts: string | null; tool: string | null } {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e.event === "tier-gate.decision") {
      // Clamp to 0/1/2 — events may have other numbers (e.g. 3 from a future
      // schema) which we don't want to surface as a tier.
      const rawTier = typeof e.tier === "number" ? e.tier : null
      const tier: 0 | 1 | 2 | null =
        rawTier === 0 || rawTier === 1 || rawTier === 2 ? rawTier : null
      return {
        tier,
        decision: typeof e.decision === "string" ? e.decision : null,
        ts: String(e.ts ?? null),
        tool: String(e.tool ?? null)
      }
    }
  }
  return { tier: null, decision: null, ts: null, tool: null }
}

// ---------- constitution ----------

/**
 * Hash the constitution file. If the constitution has been edited
 * since the last run, the hash changes — that's how we detect drift.
 */
export function hashConstitution(content: string): string {
  return createHash("sha256").update(content).digest("hex").slice(0, 16)
}

/**
 * Extract the rules from an AGENTS.md file. We use a simple heuristic:
 * a "rule" is a numbered list item (1., 2., ...) under a section that
 * mentions "invariants" or "rules" or "constitution".
 */
export function extractRules(content: string): { index: number; text: string }[] {
  const out: { index: number; text: string }[] = []
  const lines = content.split("\n")
  let inRulesSection = false
  let i = 0
  for (const line of lines) {
    // Detect rules section header
    if (/^#+\s*(invariants|rules|constitution)/i.test(line)) {
      inRulesSection = true
      continue
    }
    if (inRulesSection && /^#+\s/.test(line)) {
      // New section — stop
      inRulesSection = false
    }
    if (inRulesSection) {
      const m = line.match(/^\s*(\d+)\.\s+(.+)/)
      if (m) {
        out.push({ index: parseInt(m[1], 10), text: m[2].trim() })
      }
    }
    i++
  }
  return out
}

// ---------- priors / postmortems / ledger parsers ----------

export function parsePriorsMd(content: string): { lines: string[]; count: number } {
  if (!content.trim()) return { lines: [], count: 0 }
  const lines = content.split("\n").map((l) => l.trimEnd()).filter(Boolean)
  return { lines, count: lines.length }
}

export function parseLedgerMd(content: string): { lines: string[]; count: number } {
  if (!content.trim()) return { lines: [], count: 0 }
  const lines = content.split("\n").map((l) => l.trimEnd()).filter(Boolean)
  return { lines, count: lines.length }
}

export function listPostmortems(postmortemsDir: string, files: { name: string }[]): { id: string; ts: string; title: string; path: string }[] {
  const out: { id: string; ts: string; title: string; path: string }[] = []
  for (const f of files) {
    if (!f.name.startsWith("pm-") || !f.name.endsWith(".md")) continue
    // pm-2026-06-27-...-name.md or pm-<ts>-name.md
    const id = f.name.replace(/\.md$/, "")
    out.push({
      id,
      ts: "",
      title: id,
      path: join(postmortemsDir, f.name)
    })
  }
  return out.sort((a, b) => (a.id < b.id ? 1 : -1))
}

// ---------- snapshots ----------

export function parseSnapshotIndex(content: string): Snapshot | null {
  try {
    const j = JSON.parse(content) as any
    return {
      id: String(j.id ?? ""),
      ts: String(j.ts ?? ""),
      scope: String(j.scope ?? ""),
      files: Number(j.total_files ?? Object.keys(j.files ?? {}).length),
      bytes: Number(j.total_size ?? 0)
    }
  } catch {
    return null
  }
}

// ---------- run cost (not tracked today; we expose a placeholder) ----------

/**
 * Token + dollar cost. In v0, the opencode SDK may not expose token
 * counts per call. We expose a "not tracked" placeholder so the UI
 * can show it correctly. When the SDK provides it, this becomes real.
 */
export function runCost(events: AoEvent[]): { tokens: number; dollars: number; tracked: boolean; note: string } {
  // In v0: we don't have token counts in events.jsonl. Be honest.
  // Future: read from opencode output or wrap the LLM call.
  return {
    tokens: 0,
    dollars: 0,
    tracked: false,
    note: "Token tracking requires opencode SDK integration. Not yet wired in v0."
  }
}

// ---------- command center assembly ----------

export interface CommandCenter {
  generated_at: string
  uptime_started_at: string | null
  elapsed_seconds: number

  // Legacy fields (back-compat with older dashboard versions)
  cards: Card[]
  last_event_ts: string | null

  // Top tiles
  h: { value: number; verdict: "antifragile" | "robust" | "fragile" | "unknown"; ts: string | null }
  trust: { value: number; components: { h: number; tests: number; diff: number; escalations: number } }
  current_tier: { tier: 0 | 1 | 2 | null; decision: string | null; ts: string | null; tool: string | null }
  cost: { tokens: number; dollars: number; tracked: boolean; note: string }

  // Multi-session
  sessions: Session[]
  current_session_id: string | null

  // Alerts
  alerts: Alert[]

  // Pipeline
  pipeline: PipelineStatus[]

  // Counters (back-compat)
  counters: {
    total_events: number
    files_changed: number
    tests_run: number
    tests_passed: number
    tests_failed: number
    specs_written: number
    errors: number
    sessions: number
    tools: Record<string, number>
    /** Legacy per-agent counters (build/test/review/pipeline/heal). */
    build: number
    test: number
    review: number
    pipeline: number
    heal: number
  }
}

/**
 * A lightweight summary of a single event, suitable for the legacy
 * `cards` field on the board. We cap to the most recent 200 so the
 * payload stays bounded.
 */
export interface Card {
  ts: string
  tool?: string
  agent?: string
  event?: string
  title?: string
  result?: string
  sessionID?: string
  ok?: boolean
}

export function buildCommandCenter(opts: {
  events: AoEvent[]
  chaos: ChaosRecord[]
  now?: number
}): CommandCenter {
  const events = opts.events
  const now = opts.now ?? Date.now()
  const firstEvent = events[0]
  const uptime_started_at = firstEvent?.ts ?? null
  const elapsed_seconds = uptime_started_at
    ? Math.floor((now - Date.parse(uptime_started_at)) / 1000)
    : 0

  // Sessions
  const sessions = deriveSessions(events)
  const current_session_id = sessions[0]?.id ?? null

  // H score
  const h = latestH(opts.chaos)

  // Test pass rate (from test.complete events)
  const testEvents = events.filter((e) => e.event === "test.complete")
  const totalPassed = testEvents.reduce((s, e) => s + Number(e.passed ?? 0), 0)
  const totalFailed = testEvents.reduce((s, e) => s + Number(e.failed ?? 0), 0)
  const totalTests = totalPassed + totalFailed
  const testPassRate = totalTests > 0 ? totalPassed / totalTests : 1.0

  // Differential agreement
  const diffEvents = events.filter((e) => e.event === "differential.complete")
  const diffAgreement = diffEvents.length > 0
    ? diffEvents.filter((e) => e.agreement !== false).length / diffEvents.length
    : 1.0

  // Escalation count
  const escalationCount = events.filter((e) => e.event === "escalation.raised").length

  const trust = computeTrustScore({
    h: h.value,
    testPassRate,
    diffAgreement,
    escalationCount
  })

  // Current tier
  const tier = currentTier(events)

  // Cost (placeholder for v0)
  const cost = runCost(events)

  // Alerts
  const alerts = deriveAlerts(events)

  // Pipeline
  const pipeline = derivePipeline(events)

  // Counters (back-compat)
  const tools: Record<string, number> = {}
  let files_changed = 0
  const filesSet = new Set<string>()
  let errors = 0
  let tests_run = 0
  let specs_written = 0
  for (const e of events) {
    const tool = String(e.tool ?? "")
    if (tool) tools[tool] = (tools[tool] ?? 0) + 1
    if ((tool === "write" || tool === "edit") && typeof e.args?.filePath === "string") {
      filesSet.add(e.args.filePath as string)
      files_changed++
    }
    if (tool === "bash" && /\b(test|jest|vitest|pytest|cargo test|go test|mocha)\b/i.test(String(e.args?.command ?? ""))) tests_run++
    if (tool === "write" && /\.opencode\/blackboard\/specs\//.test(String(e.args?.filePath ?? ""))) specs_written++
    if (typeof e.title === "string" && /\b(error|fail|exception)\b/i.test(e.title)) errors++
  }
  files_changed = filesSet.size

  // Legacy: derive "cards" (one per recent event) for back-compat with
  // older dashboards. Cap to last 200 to keep the payload bounded.
  const lastEvent = events[events.length - 1]
  const cards: Card[] = events.slice(-200).map((e) => ({
    ts: String(e.ts ?? ""),
    tool: e.tool as string | undefined,
    agent: e.agent as string | undefined,
    event: e.event as string | undefined,
    title: e.title as string | undefined,
    result: typeof e.result === "string" ? e.result : undefined,
    sessionID: e.sessionID as string | undefined,
    ok: typeof e.ok === "boolean" ? e.ok : undefined
  }))

  return {
    generated_at: new Date(now).toISOString(),
    uptime_started_at,
    elapsed_seconds,
    cards,
    last_event_ts: lastEvent ? String(lastEvent.ts ?? null) : null,
    h,
    trust,
    current_tier: tier,
    cost,
    sessions,
    current_session_id,
    alerts,
    pipeline,
    counters: {
      total_events: events.length,
      files_changed,
      tests_run,
      tests_passed: totalPassed,
      tests_failed: totalFailed,
      specs_written,
      errors,
      sessions: sessions.length,
      tools,
      // Legacy per-agent counters
      build: events.filter((e) => e.event === "build.complete").length,
      test: events.filter((e) => e.event === "test.complete").length,
      review: events.filter((e) => e.event === "review.complete").length,
      pipeline: events.filter((e) => e.event === "pipeline.complete").length,
      heal: events.filter((e) => e.event === "snapshot.complete" || e.event === "rollback.complete").length
    }
  }
}
