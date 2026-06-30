// src/agents/runner.ts
// Spawn an agent. Reads the agent's .md prompt, emits agent events
// to the blackboard, and (if the agent is non-deterministic) prints
// the prompt to stdout so an attached LLM driver can pick it up.
//
// In the current build, the runner is "synthetic" — it does not call
// an LLM itself. Instead:
//   - It reads the agent's .md
//   - Emits `<agent>.spawned` event with the prompt and task
//   - Emits `<agent>.complete` event with a placeholder response
// The LLM driver (opencode TUI, or a future in-process client) reads
// these events and decides what to do.
//
// For deterministic agents (invariant-check, security, etc.) the
// runner actually executes them.

import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { AGENTS, getAgent, listAgents, groupByCategory, type AgentDefinition } from "./registry.js"
import { emit } from "../commands/pipeline-internals.js"
import { readFile, writeFile, mkdir } from "node:fs/promises"
import { runOpencodeLlm } from "../../lib/agents/llm-driver.js"

const __filename = fileURLToPath(import.meta.url)
const PKG_ROOT = resolve(__filename, "..", "..", "..")

export interface SpawnOptions {
  task: string
  /** Override the agent tier. */
  tier?: 0 | 1 | 2
  /**
   * Force a synthetic run (don't call an LLM). Default: true.
   * To enable real LLM via the opencode subprocess, set
   * AO_LLM_DRIVER=opencode in the environment, OR set
   * `driver: "opencode"` in SpawnOptions.
   */
  synthetic?: boolean
  /** Explicit LLM driver choice. Overrides env var. */
  driver?: "synthetic" | "opencode"
  /** Session ID for grouping. */
  sessionID?: string
  /** Hard timeout for the LLM subprocess, in ms. Default: from AO_LLM_TIMEOUT_MS or 90s. */
  timeoutMs?: number
  /** Explicit path to the opencode binary. Overrides PATH lookup. */
  opencodePath?: string
  /** Working directory for the LLM subprocess. Default: process.cwd(). */
  cwd?: string
  /** Extra args to pass to opencode BEFORE the task. */
  opencodeArgs?: string[]
}

export interface SpawnResult {
  agent: string
  task: string
  prompt: string
  ok: boolean
  response?: string
  durationMs: number
  /** true = synthetic (no LLM call), false = real (LLM driver was attempted). */
  synthetic: boolean
  /** Which mode was actually used. */
  mode: "deterministic" | "synthetic" | "opencode-subprocess" | "opencode-fallback"
  /** Why we fell back to synthetic, if we did. Empty string otherwise. */
  fallbackReason: string
  /** Session ID this agent ran under. Always set, even if the caller didn't pass one. */
  sessionID: string
}

/** Resolve which LLM driver to use, honoring env + explicit opts. */
function resolveDriver(opts: SpawnOptions): "synthetic" | "opencode" {
  if (opts.driver) return opts.driver
  const envDriver = String(process.env["AO_LLM_DRIVER"] ?? "").toLowerCase()
  if (envDriver === "opencode") return "opencode"
  if (envDriver === "synthetic" || envDriver === "none" || envDriver === "off") return "synthetic"
  // Backward compat: `synthetic: true` (the default) means "don't call LLM".
  if (opts.synthetic === false) return "opencode"
  return "synthetic"
}

/** Spawn a single agent. Emits blackboard events. */
export async function spawnAgent(name: string, opts: SpawnOptions): Promise<SpawnResult> {
  const def = getAgent(name)
  if (!def) {
    throw new Error(`unknown agent: ${name}. available: ${AGENTS.map((a) => a.name).join(", ")}`)
  }
  const start = Date.now()
  const sessionID = opts.sessionID ?? `spawn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  await emit({
    agent: def.name,
    event: `${def.name.replace(/-/g, ".")}.spawned`,
    task: opts.task,
    sessionID,
    tier: opts.tier ?? def.tier
  })

  const prompt = await readPrompt(def)

  // Deterministic agents: actually run them when possible.
  if (def.deterministic) {
    try {
      const response = await runDeterministic(def, opts.task)
      const ok = !response.startsWith("FAIL")
      await emit({
        agent: def.name,
        event: `${def.name.replace(/-/g, ".")}.complete`,
        task: opts.task,
        sessionID,
        tier: opts.tier ?? def.tier,
        ok,
        response: response.slice(0, 2000),
        mode: "deterministic"
      })
      return { agent: def.name, task: opts.task, prompt, ok, response, durationMs: Date.now() - start, synthetic: false, mode: "deterministic", fallbackReason: "", sessionID }
    } catch (e) {
      await emit({
        agent: def.name,
        event: `${def.name.replace(/-/g, ".")}.error`,
        task: opts.task,
        sessionID,
        error: (e as Error).message
      })
      return { agent: def.name, task: opts.task, prompt, ok: false, response: (e as Error).message, durationMs: Date.now() - start, synthetic: false, mode: "deterministic", fallbackReason: (e as Error).message, sessionID }
    }
  }

  // Non-deterministic (LLM-driven) agents. Choose driver.
  const driver = resolveDriver(opts)
  if (driver === "opencode") {
    const llmOpts: any = { task: opts.task, promptPath: def.promptFile, timeoutMs: opts.timeoutMs }
    if (opts.opencodePath) llmOpts.opencodePath = opts.opencodePath
    if (opts.cwd) llmOpts.cwd = opts.cwd
    if (opts.opencodeArgs) llmOpts.opencodeArgs = opts.opencodeArgs
    const llm = await runOpencodeLlm(llmOpts)
    if (llm.ok) {
      await emit({
        agent: def.name,
        event: `${def.name.replace(/-/g, ".")}.complete`,
        task: opts.task,
        sessionID,
        tier: opts.tier ?? def.tier,
        ok: true,
        response: llm.response.slice(0, 2000),
        prompt_length: prompt.length,
        mode: llm.mode,
        durationMs: llm.durationMs
      })
      return { agent: def.name, task: opts.task, prompt, ok: true, response: llm.response, durationMs: Date.now() - start, synthetic: false, mode: llm.mode, fallbackReason: "", sessionID }
    }
    // Fall through to synthetic on failure
    await emit({
      agent: def.name,
      event: `${def.name.replace(/-/g, ".")}.llm_fallback`,
      task: opts.task,
      sessionID,
      reason: llm.fallbackReason,
      stderr: llm.stderr.slice(0, 1000)
    })
    const response = `__llm_fallback__: ${llm.fallbackReason}. Prompt emitted to blackboard; awaiting LLM driver (opencode TUI) to provide response.`
    await emit({
      agent: def.name,
      event: `${def.name.replace(/-/g, ".")}.complete`,
      task: opts.task,
      sessionID,
      tier: opts.tier ?? def.tier,
      ok: true,
      response: response.slice(0, 2000),
      prompt_length: prompt.length,
      mode: "opencode-fallback",
      fallback_reason: llm.fallbackReason
    })
    return { agent: def.name, task: opts.task, prompt, ok: true, response, durationMs: Date.now() - start, synthetic: true, mode: "opencode-fallback", fallbackReason: llm.fallbackReason, sessionID }
  }

  // Default: synthetic. Emit a placeholder response; the LLM driver
  // (opencode TUI) reads the prompt and provides the real response.
  const response = `__pending_llm__: prompt emitted to blackboard; awaiting LLM driver (opencode) to provide response.`
  await emit({
    agent: def.name,
    event: `${def.name.replace(/-/g, ".")}.complete`,
    task: opts.task,
    sessionID,
    tier: opts.tier ?? def.tier,
    ok: true,
    response: response,
    prompt_length: prompt.length,
    mode: "synthetic"
  })
  return { agent: def.name, task: opts.task, prompt, ok: true, response, durationMs: Date.now() - start, synthetic: true, mode: "synthetic", fallbackReason: "", sessionID }
}

async function readPrompt(def: AgentDefinition): Promise<string> {
  const path = join(PKG_ROOT, def.promptFile)
  if (!existsSync(path)) {
    return `# ${def.name}\n\n${def.description}\n\n(prompt file not found at ${def.promptFile}; using stub)`
  }
  return readFileSync(path, "utf-8")
}

async function runDeterministic(def: AgentDefinition, task: string): Promise<string> {
  // For deterministic agents, run a small built-in implementation.
  // Each agent has a specific deterministic behavior.
  switch (def.name) {
    case "spec-writer": {
      const ts = Date.now()
      const id = `spec-${ts}`
      const path = join(process.cwd(), ".opencode", "blackboard", "specs", `${id}.md`)
      await mkdir(join(process.cwd(), ".opencode", "blackboard", "specs"), { recursive: true })
      const content = `# Spec: ${id}\n\n**Task**: ${task}\n\n**Created**: ${new Date().toISOString()}\n`
      await writeFile(path, content, "utf-8")
      return `wrote ${path}`
    }
    case "snapshot": {
      const ts = Date.now()
      const id = `snap-${ts}`
      const path = join(process.cwd(), ".opencode", "blackboard", "snapshots", `${id}.json`)
      await mkdir(join(process.cwd(), ".opencode", "blackboard", "snapshots"), { recursive: true })
      await writeFile(path, JSON.stringify({ id, ts: new Date().toISOString(), task, files: {} }, null, 2), "utf-8")
      return `wrote ${path}`
    }
    case "invariant-check":
    case "security": {
      // These run via pipeline-internals; if invoked standalone, return a placeholder.
      return `would scan current dir for ${def.name} violations (run via 'ao verify')`
    }
    case "postmortem": {
      const ts = Date.now()
      const id = `pm-${ts}`
      const path = join(process.cwd(), ".opencode", "blackboard", "postmortems", `${id}.md`)
      await mkdir(join(process.cwd(), ".opencode", "blackboard", "postmortems"), { recursive: true })
      const content = `# Postmortem: ${id}\n\n**Date**: ${new Date().toISOString()}\n**Task**: ${task}\n\n## Summary\nTBD\n\n## What happened\nTBD\n\n## Why\nTBD\n\n## Action items\n- TBD\n`
      await writeFile(path, content, "utf-8")
      return `wrote ${path}`
    }
    case "ledger": {
      const path = join(process.cwd(), ".opencode", "blackboard", "ledger.md")
      const existing = existsSync(path) ? await readFile(path, "utf-8") : "# Tech-debt ledger\n\n"
      const line = `- [${new Date().toISOString().slice(0, 10)}] ${task}\n`
      await writeFile(path, existing + line, "utf-8")
      return `appended to ${path}`
    }
    case "consolidator": {
      return `would consolidate priors from recent events (run via chaos-runner hook)`
    }
    case "baseline-shadow": {
      return `would compare current state to baseline (no-op in v0)`
    }
    case "chaos-runner": {
      return `would run chaos perturbation (configured via setInterval in plugin)`
    }
    default:
      return `deterministic stub for ${def.name}: ${task.slice(0, 100)}`
  }
}

export { AGENTS, getAgent, listAgents, groupByCategory }
export type { AgentDefinition }
