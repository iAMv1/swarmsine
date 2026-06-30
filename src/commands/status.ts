// scripts/status.ts
// Show orchestrator process and dashboard state.

import { execSync } from "node:child_process"
import { readdirSync, statSync, existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as wait } from "node:timers/promises"
import { createConnection } from "node:net"

const ROOT = process.cwd()
const PORT = 7777
const BB = join(ROOT, ".opencode", "blackboard")
const EVENTS = join(BB, "events.jsonl")
const BOARD = join(BB, "board.json")
const SPECS = join(BB, "specs")

const CYAN = "\x1b[1;36m"
const GREEN = "\x1b[32m"
const RED = "\x1b[31m"
const DIM = "\x1b[2m"
const BOLD = "\x1b[1m"
const RESET = "\x1b[0m"

function isPortOpen(port: number, host = "127.0.0.1"): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createConnection(port, host)
    s.once("connect", () => { s.destroy(); resolve(true) })
    s.once("error", () => resolve(false))
    setTimeout(() => { s.destroy(); resolve(false) }, 1000)
  })
}

function tryExec(cmd: string): string {
  try {
    return execSync(cmd, { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] })
  } catch {
    return ""
  }
}

function fmtUptime(started: string | undefined): string {
  if (!started) return "—"
  const ms = Date.now() - new Date(started).getTime()
  if (isNaN(ms) || ms < 0) return "—"
  const s = Math.floor(ms / 1000)
  if (s < 60) return s + "s"
  const m = Math.floor(s / 60)
  if (m < 60) return m + "m"
  const h = Math.floor(m / 60)
  const d = Math.floor(h / 24)
  if (d > 0) return d + "d " + (h % 24) + "h"
  return h + "h " + (m % 60) + "m"
}

async function main() {
  console.log(`${CYAN}─── status ─────────────────────────────────────────────${RESET}`)

  // Dashboard
  const portOpen = await isPortOpen(PORT)
  if (portOpen) {
    console.log(`${GREEN}✓${RESET} dashboard    http://127.0.0.1:${PORT}`)
    try {
      const ctrl = new AbortController()
      const t = setTimeout(() => ctrl.abort(), 2000)
      const r = await fetch(`http://127.0.0.1:${PORT}/api/board`, { signal: ctrl.signal })
      clearTimeout(t)
      const b = await r.json() as any
      console.log(`  ${DIM}events:${RESET}     ${b.cards?.length ?? 0}`)
      console.log(`  ${DIM}last:${RESET}       ${(b.last_event_ts ?? "—").slice(11, 19) || "—"}`)
      const c = b.counters ?? {}
      console.log(
        `  ${DIM}counters:${RESET}   build=${c.build ?? 0}  test=${c.test ?? 0}  ` +
        `review=${c.review ?? 0}  pipeline=${c.pipeline ?? 0}`
      )
      if (b.uptime_started_at) {
        console.log(`  ${DIM}uptime:${RESET}     ${fmtUptime(b.uptime_started_at)}`)
      }
    } catch (e) {
      console.log(`  ${RED}!${RESET} board not readable: ${(e as Error).message}`)
    }
  } else {
    console.log(`${RED}✗${RESET} dashboard    not running`)
    console.log(`  ${DIM}start it:  npm run start${RESET}`)
  }

  // opencode
  if (process.platform === "win32") {
    const out = tryExec(`tasklist /FI "IMAGENAME eq opencode.exe" /FO CSV /NH`)
    const procs = out.split("\n").filter((l) => l.includes("opencode.exe"))
    if (procs.length > 0) {
      console.log(`${GREEN}✓${RESET} opencode     ${procs.length} process(es)`)
    } else {
      console.log(`${RED}✗${RESET} opencode     not running`)
    }
  }

  // Blackboard files
  console.log(`${CYAN}blackboard:${RESET}`)
  if (existsSync(EVENTS)) {
    const s = statSync(EVENTS)
    console.log(`  ${DIM}events.jsonl:${RESET}  ${(s.size / 1024).toFixed(1)} KB`)
  } else {
    console.log(`  ${DIM}events.jsonl:${RESET}  ${RED}missing${RESET}`)
  }
  if (existsSync(BOARD)) {
    const s = statSync(BOARD)
    console.log(`  ${DIM}board.json:${RESET}    ${(s.size / 1024).toFixed(1)} KB`)
  } else {
    console.log(`  ${DIM}board.json:${RESET}    ${RED}missing${RESET}`)
  }
  if (existsSync(SPECS)) {
    const specs = readdirSync(SPECS).filter((f) => f.endsWith(".md"))
    console.log(`  ${DIM}specs/:${RESET}        ${specs.length} file(s)`)
    for (const s of specs.slice(0, 3)) console.log(`    ${DIM}- ${s}${RESET}`)
    if (specs.length > 3) console.log(`    ${DIM}... and ${specs.length - 3} more${RESET}`)
  }

  // Priors
  const priorsPath = join(BB, "priors.md")
  if (existsSync(priorsPath)) {
    const content = readFileSync(priorsPath, "utf-8")
    const lines = content.split("\n").filter((l) => l.startsWith("- "))
    console.log(`  ${DIM}priors:${RESET}       ${lines.length} entries`)
  }
}

export default main


