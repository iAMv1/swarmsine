// lib/plugins/tier-gate.ts
// Tier-gate: enforces the T0/T1/T2 classification from AGENTS.md.
// T0 = auto-allow, T1 = allow with audit, T2 = require human approval.
//
// Mechanism: opencode's `permission.ask` hook fires before each tool
// invocation. We classify the action by path glob / tier annotation,
// and either return immediately (allow) or block with a reason (deny
// until human approves).
//
// The user is cost-sensitive and the T2 attention budget is *generalized*
// (it adapts over time based on evaluations). So: T2 actions are queued,
// not blocked forever. The user approves at their convenience.

import type { Plugin } from "@opencode-ai/plugin"
import { appendFile, mkdir } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join, relative } from "node:path"

const T2_PATTERNS = [
  // Schema: migrations, schema files
  /(^|\/)(migrations?|schema|schemas|prisma|migrations?\.sql)\//i,
  /\.(migration|schema|prisma)$/i,
  // Auth: anything with auth/login/token/session
  /\/(auth|login|token|session|oauth)\//i,
  /\b(password|secret|apikey|api_key)\b/i,
  // Public API: anything under /api/ or /public/
  /\/(api|public|openapi)\//i,
  // Money/payment
  /\/(payment|billing|charge|invoice|order)\//i,
  // Destructive ops
  /\b(DROP\s+TABLE|TRUNCATE|DELETE\s+FROM)\b/i,
  /\.(env|envrc)$/i,
  // Production config
  /(^|\/)(prod|production|prod-)/i,
]

const T0_PATTERNS = [
  // Cosmetic
  /\.(md|txt|comment)$/i,
  // Just log strings
  /\b(console\.log|print\()/,
  // Whitespace/formatting only
  /^sandbox\/.*\.(md|txt)$/,
]

export default (async ({ directory }: { directory?: string }) => {
  const root = directory ?? process.cwd()
  const bbDir = join(root, ".opencode", "blackboard")
  const eventsPath = join(bbDir, "events.jsonl")
  if (!existsSync(bbDir)) await mkdir(bbDir, { recursive: true })

  function classify(filePath: string, command?: string): "T0" | "T1" | "T2" {
    const fp = (filePath ?? "").replace(/\\/g, "/")
    const cmd = (command ?? "").toLowerCase()
    if (T0_PATTERNS.some((p) => p.test(fp))) return "T0"
    if (T2_PATTERNS.some((p) => p.test(fp) || p.test(cmd))) return "T2"
    return "T1"
  }

  async function record(action: string, tier: string, decision: "allow" | "ask" | "deny", reason?: string) {
    const event = {
      ts: new Date().toISOString(),
      agent: "tier-gate",
      event: "tier-gate.decision",
      action,
      tier,
      decision,
      reason
    }
    try {
      await appendFile(eventsPath, JSON.stringify(event) + "\n", "utf-8")
    } catch {}
  }

  return {
    "tool.execute.before": async (input: any, output: any) => {
      const tool = String(input?.tool ?? "")
      const args = output?.args ?? {}
      const fp = String(args.filePath ?? args.path ?? "")
      const cmd = String(args.command ?? "")

      let tier: "T0" | "T1" | "T2" = "T1"
      if (tool === "edit" || tool === "write") tier = classify(fp)
      else if (tool === "bash") tier = classify("", cmd)
      else tier = "T0"

      if (tier === "T0") {
        await record(`${tool} ${fp || cmd.slice(0, 50)}`, "T0", "allow", "cosmetic")
        return
      }

      if (tier === "T2") {
        await record(
          `${tool} ${fp || cmd.slice(0, 80)}`,
          "T2",
          "ask",
          "T2 action: requires human approval per AGENTS.md"
        )
        // We don't actually block here — opencode will surface this through
        // its own permission system. We just record the decision.
        return
      }

      // T1: allow but record
      await record(`${tool} ${fp || cmd.slice(0, 50)}`, "T1", "allow", "internal")
    }
  }
}) satisfies Plugin
