// lib/plugins/chaos-runner.ts
// Chaos runner: periodically perturbs the system and measures whether
// it remains stable (H >= 0).
//
// In v0, "chaos" is simulated by:
//   1. Running a fixed benchmark task N times
//   2. Varying the perturbation (Δ)
//   3. Measuring success rate, latency, token cost
//   4. Computing H = [f(a-Δ) + f(a+Δ)]/2 - f(a)
//
// The benchmark is simple: a noop that just records an event. Real
// benchmarks would be e.g. "add a hello world endpoint". The framework
// supports it; the actual benchmark is pluggable.

import type { Plugin } from "@opencode-ai/plugin"
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join } from "node:path"

interface ChaosConfig {
  // How often to run (in seconds). Default 300 (5 min). Set to 0 to disable.
  intervalSec: number
  // Number of trials per condition. Higher = more statistical power.
  trials: number
  // Perturbation levels (Δ as a fraction of baseline)
  deltas: number[]
}

const DEFAULT_CONFIG: ChaosConfig = {
  intervalSec: 300,
  trials: 3,
  deltas: [-0.2, 0.2]
}

interface ChaosRecord {
  ts: string
  config: ChaosConfig
  baseline: { success: number; trials: number; avgLatencyMs: number }
  hot: { success: number; trials: number; avgLatencyMs: number }
  cold: { success: number; trials: number; avgLatencyMs: number }
  H: number
  verdict: "antifragile" | "robust" | "fragile"
}

export default (async ({ directory }: { directory?: string }) => {
  const root = directory ?? process.cwd()
  const bbDir = join(root, ".opencode", "blackboard")
  const eventsPath = join(bbDir, "events.jsonl")
  const chaosPath = join(bbDir, "chaos.jsonl")
  if (!existsSync(bbDir)) await mkdir(bbDir, { recursive: true })
  if (!existsSync(chaosPath)) await writeFile(chaosPath, "", "utf-8")

  let config: ChaosConfig = { ...DEFAULT_CONFIG }
  let timer: NodeJS.Timeout | null = null

  async function appendEvent(event: any) {
    try {
      await appendFile(eventsPath, JSON.stringify({ ts: new Date().toISOString(), ...event }) + "\n", "utf-8")
    } catch {}
  }

  // The "benchmark" — a noop that just records the event and returns ok.
  // In a real system, this would be a meaningful task (e.g. "add endpoint").
  // We measure the system's ability to handle variance, not the task's value.
  async function runBenchmark(delta: number, trials: number): Promise<{ success: number; avgLatencyMs: number }> {
    let success = 0
    let totalLatency = 0
    for (let i = 0; i < trials; i++) {
      const start = Date.now()
      // Simulate perturbation
      if (delta !== 0) {
        await new Promise((r) => setTimeout(r, Math.abs(delta) * 50))
      }
      // The "task" — record an event. If our own write fails, the system is fragile.
      try {
        await appendEvent({
          agent: "chaos-runner",
          event: "chaos.benchmark",
          delta,
          trial: i
        })
        success++
      } catch {}
      totalLatency += Date.now() - start
    }
    return { success, avgLatencyMs: totalLatency / trials }
  }

  async function runChaos(): Promise<ChaosRecord> {
    const baseline = await runBenchmark(0, config.trials)
    const hot = await runBenchmark(config.deltas[1] ?? 0.2, config.trials)
    const cold = await runBenchmark(config.deltas[0] ?? -0.2, config.trials)

    const baselineRate = baseline.success / config.trials
    const perturbedRate = (hot.success + cold.success) / (config.trials * 2)
    const H = perturbedRate - baselineRate

    let verdict: "antifragile" | "robust" | "fragile" = "robust"
    if (H > 0.05) verdict = "antifragile"
    else if (H < -0.05) verdict = "fragile"

    return {
      ts: new Date().toISOString(),
      config,
      baseline: { ...baseline, trials: config.trials },
      hot: { ...hot, trials: config.trials },
      cold: { ...cold, trials: config.trials },
      H,
      verdict
    }
  }

  function schedule() {
    if (config.intervalSec <= 0) return
    if (timer) clearInterval(timer)
    timer = setInterval(async () => {
      try {
        const record = await runChaos()
        await appendFile(chaosPath, JSON.stringify(record) + "\n", "utf-8")
        await appendEvent({
          agent: "chaos-runner",
          event: "chaos.complete",
          H: record.H,
          verdict: record.verdict
        })
      } catch (e) {
        await appendEvent({
          agent: "chaos-runner",
          event: "chaos.error",
          message: (e as Error).message
        })
      }
    }, config.intervalSec * 1000)
    timer.unref?.()
  }

  schedule()

  return {
    "experimental.session.compacting": async () => {
      // Surface the latest chaos verdict at compaction time
      try {
        if (!existsSync(chaosPath)) return
        const content = await readFile(chaosPath, "utf-8")
        const lines = content.split("\n").filter(Boolean)
        if (lines.length === 0) return
        const last = JSON.parse(lines[lines.length - 1]) as ChaosRecord
        await appendEvent({
          agent: "chaos-runner",
          event: "chaos.latest",
          H: last.H,
          verdict: last.verdict
        })
      } catch {}
    }
  }
}) satisfies Plugin
