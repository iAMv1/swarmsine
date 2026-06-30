// src/commands/swarm.ts
// `ao swarm "<task>"` — run multiple agents in parallel on the same task.
// Each worker gets its own sessionID (e.g. `swarm-<ts>-build`), so the
// dashboard can show each worker's events independently. Use --shared-session
// to make all workers share one sessionID.

import { runSwarm } from "../agents/swarm.js"
import { AGENTS } from "../agents/registry.js"

  const HELP = `
\x1b[1mao swarm\x1b[0m — run multiple agents in parallel on the same task

usage:
  ao swarm "<task>" [--agents build,test,review] [--concurrency 3] [--synthetic]
                   [--session <id>] [--shared-session]

flags:
  --shared-session   all workers share one sessionID (legacy mode)
                     default: each worker gets swarm-<ts>-<agent> as its own sessionID

examples:
  ao swarm "refactor the auth module"
  ao swarm "audit the API" --agents security,review,red-team --concurrency 3
  ao swarm "ship a hello world endpoint" --agents spec-writer,build,test,review
  ao swarm "tighter coordination" --shared-session  # one session, all workers

default agents: build, test, review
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

export default async function swarm(args: string[]): Promise<void> {
  if (!args[0] || args[0] === "help" || args[0] === "--help" || args[0] === "-h") {
    console.log(HELP)
    return
  }

  const task = args[0]
  let agents = "build,test,review"
  let concurrency = 3
  let synthetic = true
  let sessionID: string | undefined
  let sharedSession = false

  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--agents") agents = args[++i]
    else if (args[i] === "--concurrency" || args[i] === "-c") concurrency = parseInt(args[++i] ?? "3", 10)
    else if (args[i] === "--synthetic") synthetic = true
    else if (args[i] === "--no-synthetic") synthetic = false
    else if (args[i] === "--session") sessionID = args[++i]
    else if (args[i] === "--shared-session") sharedSession = true
  }

  console.log(`${C.bold}${C.cyan}swarm${C.reset} ${C.dim}task:${C.reset} ${task}`)
  console.log(`${C.dim}agents:${C.reset} ${agents}    ${C.dim}concurrency:${C.reset} ${concurrency}    ${C.dim}synthetic:${C.reset} ${synthetic}    ${C.dim}shared-session:${C.reset} ${sharedSession}`)

  const result = await runSwarm(task, { agents, concurrency, synthetic, sessionID, sharedSession })

  console.log("")
  console.log(`${C.bold}results${C.reset}  (${result.results.length} agents, ${result.durationMs}ms total)`)
  console.log(`${C.dim}swarm sessionID: ${result.swarmSessionID}${C.reset}`)
  if (result.sessionIDs.length > 0) {
    console.log(`${C.dim}worker sessionIDs:${C.reset}`)
    for (const r of result.results) {
      const tag = r.ok ? `${C.green}✓${C.reset}` : `${C.red}✗${C.reset}`
      const synth = r.synthetic ? `${C.dim}(synthetic)${C.reset}` : ""
      console.log(`  ${tag} ${C.bold}${r.agent.padEnd(18)}${C.reset} ${C.dim}${r.sessionID}${C.reset}  ${r.durationMs}ms  ${synth}`)
      if (r.response && r.response.length > 0 && !r.synthetic) {
        console.log(`    ${C.dim}${r.response.slice(0, 200).replace(/\n/g, " ")}${C.reset}`)
      }
    }
  }
  console.log("")
  const ok = result.ok ? `${C.green}swarm complete${C.reset}` : `${C.red}swarm had failures${C.reset}`
  console.log(ok)
  process.exit(result.ok ? 0 : 1)
}
