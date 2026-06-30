// src/commands/start.ts
// Launch the orchestrator stack: dashboard server + opencode.
// Ctrl+C / SIGINT cleans up the dashboard before exiting.
//
// This command is intended to be invoked via the `ao` CLI. It operates on
// the current working directory's .opencode/blackboard. The dashboard
// server itself is loaded from this package's lib/plugins/.
//
// Multi-opencode behavior (v0.5+): if a dashboard is already running on
// the port, `ao start` is a no-op — it prints the URL and exits. Multiple
// opencode terminals can share one dashboard. The dashboard reads/writes
// the same .opencode/blackboard/events.jsonl, so all sessions are visible.
// Use `--force` to kill the existing dashboard and start a fresh one.

import { spawn, ChildProcess, execSync, execFileSync } from "node:child_process"
import { existsSync, mkdirSync, writeFileSync, readFileSync, unlinkSync } from "node:fs"
import { setTimeout as wait } from "node:timers/promises"
import { createConnection } from "node:net"
import { join, dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

// Package root: this file is at <pkg>/src/commands/start.ts → <pkg>
const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const PKG_ROOT = resolve(__dirname, "..", "..")
const DASHBOARD_PLUGIN = join(PKG_ROOT, "lib", "plugins", "dashboard-server.ts")

const ROOT = process.cwd()
// Gap 2.5 fix: read port from env so AO_DASHBOARD_PORT is honoured end-to-end
const PORT = Number(process.env["AO_DASHBOARD_PORT"]) || 7777
const LOG_DIR = join(ROOT, ".opencode")
// PID file so `ao stop` can gracefully signal the dashboard (Gap 8.3)
const PID_FILE = join(LOG_DIR, "dashboard.pid")

function tryExec(cmd: string): string {
  try {
    return execSync(cmd, { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] })
  } catch {
    return ""
  }
}

async function isPortOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createConnection(port, "127.0.0.1")
    s.once("connect", () => { s.destroy(); resolve(true) })
    s.once("error", () => resolve(false))
    setTimeout(() => { s.destroy(); resolve(false) }, 1000)
  })
}

/** Get the command line of a process by PID (Windows only). */
function getCommandLine(pid: number): string {
  if (process.platform !== "win32") return ""
  try {
    return execFileSync(
      "powershell", ["-NoProfile", "-NonInteractive", "-Command",
        `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty CommandLine)`],
      { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000 }
    ).trim()
  } catch { return "" }
}

/** Returns true only if the PID is a dashboard-server process (Gap 6.4 fix). */
function isDashboardProcess(pid: number): boolean {
  const cl = getCommandLine(pid).toLowerCase()
  return cl.includes("dashboard-server.ts") ||
    cl.includes("/lib/plugins/dashboard-server") ||
    cl.includes("\\lib\\plugins\\dashboard-server")
}

/**
 * Detect the PID listening on the port. Returns the PID if it's a
 * dashboard-server process, or null otherwise.
 */
function dashboardPidOnPort(port: number): number | null {
  if (process.platform !== "win32") {
    const out = tryExec(`lsof -ti tcp:${port} 2>/dev/null || true`)
    for (const pidStr of out.split("\n")) {
      const pid = parseInt(pidStr.trim(), 10)
      if (!pid || pid <= 4) continue
      try {
        const cl = tryExec(`ps -p ${pid} -o args=`).toLowerCase()
        if (cl.includes("dashboard-server")) return pid
      } catch {}
    }
    return null
  }
  const out = tryExec(`netstat -aon | findstr :${port} | findstr LISTENING`)
  for (const line of out.split("\n")) {
    const m = line.match(/(\d+)\s*$/)
    if (!m) continue
    const pid = parseInt(m[1], 10)
    if (pid <= 4) continue
    if (isDashboardProcess(pid)) return pid
  }
  return null
}

/**
 * Detect ANY process on the port. Returns { pid, isDashboard }.
 * Used to give clear error messages when port is taken by non-dashboard.
 */
function anyPidOnPort(port: number): { pid: number; isDashboard: boolean } | null {
  if (process.platform !== "win32") {
    const out = tryExec(`lsof -ti tcp:${port} 2>/dev/null || true`)
    for (const pidStr of out.split("\n")) {
      const pid = parseInt(pidStr.trim(), 10)
      if (!pid || pid <= 4) continue
      try {
        const cl = tryExec(`ps -p ${pid} -o args=`).toLowerCase()
        return { pid, isDashboard: cl.includes("dashboard-server") }
      } catch {}
    }
    return null
  }
  const out = tryExec(`netstat -aon | findstr :${port} | findstr LISTENING`)
  for (const line of out.split("\n")) {
    const m = line.match(/(\d+)\s*$/)
    if (!m) continue
    const pid = parseInt(m[1], 10)
    if (pid <= 4) continue
    return { pid, isDashboard: isDashboardProcess(pid) }
  }
  return null
}

/**
 * Kill processes on the given port — but ONLY if they are dashboard instances.
 * Used by --force to explicitly restart. Not called on plain `ao start`.
 */
async function killDashboardOnPort(port: number) {
  if (process.platform !== "win32") {
    const out = tryExec(`lsof -ti tcp:${port} 2>/dev/null || true`)
    for (const pidStr of out.split("\n")) {
      const pid = parseInt(pidStr.trim(), 10)
      if (!pid || pid <= 4) continue
      try {
        const cl = tryExec(`ps -p ${pid} -o args=`).toLowerCase()
        if (!cl.includes("dashboard-server")) continue
        process.kill(pid, "SIGTERM")
      } catch {}
    }
    await wait(300)
    return
  }
  const out = tryExec(`netstat -aon | findstr :${port} | findstr LISTENING`)
  let killed = 0
  for (const line of out.split("\n")) {
    const m = line.match(/(\d+)\s*$/)
    if (!m) continue
    const pid = parseInt(m[1], 10)
    if (pid <= 4) continue
    if (!isDashboardProcess(pid)) {
      console.log(`\x1b[33m! port ${port} in use by non-dashboard PID ${pid} — skipping\x1b[0m`)
      continue
    }
    try { execSync(`taskkill /F /T /PID ${pid}`, { stdio: "ignore" }); killed++ } catch {}
  }
  if (killed > 0) await wait(300)
}

async function startDashboard(): Promise<ChildProcess> {
  if (!existsSync(LOG_DIR)) mkdirSync(LOG_DIR, { recursive: true })

  const proc = spawn(
    "npx",
    ["tsx", DASHBOARD_PLUGIN],
    {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      detached: false,
      windowsHide: true,
      shell: process.platform === "win32"
    }
  )
  proc.stdout?.on("data", () => {})
  proc.stderr?.on("data", () => {})

  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    if (await isPortOpen(PORT)) {
      // Write PID file so `ao stop` can gracefully signal us (Gap 8.3)
      if (proc.pid) {
        try { writeFileSync(PID_FILE, String(proc.pid), "utf-8") } catch {}
      }
      return proc
    }
    await wait(250)
  }
  // Failed to bind — try to clean up and exit
  try {
    if (process.platform === "win32" && proc.pid) {
      execSync(`taskkill /F /T /PID ${proc.pid}`, { stdio: "ignore" })
    } else {
      proc.kill("SIGTERM")
    }
  } catch {}
  throw new Error(`dashboard did not bind within 20s`)
}

async function killProc(proc: ChildProcess, label: string, graceMs = 3000) {
  if (!proc || proc.killed || proc.exitCode !== null) return
  try {
    if (process.platform === "win32") {
      execSync(`taskkill /F /T /PID ${proc.pid}`, { stdio: "ignore" })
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
    try {
      if (process.platform === "win32") {
        execSync(`taskkill /F /T /PID ${proc.pid}`, { stdio: "ignore" })
      } else {
        proc.kill("SIGKILL")
      }
    } catch {}
  }
}

/**
 * Gap 8.1 fix: check whether opencode is on PATH before spawning it.
 * Returns the resolved binary path or null.
 */
function resolveOpencode(): string | null {
  const cmd = process.platform === "win32" ? "where" : "which"
  try {
    const out = execSync(`${cmd} opencode`, { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim()
    const line = out.split(/\r?\n/)[0].trim()
    return line || null
  } catch {
    return null
  }
}

async function main() {
  console.log("\x1b[1;36m─── swarmsine ───────────────────────────────────────────\x1b[0m")
  console.log(`\x1b[2mroot: ${ROOT}\x1b[0m`)

  // Parse flags
  const args = process.argv.slice(2)
  const NO_OPENCODE = args.includes("--no-opencode") || args.includes("-n")
  const NO_FORCE = !args.includes("--force")
  // Strip our flags before passing the rest to opencode
  const opencodeArgs = args.filter((a) => a !== "--no-opencode" && a !== "-n" && a !== "--force")

  // 1. Detect existing dashboard on the port.
  //    v0.5+: if a dashboard is already running, this is a no-op — multiple
  //    opencode terminals can share one dashboard. Use --force to kill and restart.
  const existing = anyPidOnPort(PORT)
  if (existing?.isDashboard) {
    if (NO_FORCE) {
      // Use write-callback form so the message flushes before exit.
      // (process.exit(0) doesn't flush piped stdout — scriptability hazard.)
      const lines = [
        `\x1b[32m✓ dashboard already running\x1b[0m  pid ${existing.pid}  http://127.0.0.1:${PORT}`,
        `\x1b[2m  multiple opencode terminals share the same dashboard\x1b[0m`,
        `\x1b[2m  use 'ao start --force' to kill and restart, 'ao stop' to stop it\x1b[0m`
      ]
      let i = 0
      const writeNext = () => {
        if (i >= lines.length) {
          // Refresh the PID file in case it went stale
          try { writeFileSync(PID_FILE, String(existing.pid), "utf-8") } catch {}
          process.exit(0)
        }
        process.stdout.write(lines[i++] + "\n", writeNext)
      }
      writeNext()
      return  // unreachable; process.exit above
    }
    // --force: explicitly kill and restart
    console.log(`\x1b[36m→ --force: killing existing dashboard (pid ${existing.pid})...\x1b[0m`)
    await killDashboardOnPort(PORT)
    try { if (existsSync(PID_FILE)) unlinkSync(PID_FILE) } catch {}
  } else if (existing && !existing.isDashboard) {
    const lines = [
      `\x1b[31mfatal:\x1b[0m port ${PORT} is in use by a non-dashboard process (pid ${existing.pid})`,
      `\x1b[2m  either stop that process, or set AO_DASHBOARD_PORT=<other-port> ao start\x1b[0m`
    ]
    let i = 0
    const writeNext = () => {
      if (i >= lines.length) process.exit(1)
      process.stdout.write(lines[i++] + "\n", writeNext)
    }
    writeNext()
    return
  } else {
    // Port is free, no prior dashboard
    try { if (existsSync(PID_FILE)) unlinkSync(PID_FILE) } catch {}
  }

  // 2. Start dashboard
  console.log(`\x1b[36m→ starting dashboard server (port ${PORT})...\x1b[0m`)
  const dash = await startDashboard()
  console.log(`\x1b[32m✓ dashboard up at http://127.0.0.1:${PORT}\x1b[0m`)

  if (NO_OPENCODE) {
    console.log("\x1b[33m→ --no-opencode: dashboard only. opencode not started.\x1b[0m")
    console.log("\x1b[2m  launch opencode yourself with: npx opencode\x1b[0m")
    console.log("\x1b[2m  press Ctrl+C to stop the dashboard\x1b[0m")
    // Wait for Ctrl+C, then clean up
    process.on("SIGINT", async () => {
      try { unlinkSync(PID_FILE) } catch {}
      await killProc(dash, "dashboard")
      process.exit(0)
    })
    process.on("SIGTERM", async () => {
      try { unlinkSync(PID_FILE) } catch {}
      await killProc(dash, "dashboard")
      process.exit(0)
    })
    // Keep alive
    await new Promise<void>(() => {}) // never resolves
    return
  }

  // Gap 8.1 fix: check opencode is available before trying to launch it
  const opencodeBin = resolveOpencode()
  if (!opencodeBin) {
    console.log("\x1b[33m⚠  opencode not found on PATH\x1b[0m")
    console.log("\x1b[2m  Install it with: npm install -g opencode-ai\x1b[0m")
    console.log("\x1b[2m  Or run dashboard-only mode: ao start --no-opencode\x1b[0m")
    console.log("\x1b[2m  Dashboard is still running at http://127.0.0.1:${PORT}\x1b[0m")
    console.log("\x1b[2m  Press Ctrl+C to stop.\x1b[0m")
    process.on("SIGINT", async () => {
      try { unlinkSync(PID_FILE) } catch {}
      await killProc(dash, "dashboard")
      process.exit(0)
    })
    process.on("SIGTERM", async () => {
      try { unlinkSync(PID_FILE) } catch {}
      await killProc(dash, "dashboard")
      process.exit(0)
    })
    await new Promise<void>(() => {})
    return
  }

  // 3. Start opencode in foreground
  console.log("\x1b[36m→ starting opencode...\x1b[0m")
  console.log(`\x1b[2m  (TUI:  ao tui in another terminal)\x1b[0m`)
  console.log(`\x1b[2m  (Web:  http://127.0.0.1:${PORT})\x1b[0m`)
  console.log("\x1b[2m  (Ctrl+C kills both)\x1b[0m")
  console.log("")

  let oc: ChildProcess | null = null
  const cleanup = async () => {
    console.log("")
    console.log("\x1b[2m→ cleaning up...\x1b[0m")
    if (oc && !oc.killed && oc.exitCode === null) {
      try {
        if (process.platform === "win32" && oc.pid) {
          execSync(`taskkill /F /T /PID ${oc.pid}`, { stdio: "ignore" })
        } else {
          oc.kill("SIGTERM")
        }
      } catch {}
    }
    try { unlinkSync(PID_FILE) } catch {}
    await killProc(dash, "dashboard")
    await wait(300)
  }

  // Trap signals
  process.on("SIGINT", async () => { await cleanup(); process.exit(0) })
  process.on("SIGTERM", async () => { await cleanup(); process.exit(0) })

  // Spawn opencode attached to this terminal
  oc = spawn(
    opencodeBin,
    opencodeArgs,
    {
      cwd: ROOT,
      stdio: "inherit",
      windowsHide: true,
      shell: process.platform === "win32"
    }
  )

  // Wait for opencode to exit
  await new Promise<void>((resolve) => {
    oc!.on("exit", () => resolve())
  })

  // Clean up
  await cleanup()
}

export default main
