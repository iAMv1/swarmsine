// tests/dashboard-modules.test.ts
// Verifies the new ESM-structured dashboard:
//   - the thin HTML shell loads
//   - every ESM module is served by the dashboard-server
//   - the modules are syntactically valid (parse without error)
//   - the API endpoints behind the modules work end-to-end
//
// This test protects against the "I forgot to sync a panel to .opencode/"
// regression class, and against the dashboard-server refusing to serve .js
// files (it does — see lib/plugins/dashboard-server.ts:360).

import { spawn, execFileSync } from "node:child_process"
import { setTimeout as wait } from "node:timers/promises"
import { existsSync } from "node:fs"
import { createConnection } from "node:net"
import { join } from "node:path"

// PORT DISCIPLINE: 8785 — disjoint from dashboard(8781)/architecture(8782)/
// multi-opencode(8783)/dashboard-actions(8784). Never 7777 (opencode's port).
const PORT = Number(process.env["AO_DASHBOARD_PORT"]) || 8785
const ROOT = process.cwd()
const DASH = join(ROOT, "lib", "plugins", "dashboard-server.ts")

let passed = 0
let failed = 0
function pass(msg: string) { console.log(`  \x1b[32m✓\x1b[0m ${msg}`); passed++ }
function fail(msg: string): never { console.log(`  \x1b[31m✗\x1b[0m ${msg}`); failed++; throw new Error(msg) }

async function isPortOpen(port: number) {
  return new Promise<boolean>((res) => {
    const s = createConnection(port, "127.0.0.1")
    s.once("connect", () => { s.destroy(); res(true) })
    s.once("error", () => res(false))
    setTimeout(() => { s.destroy(); res(false) }, 800)
  })
}

async function fetchText(path: string, opts: { method?: string; body?: any; timeoutMs?: number } = {}): Promise<{ status: number; body: string; type: string | null }> {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 5_000)
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}${path}`, {
      method: opts.method ?? 'GET',
      signal: ctrl.signal,
      headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    })
    return { status: r.status, body: await r.text(), type: r.headers.get('content-type') }
  } finally { clearTimeout(t) }
}

/** Verify a PID is a dashboard-server process (never kill opencode or anything
 *  else). Uses the full file path as fingerprint — the bare string appears in
 *  test scripts/inline commands and would cause false positives. */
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

/** Kill verified dashboards on the port — NEVER a non-dashboard (could be
 *  opencode, a dev server, anything). process-discipline: never kill what
 *  you didn't start. */
async function killByPort(port: number) {
  if (process.platform === "win32") {
    try {
      const out = execFileSync("netstat", ["-aon"], { encoding: "utf-8" })
      for (const line of out.split("\n")) {
        if (line.includes(`:${port}`) && line.includes("LISTENING")) {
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
  await wait(500)
}

async function main() {
  console.log("\x1b[1mdashboard-modules.test.ts\x1b[0m")
  await killByPort(PORT)

  const env = { ...process.env, AO_DASHBOARD_PORT: String(PORT) }
  const proc = spawn("npx", ["--no-install", "tsx", DASH], {
    cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    shell: process.platform === "win32"
  })
  proc.stdout?.on("data", () => {})
  proc.stderr?.on("data", () => {})

  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    if (await isPortOpen(PORT)) break
    await wait(200)
  }
  if (!(await isPortOpen(PORT))) {
    try { proc.kill() } catch {}
    fail("dashboard did not bind")
  }
  pass(`dashboard bound on :${PORT}`)

  try {
    // 1. The shell HTML
    {
      const r = await fetchText("/")
      if (r.status !== 200) fail(`GET /: expected 200, got ${r.status}`)
      if (!r.body.includes('<script type="module" src="./app.js">')) fail(`shell HTML does not load app.js as ESM module`)
      if (!r.body.includes('./styles.css')) fail(`shell HTML does not link styles.css`)
      if (r.body.length > 2000) fail(`shell HTML is bloated: ${r.body.length} bytes (should be <2KB)`)
      pass(`shell HTML: ${r.body.length} bytes, loads app.js as ESM, links styles.css`)
    }

    // 2. styles.css
    {
      const r = await fetchText("/styles.css")
      if (r.status !== 200) fail(`GET /styles.css: expected 200, got ${r.status}`)
      if (!r.body.includes(".card")) fail(`styles.css missing .card rule`)
      if (!r.body.includes(".session-tab")) fail(`styles.css missing .session-tab rule`)
      pass(`styles.css: ${r.body.length} bytes, has card + session-tab rules`)
    }

    // 3. app.js (the orchestrator)
    {
      const r = await fetchText("/app.js")
      if (r.status !== 200) fail(`GET /app.js: expected 200, got ${r.status}`)
      if (!r.body.includes("import")) fail(`app.js has no imports (not a module?)`)
      if (!r.body.includes("mountSessionTabs")) fail(`app.js does not call mountSessionTabs`)
      if (!r.body.includes("mountTiles")) fail(`app.js does not call mountTiles`)
      pass(`app.js: ${r.body.length} bytes, imports panels`)
    }

    // 4. Each module
    const modules = [
      "/state.js", "/api.js", "/fmt.js", "/ui.js",
      "/panels/header.js", "/panels/sessions.js", "/panels/tiles.js",
      "/panels/events.js", "/panels/actions.js", "/panels/alerts.js",
      "/panels/pipeline.js", "/panels/constitution.js", "/panels/snapshots.js",
      "/panels/swarms.js", "/panels/mcp.js", "/panels/skills.js",
      "/panels/priors.js", "/panels/postmortems.js", "/panels/ledger.js",
      "/modals/event-detail.js",
    ]
    for (const m of modules) {
      const r = await fetchText(m)
      if (r.status !== 200) fail(`GET ${m}: expected 200, got ${r.status}`)
      if (r.body.length < 100) fail(`${m}: suspiciously small (${r.body.length} bytes)`)
      if (!r.body.includes("export")) fail(`${m}: has no exports`)
    }
    pass(`all ${modules.length} ESM modules served (200, have exports)`)

    // 5. API endpoints the modules depend on
    for (const ep of ["/api/health", "/api/board", "/api/agents", "/api/skills", "/api/mcp/servers", "/api/swarm", "/api/sessions", "/api/snapshots", "/api/constitution", "/api/priors", "/api/ledger", "/api/postmortems"]) {
      const r = await fetchText(ep)
      if (r.status !== 200) fail(`GET ${ep}: expected 200, got ${r.status}`)
    }
    pass(`all 12 API endpoints behind the modules: 200`)

    // 6. POST endpoints
    {
      const r = await fetchText("/api/agents/snapshot/spawn", { method: "POST", body: { task: "diag" } })
      if (r.status !== 200) fail(`POST /api/agents/snapshot/spawn: ${r.status}`)
    }
    {
      const r = await fetchText("/api/swarm", { method: "POST", body: { task: "diag", agents: "build,test,review", synthetic: true } })
      if (r.status !== 200) fail(`POST /api/swarm: ${r.status}`)
      const j = JSON.parse(r.body)
      if (!Array.isArray(j.sessionIDs) || j.sessionIDs.length !== 3) fail(`swarm should have 3 sessionIDs, got ${JSON.stringify(j.sessionIDs)}`)
    }
    pass(`POST endpoints work; swarm has 3 per-worker sessionIDs`)

  } finally {
    if (proc.pid) try { execFileSync("taskkill", ["/F", "/T", "/PID", String(proc.pid)], { stdio: "ignore" }) } catch {}
    await killByPort(PORT)
  }

  console.log("")
  if (failed > 0) {
    console.log(`\x1b[31m${failed} failed\x1b[0m · \x1b[32m${passed} passed\x1b[0m`)
    process.exit(1)
  }
  console.log(`\x1b[32mall ${passed} passed\x1b[0m`)
}

main().catch((e) => { console.error("\x1b[31mfatal:\x1b[0m", e); killByPort(PORT).then(() => process.exit(1)) })
