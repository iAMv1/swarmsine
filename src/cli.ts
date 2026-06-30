// src/cli.ts
// Command dispatcher for the swarmsine CLI.
//
// Subcommands:
//   ao init [path]       initialize .opencode/ in a target project
//   ao start             start the dashboard server (and opencode) in cwd
//   ao stop              stop the dashboard server
//   ao status            show orchestrator state
//   ao tui               run the terminal dashboard
//   ao test              run the test suite
//   ao pipeline [desc]   run the deterministic pipeline (no AI, no API key)
//   ao verify            run just the deterministic verifiers (no AI)
//   ao otel-export       emit OpenTelemetry GenAI spans from events.jsonl
//   ao help              show this help

import { existsSync } from "node:fs"
import { join, dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const __filename = fileURLToPath(import.meta.url)
const PKG_ROOT = resolve(dirname(__filename), "..")

const HELP = `
  \x1b[1mao\x1b[0m / \x1b[1mswarmsine\x1b[0m — self-healing, event-sourced, tier-gated agent harness

usage:
  ao <command> [args]

commands:
  \x1b[36minit [path]\x1b[0m       initialize .opencode/ in a target project (default: cwd)
  \x1b[36mstart\x1b[0m             start the dashboard server (and opencode) in cwd
  \x1b[36mstop\x1b[0m              stop the dashboard server
  \x1b[36mstatus\x1b[0m            show orchestrator state
  \x1b[36mtui\x1b[0m               run the terminal dashboard (polls localhost:7777)
  \x1b[36mtest [suite]\x1b[0m      run the test suite (ao test --list for suites)
  \x1b[36magents\x1b[0m            list, show, and spawn the 16 agents
  \x1b[36mswarm\x1b[0m             run multiple agents in parallel on the same task
  \x1b[36mskill\x1b[0m             list, show, and run skills (with <ask>, <fetch>, <set>, <note>)
  \x1b[36mmcp\x1b[0m               list, inspect, and call MCP (Model Context Protocol) servers
  \x1b[36mpipeline [desc]\x1b[0m    run the deterministic pipeline (no AI, no API key)
  \x1b[36mverify\x1b[0m             run just the deterministic verifiers (no AI)
  \x1b[36motel-export\x1b[0m       emit OpenTelemetry GenAI spans from events.jsonl
  \x1b[36mhelp\x1b[0m              show this help
two modes:
  \x1b[2m# Layer 1 (always on, free, foldable, no AI):\x1b[0m
  ao pipeline / ao verify → 9 plugins + 6 deterministic steps, no LLM
  The system is useful even with zero AI access. Production-graded.

  \x1b[2m# Layer 2 (optional, AI-enhanced):\x1b[0m
  ao init in a project + opencode (with model) → 16 agents, /ship pipeline
  Run AI-powered work when you have a model. Inherits opencode's config.

typical workflow:
  \x1b[2m# in a new project (Layer 1 + Layer 2):\x1b[0m
  cd my-project
  ao init                       # creates .opencode/ + agents + plugins
  ao pipeline "add hello world" # runs immediately, no API key
  ao start                      # dashboard + opencode (if you want AI)
  ao tui                        # watch the kanban

  \x1b[2m# pure deterministic (no opencode, no AI):\x1b[0m
  ao pipeline / ao verify       # everything else is optional
`.trim()

async function main() {
  const args = process.argv.slice(2)
  const cmd = args[0]

  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
    console.log(HELP)
    process.exit(0)
  }

  if (cmd === "--version" || cmd === "-v") {
    const pkg = await import("../package.json", { with: { type: "json" } })
    console.log(`ao ${(pkg as any).default?.version ?? "0.0.0"}`)
    process.exit(0)
  }

  const handler = await resolveHandler(cmd)
  if (!handler) {
    console.error(`\x1b[31merror:\x1b[0m unknown command: ${cmd}`)
    console.error(`run \x1b[36mao help\x1b[0m for usage`)
    process.exit(1)
  }

  await handler(args.slice(1))
}

async function resolveHandler(cmd: string): Promise<((args: string[]) => Promise<void>) | null> {
  const candidates = [
    join(PKG_ROOT, "src", "commands", `${cmd}.ts`),
    join(PKG_ROOT, "src", "commands", `${cmd}.js`)
  ]
  const found = candidates.find((c) => existsSync(c))
  if (!found) {
    if (process.env["DEBUG"]) console.error(`[debug] no file found for command '${cmd}' in ${PKG_ROOT}/src/commands/`)
    return null
  }
  try {
    const url = new URL(`file:///${found.replace(/\\/g, "/")}`).href
    if (process.env["DEBUG"]) console.error(`[debug] importing ${url}`)
    const mod = await import(url)
    if (process.env["DEBUG"]) console.error(`[debug] import ok, default is ${typeof mod.default}`)
    return mod.default as (args: string[]) => Promise<void>
  } catch (e) {
    console.error(`\x1b[31merror:\x1b[0m failed to load command '${cmd}': ${(e as Error).message}`)
    if (process.env["DEBUG"]) console.error(e)
    return null
  }
}

main().catch((e) => {
  console.error(`\x1b[31mfatal:\x1b[0m ${(e as Error).message}`)
  if (process.env["DEBUG"]) console.error(e)
  process.exit(1)
})
