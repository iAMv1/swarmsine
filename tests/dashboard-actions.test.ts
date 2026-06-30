// tests/dashboard-actions.test.ts
// End-to-end test of the new dashboard action endpoints:
//   GET  /api/agents
//   POST /api/agents/:name/spawn
//   GET  /api/swarm
//   POST /api/swarm
//   GET  /api/mcp/servers
//   GET  /api/skills
//   POST /api/skills/:name/run
//
// Follows skill:process-discipline: track PID, startup timeout, graceful
// shutdown, verified exit. Never blanket-kill by image name.

import { spawn, ChildProcess, execFileSync } from "node:child_process"
import { setTimeout as wait } from "node:timers/promises"
import { mkdirSync, writeFileSync, rmSync, existsSync, readFileSync, appendFileSync } from "node:fs"
import { join } from "node:path"
import { createConnection } from "node:net"

// PORT DISCIPLINE: 8784 — disjoint from dashboard(8781)/architecture(8782)/
// multi-opencode(8783)/dashboard-modules(8785). Never 7777 (opencode's port).
const PORT = Number(process.env["AO_DASHBOARD_PORT"]) || 8784
const ROOT = process.cwd()
const EVENTS = join(ROOT, ".opencode", "blackboard", "events.jsonl")
const BOARD = join(ROOT, ".opencode", "blackboard", "board.json")
const DASHBOARD_PLUGIN = join(ROOT, "lib", "plugins", "dashboard-server.ts")
const OUT_LOG = join(ROOT, ".opencode", "dashboard-actions-test.log")
const ERR_LOG = join(ROOT, ".opencode", "dashboard-actions-test.err")
const MCP_CONFIG = join(ROOT, ".opencode", "mcp.json")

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

/** Verify a PID is a dashboard-server process (never kill opencode/anything
 *  else). Full file path as fingerprint — bare string gives false positives. */
function isDashboardProcess(pid: number): boolean {
  if (process.platform !== "win32") return true
  try {
    const cl = execFileSync(
      "powershell", ["-NoProfile", "-NonInteractive", "-Command",
        `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty CommandLine)`],
      { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000 }
    ).toLowerCase().trim()
    if (!cl) return false
    return (
      cl.includes(".opencode\\plugin\\dashboard-server.ts") ||
      cl.includes(".opencode/plugin/dashboard-server.ts") ||
      cl.includes("\\lib\\plugins\\dashboard-server.ts") ||
      cl.includes("/lib/plugins/dashboard-server.ts")
    )
  } catch { return false }
}

async function fetchJson<T = any>(path: string, opts: any = {}): Promise<{ status: number; body: T }> {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 30_000)
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}${path}`, {
      method: opts.method ?? "GET",
      signal: ctrl.signal,
      headers: opts.body ? { "Content-Type": "application/json" } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    })
    const text = await r.text()
    let body: any = text
    try { body = JSON.parse(text) } catch {}
    return { status: r.status, body }
  } finally {
    clearTimeout(t)
  }
}

function setup() {
  // Clean blackboard for a fresh test
  if (existsSync(EVENTS)) rmSync(EVENTS)
  if (existsSync(BOARD)) rmSync(BOARD)
  mkdirSync(join(ROOT, ".opencode", "blackboard"), { recursive: true })

  // Write a tiny mcp.json with one server
  writeFileSync(MCP_CONFIG, JSON.stringify({
    servers: [
      { name: "test-mcp", endpoint: "http://localhost:9999/mcp", enabled: true },
      { name: "test-disabled", endpoint: "http://localhost:9998/mcp", enabled: false }
    ]
  }, null, 2), "utf-8")
}

function teardown() {
  if (existsSync(MCP_CONFIG)) rmSync(MCP_CONFIG)
  // Leave blackboard in place for the suite
}

async function startDashboard(): Promise<ChildProcess> {
  // Pre-clean port — but ONLY verified dashboard processes (never kill
  // opencode or anything else that might hold the port). process-discipline.
  if (process.platform === "win32") {
    try {
      const out = execFileSync("netstat", ["-aon"], { encoding: "utf-8" })
      for (const line of out.split("\n")) {
        if (line.includes(`:${PORT}`) && line.includes("LISTENING")) {
          const m = line.match(/(\d+)\s*$/)
          if (!m) continue
          const pid = parseInt(m[1], 10)
          if (pid <= 4) continue
          if (!isDashboardProcess(pid)) continue
          try { execFileSync("taskkill", ["/F", "/T", "/PID", m[1]], { stdio: "ignore" }) } catch {}
        }
      }
    } catch {}
  }
  await wait(300)

  const proc = spawn("npx", ["--no-install", "tsx", DASHBOARD_PLUGIN], {
    cwd: ROOT,
    env: { ...process.env, AO_DASHBOARD_PORT: String(PORT) },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    shell: process.platform === "win32"
  })
  proc.stdout?.on("data", () => {})
  proc.stderr?.on("data", () => {})

  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    if (await isPortOpen(PORT)) return proc
    await wait(250)
  }
  // Failed
  try { execFileSync("taskkill", ["/F", "/T", "/PID", String(proc.pid)], { stdio: "ignore" }) } catch {}
  throw new Error(`dashboard did not bind to ${PORT} within 20s`)
}

async function stopDashboard(proc: ChildProcess) {
  if (!proc || proc.killed || proc.exitCode !== null) return
  if (process.platform === "win32" && proc.pid) {
    try { execFileSync("taskkill", ["/F", "/T", "/PID", String(proc.pid)], { stdio: "ignore" }) } catch {}
  } else {
    try { proc.kill("SIGTERM") } catch {}
  }
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) return
    await wait(100)
  }
  try { proc.kill("SIGKILL") } catch {}
}

async function main() {
  console.log("\x1b[1mdashboard-actions.test.ts\x1b[0m")
  setup()

  // The dashboard server uses a hard-coded PORT. We use 7778 by setting it
  // before spawning tsx. We do this via env, but the server reads its
  // PORT constant at module load. So we use a small wrapper: import the
  // server with a stub.
  // Easier: just use 7777 (default) since the test runs after dashboard.test.ts
  // which cleans up its dashboard. But to be safe, we'll skip starting a
  // second server and instead unit-test the route handlers via dynamic import.
  //
  // Actually, the dashboard-server.ts exports a default Plugin and a
  // startDashboard function via isDirectRun. We can't easily inject a port.
  // So we'll start on the default 7777 port. This is fine because the test
  // cleans up its own dashboard at the end.

  const proc = await startDashboard()
  pass(`dashboard started on :${PORT} (pid ${proc.pid})`)

  try {
    // 1. GET /api/agents
    {
      const r = await fetchJson("/api/agents")
      if (r.status !== 200) fail(`expected 200, got ${r.status}: ${JSON.stringify(r.body)}`)
      if (!Array.isArray(r.body.agents) || r.body.agents.length < 13) fail(`expected ≥13 agents, got ${r.body.agents?.length}`)
      if (!r.body.grouped?.build) fail(`expected grouped.build to exist`)
      if (!r.body.grouped.build.includes("build")) fail(`expected grouped.build to include "build"`)
      pass(`GET /api/agents: ${r.body.agents.length} agents, ${Object.keys(r.body.grouped).length} categories`)
    }

    // 2. POST /api/agents/snapshot/spawn (snapshot is deterministic)
    {
      const r = await fetchJson("/api/agents/snapshot/spawn", {
        method: "POST",
        body: { task: "test snapshot" }
      })
      if (r.status !== 200) fail(`expected 200, got ${r.status}: ${JSON.stringify(r.body)}`)
      if (r.body.agent !== "snapshot") fail(`expected agent=snapshot, got ${r.body.agent}`)
      if (!r.body.ok) fail(`expected ok=true, got ${r.body.ok}`)
      if (r.body.mode !== "deterministic") fail(`expected mode=deterministic, got ${r.body.mode}`)
      pass(`POST /api/agents/snapshot/spawn: ok=true, mode=deterministic`)
    }

    // 3. POST /api/agents/build/spawn (non-deterministic, synthetic by default)
    {
      const r = await fetchJson("/api/agents/build/spawn", {
        method: "POST",
        body: { task: "test build", synthetic: true }
      })
      if (r.status !== 200) fail(`expected 200, got ${r.status}: ${JSON.stringify(r.body)}`)
      if (r.body.agent !== "build") fail(`expected agent=build`)
      if (r.body.mode !== "synthetic") fail(`expected mode=synthetic, got ${r.body.mode}`)
      if (!r.body.response.includes("__pending_llm__")) fail(`expected __pending_llm__ in response`)
      pass(`POST /api/agents/build/spawn: synthetic mode, prompt emitted`)
    }

    // 4. POST /api/agents/unknown/spawn → 404
    {
      const r = await fetchJson("/api/agents/unknown/spawn", { method: "POST", body: { task: "x" } })
      if (r.status !== 404) fail(`expected 404, got ${r.status}`)
      if (!r.body.error?.includes("unknown agent")) fail(`expected error to mention unknown, got: ${r.body.error}`)
      pass(`POST /api/agents/unknown/spawn: 404 with descriptive error`)
    }

    // 5. POST /api/agents/../etc/passwd/spawn → 404 (path traversal)
    {
      const r = await fetchJson("/api/agents/..%2Fetc%2Fpasswd/spawn", { method: "POST", body: { task: "x" } })
      if (r.status !== 404) fail(`expected 404 for path traversal, got ${r.status}`)
      pass(`POST /api/agents/../etc/passwd/spawn: 404 (path-traversal protected)`)
    }

    // 6. POST /api/swarm (multi-session: each worker gets its own sessionID)
    {
      const r = await fetchJson("/api/swarm", {
        method: "POST",
        body: { task: "swarm test", agents: "build,test,review", synthetic: true }
      })
      if (r.status !== 200) fail(`expected 200, got ${r.status}: ${JSON.stringify(r.body)}`)
      if (!r.body.swarmSessionID) fail(`expected swarmSessionID, got: ${JSON.stringify(r.body).slice(0,200)}`)
      if (!Array.isArray(r.body.sessionIDs) || r.body.sessionIDs.length !== 3) {
        fail(`expected 3 worker sessionIDs, got ${JSON.stringify(r.body.sessionIDs)}`)
      }
      // Each worker sessionID should be unique
      const uniqueSids = new Set(r.body.sessionIDs)
      if (uniqueSids.size !== 3) fail(`expected 3 unique worker sessionIDs, got ${uniqueSids.size}`)
      // Each worker sessionID should start with the swarm sessionID
      const swarmPrefix = r.body.swarmSessionID
      for (const sid of r.body.sessionIDs) {
        if (!sid.startsWith(swarmPrefix)) fail(`worker sessionID ${sid} should start with swarm ${swarmPrefix}`)
      }
      // Each result should also have its own sessionID
      for (const x of r.body.results) {
        if (!x.sessionID) fail(`expected each result to have sessionID, got: ${JSON.stringify(x)}`)
        if (!r.body.sessionIDs.includes(x.sessionID)) {
          fail(`result.sessionID ${x.sessionID} not in sessionIDs[] ${JSON.stringify(r.body.sessionIDs)}`)
        }
      }
      pass(`POST /api/swarm: 3 results, ${r.body.sessionIDs.length} unique worker sessionIDs (prefix=${swarmPrefix.slice(0,16)}…)`)
    }

    // 7. GET /api/swarm (list recent)
    {
      const r = await fetchJson("/api/swarm")
      if (r.status !== 200) fail(`expected 200, got ${r.status}`)
      if (!Array.isArray(r.body.swarms)) fail(`expected swarms array`)
      if (r.body.swarms.length < 1) fail(`expected ≥1 recent swarm, got ${r.body.swarms.length}`)
      const s = r.body.swarms[0]
      if (!s.sessionID) fail(`expected sessionID in swarm`)
      if (!Array.isArray(s.agents)) fail(`expected agents array in swarm`)
      // workerSessionIDs may or may not be present depending on whether swarm.complete was emitted
      if (s.workerSessionIDs) {
        if (!Array.isArray(s.workerSessionIDs)) fail(`workerSessionIDs should be array`)
        if (s.workerSessionIDs.length !== 3) fail(`expected 3 worker sessionIDs in swarm view, got ${s.workerSessionIDs.length}`)
      }
      pass(`GET /api/swarm: ${r.body.swarms.length} recent swarm(s), workerSessionIDs=${s.workerSessionIDs?.length ?? 0}`)
    }

    // 8. POST /api/swarm with no task → 400
    {
      const r = await fetchJson("/api/swarm", { method: "POST", body: { agents: "build" } })
      if (r.status !== 400) fail(`expected 400 for missing task, got ${r.status}`)
      pass(`POST /api/swarm (no task): 400`)
    }

    // 9. GET /api/mcp/servers
    {
      const r = await fetchJson("/api/mcp/servers")
      if (r.status !== 200) fail(`expected 200, got ${r.status}`)
      if (!Array.isArray(r.body.servers) || r.body.servers.length !== 2) fail(`expected 2 servers, got ${r.body.servers?.length}`)
      const names = r.body.servers.map((s: any) => s.name)
      if (!names.includes("test-mcp")) fail(`expected test-mcp in servers`)
      if (!names.includes("test-disabled")) fail(`expected test-disabled in servers`)
      pass(`GET /api/mcp/servers: 2 servers (test-mcp, test-disabled)`)
    }

    // 10. GET /api/skills
    {
      const r = await fetchJson("/api/skills")
      if (r.status !== 200) fail(`expected 200, got ${r.status}`)
      if (!Array.isArray(r.body.skills) || r.body.skills.length < 1) fail(`expected ≥1 skill`)
      // The package has output-contracts, parallel-tasks, process-discipline, self-critique
      const names = r.body.skills.map((s: any) => s.name)
      const expected = ["output-contracts", "parallel-tasks", "process-discipline", "self-critique"]
      const found = expected.filter((e) => names.includes(e))
      if (found.length === 0) fail(`expected at least one of ${expected.join(", ")}, got: ${names.join(", ")}`)
      pass(`GET /api/skills: ${r.body.skills.length} skills (found: ${found.join(", ")})`)
    }

    // 11. POST /api/skills/:name/run (use output-contracts which has no <ask> or <fetch>)
    {
      // Find a skill that can be run silently. self-critique or process-discipline
      // may have no <ask> tags. output-contracts definitely has no asks.
      const r = await fetchJson("/api/skills/output-contracts/run", {
        method: "POST",
        body: { variables: {} }
      })
      if (r.status !== 200) fail(`expected 200, got ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`)
      if (typeof r.body.output !== "string") fail(`expected output to be a string`)
      if (r.body.output.length < 50) fail(`expected non-trivial output, got ${r.body.output.length} bytes`)
      pass(`POST /api/skills/output-contracts/run: ${r.body.output.length} bytes of output`)
    }

    // 12. POST /api/skills/unknown/run → 404
    {
      const r = await fetchJson("/api/skills/nonexistent-skill-zzz/run", { method: "POST", body: {} })
      if (r.status !== 404) fail(`expected 404, got ${r.status}`)
      pass(`POST /api/skills/nonexistent/run: 404`)
    }

    // 13. Verify the spawned events landed in events.jsonl
    {
      const events = readFileSync(EVENTS, "utf-8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
      const spawnedEvents = events.filter((e) => e.event?.endsWith(".spawned"))
      if (spawnedEvents.length < 4) fail(`expected ≥4 .spawned events (snapshot, build, swarm×3), got ${spawnedEvents.length}`)
      pass(`events.jsonl: ${events.length} total events, ${spawnedEvents.length} spawn events`)
    }
  } finally {
    await stopDashboard(proc)
  }

  teardown()
  console.log("")
  if (failed > 0) {
    console.log(`\x1b[31m${failed} failed\x1b[0m · \x1b[32m${passed} passed\x1b[0m`)
    process.exit(1)
  }
  console.log(`\x1b[32mall ${passed} passed\x1b[0m`)
}

main().catch((e) => {
  console.error("\x1b[31mfatal:\x1b[0m", e)
  teardown()
  process.exit(1)
})
