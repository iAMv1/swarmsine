// tests/agents.test.ts
// Tests for the agents registry and runner.

import {
  AGENTS, getAgent, listAgents, groupByCategory, type AgentDefinition
} from "../src/agents/registry.js"
import { spawnAgent } from "../src/agents/runner.js"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

let passed = 0
let failed = 0
function pass(msg: string) { console.log(`  \x1b[32m✓\x1b[0m ${msg}`); passed++ }
function fail(msg: string): never { console.log(`  \x1b[31m✗\x1b[0m ${msg}`); failed++; throw new Error(msg) }
function eq<T>(actual: T, expected: T, label: string) {
  const a = JSON.stringify(actual); const e = JSON.stringify(expected)
  if (a !== e) fail(`${label}: expected ${e}, got ${a}`)
  pass(label)
}
function truthy(v: unknown, label: string) { if (!v) fail(label); pass(label) }

function testRegistry() {
  console.log(`\n  \x1b[1m─── registry ───\x1b[0m`)
  truthy(AGENTS.length >= 13, `AGENTS has ≥13 entries (got ${AGENTS.length})`)
  const names = AGENTS.map((a) => a.name)
  for (const required of ["build", "test", "review", "invariant-check", "security", "snapshot", "rollback"]) {
    if (!names.includes(required)) fail(`missing required agent: ${required}`)
    pass(`has ${required}`)
  }
  const build = getAgent("build")
  truthy(build, "getAgent('build')")
  eq(build?.tier, 1, "build is T1")
  eq(build?.category, "build", "build is in 'build' category")
  eq(build?.deterministic, false, "build is LLM-driven")
  const invariant = getAgent("invariant-check")
  eq(invariant?.deterministic, true, "invariant-check is deterministic")
  eq(getAgent("nonexistent"), undefined, "unknown agent → undefined")
}

function testFiltering() {
  console.log(`\n  \x1b[1m─── filtering ───\x1b[0m`)
  const verify = listAgents({ category: "verify" })
  truthy(verify.length >= 4, `verify category has ≥4 agents (got ${verify.length})`)
  for (const a of verify) eq(a.category, "verify", `${a.name} is in verify category`)
  const det = listAgents({ deterministic: true })
  truthy(det.length >= 5, `deterministic agents ≥5 (got ${det.length})`)
  for (const a of det) eq(a.deterministic, true, `${a.name} is deterministic`)
  const llm = listAgents({ deterministic: false })
  truthy(llm.length >= 3, `LLM agents ≥3 (got ${llm.length})`)
  for (const a of llm) eq(a.deterministic, false, `${a.name} is LLM-driven`)
}

function testGroupByCategory() {
  console.log(`\n  \x1b[1m─── groupByCategory ───\x1b[0m`)
  const grouped = groupByCategory() as Record<string, AgentDefinition[]>
  for (const cat of ["build", "verify", "learn", "heal", "observe", "coordinate"]) {
    truthy(grouped[cat] && grouped[cat].length > 0, `grouped[${cat}] has agents`)
  }
  eq(grouped["build"].some((a) => a.name === "build"), true, "build category includes 'build' agent")
  eq(grouped["coordinate"].some((a) => a.name === "coordinator"), true, "coordinate category includes 'coordinator'")
}

function testPromptFiles() {
  console.log(`\n  \x1b[1m─── prompt files exist ───\x1b[0m`)
  for (const a of AGENTS) {
    const path = join(process.cwd(), a.promptFile)
    if (!existsSync(path)) fail(`prompt file missing: ${a.promptFile} (agent ${a.name})`)
  }
  pass(`all ${AGENTS.length} prompt files exist`)
}

async function testSpawnDeterministic() {
  console.log(`\n  \x1b[1m─── spawn (deterministic agents) ───\x1b[0m`)
  // Use a temp dir for the .opencode writes
  const { mkdtempSync, rmSync } = await import("node:fs")
  const tmp = mkdtempSync(join(process.cwd(), ".tmp-agent-"))
  const prev = process.cwd()
  process.chdir(tmp)
  try {
    // spec-writer creates a spec
    const r1 = await spawnAgent("spec-writer", { task: "test task", sessionID: "test-1" })
    eq(r1.ok, true, "spec-writer spawned ok")
    eq(r1.synthetic, false, "spec-writer is real (not synthetic)")
    const specPath = join(tmp, ".opencode/blackboard/specs")
    if (!existsSync(specPath)) fail("spec-writer should have created .opencode/blackboard/specs/")
    pass("spec file created")

    // snapshot creates a snapshot
    const r2 = await spawnAgent("snapshot", { task: "test snapshot" })
    eq(r2.ok, true, "snapshot spawned ok")
    const snapPath = join(tmp, ".opencode/blackboard/snapshots")
    if (!existsSync(snapPath)) fail("snapshot should have created .opencode/blackboard/snapshots/")
    pass("snapshot file created")

    // ledger appends
    const r3 = await spawnAgent("ledger", { task: "test debt item" })
    eq(r3.ok, true, "ledger spawned ok")
    const ledgerPath = join(tmp, ".opencode/blackboard/ledger.md")
    if (!existsSync(ledgerPath)) fail("ledger should have created .opencode/blackboard/ledger.md")
    const ledgerContent = readFileSync(ledgerPath, "utf-8")
    truthy(ledgerContent.includes("test debt item"), "ledger contains the task")
  } finally {
    process.chdir(prev)
    rmSync(tmp, { recursive: true, force: true })
  }
}

async function testSpawnSynthetic() {
  console.log(`\n  \x1b[1m─── spawn (LLM agent, synthetic mode) ───\x1b[0m`)
  const r = await spawnAgent("build", { task: "implement feature X", sessionID: "test-build" })
  eq(r.ok, true, "build spawned (synthetic)")
  eq(r.synthetic, true, "build is synthetic (no LLM in v0)")
  eq(r.agent, "build", "agent name")
  truthy(r.prompt.length > 0, "prompt is non-empty")
}

async function testSpawnUnknown() {
  console.log(`\n  \x1b[1m─── spawn (unknown agent) ───\x1b[0m`)
  let threw = false
  try {
    await spawnAgent("nonexistent-agent-xyz", { task: "x" })
  } catch (e) {
    threw = true
    truthy((e as Error).message.includes("unknown agent"), "throws 'unknown agent'")
  }
  if (!threw) fail("should have thrown")
}

async function main() {
  const t0 = Date.now()
  console.log(`\n\x1b[1magents test suite\x1b[0m`)
  testRegistry()
  testFiltering()
  testGroupByCategory()
  testPromptFiles()
  await testSpawnDeterministic()
  await testSpawnSynthetic()
  await testSpawnUnknown()
  const ms = Date.now() - t0
  console.log(`\n${failed === 0 ? "\x1b[32m" : "\x1b[31m"}─── ${passed} passed, ${failed} failed (${ms}ms) ───\x1b[0m`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((e) => { console.error(`fatal: ${(e as Error).message}`); process.exit(1) })
