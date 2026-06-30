// tests/swarm.test.ts
// Tests for the swarm runner.

import { runSwarm } from "../src/agents/swarm.js"
import { AGENTS } from "../src/agents/registry.js"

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

async function testSwarmDeterministic() {
  console.log(`\n  \x1b[1m─── swarm (deterministic agents) ───\x1b[0m`)
  const { mkdtempSync, rmSync } = await import("node:fs")
  const tmp = mkdtempSync(join(process.cwd(), ".tmp-swarm-"))
  const prev = process.cwd()
  process.chdir(tmp)
  try {
    const r = await runSwarm("test swarm task", {
      agents: "spec-writer,snapshot,ledger",
      concurrency: 2
    })
    eq(r.results.length, 3, "ran 3 agents")
    eq(r.ok, true, "all succeeded")
    eq(r.task, "test swarm task", "task echoed")
    for (const name of ["spec-writer", "snapshot", "ledger"]) {
      truthy(r.byAgent[name], `${name} in byAgent`)
      eq(r.byAgent[name].ok, true, `${name} ok`)
      eq(r.byAgent[name].synthetic, false, `${name} was real (not synthetic)`)
    }
  } finally {
    process.chdir(prev)
    rmSync(tmp, { recursive: true, force: true })
  }
}

async function testSwarmSynthetic() {
  console.log(`\n  \x1b[1m─── swarm (LLM agents, synthetic) ───\x1b[0m`)
  const r = await runSwarm("LLM task", { agents: "build,test,review" })
  eq(r.results.length, 3, "ran 3 LLM agents")
  for (const name of ["build", "test", "review"]) {
    eq(r.byAgent[name].synthetic, true, `${name} was synthetic`)
  }
}

async function testSwarmUnknownAgent() {
  console.log(`\n  \x1b[1m─── swarm (unknown agent) ───\x1b[0m`)
  let threw = false
  try {
    await runSwarm("x", { agents: "build,nonexistent-xyz" })
  } catch (e) {
    threw = true
    truthy((e as Error).message.includes("unknown agent"), "throws 'unknown agent'")
  }
  if (!threw) fail("should have thrown")
}

async function testSwarmDefault() {
  console.log(`\n  \x1b[1m─── swarm (default agents) ───\x1b[0m`)
  const r = await runSwarm("default")
  // Default is build, test, review
  eq(r.results.length, 3, "default = 3 agents")
  for (const name of ["build", "test", "review"]) {
    truthy(r.byAgent[name], `default includes ${name}`)
  }
}

async function testSwarmConcurrency() {
  console.log(`\n  \x1b[1m─── swarm (concurrency limit) ───\x1b[0m`)
  const r = await runSwarm("x", { agents: "spec-writer,snapshot,ledger,postmortem", concurrency: 1 })
  eq(r.results.length, 4, "ran 4 agents")
  eq(r.ok, true, "all succeeded")
}

function testAllAgentsSpawnable() {
  console.log(`\n  \x1b[1m─── all agents can be spawned ───\x1b[0m`)
  truthy(AGENTS.length >= 13, `registry has ${AGENTS.length} agents (≥13)`)
  for (const a of AGENTS) {
    truthy(a.name && a.description && a.category, `${a.name} has required fields`)
  }
}

import { join } from "node:path"

async function main() {
  const t0 = Date.now()
  console.log(`\n\x1b[1mswarm test suite\x1b[0m`)
  await testSwarmDeterministic()
  await testSwarmSynthetic()
  await testSwarmUnknownAgent()
  await testSwarmDefault()
  await testSwarmConcurrency()
  testAllAgentsSpawnable()
  const ms = Date.now() - t0
  console.log(`\n${failed === 0 ? "\x1b[32m" : "\x1b[31m"}─── ${passed} passed, ${failed} failed (${ms}ms) ───\x1b[0m`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((e) => { console.error(`fatal: ${(e as Error).message}`); process.exit(1) })
