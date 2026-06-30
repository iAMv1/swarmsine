// dashboard-server.ts
// Local web dashboard for the orchestrator.
// The "Command Center" view — multi-session, big-number tiles,
// alerts, pipeline, snapshots, priors, postmortems, ledger, constitution.
//
// Serves:
//   GET  /                              → static HTML command center
//   GET  /api/board                     → CommandCenter JSON (top tiles, alerts, pipeline, sessions, counters)
//   GET  /api/sessions                  → all sessions, not just current
//   GET  /api/snapshots                 → list of snapshots
//   GET  /api/priors                    → parsed priors.md
//   GET  /api/postmortems               → list of postmortems
//   GET  /api/postmortems/:id           → one postmortem's content
//   GET  /api/ledger                    → parsed ledger.md
//   GET  /api/constitution              → hash + extracted rules
//   GET  /api/events                    → SSE stream of new events
//   GET  /api/tui                       → ANSI TUI snapshot
//   GET  /api/health                    → liveness check
//
// Action endpoints (dashboard UI buttons):
//   GET  /api/agents                    → list all agents (with categories)
//   POST /api/agents/:name/spawn        → spawn an agent (body: { task, sessionID?, synthetic? })
//   GET  /api/swarm                     → recent swarms (derived from events)
//   POST /api/swarm                     → run a swarm (body: { task, agents?, concurrency? })
//   GET  /api/mcp/servers               → list MCP servers
//   GET  /api/skills                    → list available skills
//   POST /api/skills/:name/run          → run a skill (body: { variables? })
//
// Listens on 127.0.0.1:7777. Localhost only — no auth needed because
// nothing on the network can reach it. If you expose this, add auth.
//
// Path-traversal protection: every :name param is validated against
// /^[a-z][a-z0-9-]{0,63}$/.

import type { Plugin } from "@opencode-ai/plugin"
import { createServer } from "node:http"
import { readFile, stat, readdir } from "node:fs/promises"
import { existsSync, watch, FSWatcher, createReadStream, readdirSync, statSync } from "node:fs"
import { join, dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  buildCommandCenter, parseChaosLog, parsePriorsMd, parseLedgerMd,
  parseSnapshotIndex, hashConstitution, extractRules, listPostmortems
} from "../dashboard/derive.js"
import type { AoEvent, ChaosRecord } from "../dashboard/derive.js"
import { AGENTS, getAgent, listAgents, groupByCategory, type AgentDefinition } from "../../src/agents/registry.js"
import { spawnAgent } from "../../src/agents/runner.js"
import { runSwarm } from "../../src/agents/swarm.js"
import { loadMcpConfig } from "../../src/mcp/client.js"
import { findSkillPath, loadSkill, renderSkill } from "../../src/skills/runner.js"

// Self-resolve paths so the server is location-independent.
// Whether invoked from lib/plugins/ or .opencode/plugin/, the dashboard
// HTML and derive helpers are found relative to THIS file.
const __filename = fileURLToPath(import.meta.url)
const PKG_ROOT_FROM_FILE = resolve(dirname(__filename), "..")

const HOST = "127.0.0.1"
const PORT = Number(process.env["AO_DASHBOARD_PORT"]) || 7777

interface ServerOpts {
  eventsPath: string
  boardPath: string
  dashboardDir: string
  bbDir: string
  root: string
}

async function startDashboard(opts: { directory?: string }) {
  const root = opts.directory ?? process.cwd()
  const bbDir = join(root, ".opencode", "blackboard")
  const eventsPath = join(bbDir, "events.jsonl")
  const boardPath = join(bbDir, "board.json")
  // Self-resolve: serve the dashboard HTML from the package's lib/dashboard/
  // directory regardless of where this file is running from. This makes the
  // server location-independent and means a `git pull` of the package
  // immediately updates the dashboard.
  const dashboardDir = join(PKG_ROOT_FROM_FILE, "dashboard")

  // Bootstrap blackboard files if missing
  const { writeFile, mkdir } = await import("node:fs/promises")
  await mkdir(bbDir, { recursive: true })
  if (!existsSync(eventsPath)) await writeFile(eventsPath, "", "utf-8")
  if (!existsSync(boardPath)) {
    const initial = {
      cards: [],
      last_event_ts: null,
      uptime_started_at: new Date().toISOString(),
      counters: { build: 0, test: 0, review: 0, pipeline: 0, heal: 0 }
    }
    await writeFile(boardPath, JSON.stringify(initial, null, 2), "utf-8")
  }

  startServer({ eventsPath, boardPath, dashboardDir, bbDir, root })
}

// Derive a workflow view from the events log.
// ---------- read helpers ----------

async function readEventsSafe(eventsPath: string): Promise<AoEvent[]> {
  if (!existsSync(eventsPath)) return []
  const raw = await readFile(eventsPath, "utf-8").catch(() => "")
  if (!raw.trim()) return []
  const out: AoEvent[] = []
  for (const line of raw.split("\n").filter(Boolean)) {
    try { out.push(JSON.parse(line)) } catch {}
  }
  return out
}

async function readChaosSafe(bbDir: string): Promise<ChaosRecord[]> {
  const path = join(bbDir, "chaos.jsonl")
  if (!existsSync(path)) return []
  const raw = await readFile(path, "utf-8").catch(() => "")
  return parseChaosLog(raw)
}

async function readSnapshotsSafe(bbDir: string): Promise<{ id: string; ts: string; scope: string; files: number; bytes: number; ts_ms: number }[]> {
  const dir = join(bbDir, "snapshots")
  if (!existsSync(dir)) return []
  const files = await readdir(dir).catch(() => [] as string[])
  const out = []
  for (const f of files) {
    if (!f.endsWith(".json")) continue
    try {
      const content = await readFile(join(dir, f), "utf-8")
      const s = parseSnapshotIndex(content)
      if (s) out.push({ ...s, ts_ms: Date.parse(s.ts) || 0 })
    } catch {}
  }
  return out.sort((a, b) => b.ts_ms - a.ts_ms).slice(0, 20)
}

async function readPriorsSafe(bbDir: string): Promise<{ lines: string[]; count: number }> {
  const path = join(bbDir, "priors.md")
  if (!existsSync(path)) return { lines: [], count: 0 }
  const content = await readFile(path, "utf-8").catch(() => "")
  return parsePriorsMd(content)
}

async function readLedgerSafe(bbDir: string): Promise<{ lines: string[]; count: number }> {
  const path = join(bbDir, "ledger.md")
  if (!existsSync(path)) return { lines: [], count: 0 }
  const content = await readFile(path, "utf-8").catch(() => "")
  return parseLedgerMd(content)
}

async function readConstitutionSafe(bbDir: string): Promise<{ active: boolean; hash: string; last_changed: string | null; rules: { index: number; text: string }[]; source_path: string | null }> {
  // The constitution lives at .opencode/constitution/AGENTS.md (per ARCHITECTURE)
  // but in practice it's also at lib/constitution/AGENTS.md. We check both.
  const candidates = [
    join(bbDir, "..", "constitution", "AGENTS.md"),
    join(bbDir, "..", "..", "lib", "constitution", "AGENTS.md")
  ]
  for (const p of candidates) {
    if (existsSync(p)) {
      const content = await readFile(p, "utf-8").catch(() => "")
      const stat = await import("node:fs/promises").then((m) => m.stat(p).catch(() => null))
      return {
        active: true,
        hash: hashConstitution(content),
        last_changed: stat?.mtime.toISOString() ?? null,
        rules: extractRules(content),
        source_path: p
      }
    }
  }
  return { active: false, hash: "", last_changed: null, rules: [], source_path: null }
}

async function readPostmortemsSafe(bbDir: string): Promise<{ id: string; title: string; path: string; size: number; ts_ms: number }[]> {
  const dir = join(bbDir, "postmortems")
  if (!existsSync(dir)) return []
  const files = await readdir(dir).catch(() => [] as string[])
  const out: { id: string; title: string; path: string; size: number; ts_ms: number }[] = []
  for (const f of files) {
    if (!f.endsWith(".md")) continue
    const fullPath = join(dir, f)
    const stat = await import("node:fs/promises").then((m) => m.stat(fullPath).catch(() => null))
    out.push({
      id: f.replace(/\.md$/, ""),
      title: f.replace(/\.md$/, ""),
      path: fullPath,
      size: stat?.size ?? 0,
      ts_ms: stat?.mtimeMs ?? 0
    })
  }
  return out.sort((a, b) => b.ts_ms - a.ts_ms).slice(0, 10)
}

async function readPostmortemContent(bbDir: string, id: string): Promise<{ id: string; content: string } | null> {
  // Validate id to prevent path traversal
  if (!/^pm-[a-zA-Z0-9_\-]+$/.test(id)) return null
  const path = join(bbDir, "postmortems", `${id}.md`)
  if (!existsSync(path)) return null
  const content = await readFile(path, "utf-8").catch(() => "")
  return { id, content }
}

// ---------- action helpers (agents / swarm / mcp / skills) ----------

/** Read and parse a JSON request body. Returns null on bad input. */
async function readJsonBody(req: any): Promise<any | null> {
  return new Promise((resolve) => {
    let buf = ""
    req.on("data", (chunk: any) => { buf += chunk.toString() })
    req.on("end", () => {
      if (!buf.trim()) return resolve({})
      try { resolve(JSON.parse(buf)) } catch { resolve(null) }
    })
    req.on("error", () => resolve(null))
  })
}

/** Validate an agent / skill / server name: lowercase, alphanum + hyphen, max 64 chars. */
function isValidName(s: string): boolean {
  return typeof s === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(s)
}

/**
 * Gap 6.3: CSRF protection for POST endpoints.
 * Checks the Origin or Referer header to ensure the request comes from
 * the same localhost origin. Browser CORS prevents cross-origin reads,
 * but POST requests from arbitrary pages are still possible without this check.
 * Returns true if the request passes the CSRF check.
 */
function isSameOriginPost(req: any, port: number): boolean {
  const origin = req.headers["origin"] as string | undefined
  const referer = req.headers["referer"] as string | undefined
  const expected = [`http://127.0.0.1:${port}`, `http://localhost:${port}`]
  if (origin) {
    return expected.some((e) => origin === e || origin.startsWith(e + "/"))
  }
  if (referer) {
    return expected.some((e) => referer === e || referer.startsWith(e + "/"))
  }
  // No origin/referer — could be a direct curl/fetch from localhost.
  // Allow if request comes from loopback (127.0.0.1).
  const remoteAddr = (req.socket?.remoteAddress ?? "") as string
  return remoteAddr === "127.0.0.1" || remoteAddr === "::1" || remoteAddr === "::ffff:127.0.0.1"
}

/** Wrap `sendJson` to keep route handlers terse. */
function sendJson(res: any, status: number, payload: any) {
  res.statusCode = status
  res.setHeader("Content-Type", "application/json")
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate")
  res.end(JSON.stringify(payload))
}

/** List available skills. Same logic as `ao skill list`. */
function listAvailableSkills(): { name: string; path: string }[] {
  const seen = new Map<string, string>()
  // PKG_ROOT is two levels up from lib/plugins/dashboard-server.ts
  const PKG_ROOT_LOCAL = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..")
  const candidates = [
    join(PKG_ROOT_LOCAL, "lib", "skills"),
    join(process.cwd(), "lib", "skills"),
    join(process.cwd(), ".opencode", "skill")
  ]
  for (const dir of candidates) {
    if (!existsSync(dir)) continue
    let entries: string[] = []
    try { entries = readdirSync(dir) } catch { continue }
    for (const e of entries) {
      const full = join(dir, e)
      let isSkill = false
      let name = e
      try {
        const st = statSync(full)
        if (st.isDirectory()) {
          if (existsSync(join(full, "SKILL.md"))) { isSkill = true; name = e }
        } else if (e.endsWith(".md")) {
          isSkill = true
          name = e.replace(/\.md$/, "")
        }
      } catch {}
      if (isSkill && !seen.has(name)) seen.set(name, full)
    }
  }
  return Array.from(seen.entries()).map(([name, path]) => ({ name, path }))
}

/** Derive recent swarms from the event stream. */
function getRecentSwarms(events: AoEvent[], limit = 5): { id: string; sessionID: string; task: string; ts: string; agents: string[]; ok?: boolean; ok_count?: number; total?: number; durationMs?: number; sharedSession?: boolean; workerSessionIDs?: { agent: string; sessionID: string }[] }[] {
  const bySession = new Map<string, { started?: AoEvent; complete?: AoEvent }>()
  for (const e of events) {
    const ev = String(e.event ?? "")
    if (ev !== "swarm.started" && ev !== "swarm.complete") continue
    const sid = String(e.sessionID ?? "")
    if (!sid) continue
    const slot = bySession.get(sid) ?? {}
    if (ev === "swarm.started") slot.started = e
    if (ev === "swarm.complete") slot.complete = e
    bySession.set(sid, slot)
  }
  const out: ReturnType<typeof getRecentSwarms> = []
  for (const [sid, slot] of bySession.entries()) {
    if (!slot.started) continue  // need a started to show
    const started = slot.started
    const complete = slot.complete
    // workerSessionIDs is set on swarm.complete in v0.5+ (per-agent sessionIDs)
    const workerRaw = complete?.workerSessionIDs
    const workerSessionIDs = Array.isArray(workerRaw)
      ? (workerRaw as any[]).map((w) => ({ agent: String(w?.agent ?? ""), sessionID: String(w?.sessionID ?? "") }))
      : undefined
    out.push({
      id: sid,
      sessionID: sid,
      task: String(started.task ?? ""),
      ts: String(complete?.ts ?? started.ts ?? ""),
      agents: Array.isArray(started.agents) ? started.agents.map(String) : [],
      ok: complete?.ok as boolean | undefined,
      ok_count: complete?.ok_count as number | undefined,
      total: complete?.total as number | undefined,
      durationMs: complete?.durationMs as number | undefined,
      sharedSession: complete?.sharedSession as boolean | undefined,
      workerSessionIDs
    })
  }
  return out.sort((a, b) => (a.ts < b.ts ? 1 : -1)).slice(0, limit)
}

// ---------- main derivation ----------

/**
 * The single source of truth for the dashboard. Reads all state files
 * and computes the CommandCenter view. Computed on every request so
 * it's always fresh; cheap because the inputs are bounded.
 */
async function deriveCommandCenter(opts: ServerOpts): Promise<ReturnType<typeof buildCommandCenter> & { chaos_last_updated: string | null; h_stale_seconds: number | null }> {
  const events = await readEventsSafe(opts.eventsPath)
  const chaos = await readChaosSafe(opts.bbDir)
  const base = buildCommandCenter({ events, chaos })
  // Gap 7.3: compute H staleness so dashboard can show "(stale Xs ago)"
  const chaosPath = join(opts.bbDir, "chaos.jsonl")
  let chaosLastUpdated: string | null = null
  let hStaleSeconds: number | null = null
  if (existsSync(chaosPath)) {
    try {
      const { stat: statFn } = await import("node:fs/promises")
      const s = await statFn(chaosPath)
      chaosLastUpdated = s.mtime.toISOString()
      hStaleSeconds = Math.round((Date.now() - s.mtimeMs) / 1000)
    } catch {}
  }
  return { ...base, chaos_last_updated: chaosLastUpdated, h_stale_seconds: hStaleSeconds }
}

function startServer(opts: ServerOpts) {
  const subscribers = new Set<(data: string) => void>()
  let lastSize = 0
  let watcher: FSWatcher | null = null

  if (existsSync(opts.eventsPath)) {
    stat(opts.eventsPath)
      .then((s) => {
        lastSize = s.size
      })
      .catch(() => {})
  }

  const startWatch = () => {
    if (watcher || !existsSync(opts.eventsPath)) return
    try {
      watcher = watch(opts.eventsPath, async () => {
        try {
          const s = await stat(opts.eventsPath)
          if (s.size <= lastSize) return
          const stream = createReadStream(opts.eventsPath, {
            start: lastSize,
            end: s.size - 1
          })
          let buf = ""
          for await (const chunk of stream) {
            buf += chunk.toString()
          }
          lastSize = s.size
          for (const sub of subscribers) {
            try {
              sub(buf)
            } catch {}
          }
        } catch {}
      })
    } catch (e) {
      console.error("[dashboard-server] watch error:", (e as Error).message)
    }
  }
  startWatch()
  // Re-check periodically in case the file is created after server start
  setInterval(startWatch, 2000).unref()

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${HOST}:${PORT}`)
    res.setHeader("Access-Control-Allow-Origin", `http://${HOST}:${PORT}`)

    try {
      if (url.pathname === "/api/board") {
        const view = await deriveCommandCenter(opts)
        res.setHeader("Content-Type", "application/json")
        res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate")
        res.end(JSON.stringify(view))
        return
      }

      if (url.pathname === "/api/sessions") {
        const view = await deriveCommandCenter(opts)
        res.setHeader("Content-Type", "application/json")
        res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate")
        res.end(JSON.stringify({ sessions: view.sessions, current_session_id: view.current_session_id }))
        return
      }

      if (url.pathname === "/api/snapshots") {
        const snaps = await readSnapshotsSafe(opts.bbDir)
        res.setHeader("Content-Type", "application/json")
        res.end(JSON.stringify({ snapshots: snaps }))
        return
      }

      if (url.pathname === "/api/priors") {
        const priors = await readPriorsSafe(opts.bbDir)
        res.setHeader("Content-Type", "application/json")
        res.end(JSON.stringify(priors))
        return
      }

      if (url.pathname === "/api/ledger") {
        const ledger = await readLedgerSafe(opts.bbDir)
        res.setHeader("Content-Type", "application/json")
        res.end(JSON.stringify(ledger))
        return
      }

      if (url.pathname === "/api/postmortems") {
        const pms = await readPostmortemsSafe(opts.bbDir)
        res.setHeader("Content-Type", "application/json")
        res.end(JSON.stringify({ postmortems: pms }))
        return
      }

      // /api/postmortems/:id — fetch one postmortem's content
      const pmMatch = url.pathname.match(/^\/api\/postmortems\/([a-zA-Z0-9_\-]+)$/)
      if (pmMatch) {
        const pm = await readPostmortemContent(opts.bbDir, pmMatch[1])
        if (!pm) {
          res.statusCode = 404
          res.setHeader("Content-Type", "application/json")
          res.end(JSON.stringify({ error: "not found" }))
          return
        }
        res.setHeader("Content-Type", "application/json")
        res.end(JSON.stringify(pm))
        return
      }

      if (url.pathname === "/api/constitution") {
        const c = await readConstitutionSafe(opts.bbDir)
        res.setHeader("Content-Type", "application/json")
        res.end(JSON.stringify(c))
        return
      }

      if (url.pathname === "/api/events") {
        res.setHeader("Content-Type", "text/event-stream")
        res.setHeader("Cache-Control", "no-cache")
        res.setHeader("Connection", "keep-alive")
        res.setHeader("X-Accel-Buffering", "no")
        const sub = (data: string) => {
          res.write(`data: ${data}\n\n`)
        }
        subscribers.add(sub)
        const heartbeat = setInterval(() => {
          try {
            res.write(": heartbeat\n\n")
          } catch {}
        }, 15000)
        req.on("close", () => {
          clearInterval(heartbeat)
          subscribers.delete(sub)
        })
        res.write(`: connected\n\n`)
        return
      }

      if (url.pathname === "/api/tui") {
        // For the TUI we still want a compact view. Build it from the
        // command center but project just the TUI fields.
        const view = await deriveCommandCenter(opts)
        res.setHeader("Content-Type", "text/plain; charset=utf-8")
        res.end(renderTUI(view))
        return
      }

      if (url.pathname === "/api/health") {
        res.setHeader("Content-Type", "application/json")
        res.end(JSON.stringify({ ok: true, ts: new Date().toISOString() }))
        return
      }

      // ─── actions: agents ───────────────────────────────────────
      if (url.pathname === "/api/agents" && req.method === "GET") {
        const grouped = groupByCategory()
        const all = listAgents()
        sendJson(res, 200, {
          agents: all.map((a) => ({ name: a.name, description: a.description, category: a.category, tier: a.tier, deterministic: a.deterministic })),
          grouped: Object.fromEntries(
            Object.entries(grouped).map(([cat, list]) => [cat, list.map((a) => a.name)])
          ),
          count: all.length
        })
        return
      }

      // POST /api/agents/:name/spawn — body: { task?, sessionID? }
      const agentSpawnMatch = url.pathname.match(/^\/api\/agents\/([a-z][a-z0-9-]{0,63})\/spawn$/)
      if (agentSpawnMatch && req.method === "POST") {
        // Gap 6.3: CSRF check
        if (!isSameOriginPost(req, PORT)) {
          sendJson(res, 403, { error: "CSRF: request must originate from the dashboard origin" })
          return
        }
        const name = agentSpawnMatch[1]
        if (!getAgent(name)) {
          sendJson(res, 404, { error: `unknown agent: ${name}` })
          return
        }
        const body = await readJsonBody(req)
        if (body === null) { sendJson(res, 400, { error: "invalid JSON body" }); return }
        const task = String(body?.task ?? "(no task)")
        const sessionID = body?.sessionID ? String(body.sessionID) : undefined
        try {
          const result = await spawnAgent(name, { task, sessionID, synthetic: body?.synthetic === true })
          sendJson(res, 200, result)
        } catch (e) {
          sendJson(res, 500, { error: (e as Error).message })
        }
        return
      }

      // ─── actions: swarm ────────────────────────────────────────
      if (url.pathname === "/api/swarm" && req.method === "GET") {
        const events = await readEventsSafe(opts.eventsPath)
        const swarms = getRecentSwarms(events, 10)
        sendJson(res, 200, { swarms, count: swarms.length })
        return
      }

      if (url.pathname === "/api/swarm" && req.method === "POST") {
        // Gap 6.3: CSRF check
        if (!isSameOriginPost(req, PORT)) {
          sendJson(res, 403, { error: "CSRF: request must originate from the dashboard origin" })
          return
        }
        const body = await readJsonBody(req)
        if (body === null) { sendJson(res, 400, { error: "invalid JSON body" }); return }
        const task = String(body?.task ?? "").trim()
        if (!task) { sendJson(res, 400, { error: "task is required" }); return }
        const opts: any = {}
        if (typeof body?.agents === "string") opts.agents = body.agents
        if (typeof body?.concurrency === "number") opts.concurrency = body.concurrency
        if (typeof body?.synthetic === "boolean") opts.synthetic = body.synthetic
        if (typeof body?.sessionID === "string") opts.sessionID = body.sessionID
        try {
          const result = await runSwarm(task, opts)
          sendJson(res, 200, result)
        } catch (e) {
          sendJson(res, 400, { error: (e as Error).message })
        }
        return
      }

      // ─── actions: mcp ──────────────────────────────────────────
      if (url.pathname === "/api/mcp/servers" && req.method === "GET") {
        const cfg = loadMcpConfig()
        sendJson(res, 200, { servers: cfg.servers, count: cfg.servers.length })
        return
      }

      // ─── actions: skills ───────────────────────────────────────
      if (url.pathname === "/api/skills" && req.method === "GET") {
        const skills = listAvailableSkills()
        sendJson(res, 200, { skills: skills.map((s) => ({ name: s.name, path: s.path })), count: skills.length })
        return
      }

      // POST /api/skills/:name/run — body: { variables? }
      const skillRunMatch = url.pathname.match(/^\/api\/skills\/([a-z][a-z0-9-]{0,63})\/run$/)
      if (skillRunMatch && req.method === "POST") {
        // Gap 6.3: CSRF check
        if (!isSameOriginPost(req, PORT)) {
          sendJson(res, 403, { error: "CSRF: request must originate from the dashboard origin" })
          return
        }
        const name = skillRunMatch[1]
        if (!isValidName(name) || !findSkillPath(name)) {
          sendJson(res, 404, { error: `skill not found: ${name}` })
          return
        }
        const body = await readJsonBody(req)
        if (body === null) { sendJson(res, 400, { error: "invalid JSON body" }); return }
        try {
          const skill = loadSkill(name)
          const variables = (body?.variables && typeof body.variables === "object") ? body.variables : {}
          const output = await renderSkill(skill, { silent: true, variables })
          sendJson(res, 200, { name, output: output.slice(0, 20000) })
        } catch (e) {
          sendJson(res, 500, { error: (e as Error).message })
        }
        return
      }

      const rel = url.pathname === "/" ? "/index.html" : url.pathname
      const filePath = join(opts.dashboardDir, rel.replace(/^\/+/, ""))
      if (!existsSync(filePath)) {
        res.statusCode = 404
        res.end("not found")
        return
      }
      const content = await readFile(filePath, "utf-8")
      const ext = filePath.split(".").pop()?.toLowerCase() ?? ""
      const mime: Record<string, string> = {
        html: "text/html; charset=utf-8",
        js: "application/javascript; charset=utf-8",
        css: "text/css; charset=utf-8",
        json: "application/json; charset=utf-8",
        md: "text/markdown; charset=utf-8"
      }
      res.setHeader("Content-Type", mime[ext] ?? "text/plain; charset=utf-8")
      res.end(content)
    } catch (e) {
      res.statusCode = 500
      res.end(`error: ${(e as Error).message}`)
    }
  })

  server.listen(PORT, HOST, () => {
    console.log(`[dashboard] http://${HOST}:${PORT}`)
  })

  server.on("error", (e: NodeJS.ErrnoException) => {
    if (e.code === "EADDRINUSE") {
      console.error(`[dashboard] port ${PORT} in use; another instance is already running`)
    } else {
      console.error("[dashboard] error:", e.message)
    }
  })
}

function renderTUI(view: any): string {
  const cyan = "\x1b[1;36m"
  const dim = "\x1b[2m"
  const bold = "\x1b[1m"
  const green = "\x1b[32m"
  const yellow = "\x1b[33m"
  const red = "\x1b[31m"
  const magenta = "\x1b[35m"
  const reset = "\x1b[0m"

  const W = 78
  const line = (content: string) => {
    const visible = content.replace(/\x1b\[[0-9;]*m/g, "")
    const pad = Math.max(0, W - visible.length - 1)
    return "│ " + content + " ".repeat(pad) + "│"
  }
  const sep = "├" + "─".repeat(W) + "┤"
  const top = "┌" + "─".repeat(W) + "┐"
  const bot = "└" + "─".repeat(W) + "┘"

  const lines: string[] = []
  lines.push(top)
  lines.push(line(`${cyan}● AGENT ORCHESTRATOR${reset}  ${dim}command center${reset}`))

  // Top tiles: H score, trust, tier, alerts
  const h = view.h ?? { value: 0, verdict: "unknown" }
  const trust = view.trust ?? { value: 0 }
  const tier = view.current_tier ?? { tier: null }
  const alerts = view.alerts ?? []
  const hColor = h.verdict === "antifragile" ? green : h.verdict === "fragile" ? red : yellow
  const tierStr = tier.tier !== null ? `T${tier.tier}` : "—"
  const tierColor = tier.tier === 2 ? red : tier.tier === 1 ? yellow : green

  lines.push(line(
    `${dim}H:${reset} ${hColor}${bold}${h.value >= 0 ? "+" : ""}${h.value.toFixed(2)}${reset} ${dim}(${h.verdict})${reset}  ` +
    `${dim}trust:${reset} ${bold}${trust.value.toFixed(2)}${reset}  ` +
    `${dim}tier:${reset} ${tierColor}${bold}${tierStr}${reset}  ` +
    `${dim}alerts:${reset} ${alerts.length > 0 ? red : green}${bold}${alerts.length}${reset}  ` +
    `${dim}sessions:${reset} ${bold}${view.sessions?.length ?? 0}${reset}`
  ))

  // Pipeline (compact)
  const pipeline = view.pipeline ?? []
  if (pipeline.length > 0) {
    const run = pipeline.filter((p: any) => p.status === "running" || p.status === "failed")
    if (run.length > 0) {
      const items = run.slice(0, 4).map((p: any) => {
        const c = p.status === "failed" ? red : yellow
        return `${c}${p.agent}${reset}`
      }).join("  ")
      lines.push(line(`${dim}active:${reset} ${items}`))
    }
  }

  // Recent alerts (top 3)
  if (alerts.length > 0) {
    lines.push(line(`${magenta}ALERTS${reset}  ${dim}${alerts.length} active${reset}`))
    for (const a of alerts.slice(0, 3)) {
      const c = a.severity === "error" ? red : yellow
      const title = String(a.title).slice(0, W - 22)
      lines.push(line(`  ${c}●${reset} ${title}`))
    }
  }

  lines.push(sep)

  const c = view.counters ?? { total_events: 0, tools: {}, errors: 0, sessions: 0 }
  lines.push(line(
    `${dim}events:${reset} ${bold}${c.total_events ?? 0}${reset}  ` +
    `${dim}files:${reset} ${bold}${c.files_changed ?? 0}${reset}  ` +
    `${dim}tests:${reset} ${bold}${c.tests_passed ?? 0}/${(c.tests_passed ?? 0) + (c.tests_failed ?? 0)}${reset}  ` +
    `${dim}errors:${reset} ${c.errors > 0 ? red : dim}${bold}${c.errors}${reset}  ` +
    `${dim}specs:${reset} ${bold}${c.specs_written ?? 0}${reset}`
  ))

  lines.push(bot)
  lines.push(`${dim}refresh: 1s · port ${PORT} · web: http://${HOST}:${PORT}${reset}`)
  return lines.join("\n")
}

// Plugin export — opencode calls this when loading the plugin.
const plugin: Plugin = async (ctx) => {
  await startDashboard({ directory: ctx?.directory })
  return {}
}
export default plugin

// Standalone entry — when run via `tsx dashboard-server.ts` or `npm run dashboard`.
const isDirectRun = process.argv[1]?.endsWith("dashboard-server.ts")
if (isDirectRun) {
  startDashboard({ directory: process.cwd() })
    .then(() => {
      // Server is now listening; the HTTP server keeps the event loop alive.
    })
    .catch((e) => {
      console.error("[dashboard-server] failed to start:", e)
      process.exit(1)
    })
}
