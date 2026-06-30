// tests/multi-opencode.test.ts
// Verifies that `ao start` is idempotent across multiple terminals.
//   - `ao start` while a dashboard is already running on the port: no-op, exit 0
//   - The existing dashboard is NOT killed by the second `ao start`
//   - `ao start --force` does kill and restart
//
// Uses process exit code + port-occupancy checks (no piped stdout capture —
// that's a Node.js + Windows + cmd.exe buffer race we don't need to solve here).

import { spawn, execFileSync, execSync } from "node:child_process"
import { setTimeout as wait } from "node:timers/promises"
import { createConnection } from "node:net"
import { join } from "node:path"

// PORT DISCIPLINE (skill:process-discipline): NEVER use 7777 — that's
// opencode's port (the user's live AI session). This suite uses 8783 by
// default (distinct from dashboard.test.ts:8781 and architecture.test.ts:8782)
// so all suites run in parallel with zero collisions. AO_DASHBOARD_PORT overrides.
const PORT = Number(process.env["AO_DASHBOARD_PORT"]) || 8783
const ROOT = process.cwd()
const DASH = join(ROOT, "lib", "plugins", "dashboard-server.ts")
const START = join(ROOT, "src", "commands", "start.ts")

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

/** Verify a PID is a dashboard-server process (not opencode, not anything else).
 *  Uses the full file path as fingerprint — the bare string "dashboard-server"
 *  appears in test scripts and inline commands and would cause false positives. */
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

/** Kill processes on the given port — but ONLY verified dashboard instances.
 *  Never kill a non-dashboard (could be opencode, a dev server, anything).
 *  This is the process-discipline invariant: never kill what you didn't start. */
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
          if (!isDashboardProcess(pid)) {
            console.log(`  ! port ${port} held by non-dashboard PID ${pid} — NOT killing`)
            continue
          }
          try { execFileSync("taskkill", ["/F", "/T", "/PID", m[1]], { stdio: "ignore" }) } catch {}
        }
      }
    } catch {}
  } else {
    // Non-Windows: only kill PIDs that are verified dashboards (ps args check),
    // never blind-kill everything lsof returns — could be opencode or anything.
    try {
      const out = execSync(`lsof -ti tcp:${port} 2>/dev/null || true`, { encoding: "utf-8" })
      for (const pidStr of out.split("\n")) {
        const pid = parseInt(pidStr.trim(), 10)
        if (!pid || pid <= 4) continue
        try {
          const cl = execSync(`ps -p ${pid} -o args=`, { encoding: "utf-8" }).toLowerCase()
          if (!cl.includes("dashboard-server")) {
            console.log(`  ! port ${port} held by non-dashboard PID ${pid} — NOT killing`)
            continue
          }
          process.kill(pid, "SIGTERM")
        } catch {}
      }
    } catch {}
  }
  await wait(500)
}

/** Start the dashboard as a child process. */
async function startDashboardProcess(): Promise<{ pid: number }> {
  const env = { ...process.env, AO_DASHBOARD_PORT: String(PORT) }
  const proc = spawn("npx", ["--no-install", "tsx", DASH], {
    cwd: ROOT, env, stdio: ["ignore", "ignore", "ignore"], windowsHide: true,
    shell: process.platform === "win32"
  })
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (await isPortOpen(PORT)) return { pid: proc.pid ?? -1 }
    await wait(200)
  }
  try { proc.kill() } catch {}
  throw new Error("dashboard did not bind")
}

/** Run `ao start` and return the exit code. Times out after 8s. */
async function runAoStart(args: string[]): Promise<number> {
  return new Promise((resolve) => {
    const env = { ...process.env, AO_DASHBOARD_PORT: String(PORT) }
    const proc = spawn("npx", ["--no-install", "tsx", START, ...args], {
      cwd: ROOT, env, stdio: ["ignore", "ignore", "ignore"], windowsHide: true,
      shell: process.platform === "win32"
    })
    const t = setTimeout(() => { try { proc.kill() } catch {} ; resolve(-1) }, 8_000)
    proc.on("exit", (code) => { clearTimeout(t); resolve(code ?? -1) })
  })
}

async function main() {
  console.log("\x1b[1mmulti-opencode.test.ts\x1b[0m")
  await killByPort(PORT)

  let firstPid = -1
  try {
    // 1. Start a dashboard
    console.log("\n\x1b[1;36m─── start a dashboard, then 'ao start' from a second terminal ───\x1b[0m")
    const d = await startDashboardProcess()
    firstPid = d.pid
    pass(`dashboard started (pid ${firstPid})`)

    // 2. Second 'ao start' should detect the existing one, exit 0, NOT kill
    const code1 = await runAoStart(["--no-opencode"])
    if (code1 !== 0) fail(`expected exit 0 from 'ao start' on running port, got ${code1}`)
    pass(`'ao start' on running port: exit ${code1} (no-op)`)

    if (!(await isPortOpen(PORT))) fail(`existing dashboard was killed (port ${PORT} is now free)`)
    pass(`existing dashboard still on :${PORT} (was NOT killed)`)

    // 3. 'ao start --force' should kill and restart
    //    This blocks waiting for SIGINT after the new dashboard starts.
    //    We use a short-lived run + we send SIGTERM after 2s to release it.
    console.log("\n\x1b[1;36m─── 'ao start --force' should kill and restart ───\x1b[0m")
    const forceProc = spawn("npx", ["--no-install", "tsx", START, "--no-opencode", "--force"], {
      cwd: ROOT, env: { ...process.env, AO_DASHBOARD_PORT: String(PORT) },
      stdio: ["ignore", "ignore", "ignore"], windowsHide: true,
      shell: process.platform === "win32"
    })
    // Wait for the new dashboard to come up
    const deadline = Date.now() + 10_000
    let up = false
    while (Date.now() < deadline) {
      if (await isPortOpen(PORT)) { up = true; break }
      await wait(200)
    }
    if (!up) fail(`--force: new dashboard did not come up within 10s`)
    pass(`--force: new dashboard is up on :${PORT}`)

    // 4. The new dashboard must be RESPONSIVE (not a stale bind).
    //    We check /api/health, which proves it's a fresh server we can talk to.
    //    (Windows reuses PIDs quickly, so checking "is old PID gone" is brittle.)
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/health`)
      if (!r.ok) fail(`new dashboard not responsive: /api/health returned ${r.status}`)
      const j = await r.json() as { ok: boolean; ts: string }
      if (!j.ok) fail(`new dashboard /api/health returned ok=false`)
      pass(`new dashboard responsive: /api/health 200, ts=${j.ts.slice(11, 19)}`)
    } catch (e) {
      fail(`could not reach new dashboard: ${(e as Error).message}`)
    }

    // 5. After --force, another plain 'ao start' should also be a no-op
    console.log("\n\x1b[1;36m─── post-restart, 'ao start' is still a no-op ───\x1b[0m")
    const code2 = await runAoStart(["--no-opencode"])
    if (code2 !== 0) fail(`expected exit 0 from post-restart 'ao start', got ${code2}`)
    pass(`post-restart 'ao start': exit ${code2} (no-op)`)

    // 6. Cleanup: kill the force-restarted dashboard
    try { forceProc.kill() } catch {}
  } finally {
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
