#!/usr/bin/env bun
// tui.ts — terminal dashboard for the orchestrator.
// Polls the local web server's /api/board and renders ANSI text.
// Run: bun run tui   (or: bun .opencode/dashboard/tui.ts)

const DASH_URL = "http://127.0.0.1:7777"
const INTERVAL_MS = 1000

const cyan = "\x1b[1;36m"
const dim = "\x1b[2m"
const bold = "\x1b[1m"
const green = "\x1b[32m"
const yellow = "\x1b[33m"
const magenta = "\x1b[35m"
const blue = "\x1b[34m"
const red = "\x1b[31m"
const reset = "\x1b[0m"

const W = 72

function line(content: string): string {
  const visible = content.replace(/\x1b\[[0-9;]*m/g, "")
  const pad = Math.max(0, W - visible.length - 1)
  return "│ " + content + " ".repeat(pad) + "│"
}
  const sep = "├" + "─".repeat(W) + "┤"
  const topBar = "┌" + "─".repeat(W) + "┐"
  const botBar = "└" + "─".repeat(W) + "┘"

function colorFor(tool: string): string {
  if (tool === "build") return yellow
  if (tool === "test") return cyan
  if (tool === "review") return magenta
  if (tool === "pipeline") return green
  if (tool === "bash") return yellow
  if (tool === "task") return blue
  if (tool === "edit") return "\x1b[38;5;208m"
  if (tool === "write") return green
  if (tool === "read") return "\x1b[38;5;39m"
  return reset
}

function iconFor(t: string): string {
  const map: Record<string, string> = {
    read: "read  ", edit: "edit  ", write: "write ", bash: "bash  ",
    grep: "grep  ", glob: "glob  ", task: "task  ", todowrite: "todo  ",
    webfetch: "web   ", question: "ask   "
  }
  return map[t] ?? t.slice(0, 6).padEnd(6, " ")
}

function formatUptime(started: string | undefined): string {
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

async function tick() {
  // Move cursor to top, clear screen
  process.stdout.write("\x1b[2J\x1b[H")

  let board: any = null
  try {
    const r = await fetch(DASH_URL + "/api/board", {
      signal: AbortSignal.timeout(2000)
    })
    if (!r.ok) throw new Error("http " + r.status)
    board = await r.json()
  } catch (e) {
    const out: string[] = []
    out.push(topBar)
    out.push(line(`${red}● dashboard unreachable at ${DASH_URL}${reset}`))
    out.push(line(`${dim}error: ${(e as Error).message}${reset}`))
    out.push(botBar)
    out.push(`${dim}start it with: cd to project root, then bunx opencode${reset}`)
    process.stdout.write(out.join("\n") + "\n")
    return
  }

  const counters = board.counters ?? { build: 0, test: 0, review: 0, pipeline: 0 }
  const out: string[] = []
  out.push(topBar)
  out.push(line(`${cyan}● AGENT ORCHESTRATOR${reset}`))
  out.push(line(
    `${dim}uptime:${reset} ${bold}${formatUptime(board.uptime_started_at)}${reset}  ` +
    `${dim}cards:${reset} ${bold}${board.cards?.length ?? 0}${reset}  ` +
    `${dim}build:${reset} ${yellow}${counters.build}${reset}  ` +
    `${dim}test:${reset} ${cyan}${counters.test}${reset}  ` +
    `${dim}review:${reset} ${magenta}${counters.review}${reset}  ` +
    `${dim}pipe:${reset} ${green}${counters.pipeline}${reset}  ` +
    `${dim}last:${reset} ${bold}${(board.last_event_ts ?? "—").slice(11, 19)}${reset}`
  ))
  out.push(sep)

  const cards = (board.cards ?? []).slice(-22)
  if (cards.length === 0) {
    out.push(line(`${dim}(no events yet — run /ship in opencode to start)${reset}`))
  } else {
    for (const c of cards) {
      const ts = String(c.ts ?? "").slice(11, 19)
      const tool = String(c.tool ?? c.type ?? "?")
      const color = colorFor(tool)
      const summary = String(c.summary ?? "").slice(0, 56)
      out.push(line(`${dim}${ts}${reset} ${color}${iconFor(tool)}${reset} ${summary}`))
    }
  }
  out.push(botBar)
  out.push(`${dim}refresh ${INTERVAL_MS / 1000}s · ${DASH_URL} · Ctrl+C to exit${reset}`)
  process.stdout.write(out.join("\n") + "\n")
}

setInterval(tick, INTERVAL_MS)
tick()

// Graceful exit
process.on("SIGINT", () => {
  process.stdout.write("\x1b[2J\x1b[H\x1b[0m")
  process.exit(0)
})

// Default export so the CLI can invoke this as a command.
// It runs forever; the caller is expected to Ctrl+C it.
export default async function tui(): Promise<void> {
  // No-op: the side effects above are the command.
  // Return a never-resolving promise so the caller awaits indefinitely.
  return new Promise(() => {})
}



