// scripts/stop.ts
// Stop the orchestrator's DASHBOARD only.
// Idempotent. Safe to run when nothing is running.
//
// IMPORTANT: This script NEVER touches opencode. The user controls
// opencode's lifecycle. Killing opencode without explicit permission
// is the worst possible bug. See skill:process-discipline.

import { execSync, execFileSync } from "node:child_process"
import { existsSync, readFileSync, unlinkSync } from "node:fs"
import { setTimeout as wait } from "node:timers/promises"
import { join } from "node:path"

// Gap 2.5: read port from env so AO_DASHBOARD_PORT is honoured
const PORT = Number(process.env["AO_DASHBOARD_PORT"]) || 7777
const ROOT = process.cwd()
const PID_FILE = join(ROOT, ".opencode", "dashboard.pid")

function tryExec(cmd: string): string {
  try {
    return execSync(cmd, { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] })
  } catch {
    return ""
  }
}

function getCommandLine(pid: number): string {
  if (process.platform !== "win32") return ""
  try {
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

function isDashboardProcess(pid: number): boolean {
  const cl = getCommandLine(pid).toLowerCase()
  if (!cl) return false
  // Use the FULL FILE PATH as the fingerprint, not just "dashboard-server",
  // because the bare string appears in test scripts and inline powershell
  // commands — that would cause false positives.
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

function tryTaskKill(pid: number): boolean {
  try {
    execSync(`taskkill /F /T /PID ${pid}`, { stdio: "ignore" })
    return true
  } catch {
    return false
  }
}

async function killDashboardOnPort(port: number): Promise<number> {
  if (process.platform !== "win32") return 0
  const out = tryExec(`netstat -aon | findstr :${port} | findstr LISTENING`)
  let killed = 0
  for (const line of out.split("\n")) {
    const m = line.match(/(\d+)\s*$/)
    if (!m) continue
    const pid = parseInt(m[1], 10)
    if (pid <= 4) continue
    if (!isDashboardProcess(pid)) {
      // Don't log every skip — could be opencode, anything else. Just leave.
      continue
    }
    if (tryTaskKill(pid)) {
      console.log(`  killed dashboard on port ${port} (PID ${pid})`)
      killed++
    }
  }
  return killed
}

function killStrayDashboardNodeChildren(): number {
  if (process.platform !== "win32") return 0
  // PowerShell-native: get all node.exe processes whose CommandLine
  // mentions dashboard-server. Never match by name alone — opencode is
  // also a node process. Filter by CommandLine content.
  let out = ""
  try {
    out = execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*dashboard-server*' } | ForEach-Object { $_.ProcessId }`,
      ],
      { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: 10000 }
    )
  } catch {
    return 0
  }
  let killed = 0
  for (const line of out.split("\n")) {
    const m = line.trim().match(/^\d+$/)
    if (!m) continue
    const pid = parseInt(m[0], 10)
    if (tryTaskKill(pid)) {
      console.log(`  killed stray dashboard node (PID ${pid})`)
      killed++
    }
  }
  return killed
}

async function main() {
  console.log("─── stopping dashboard (opencode is not touched) ────────")

  // Gap 8.3: try PID file first — fastest and most reliable
  if (existsSync(PID_FILE)) {
    const pidStr = readFileSync(PID_FILE, "utf-8").trim()
    const pid = parseInt(pidStr, 10)
    if (pid > 4 && isDashboardProcess(pid)) {
      try {
        if (process.platform === "win32") {
          execSync(`taskkill /F /T /PID ${pid}`, { stdio: "ignore" })
        } else {
          process.kill(pid, "SIGTERM")
        }
        console.log(`  stopped dashboard via PID file (PID ${pid})`)
      } catch {}
    }
    try { unlinkSync(PID_FILE) } catch {}
    await wait(400)
  }

  const portKilled = await killDashboardOnPort(PORT)
  if (portKilled === 0 && !existsSync(PID_FILE)) console.log(`  no dashboard on port ${PORT}`)

  const strayKilled = killStrayDashboardNodeChildren()

  const total = portKilled + strayKilled
  await wait(500)

  // Verify port is free. If still bound, something is wrong; report it.
  if (process.platform === "win32") {
    const out = tryExec(`netstat -aon | findstr :${PORT} | findstr LISTENING`)
    if (out.trim()) {
      // Don't try harder by killing blindly. Just report.
      console.log(`  ! port ${PORT} still bound after teardown`)
      console.log(`  ! remaining: ${out.trim().replace(/\s+/g, " ")}`)
      process.exit(1)
    }
  }

  if (total > 0) {
    console.log(`✓ dashboard stopped (${total} process(es))`)
  } else {
    console.log("✓ nothing to stop")
  }
  console.log("  note: opencode (if running) was not touched — manage it yourself")
}

export default main
