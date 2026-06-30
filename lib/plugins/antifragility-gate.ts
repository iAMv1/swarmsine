// lib/plugins/antifragility-gate.ts
// Antifragility gate: blocks merges when the system is fragile.
//
// Reads the most recent chaos record from chaos.jsonl. If H < 0
// (fragile), signals to the build agent that more chaos testing is
// needed before the change is "safe".
//
// In v0, this is a passive observer — it writes to events.jsonl and
// the orchestrator reads it. Future versions can integrate directly
// with the build pipeline.

import type { Plugin } from "@opencode-ai/plugin"
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join } from "node:path"

const H_FRAGILE_THRESHOLD = -0.05

export default (async ({ directory }: { directory?: string }) => {
  const root = directory ?? process.cwd()
  const bbDir = join(root, ".opencode", "blackboard")
  const eventsPath = join(bbDir, "events.jsonl")
  const chaosPath = join(bbDir, "chaos.jsonl")
  const gatePath = join(bbDir, "antifragility-gate.json")
  if (!existsSync(bbDir)) await mkdir(bbDir, { recursive: true })

  let lastH = 0
  let lastVerdict: "antifragile" | "robust" | "fragile" | "unknown" = "unknown"
  let lastUpdated: string | null = null

  async function readLatest(): Promise<void> {
    try {
      if (!existsSync(chaosPath)) return
      const content = await readFile(chaosPath, "utf-8")
      const lines = content.split("\n").filter(Boolean)
      if (lines.length === 0) return
      const last = JSON.parse(lines[lines.length - 1])
      lastH = last.H ?? 0
      lastVerdict = last.verdict ?? "unknown"
      lastUpdated = last.ts ?? null
    } catch {}
  }

  async function writeGate() {
    const gate = {
      ts: new Date().toISOString(),
      H: lastH,
      verdict: lastVerdict,
      last_chaos_run: lastUpdated,
      block_merges: lastH < H_FRAGILE_THRESHOLD
    }
    try {
      await writeFile(gatePath, JSON.stringify(gate, null, 2), "utf-8")
    } catch {}
  }

  async function recordEvent(event: any) {
    try {
      await appendFile(eventsPath, JSON.stringify({ ts: new Date().toISOString(), ...event }) + "\n", "utf-8")
    } catch {}
  }

  // Initial read
  await readLatest()
  await writeGate()

  return {
    "tool.execute.before": async (input: any, _output: any) => {
      // Re-read on every tool call to keep state fresh (cheap)
      await readLatest()
      // For T2 builds, log a warning if antifragility is failing
      if (lastH < H_FRAGILE_THRESHOLD && input?.tool === "bash") {
        const cmd = String(_output?.args?.command ?? "")
        if (cmd.includes("git commit") || cmd.includes("npm version")) {
          await recordEvent({
            agent: "antifragility-gate",
            event: "antifragility-gate.block-merge",
            H: lastH,
            verdict: lastVerdict,
            command: cmd.slice(0, 80)
          })
        }
      }
    },
    "experimental.session.compacting": async () => {
      await readLatest()
      await writeGate()
      await recordEvent({
        agent: "antifragility-gate",
        event: "antifragility-gate.snapshot",
        H: lastH,
        verdict: lastVerdict,
        block_merges: lastH < H_FRAGILE_THRESHOLD
      })
    }
  }
}) satisfies Plugin
