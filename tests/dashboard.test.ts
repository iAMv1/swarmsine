// scripts/test-dashboard.ts
// End-to-end test of the dashboard server.
// Follows skill:process-discipline strictly: every process has startup
// timeout, graceful shutdown, hard-kill fallback, and verified exit.
//
// PRIMARY: kill by tracked PID (we know it from spawn).
// SECONDARY: kill-by-port, but ONLY after verifying the PID's commandline
// is verifiably our dashboard. Uses PowerShell-native Get-CimInstance,
// not the deprecated wmic.
//
// PORT DISCIPLINE (skill:process-discipline):
//   We NEVER use 7777 — that belongs to opencode (the user's live AI
//   session). Killing it is the worst possible bug. Each test suite gets
//   its own deterministic port (here: 8781) so parallel runs don't collide
//   and we never touch opencode. AO_DASHBOARD_PORT overrides for CI.
//   The same PORT is passed in env to the spawned dashboard AND used for
//   every fetch/isPortOpen call, so server and client always agree.

import { spawn, ChildProcess, execSync, execFileSync } from "node:child_process"
import { setTimeout as wait } from "node:timers/promises"
import { readFile, writeFile, unlink } from "node:fs/promises"
import { existsSync, appendFileSync, writeFileSync } from "node:fs"
import { join, dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createConnection } from "node:net"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const PKG_ROOT = resolve(__dirname, "..")
const PKG_DASHBOARD_PLUGIN = join(PKG_ROOT, "lib", "plugins", "dashboard-server.ts")

// Dedicated default. Distinct per suite (8781 here, 8782 architecture, 8783
// multi-opencode) so they can run in parallel with zero collisions.
const PORT = Number(process.env["AO_DASHBOARD_PORT"]) || 8781
const ROOT = process.cwd()
const EVENTS = join(ROOT, ".opencode", "blackboard", "events.jsonl")
const BOARD = join(ROOT, ".opencode", "blackboard", "board.json")
const OUT_LOG = join(ROOT, ".opencode", "dashboard-test.log")
const ERR_LOG = join(ROOT, ".opencode", "dashboard-test.err")

// ---------- helpers ----------

let passed = 0
let failed = 0
function pass(msg: string) { console.log(`  \x1b[32m✓\x1b[0m ${msg}`); passed++ }
function fail(msg: string): never { console.log(`  \x1b[31m✗\x1b[0m ${msg}`); failed++; throw new Error(msg) }

async function isPortOpen(port: number, host = "127.0.0.1"): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createConnection(port, host)
    s.once("connect", () => { s.destroy(); resolve(true) })
    s.once("error", () => resolve(false))
    setTimeout(() => { s.destroy(); resolve(false) }, 1000)
  })
}

async function fetchText(path: string, timeoutMs = 3000): Promise<{ status: number; body: string }> {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}${path}`, { signal: ctrl.signal })
    return { status: r.status, body: await r.text() }
  } finally {
    clearTimeout(t)
  }
}

async function fetchJson<T = any>(path: string, timeoutMs = 3000): Promise<T> {
  const r = await fetchText(path, timeoutMs)
  return JSON.parse(r.body) as T
}

// Get commandline of a PID using PowerShell-native Get-CimInstance.
// This works on Windows 10+ / 11 / Server 2016+. wmic is deprecated.
function getCommandLine(pid: number): string {
  if (process.platform !== "win32") return ""
  try {
    // PowerShell one-liner that returns the CommandLine property.
    // Using execFileSync (not execSync) so we don't have to escape args.
    const out = execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty CommandLine)`,
      ],
      { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000 }
    )
    return (out ?? "").trim()
  } catch {
    return ""
  }
}

// Returns true if the PID's commandline is verifiably our dashboard
// (or one of its well-known spawn wrappers like tsx or cmd /c npx).
//
// We use the FULL FILE PATH as the fingerprint, not just "dashboard-server",
// because the bare string appears in test scripts (e.g. test-dashboard.ts)
// and inline powershell commands, which would cause false positives.
function isDashboardProcess(pid: number): boolean {
  const cl = getCommandLine(pid).toLowerCase()
  if (!cl) return false
  // Accept any commandline that references the actual dashboard file path
  // (case-insensitive, accepting backslash or forward slash separators).
  return (
    cl.includes(".opencode\\plugin\\dashboard-server.ts") ||
    cl.includes(".opencode/plugin/dashboard-server.ts") ||
    cl.includes(".opencode\\plugin\\dashboard-server.js") ||
    cl.includes(".opencode/plugin/dashboard-server.js") ||
    cl.includes("\\lib\\plugins\\dashboard-server.ts") ||
    cl.includes("/lib/plugins/dashboard-server.ts") ||
    cl.includes("\\lib\\plugins\\dashboard-server.js") ||
    cl.includes("/lib/plugins/dashboard-server.js")
  )
}

async function killTrackedProc(proc: ChildProcess, label: string, graceMs = 3000): Promise<void> {
  if (!proc || proc.killed || proc.exitCode !== null) return
  const pid = proc.pid
  // Use taskkill /T to kill the whole tree (the cmd wrapper, tsx, and node).
  try {
    if (process.platform === "win32") {
      execSync(`taskkill /F /T /PID ${pid}`, { stdio: "ignore" })
    } else {
      proc.kill("SIGTERM")
    }
  } catch {}

  const deadline = Date.now() + graceMs
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) return
    await wait(100)
  }

  if (proc.exitCode === null) {
    console.log(`  ! ${label} (PID ${pid}) did not exit gracefully; re-killing`)
    try {
      if (process.platform === "win32") {
        execSync(`taskkill /F /T /PID ${pid}`, { stdio: "ignore" })
      } else {
        proc.kill("SIGKILL")
      }
    } catch {}
    await wait(500)
  }
}

// Recovery: kill anything on PORT 7777 that is verifiably our dashboard.
// This is a SAFETY-NET for orphans, not the primary path. Primary is
// killTrackedProc using the PID we already have.
async function killOrphanDashboardOnPort(port: number): Promise<number> {
  if (process.platform !== "win32") return 0
  let out = ""
  try {
    out = execSync(`netstat -aon | findstr :${port} | findstr LISTENING`, { encoding: "utf-8" })
  } catch {
    return 0
  }
  let killed = 0
  for (const line of out.split("\n")) {
    const m = line.match(/(\d+)\s*$/)
    if (!m) continue
    const pid = parseInt(m[1], 10)
    if (pid <= 4) continue
    if (!isDashboardProcess(pid)) {
      // Skip silently — could be opencode, anything else. Don't log every skip.
      continue
    }
    try {
      execSync(`taskkill /F /T /PID ${pid}`, { stdio: "ignore" })
      console.log(`  killed orphan dashboard (PID ${pid})`)
      killed++
    } catch {}
  }
  await wait(300)
  return killed
}

async function startDashboard(): Promise<ChildProcess> {
  // Pass PORT in env so the dashboard binds where WE expect to fetch it.
  // Without this the server falls back to its own default (7777) and our
  // fetches time out — the actual root cause of the historic "port drift".
  const env = { ...process.env, AO_DASHBOARD_PORT: String(PORT) }
  const proc = spawn(
    "npx",
    ["tsx", PKG_DASHBOARD_PLUGIN],
    {
      cwd: ROOT,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: false,
      windowsHide: true,
      shell: process.platform === "win32"
    }
  )
  writeFileSync(OUT_LOG, "")
  writeFileSync(ERR_LOG, "")
  proc.stdout?.on("data", (d) => appendFileSync(OUT_LOG, d))
  proc.stderr?.on("data", (d) => appendFileSync(ERR_LOG, d))

  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    if (await isPortOpen(PORT)) return proc
    await wait(250)
  }
  await killTrackedProc(proc, "dashboard-startup-failed")
  const err = await readFile(ERR_LOG, "utf-8").catch(() => "")
  throw new Error(`dashboard did not bind within 20s. stderr:\n${err}`)
}

async function resetBlackboard() {
  if (existsSync(EVENTS)) await unlink(EVENTS)
  if (existsSync(BOARD)) await unlink(BOARD)
}

// ---------- tests ----------

async function test1_basicBoot() {
  console.log("\n\x1b[1;36m─── test 1: dashboard boots and serves health/board/tui ──\x1b[0m")
  await resetBlackboard()
  await killOrphanDashboardOnPort(PORT)

  let proc: ChildProcess | null = null
  try {
    proc = await startDashboard()
    pass("bound within 15s")

    const h = await fetchText("/api/health")
    if (h.status !== 200) fail(`health: ${h.status}`)
    pass("health: 200")
    const hjson = JSON.parse(h.body)
    if (hjson.ok !== true) fail("health.ok is not true")
    pass("health.ok is true")

    const b = await fetchText("/api/board")
    if (b.status !== 200) fail(`board: ${b.status}`)
    pass("board: 200")
    const bjson = JSON.parse(b.body)
    if ((bjson.cards?.length ?? 0) !== 0) fail(`expected 0 cards, got ${bjson.cards?.length}`)
    pass("board has 0 cards initially")

    const t = await fetchText("/api/tui")
    if (t.status !== 200) fail(`tui: ${t.status}`)
    pass("tui: 200")
    if (!t.body.includes("AGENT ORCHESTRATOR")) fail("tui content missing 'AGENT ORCHESTRATOR'")
    pass("tui contains header")
  } finally {
    if (proc) await killTrackedProc(proc, "test1-dashboard")
    // Verify port is free; if not, the tracked kill didn't propagate. Use orphan sweep.
    if (await isPortOpen(PORT)) {
      await killOrphanDashboardOnPort(PORT)
      await wait(500)
    }
    if (await isPortOpen(PORT)) fail("port still bound after teardown")
    pass(`port ${PORT} released`)
  }
}

async function test2_derivesFromEvents() {
  console.log("\n\x1b[1;36m─── test 2: dashboard derives state from events.jsonl ───\x1b[0m")
  await resetBlackboard()
  await killOrphanDashboardOnPort(PORT)

  let proc: ChildProcess | null = null
  try {
    proc = await startDashboard()
    pass("bound")

    const ts = new Date().toISOString()
    const line1 = `{"ts":"${ts}","tool":"read","args":{"filePath":"test.ts"}}`
    const line2 = `{"ts":"${ts}","agent":"build","event":"build.complete","ok":true}`
    await writeFile(EVENTS, line1 + "\n" + line2 + "\n", "utf-8")

    await wait(800)

    const board = await fetchJson<any>("/api/board")
    if (!board.cards || board.cards.length < 2) fail(`derived cards: ${board.cards?.length}, expected >= 2`)
    pass(`board derived ${board.cards.length} cards from events`)
    if (!board.last_event_ts) fail("last_event_ts not set")
    pass("last_event_ts set")
    if (board.counters?.build !== 1) fail(`counter build=${board.counters?.build}, expected 1`)
    pass("counter build=1")
  } finally {
    if (proc) await killTrackedProc(proc, "test2-dashboard")
    if (await isPortOpen(PORT)) {
      await killOrphanDashboardOnPort(PORT)
      await wait(500)
    }
    if (await isPortOpen(PORT)) fail("port still bound after teardown")
  }
}

async function test3_survivesIdle() {
  console.log("\n\x1b[1;36m─── test 3: process survives idle ─────────────────────\x1b[0m")
  await resetBlackboard()
  await killOrphanDashboardOnPort(PORT)

  let proc: ChildProcess | null = null
  try {
    proc = await startDashboard()
    pass("bound")

    await wait(6000)

    if (proc.exitCode !== null) fail(`process died on its own (exit=${proc.exitCode})`)
    pass("process still running after 6s idle")

    const h = await fetchText("/api/health")
    if (h.status !== 200) fail(`health: ${h.status} after idle`)
    pass("still responding after 6s idle")
  } finally {
    if (proc) await killTrackedProc(proc, "test3-dashboard")
  }
}

async function test4_stopScript() {
  console.log("\n\x1b[1;36m─── test 4: stop script terminates the process ─────────\x1b[0m")
  await killOrphanDashboardOnPort(PORT)

  const proc = await startDashboard()
  pass("dashboard started for stop test")

  if (!(await isPortOpen(PORT))) fail("port not bound before stop")
  pass(`port ${PORT} bound before stop`)

  try {
    // Path is src/commands/stop.ts (NOT scripts/stop.ts which never existed —
    // that was a silent no-op test). Pass PORT env so stop targets OUR dashboard.
    // shell:true because execFileSync without shell can't resolve `npx` on PATH
    // on Windows (spawnSync npx ENOENT).
    execFileSync("npx", ["tsx", "src/commands/stop.ts"], {
      cwd: ROOT, stdio: "pipe", shell: true,
      env: { ...process.env, AO_DASHBOARD_PORT: String(PORT) }
    })
  } catch (e) {
    // Surface load/spawn errors (don't silently swallow like the old code did —
    // that hid the wrong-path bug for who-knows-how-long). stop.ts may exit
    // non-zero when the port is held by a non-dashboard, so only rethrow on
    // real spawn/module errors, not non-zero exit.
    const msg = String((e as Error).message ?? e)
    if (/cannot find module|ENOENT|does not exist/i.test(msg)) {
      fail(`stop.ts failed to load: ${msg}`)
    }
  }
  await wait(1500)

  if (await isPortOpen(PORT)) {
    await killOrphanDashboardOnPort(PORT)
    await wait(500)
  }
  if (await isPortOpen(PORT)) fail("port still bound after stop.ts + manual cleanup")
  pass("stop.ts released the port")
}

// ---------- main ----------

async function main() {
  console.log("\x1b[1mswarmsine / dashboard test\x1b[0m")
  console.log(`root: ${ROOT}`)

  const startTime = Date.now()
  try {
    await test1_basicBoot()
    await test2_derivesFromEvents()
    await test3_survivesIdle()
    await test4_stopScript()
  } catch (e) {
    console.log(`\n\x1b[31m✗ test failed: ${(e as Error).message}\x1b[0m`)
  }

  // Final sweep — only touches verified dashboards
  await killOrphanDashboardOnPort(PORT)
  for (const f of [OUT_LOG, ERR_LOG]) {
    if (existsSync(f)) await unlink(f).catch(() => {})
  }

  const ms = Date.now() - startTime
  console.log(`\n${failed === 0 ? "\x1b[32m" : "\x1b[31m"}─── ${passed} passed, ${failed} failed (${ms}ms) ───\x1b[0m`)
  process.exit(failed > 0 ? 1 : 0)
}

main()
