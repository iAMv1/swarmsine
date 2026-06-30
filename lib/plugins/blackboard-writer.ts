// blackboard-writer.ts
// Captures every tool call as a structured event in the blackboard.
// The blackboard is the source of truth for the orchestrator.
//
// v0.1: tool.execute.after hook → events.jsonl + board.json snapshot.

import type { Plugin } from "@opencode-ai/plugin"
import { appendFile, writeFile, readFile, mkdir } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join } from "node:path"

export default (async ({ directory }) => {
  const bbDir = join(directory, ".opencode", "blackboard")
  const eventsPath = join(bbDir, "events.jsonl")
  const boardPath = join(bbDir, "board.json")
  const specsDir = join(bbDir, "specs")

  // Ensure directories and bootstrap files
  await mkdir(bbDir, { recursive: true })
  await mkdir(specsDir, { recursive: true })

  if (!existsSync(eventsPath)) {
    await writeFile(eventsPath, "", "utf-8")
  }
  if (!existsSync(boardPath)) {
    const initial = {
      cards: [],
      last_event_ts: null,
      uptime_started_at: new Date().toISOString(),
      counters: { build: 0, test: 0, review: 0, pipeline: 0, heal: 0 }
    }
    await writeFile(boardPath, JSON.stringify(initial, null, 2), "utf-8")
  }

  // Closure over bbDir/eventsPath/boardPath so all three hooks (tool,
  // chat.message, event) write through a single chokepoint and the file
  // format stays consistent.
  async function writeEvent(event: any, cardSummary: string): Promise<void> {
    try {
      await appendFile(eventsPath, JSON.stringify(event) + "\n", "utf-8")
      const board = await readBoardOrInit(boardPath)
      board.cards = Array.isArray(board.cards) ? board.cards : []
      board.counters = board.counters || { build: 0, test: 0, review: 0, pipeline: 0, heal: 0 }
      board.last_event_ts = event.ts
      board.cards.push({
        ts: event.ts,
        type: event.type,
        tool: event.tool,
        role: event.role,
        event: event.event,
        summary: cardSummary
      })
      if (board.cards.length > 300) {
        board.cards = board.cards.slice(-300)
      }
      await writeFile(boardPath, JSON.stringify(board, null, 2), "utf-8")
    } catch (e) {
      await logError(bbDir, (e as Error).message)
    }
  }

  return {
    "tool.execute.after": async (input: any, output: any) => {
      // Per opencode SDK (see .opencode/node_modules/@opencode-ai/plugin/dist/index.d.ts):
      //   input  = { tool, sessionID, callID, args }   <-- args here
      //   output = { title, output (result text), metadata }
      // The previous version read args from output (wrong), so every event
      // had args: {} and the dashboard had no rich context to show.
      const args = input?.args ?? {}
      const cmd = String(args.command ?? "")
      const filePath = String(args.filePath ?? "")
      if (
        filePath.includes(".opencode/blackboard/") ||
        cmd.includes(".opencode/blackboard/")
      ) {
        return
      }

      const tool = String(input?.tool ?? "unknown")
      const resultText = typeof output?.output === "string" ? output.output : ""
      const title = typeof output?.title === "string" ? output.title : ""

      const event = {
        ts: new Date().toISOString(),
        type: "tool",
        tool,
        args: sanitizeArgs(args),
        title: title ? title.slice(0, 200) : undefined,
        result: resultText ? (resultText.length > 300 ? resultText.slice(0, 300) + "…" : resultText) : undefined,
        sessionID: input?.sessionID,
        callID: input?.callID
      }

      await writeEvent(event, title || summarize(tool, args))
    },

    // Capture every user prompt and assistant message.
    // Per SDK: chat.message fires when a new message is received.
    //   input  = { sessionID, agent?, model?, messageID? }
    //   output = { message: UserMessage, parts: Part[] }
    // Without this hook the dashboard can never show what the user asked.
    "chat.message": async (input: any, output: any) => {
      try {
        const parts = Array.isArray(output?.parts) ? output.parts : []
        const text = parts
          .filter((p: any) => p?.type === "text" && typeof p.text === "string")
          .map((p: any) => p.text)
          .join(" ")
          .trim()
        if (!text) return
        const role = String(output?.message?.role ?? "user")
        const event = {
          ts: new Date().toISOString(),
          type: "message",
          role,
          text: text.slice(0, 2000),
          agent: input?.agent,
          model: input?.model ? `${input.model.providerID}/${input.model.modelID}` : undefined,
          sessionID: input?.sessionID,
          messageID: input?.messageID
        }
        await writeEvent(event, `[${role}] ${text.slice(0, 80)}`)
      } catch (e) {
        await logError(bbDir, (e as Error).message)
      }
    },

    // Capture opencode lifecycle events: session.created, session.idle,
    // message.updated, etc. This is the source of truth for "what sessions
    // exist" — without it the dashboard only sees the current session's
    // tool calls.
    "event": async (input: any) => {
      try {
        const ev = input?.event
        if (!ev || !ev.type) return
        // Filter to the events we actually want to show.
        // message.part.updated fires for every token — too noisy.
        const wanted = new Set([
          "session.created", "session.idle", "session.deleted",
          "message.updated", "message.completed"
        ])
        if (!wanted.has(ev.type)) return
        const props = ev.properties ?? {}
        const event = {
          ts: new Date().toISOString(),
          type: "lifecycle",
          event: ev.type,
          sessionID: props.sessionID ?? props.info?.sessionID ?? props.session?.id,
          messageID: props.messageID ?? props.info?.id,
          role: props.info?.role,
          agent: props.info?.agent,
        }
        await writeEvent(event, ev.type)
      } catch (e) {
        await logError(bbDir, (e as Error).message)
      }
    }
  }
}) satisfies Plugin

function summarize(tool: string, args: any): string {
  switch (tool) {
    case "read":
      return `read ${shortPath(args.filePath)}`
    case "edit":
      return `edit ${shortPath(args.filePath)}`
    case "write":
      return `write ${shortPath(args.filePath)}`
    case "bash":
      return `bash ${String(args.command ?? "").slice(0, 60)}`
    case "grep":
      return `grep ${String(args.pattern ?? "").slice(0, 40)}`
    case "glob":
      return `glob ${String(args.pattern ?? "").slice(0, 40)}`
    case "task":
      return `task ${String(args.subagent_type ?? "?")} → ${String(args.prompt ?? "").slice(0, 30)}`
    case "webfetch":
      return `webfetch ${String(args.url ?? "").slice(0, 50)}`
    case "todowrite":
      return `todowrite ${Array.isArray(args.todos) ? args.todos.length + " items" : ""}`
    case "question":
      return `question ${String(args.header ?? "")}`
    default:
      return tool
  }
}

function shortPath(p: unknown): string {
  if (typeof p !== "string" || !p) return "?"
  const parts = p.split(/[\\/]/)
  return parts.slice(-2).join("/")
}

function sanitizeArgs(args: any): any {
  // Truncate and redact to keep events.jsonl small and safe.
  const MAX = 200
  const REDACT = ["password", "token", "secret", "key", "apikey", "api_key"]
  const out: any = {}
  for (const [k, v] of Object.entries(args ?? {})) {
    if (REDACT.some((r) => k.toLowerCase().includes(r))) {
      out[k] = "[REDACTED]"
      continue
    }
    if (typeof v === "string") {
      out[k] = v.length > MAX ? v.slice(0, MAX) + "…" : v
    } else if (Array.isArray(v)) {
      out[k] = `[array:${v.length}]`
    } else if (typeof v === "object" && v !== null) {
      out[k] = "[object]"
    } else {
      out[k] = v
    }
  }
  return out
}

const INITIAL_BOARD = {
  cards: [] as any[],
  last_event_ts: null as string | null,
  uptime_started_at: new Date().toISOString(),
  counters: { build: 0, test: 0, review: 0, pipeline: 0, heal: 0 }
}

async function readBoardOrInit(boardPath: string): Promise<any> {
  try {
    const raw = await readFile(boardPath, "utf-8")
    const parsed = JSON.parse(raw || "{}")
    if (parsed && typeof parsed === "object") return parsed
  } catch {
    // fall through to (re)initialise
  }
  // File missing or corrupt — rewrite and return a fresh board.
  try {
    await writeFile(boardPath, JSON.stringify(INITIAL_BOARD, null, 2), "utf-8")
  } catch {
    // Last resort: return an in-memory copy without touching disk.
  }
  return { ...INITIAL_BOARD, uptime_started_at: new Date().toISOString() }
}

async function logError(bbDir: string, msg: string): Promise<void> {
  // Log to a file under the blackboard dir, never to stderr.
  // stderr spams the user's TUI in the opencode + dashboard shared-terminal setup.
  const logPath = join(bbDir, "blackboard-writer.log")
  const line = `[${new Date().toISOString()}] ${msg}\n`
  try {
    await appendFile(logPath, line, "utf-8")
  } catch {
    // Swallow. Never crash the session.
  }
}
