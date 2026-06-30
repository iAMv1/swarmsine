// src/commands/agents.ts
// `ao agents list|show|spawn` — interact with the 13 agents.

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { AGENTS, listAgents, getAgent, groupByCategory } from "../agents/registry.js"
import { spawnAgent } from "../agents/runner.js"

const HELP = `
\x1b[1mao agents\x1b[0m — list, show, and spawn the orchestrator's agents

usage:
  ao agents list [--category <name>] [--deterministic] [--llm]
  ao agents show <name>
  ao agents spawn <name> [task] [--synthetic] [--session <id>]

agents: ${AGENTS.length} total across 6 categories
  build, test, review, invariant-check, security, differential,
  snapshot, rollback, postmortem, ledger, red-team, consolidator,
  baseline-shadow, chaos-runner, coordinator

categories: build, verify, learn, heal, observe, coordinate
`.trim()

const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m"
}

function colorForTier(tier: 0 | 1 | 2): string {
  return tier === 0 ? C.green : tier === 1 ? C.yellow : C.red
}

export default async function agents(args: string[]): Promise<void> {
  const sub = args[0]
  if (!sub || sub === "help" || sub === "--help" || sub === "-h") {
    console.log(HELP)
    return
  }

  if (sub === "list") {
    const opts: { category?: any; deterministic?: boolean } = {}
    for (let i = 1; i < args.length; i++) {
      if (args[i] === "--category") opts.category = args[++i]
      if (args[i] === "--deterministic") opts.deterministic = true
      if (args[i] === "--llm") opts.deterministic = false
    }
    const filtered = listAgents(opts)
    const grouped = groupByCategory()
    for (const [cat, agents] of Object.entries(grouped)) {
      const inCat = agents.filter((a) => filtered.includes(a))
      if (inCat.length === 0) continue
      console.log(`\n${C.bold}${C.cyan}${cat.toUpperCase()}${C.reset}`)
      for (const a of inCat) {
        const t = colorForTier(a.tier)
        const det = a.deterministic ? `${C.dim}(deterministic)${C.reset}` : `${C.yellow}(LLM)${C.reset}`
        console.log(`  ${t}T${a.tier}${C.reset}  ${C.bold}${a.name.padEnd(18)}${C.reset} ${a.description}  ${det}`)
      }
    }
    console.log(`\n${C.dim}${filtered.length} agents${C.reset}`)
    return
  }

  if (sub === "show") {
    const name = args[1]
    if (!name) { console.error("usage: ao agents show <name>"); process.exit(1) }
    const def = getAgent(name)
    if (!def) {
      console.error(`${C.red}unknown agent:${C.reset} ${name}`)
      console.error(`available: ${AGENTS.map((a) => a.name).join(", ")}`)
      process.exit(1)
    }
    console.log(`${C.bold}${def.name}${C.reset}  ${C.cyan}${def.category}${C.reset}  T${def.tier}  ${def.deterministic ? "deterministic" : "LLM-driven"}`)
    console.log(`${C.dim}${def.description}${C.reset}`)
    console.log(`${C.dim}prompt: ${def.promptFile}${C.reset}`)
    return
  }

  if (sub === "spawn") {
    const name = args[1]
    if (!name) { console.error("usage: ao agents spawn <name> [task]"); process.exit(1) }
    const def = getAgent(name)
    if (!def) {
      console.error(`${C.red}unknown agent:${C.reset} ${name}`)
      process.exit(1)
    }
    const task = args.slice(2).join(" ") || `<no task given>`

    let synthetic = true  // default: synthetic (no LLM)
    let sessionID: string | undefined
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--synthetic") synthetic = true
      if (args[i] === "--no-synthetic") synthetic = false
      if (args[i] === "--session") sessionID = args[++i]
    }

    console.log(`${C.cyan}spawning${C.reset} ${C.bold}${def.name}${C.reset} on task: ${C.dim}${task}${C.reset}`)
    const result = await spawnAgent(name, { task, synthetic, sessionID })
    const tag = result.ok ? `${C.green}✓${C.reset}` : `${C.red}✗${C.reset}`
    console.log(`${tag} ${C.bold}${result.agent}${C.reset} ${C.dim}(${result.durationMs}ms, ${result.synthetic ? "synthetic" : "real"})${C.reset}`)
    if (result.response) {
      console.log(`${C.dim}${result.response.slice(0, 500)}${C.reset}`)
    }
    return
  }

  console.error(`unknown subcommand: ${sub}`)
  console.log(HELP)
  process.exit(1)
}
