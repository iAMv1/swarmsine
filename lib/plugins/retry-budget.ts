// lib/plugins/retry-budget.ts
// Retry budget: per-tier retry policy. The orchestrator's `task` tool
// calls fail sometimes (rate limit, transient error, model blip). This
// plugin tracks retry counts and forces escalation when the budget is
// exhausted.
//
// T0: 5 retries
// T1: 3 retries
// T2: 1 retry (then escalate immediately)
//
// State is in-memory (per session) and persisted to events.jsonl for
// postmortems. Counters reset per task invocation, not per session.

import type { Plugin } from "@opencode-ai/plugin"
import { appendFile, mkdir } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join } from "node:path"

const BUDGETS: Record<string, number> = { T0: 5, T1: 3, T2: 1 }

export default (async ({ directory }: { directory?: string }) => {
  const root = directory ?? process.cwd()
  const bbDir = join(root, ".opencode", "blackboard")
  const eventsPath = join(bbDir, "events.jsonl")
  if (!existsSync(bbDir)) await mkdir(bbDir, { recursive: true })

  // In-memory: count of retries per task-call (keyed by callID)
  const counts = new Map<string, { tier: string; attempts: number; lastError?: string }>()

  async function record(event: any) {
    try {
      await appendFile(eventsPath, JSON.stringify({ ts: new Date().toISOString(), ...event }) + "\n", "utf-8")
    } catch {}
  }

  return {
    "tool.execute.after": async (input: any, output: any) => {
      const tool = String(input?.tool ?? "")
      if (tool !== "task") return

      const callID = String(input?.callID ?? "")
      const sub = String(output?.args?.subagent_type ?? "")
      const tier = ((): "T0" | "T1" | "T2" => {
        if (sub.includes("t2") || sub.includes("review")) return "T2"
        if (sub.includes("t1") || sub.includes("test") || sub.includes("invariant") || sub.includes("security") || sub.includes("differential")) return "T1"
        return "T0"
      })()

      const budget = BUDGETS[tier]
      const entry = counts.get(callID) ?? { tier, attempts: 0 }
      entry.tier = tier

      // If the output indicates failure, increment and check budget
      const failed =
        output?.output?.ok === false ||
        output?.error ||
        output?.result?.ok === false ||
        (typeof output?.output === "object" && output?.output?.ok === false)

      if (failed) {
        entry.attempts += 1
        entry.lastError = String(output?.error ?? output?.output?.summary ?? "unknown")
        counts.set(callID, entry)

        if (entry.attempts >= budget) {
          await record({
            agent: "retry-budget",
            event: "retry-budget.exhausted",
            subagent: sub,
            tier,
            attempts: entry.attempts,
            budget,
            lastError: entry.lastError
          })
          // We don't block; the orchestrator reads this from the event log
        } else {
          await record({
            agent: "retry-budget",
            event: "retry-budget.retry",
            subagent: sub,
            tier,
            attempts: entry.attempts,
            budget,
            remaining: budget - entry.attempts
          })
        }
      } else {
        // Success — clean up
        if (counts.has(callID)) counts.delete(callID)
      }
    }
  }
}) satisfies Plugin
