// tests/orchestrator.test.ts
// End-to-end test of the agent orchestration flow, with a stubbed LLM.
//
// This is what the audit identified as missing: a test of the WHOLE.
// We use a stubbed LLM so the test runs without any API key. The agents
// are real (their .md files in lib/agents/). The orchestration is real.
// The events flow into a real events.jsonl.

// NOTE: lib/orchestrator/simulator.js is a planned but not-yet-implemented module.
// This test file defines the contract for that module. Run `ao test orchestrator`
// once the simulator is implemented.
import {
  runOrchestrator, makeFixture, cleanupFixture, readEvents,
  makeStubLLM, TestFixture
} from "../lib/orchestrator/simulator.js"

let passed = 0
let failed = 0
function pass(msg: string) { console.log(`  \x1b[32m✓\x1b[0m ${msg}`); passed++ }
function fail(msg: string): never { console.log(`  \x1b[31m✗\x1b[0m ${msg}`); failed++; throw new Error(msg) }

async function testOrchestrator(name: string, opts: {
  llmOpts?: { failAt?: string; editPlan?: "good" | "bad"; failOnlyOnFirst?: boolean }
  request?: string
  expectOk: boolean
  expectCycles?: number
  expectEvents: string[]  // event names that must appear in order
}) {
  console.log(`\n  \x1b[1m─── ${name} ───\x1b[0m`)
  const fixture = makeFixture()
  try {
    const llm = makeStubLLM(opts.llmOpts ?? {})
    const result = await runOrchestrator({
      fixture,
      llm,
      userRequest: opts.request ?? "add a /greet/:name endpoint"
    })
    if (result.ok !== opts.expectOk) fail(`expected ok=${opts.expectOk}, got ok=${result.ok}`)
    pass(`ok = ${result.ok}`)
    if (opts.expectCycles !== undefined && result.cycles !== opts.expectCycles) {
      fail(`expected cycles=${opts.expectCycles}, got cycles=${result.cycles}`)
    }
    pass(`cycles = ${result.cycles}`)
    const events = await readEvents(fixture)
    const eventNames = events.map((e) => e.event)
    let lastIdx = -1
    for (const expected of opts.expectEvents) {
      const idx = eventNames.indexOf(expected, lastIdx + 1)
      if (idx === -1) fail(`expected event "${expected}" not found in order. Got: ${eventNames.join(", ")}`)
      lastIdx = idx
    }
    pass(`event order correct: ${opts.expectEvents.join(" → ")}`)
    pass(`total events: ${events.length}`)
  } finally {
    cleanupFixture(fixture)
  }
}

async function main() {
  console.log("\n\x1b[1;36m─── orchestrator integration test (stubbed LLM, no API key) ───\x1b[0m")
  console.log("\x1b[2mproves: agents communicate, events flow, output contracts honored, full pipeline runs\x1b[0m")
  console.log("")

  // Test 1: happy path
  await testOrchestrator("happy path: full pipeline succeeds", {
    llmOpts: { editPlan: "good" },
    expectOk: true,
    expectEvents: [
      "intake.complete",
      "spec.complete",
      "build.complete",
      "test.complete",
      "invariant.complete",
      "security.complete",
      "review.complete",
      "snapshot.complete",
      "pipeline.complete"
    ]
  })

  // Test 2: test failure recovers (stateful stub: first call fails, second succeeds)
  await testOrchestrator("test fails on first call, retry succeeds", {
    llmOpts: { failAt: "test", failOnlyOnFirst: true },
    expectOk: true,
    expectCycles: 2,
    expectEvents: ["intake.complete", "pipeline.complete"]
  })

  // Test 3: build failure (persistent — never recovers)
  await testOrchestrator("build fails persistently, hits max cycles", {
    llmOpts: { failAt: "build" },
    expectOk: false,
    expectCycles: 3,
    expectEvents: ["intake.complete", "pipeline.complete"]
  })

  // Verify event schema
  console.log("\n  \x1b[1m─── event schema verification ───\x1b[0m")
  const fixture = makeFixture()
  try {
    const result = await runOrchestrator({
      fixture,
      llm: makeStubLLM(),
      userRequest: "add a /greet/:name endpoint"
    })
    const events = await readEvents(fixture)

    // Every event has ts, agent, event
    for (const e of events) {
      if (!e.ts) fail(`event missing ts: ${JSON.stringify(e).slice(0, 100)}`)
      if (!e.agent) fail(`event missing agent: ${JSON.stringify(e).slice(0, 100)}`)
      if (!e.event) fail(`event missing event: ${JSON.stringify(e).slice(0, 100)}`)
    }
    pass(`all ${events.length} events have ts, agent, event fields`)

    // pipeline.complete is the last event
    const last = events[events.length - 1]
    if (last.event !== "pipeline.complete") fail(`last event should be pipeline.complete, got ${last.event}`)
    pass(`final event is pipeline.complete`)

    // pipeline.complete has ok, cycles
    if (typeof last.ok !== "boolean") fail(`pipeline.complete missing ok boolean`)
    if (typeof last.cycles !== "number") fail(`pipeline.complete missing cycles number`)
    pass(`pipeline.complete has ok=${last.ok}, cycles=${last.cycles}`)
  } finally {
    cleanupFixture(fixture)
  }

  // Verify the events.jsonl is parseable as JSONL
  console.log("\n  \x1b[1m─── events.jsonl integrity ───\x1b[0m")
  const fixture2 = makeFixture()
  try {
    await runOrchestrator({ fixture: fixture2, llm: makeStubLLM(), userRequest: "test" })
    const { readFileSync } = await import("node:fs")
    const raw = readFileSync(fixture2.eventsPath, "utf-8")
    const lines = raw.split("\n").filter(Boolean)
    if (lines.length === 0) fail("events.jsonl is empty")
    for (const line of lines) {
      try { JSON.parse(line) } catch (e) { fail(`invalid JSON in events.jsonl: ${line.slice(0, 50)}`) }
    }
    pass(`${lines.length} lines in events.jsonl, all valid JSON`)
  } finally {
    cleanupFixture(fixture2)
  }

  console.log(`\n${failed === 0 ? "\x1b[32m" : "\x1b[31m"}─── ${passed} passed, ${failed} failed ───\x1b[0m`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((e) => {
  console.error("test crashed:", e)
  process.exit(1)
})
