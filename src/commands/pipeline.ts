// src/commands/pipeline.ts
// `ao pipeline [description]` — fully deterministic pipeline, no LLM.
//
// This is Layer 1 of the architecture: the system always works, even
// without any AI. It runs:
//   1. spec        → reads or generates a spec from a description
//   2. build       → runs the build command (or a script from the spec)
//   3. test        → runs the test command, captures pass/fail
//   4. verify      → runs deterministic invariant + security checks (regex)
//   5. snapshot    → takes a content-addressed snapshot
//   6. pipeline.complete → emits the final event
//
// Every step emits a *.complete event to .opencode/blackboard/events.jsonl
// with the SAME schema as the LLM-driven agents would. The dashboard,
// postmortem, ledger, consolidator, escalation all work without any change.
//
// In a project with the AI agents wired in (Layer 2), this pipeline is
// the deterministic fallback — the same events flow, the same UI shows
// the same state. The user can choose: run the LLM agents when they
// have a model, or run `ao pipeline` when they don't.

import { spawn, ChildProcess } from "node:child_process"
import { readFile, writeFile, mkdir, stat } from "node:fs/promises"
import { existsSync, readdirSync } from "node:fs"
import { join, dirname, relative, resolve, basename } from "node:path"
import { fileURLToPath } from "node:url"

import {
  ROOT, BB, EVENTS, BOARD, SPECS, SNAPSHOTS,
  emit, ensureBoard, sha256,
  listScannableFiles, runInvariantCheck, runSecurityCheck,
  InvariantViolation
} from "./pipeline-internals.js"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const PKG_ROOT = resolve(__dirname, "..", "..")

// ---------- step 1: spec ----------

async function ensureSpec(description?: string): Promise<string> {
  const ts = Date.now()
  const id = `pipeline-${ts}`

  if (description) {
    const spec = `# Pipeline spec: ${id}

**Date**: ${new Date().toISOString()}
**Mode**: deterministic
**Tier**: T1

## Goal

${description}

## Acceptance criteria

- Tests pass
- No invariant violations
- No security issues
- Snapshot taken
`
    const specPath = join(SPECS, `${id}.md`)
    await writeFile(specPath, spec, "utf-8")
    await emit({ agent: "spec-writer", event: "spec.complete", id, mode: "deterministic", tier: 1, ok: true })
    return specPath
  }

  if (!existsSync(SPECS)) return ""
  const files = readdirSync(SPECS)
  const mdFiles = files.filter((f) => f.endsWith(".md"))
  if (mdFiles.length === 0) return ""
  mdFiles.sort()
  return join(SPECS, mdFiles[mdFiles.length - 1])
}

// ---------- step 2: build ----------

interface BuildResult {
  ok: boolean
  artifacts: string[]
  durationMs: number
  error?: string
  summary?: string
}

async function detectBuildCommand(): Promise<string | null> {
  const candidates = ["package.json", "pyproject.toml", "Cargo.toml", "Makefile", "go.mod"]
  for (const f of candidates) {
    const p = join(ROOT, f)
    if (!existsSync(p)) continue
    if (f === "package.json") {
      try {
        const pkg = JSON.parse(await readFile(p, "utf-8"))
        if (pkg.scripts?.build) return "npm run build"
        if (pkg.scripts?.prepare) return "npm run prepare"
      } catch {}
    }
  }
  return null
}

async function runBuild(specPath: string): Promise<BuildResult> {
  const start = Date.now()
  const cmd = await detectBuildCommand()
  if (!cmd) {
    const duration = Date.now() - start
    await emit({
      agent: "build",
      event: "build.complete",
      artifacts: [specPath],
      summary: "no build command detected (no-op)",
      tier: 0,
      ok: true,
      mode: "deterministic"
    })
    return { ok: true, artifacts: [specPath], durationMs: duration }
  }

  return new Promise((resolve) => {
    const proc = spawn(cmd, { cwd: ROOT, shell: true, stdio: "ignore" })
    const timeout = setTimeout(() => {
      try { proc.kill("SIGKILL") } catch {}
    }, 60_000)
    proc.on("exit", async (code) => {
      clearTimeout(timeout)
      const duration = Date.now() - start
      const ok = code === 0
      await emit({
        agent: "build",
        event: "build.complete",
        artifacts: [specPath],
        summary: `${cmd} → exit ${code}`,
        tier: 1,
        ok,
        mode: "deterministic"
      })
      resolve({ ok, artifacts: [specPath], durationMs: duration, error: ok ? undefined : `exit ${code}` })
    })
  })
}

// ---------- step 3: test ----------

interface TestResult {
  ok: boolean
  passed: number
  failed: number
  durationMs: number
  output: string
}

async function detectTestCommand(): Promise<string | null> {
  const candidates = ["package.json", "pyproject.toml", "Cargo.toml", "Makefile", "go.mod"]
  for (const f of candidates) {
    const p = join(ROOT, f)
    if (!existsSync(p)) continue
    if (f === "package.json") {
      try {
        const pkg = JSON.parse(await readFile(p, "utf-8"))
        if (pkg.scripts?.test) return "npm test"
      } catch {}
    }
    if (f === "Makefile") {
      try {
        const content = await readFile(p, "utf-8")
        if (content.match(/^test:/m)) return "make test"
      } catch {}
    }
  }
  return null
}

async function runTest(): Promise<TestResult> {
  const cmd = await detectTestCommand()
  const start = Date.now()
  if (!cmd) {
    await emit({
      agent: "test",
      event: "test.complete",
      passed: 0,
      failed: 0,
      skipped: 0,
      details: "no test command found",
      tier: 0,
      ok: true,
      mode: "deterministic"
    })
    return { ok: true, passed: 0, failed: 0, durationMs: Date.now() - start, output: "no test command" }
  }

  return new Promise((resolve) => {
    let stdout = ""
    let stderr = ""
    const proc = spawn(cmd, { cwd: ROOT, shell: true, stdio: ["ignore", "pipe", "pipe"] })
    proc.stdout?.on("data", (d) => { stdout += d.toString() })
    proc.stderr?.on("data", (d) => { stderr += d.toString() })
    const timeout = setTimeout(() => {
      try { proc.kill("SIGKILL") } catch {}
    }, 120_000)
    proc.on("exit", async (code) => {
      clearTimeout(timeout)
      const duration = Date.now() - start
      const output = stdout + stderr
      const passedMatch = output.match(/(\d+)\s+pass(?:ed|ing)?/i)
      const failedMatch = output.match(/(\d+)\s+fail(?:ed|ing)?/i)
      const passed = passedMatch ? parseInt(passedMatch[1], 10) : code === 0 ? 1 : 0
      const failed = failedMatch ? parseInt(failedMatch[1], 10) : code !== 0 ? 1 : 0
      const ok = code === 0 && failed === 0
      await emit({
        agent: "test",
        event: "test.complete",
        passed,
        failed,
        details: output.slice(-500),
        tier: 1,
        ok,
        mode: "deterministic"
      })
      resolve({ ok, passed, failed, durationMs: duration, output })
    })
  })
}

// ---------- step 5: snapshot ----------

async function takeSnapshot(scope: "files" | "full"): Promise<{ id: string; files: number; bytes: number }> {
  const ts = new Date().toISOString()
  const id = `snap-${Date.now()}`
  const filesToScan: string[] = scope === "full" ? await listScannableFiles() : []
  const snap: any = { id, ts, scope, files: {}, total_files: 0, total_size: 0 }
  let totalSize = 0
  for (const f of filesToScan) {
    const abs = join(ROOT, f)
    try {
      const st = await stat(abs)
      const hash = await sha256(abs)
      snap.files[f] = { sha256: hash, size: st.size, mtime: ts }
      totalSize += st.size
    } catch {}
  }
  snap.total_files = Object.keys(snap.files).length
  snap.total_size = totalSize
  await writeFile(join(SNAPSHOTS, `${id}.json`), JSON.stringify(snap, null, 2), "utf-8")
  await emit({
    agent: "snapshot",
    event: "snapshot.complete",
    id,
    scope,
    files: snap.total_files,
    bytes: snap.total_size,
    tier: 1,
    ok: true,
    mode: "deterministic"
  })
  return { id, files: snap.total_files, bytes: totalSize }
}

// ---------- main ----------

export default async function pipeline(args: string[]): Promise<void> {
  let description: string | undefined
  let scope: "files" | "full" = "full"
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === "--scope" || a === "-s") {
      scope = (args[++i] as "files" | "full") ?? "full"
    } else if (a === "--help" || a === "-h") {
      console.log("usage: ao pipeline [description] [--scope files|full]")
      console.log("")
      console.log("Runs the deterministic pipeline. No AI, no API key, no opencode needed.")
      console.log("Emits the same *.complete events as the LLM agents would.")
      console.log("Writes to .opencode/blackboard/events.jsonl.")
      process.exit(0)
    } else if (!a.startsWith("-")) {
      description = args.slice(i).join(" ")
      break
    }
  }

  await ensureBoard()

  console.log(`\x1b[1;36m─── deterministic pipeline (no AI) ───\x1b[0m`)
  console.log(`\x1b[2mroot: ${ROOT}\x1b[0m`)
  console.log("")

  const startTotal = Date.now()
  let allOk = true

  const specPath = await ensureSpec(description)
  if (!specPath) {
    console.log(`\x1b[31m✗\x1b[0m no spec found and no description given`)
    console.log(`\x1b[2m  write a spec to .opencode/blackboard/specs/*.md or pass a description\x1b[0m`)
    process.exit(1)
  }
  console.log(`\x1b[32m✓\x1b[0m spec: ${relative(ROOT, specPath).replace(/\\/g, "/")}`)

  const build = await runBuild(specPath)
  if (!build.ok) { allOk = false }
  console.log(`${build.ok ? "\x1b[32m✓\x1b[0m" : "\x1b[31m✗\x1b[0m"} build: ${build.summary || "ok"} (${build.durationMs}ms)`)

  const test = await runTest()
  if (!test.ok) { allOk = false }
  console.log(`${test.ok ? "\x1b[32m✓\x1b[0m" : "\x1b[31m✗\x1b[0m"} test: ${test.passed} passed, ${test.failed} failed (${test.durationMs}ms)`)

  const inv = await runInvariantCheck()
  if (!inv.ok) { allOk = false }
  console.log(`${inv.ok ? "\x1b[32m✓\x1b[0m" : "\x1b[31m✗\x1b[0m"} invariant: ${inv.violations.length} violations across ${inv.files} files`)

  const sec = await runSecurityCheck()
  if (!sec.ok) { allOk = false }
  console.log(`${sec.ok ? "\x1b[32m✓\x1b[0m" : "\x1b[31m✗\x1b[0m"} security: ${sec.issues.length} issues across ${sec.files} files`)

  const snap = await takeSnapshot(scope)
  console.log(`\x1b[32m✓\x1b[0m snapshot: ${snap.id} (${snap.files} files, ${snap.bytes} bytes)`)

  await emit({
    agent: "orchestrator",
    event: "pipeline.complete",
    spec: basename(specPath),
    ok: allOk,
    cycles: 1,
    mode: "deterministic",
    summary: allOk
      ? "all checks passed"
      : `failed: ${[build.ok, test.ok, inv.ok, sec.ok].filter((x) => !x).length} of 4 stages`
  })

  const totalMs = Date.now() - startTotal
  console.log("")
  console.log(allOk
    ? `\x1b[32m✓ pipeline complete (${totalMs}ms) — no AI was used\x1b[0m`
    : `\x1b[31m✗ pipeline finished with failures (${totalMs}ms)\x1b[0m`)
  console.log(`\x1b[2m  events written to: ${relative(process.cwd(), EVENTS) || ".opencode/blackboard/events.jsonl"}\x1b[0m`)
  console.log(`\x1b[2m  dashboard sees this in real-time at http://127.0.0.1:7777\x1b[0m`)

  process.exit(allOk ? 0 : 1)
}
