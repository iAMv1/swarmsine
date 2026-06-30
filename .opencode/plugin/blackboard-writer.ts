// src/agents/swarm.ts
// Run a "swarm" of agents in parallel on the same task.
//
// Session model:
//   - The swarm has a "swarm sessionID" (e.g. `swarm-<ts>-<rand>`) for the
//     swarm-level events (`swarm.started`, `swarm.complete`).
//   - Each worker has its own sessionID by default (e.g. `swarm-<ts>-<rand>-build`),
//     so each agent's events can be tracked independently in the dashboard.
//   - Set `sharedSession: true` to use one sessionID for all workers
//     (legacy behavior, useful for tight coordination when you want one timeline).

import { spawnAgent, type SpawnResult, type SpawnOptions } from "./runner.js"
import { listAgents, type AgentDefinition } from "./registry.js"
import { emit } from "../commands/pipeline-internals.js"

export interface SwarmOptions extends Omit<SpawnOptions, "task"> {
  /** Comma-separated list of agent names to spawn. Default: build, test, review. */
  agents?: string
  /** Max parallelism. Default: 3. */
  concurrency?: number
  /**
   * If true, all workers share one sessionID (the swarm sessionID).
   * Default: false — each worker gets `swarmSessionID-<agent>`.
   */
  sharedSession?: boolean
}

export interface SwarmResult {
  task: string
  /** The swarm-level sessionID (used for swarm.started and swarm.complete events). */
  swarmSessionID: string
  /** Per-worker sessionIDs, in spawn order. One per agent that ran. */
  sessionIDs: string[]
  results: SpawnResult[]
  ok: boolean
  durationMs: number
  byAgent: Record<string, { ok: boolean; durationMs: number; synthetic: boolean; sessionID: string }>
}

export async function runSwarm(task: string, opts: SwarmOptions = {}): Promise<SwarmResult> {
  // Determine which agents to spawn
  const requested = (opts.agents ?? "build,test,review")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)

  const valid = listAgents()
  const unknown = requested.filter((r) => !valid.find((a) => a.name === r))
  if (unknown.length > 0) {
    throw new Error(`unknown agent(s): ${unknown.join(", ")}. available: ${valid.map((a) => a.name).join(", ")}`)
  }

  const swarmSessionID = opts.sessionID ?? `swarm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  const concurrency = opts.concurrency ?? 3
  const shared = opts.sharedSession === true

  // Emit swarm.started (under the swarm sessionID)
  await emit({
    agent: "coordinator",
    event: "swarm.started",
    task,
    sessionID: swarmSessionID,
    agents: requested,
    concurrency,
    sharedSession: shared
  })

  const start = Date.now()
  const results: SpawnResult[] = []
  const byAgent: SwarmResult["byAgent"] = {}

  // Run with bounded concurrency. Each worker gets its own sessionID unless
  // sharedSession is true. When the same agent appears multiple times in the
  // list (e.g. "build,build,test"), we add an index suffix to disambiguate:
  //   first build  -> swarm-<ts>-<rand>-build
  //   second build -> swarm-<ts>-<rand>-build-2
  //   third build  -> swarm-<ts>-<rand>-build-3
  const queue = [...requested]
  const inflight: Promise<void>[] = []
  // Track per-agent index within this swarm
  const agentIndex: Record<string, number> = {}
  while (queue.length > 0 || inflight.length > 0) {
    while (inflight.length < concurrency && queue.length > 0) {
      const name = queue.shift()!
      const idx = (agentIndex[name] = (agentIndex[name] ?? 0) + 1)
      const baseSession = `${swarmSessionID}-${name}`
      const workerSessionID = shared
        ? swarmSessionID
        : (idx === 1 ? baseSession : `${baseSession}-${idx}`)
      const p = spawnAgent(name, { task, sessionID: workerSessionID, synthetic: opts.synthetic })
        .then((r) => {
          results.push(r)
          byAgent[r.agent] = {
            ok: r.ok,
            durationMs: r.durationMs,
            synthetic: r.synthetic,
            sessionID: r.sessionID
          }
        })
        .catch((e) => {
          const r: SpawnResult = {
            agent: name, task, prompt: "", ok: false,
            response: (e as Error).message, durationMs: 0,
            synthetic: true, mode: "synthetic", fallbackReason: (e as Error).message,
            sessionID: workerSessionID
          }
          results.push(r)
          byAgent[name] = { ok: false, durationMs: 0, synthetic: true, sessionID: workerSessionID }
        })
        .finally(() => {
          inflight.splice(inflight.indexOf(p as any), 1)
        })
      inflight.push(p as any)
    }
    if (inflight.length > 0) {
      await Promise.race(inflight)
    }
  }

  const ok = results.every((r) => r.ok)
  await emit({
    agent: "coordinator",
    event: "swarm.complete",
    task,
    sessionID: swarmSessionID,
    agents: requested,
    ok,
    ok_count: results.filter((r) => r.ok).length,
    total: results.length,
    durationMs: Date.now() - start,
    sharedSession: shared,
    workerSessionIDs: results.map((r) => ({ agent: r.agent, sessionID: r.sessionID }))
  })

  return {
    task,
    swarmSessionID,
    sessionIDs: results.map((r) => r.sessionID),
    results,
    ok,
    durationMs: Date.now() - start,
    byAgent
  }
}
