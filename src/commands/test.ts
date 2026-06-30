// src/commands/test.ts
// `ao test` — run the swarmsine test suite.
//
// This runs the PACKAGE'S own test suite (not the user's project tests).
// To run your project's tests, use `npm test` in your project.
//
// The package test suite validates all phases of the orchestrator:
// dashboard, architecture, OTel export, agents, swarm, skills, MCP, etc.

import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { join, dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const PKG_ROOT = resolve(__dirname, "..", "..")

const SUITES = [
  "tests/dashboard.test.ts",
  "tests/architecture.test.ts",
  "tests/orchestrator.test.ts",
  "tests/otel-export.test.ts",
  "tests/dashboard-derive.test.ts",
  "tests/agents.test.ts",
  "tests/swarm.test.ts",
  "tests/skill-runner.test.ts",
  "tests/mcp.test.ts",
  "tests/dashboard-actions.test.ts",
  "tests/llm-driver.test.ts",
]

export default async function test(args: string[]): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log("usage: ao test [suite]")
    console.log("")
    console.log("Run the swarmsine package test suite.")
    console.log("This tests the orchestrator itself, not your project.")
    console.log("")
    console.log("Options:")
    console.log("  --list     list available test suites")
    console.log("  <suite>    run a specific suite (e.g. agents, dashboard)")
    console.log("")
    console.log("Available suites:")
    for (const s of SUITES) {
      const name = s.replace("tests/", "").replace(".test.ts", "")
      console.log(`  ${name}`)
    }
    process.exit(0)
  }

  if (args.includes("--list") || args.includes("-l")) {
    for (const s of SUITES) {
      const name = s.replace("tests/", "").replace(".test.ts", "")
      console.log(name)
    }
    process.exit(0)
  }

  // Allow running a specific suite: `ao test agents`
  const suiteName = args.find((a) => !a.startsWith("-"))
  let suitesToRun = SUITES
  if (suiteName) {
    const match = SUITES.find((s) =>
      s.includes(suiteName) || s.replace("tests/", "").replace(".test.ts", "") === suiteName
    )
    if (!match) {
      console.error(`\x1b[31merror:\x1b[0m unknown suite: ${suiteName}`)
      console.error(`available: ${SUITES.map((s) => s.replace("tests/", "").replace(".test.ts", "")).join(", ")}`)
      process.exit(1)
    }
    suitesToRun = [match]
  }

  console.log("\x1b[1;36m─── swarmsine test suite ────────────────────────────────\x1b[0m")
  console.log(`\x1b[2mpkg: ${PKG_ROOT}\x1b[0m`)
  console.log("")

  let allPassed = true
  const results: { suite: string; passed: boolean; ms: number }[] = []

  for (const suite of suitesToRun) {
    const suitePath = join(PKG_ROOT, suite)
    if (!existsSync(suitePath)) {
      console.log(`\x1b[33m⚠\x1b[0m skipping missing suite: ${suite}`)
      continue
    }

    const name = suite.replace("tests/", "").replace(".test.ts", "")
    process.stdout.write(`  \x1b[2m${name}\x1b[0m ... `)
    const t0 = Date.now()

    const exitCode = await new Promise<number>((resolve) => {
      const proc = spawn("npx", ["tsx", suitePath], {
        cwd: PKG_ROOT,
        stdio: "inherit",
        shell: process.platform === "win32"
      })
      proc.on("exit", (code) => resolve(code ?? 1))
    })

    const ms = Date.now() - t0
    const ok = exitCode === 0
    if (!ok) allPassed = false
    results.push({ suite: name, passed: ok, ms })

    if (exitCode !== 0 && suitesToRun.length > 1) {
      console.log(`\x1b[31m✗ ${name} failed (exit ${exitCode})\x1b[0m`)
    }
  }

  console.log("")
  console.log("─────────────────────────────────────────────────────────")
  for (const r of results) {
    const icon = r.passed ? "\x1b[32m✓\x1b[0m" : "\x1b[31m✗\x1b[0m"
    console.log(`  ${icon} ${r.suite.padEnd(32)} ${r.ms}ms`)
  }
  const passed = results.filter((r) => r.passed).length
  const failed = results.filter((r) => !r.passed).length
  console.log("")
  if (allPassed) {
    console.log(`\x1b[32m✓ all ${passed} suite(s) passed\x1b[0m`)
  } else {
    console.log(`\x1b[31m✗ ${failed} suite(s) failed, ${passed} passed\x1b[0m`)
  }

  process.exit(allPassed ? 0 : 1)
}
