// lib/plugins/escalation.ts
// Escalation: when the orchestrator needs human attention (T2 approval,
// repeated failures, fragility below threshold), it logs the escalation
// to the blackboard AND surfaces it through the dashboard.
//
// In v0, the "channel" is the dashboard UI. Future versions can route
// to Slack, email, push notifications, etc. The mechanism is the same:
// append to escalations.jsonl, dashboard reads it.

import type { Plugin } from "@opencode-ai/plugin"
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join } from "node:path"

export default (async ({ directory }: { directory?: string }) => {
  const root = directory ?? process.cwd()
  const bbDir = join(root, ".opencode", "blackboard")
  const eventsPath = join(bbDir, "events.jsonl")
  const escPath = join(bbDir, "escalations.jsonl")
  if (!existsSync(bbDir)) await mkdir(bbDir, { recursive: true })
  if (!existsSync(escPath)) await writeFile(escPath, "", "utf-8")

  async function escalate(opts: {
    severity: "info" | "warn" | "block"
    source: string
    title: string
    context?: Record<string, unknown>
  }): Promise<void> {
    const event = {
      ts: new Date().toISOString(),
      id: `esc-${Date.now()}`,
      severity: opts.severity,
      source: opts.source,
      title: opts.title,
      context: opts.context ?? {},
      status: "pending"
    }
    try {
      await appendFile(escPath, JSON.stringify(event) + "\n", "utf-8")
      await appendFile(
        eventsPath,
        JSON.stringify({ agent: "escalation", event: "escalation.raised", ...event }) + "\n",
        "utf-8"
      )
    } catch {}
  }

  return {
    "tool.execute.after": async (input: any, _output: any) => {
      // Heuristic: if a bash command contains "git push" or "git commit"
      // and we have a fragile system (H < 0), escalate.
      if (input?.tool !== "bash") return
      const cmd = String(_output?.args?.command ?? "")
      if (cmd.includes("git push") || cmd.includes("git commit")) {
        // Read latest chaos result
        try {
          const chaosPath = join(bbDir, "chaos.jsonl")
          if (!existsSync(chaosPath)) return
          const content = await readFile(chaosPath, "utf-8")
          const lines = content.split("\n").filter(Boolean)
          if (lines.length === 0) return
          const last = JSON.parse(lines[lines.length - 1])
          if ((last.H ?? 0) < -0.05) {
            await escalate({
              severity: "warn",
              source: "antifragility-gate",
              title: "Commit during fragile state",
              context: { H: last.H, verdict: last.verdict, command: cmd.slice(0, 80) }
            })
          }
        } catch {}
      }
    }
  }
}) satisfies Plugin
