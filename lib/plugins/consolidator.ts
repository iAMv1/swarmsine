// lib/plugins/consolidator.ts
// Consolidator: idle-time job that runs the consolidator agent.
// This is "sleep" — replay, abstract, generalize.
//
// In v0, the consolidator is invoked on a schedule (configurable) and
// also on session.compacting. It reads recent events, finds patterns,
// and updates priors.md.

import type { Plugin } from "@opencode-ai/plugin"
import { appendFile, mkdir, readFile, writeFile, stat, readdir } from "node:fs/promises"
import { existsSync, statSync } from "node:fs"
import { join } from "node:path"

const DEFAULT_INTERVAL_SEC = 600 // 10 min default

export default (async ({ directory }: { directory?: string }) => {
  const root = directory ?? process.cwd()
  const bbDir = join(root, ".opencode", "blackboard")
  const eventsPath = join(bbDir, "events.jsonl")
  const priorsPath = join(bbDir, "priors.md")
  const postmortemsDir = join(bbDir, "postmortems")
  if (!existsSync(bbDir)) await mkdir(bbDir, { recursive: true })

  let intervalSec = DEFAULT_INTERVAL_SEC
  let lastRun = 0
  let timer: NodeJS.Timeout | null = null

  async function record(event: any) {
    try {
      await appendFile(eventsPath, JSON.stringify({ ts: new Date().toISOString(), ...event }) + "\n", "utf-8")
    } catch {}
  }

  // The "consolidation" pass. In a real system, this would invoke the
  // consolidator agent via the task tool. For v0, we do a heuristic pass:
  // - Find events that mention a failure
  // - Find existing priors
  // - Update prior counts when a matching failure is seen
  async function consolidate(): Promise<{ added: number; updated: number }> {
    let added = 0
    let updated = 0

    if (!existsSync(eventsPath)) return { added, updated }
    const events = (await readFile(eventsPath, "utf-8"))
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        try { return JSON.parse(l) } catch { return null }
      })
      .filter(Boolean)
      .slice(-200)

    // Heuristic: count recent failures by error message
    const recentFailures: string[] = []
    for (const e of events) {
      if (e.ok === false && (e.summary || e.error || e.message)) {
        recentFailures.push(String(e.summary || e.error || e.message))
      }
    }

    // Read existing priors
    let priors = ""
    if (existsSync(priorsPath)) {
      priors = await readFile(priorsPath, "utf-8")
    }

    // For each unique failure, ensure there's a prior entry
    const unique = new Set(recentFailures)
    for (const failure of unique) {
      const firstLine = failure.split("\n")[0].slice(0, 100)
      if (priors.includes(firstLine.slice(0, 40))) continue
      const entry = `- ${new Date().toISOString().slice(0, 10)}  AUTO: ${firstLine} — heuristic detection; verify\n`
      priors += entry
      added++
    }

    if (added > 0) {
      await writeFile(priorsPath, priors, "utf-8")
    }

    return { added, updated }
  }

  function schedule() {
    if (intervalSec <= 0) return
    if (timer) clearInterval(timer)
    timer = setInterval(async () => {
      try {
        const { added, updated } = await consolidate()
        await record({
          agent: "consolidator",
          event: "consolidation.complete",
          priors_added: added,
          priors_updated: updated
        })
        lastRun = Date.now()
      } catch (e) {
        await record({
          agent: "consolidator",
          event: "consolidation.error",
          message: (e as Error).message
        })
      }
    }, intervalSec * 1000)
    timer.unref?.()
  }

  schedule()

  return {
    "experimental.session.compacting": async () => {
      try {
        const { added, updated } = await consolidate()
        await record({
          agent: "consolidator",
          event: "consolidation.on-compact",
          priors_added: added,
          priors_updated: updated
        })
      } catch {}
    }
  }
}) satisfies Plugin
