// src/commands/init.ts
// `ao init [path]` — create a thin .opencode/ in a target project.
//
// What gets created:
//   <path>/.opencode/
//     opencode.json    ← generated, plugin paths point to THIS package's lib
//     AGENTS.md        ← base constitution (project can override by editing)
//     blackboard/      ← empty, system state lives here
//     priors.md        ← empty, the system appends here over time
//     specs/           ← empty, per-task specs land here
//     README.md        ← explains the layout
//
// Idempotent: if .opencode/ already exists, asks before overwriting.

import { existsSync, mkdirSync, writeFileSync, readFileSync, cpSync, readdirSync, statSync } from "node:fs"
import { join, dirname, resolve, relative, isAbsolute, normalize, sep } from "node:path"
import { fileURLToPath } from "node:url"

const __filename = fileURLToPath(import.meta.url)
const PKG_ROOT = resolve(dirname(__filename), "..", "..")
const TEMPLATE = join(PKG_ROOT, "lib")

const CYAN = "\x1b[36m"
const GREEN = "\x1b[32m"
const YELLOW = "\x1b[33m"
const DIM = "\x1b[2m"
const BOLD = "\x1b[1m"
const RESET = "\x1b[0m"

function log(msg: string) { console.log(msg) }
function info(msg: string) { log(`${CYAN}${msg}${RESET}`) }
function ok(msg: string) { log(`${GREEN}✓${RESET} ${msg}`) }
function warn(msg: string) { log(`${YELLOW}!${RESET} ${msg}`) }

function usage(): never {
  console.error("usage: ao init [path]")
  console.error("  path: target project directory (default: current directory)")
  process.exit(1)
}

function prompt(question: string): boolean {
  // Read from stdin synchronously. Returns true if user says yes.
  // NOTE: uses the already-imported readFileSync — NOT require() which is
  // unavailable in ESM (this package is "type": "module").
  if (question) process.stdout.write(question + " ")
  const buf = readFileSync(0 as unknown as string, "utf-8").trim().toLowerCase()
  return buf === "y" || buf === "yes"
}

function buildOpencodeJson(targetDir: string, pkgRoot: string): string {
  // Schema-valid opencode.json. Per the real schema (opencode 1.17):
  // - top-level additionalProperties: false → no _ao field
  // - "skills" (plural) at top level, with paths/urls
  // - command entries need { template, ... }
  // - agent entries need { prompt, ... }
  // - opencode auto-discovers .opencode/agent/, .opencode/command/, .opencode/skill/
  //   from the project, so we COPY the lib assets into the project.
  const libPath = join(pkgRoot, "lib")
  return JSON.stringify({
    "$schema": "https://opencode.ai/config.json",
    "default_agent": "build",
    "instructions": ["AGENTS.md"],
    "permission": {
      "edit": {
        "sandbox/**": "allow",
        "AGENTS.md": "ask",
        "*": "ask"
      },
      "bash": {
        "git *": "allow",
        "npm *": "allow",
        "npx *": "allow",
        "node *": "allow",
        "echo *": "allow",
        "cat *": "allow",
        "ls *": "allow",
        "tsc *": "allow",
        "rm *": "deny",
        "*": "ask"
      },
      "webfetch": "allow",
      "read": "allow",
      "grep": "allow",
      "glob": "allow"
    },
    "plugin": [
      toPath(join(libPath, "plugins", "blackboard-writer.ts")),
      toPath(join(libPath, "plugins", "tier-gate.ts")),
      toPath(join(libPath, "plugins", "retry-budget.ts")),
      toPath(join(libPath, "plugins", "chaos-runner.ts")),
      toPath(join(libPath, "plugins", "antifragility-gate.ts")),
      toPath(join(libPath, "plugins", "snapshot-manager.ts")),
      toPath(join(libPath, "plugins", "provenance.ts")),
      toPath(join(libPath, "plugins", "consolidator.ts")),
      toPath(join(libPath, "plugins", "escalation.ts"))
    ],
    "skills": {
      "paths": [toPath(libPath)]
    }
  }, null, 2) + "\n"
}

function toPath(p: string): string {
  // Normalize to forward slashes for cross-platform JSON readability
  return p.replace(/\\/g, "/")
}

function buildProjectReadme(targetDir: string, pkgRoot: string): string {
  return `# .opencode/ — swarmsine

This directory is managed by [\`swarmsine\`](${pkgRoot}). Don't delete it; it's the project's memory and audit trail.

## Layout

| File / Dir | Purpose | Managed by |
|---|---|---|
| \`opencode.json\` | opencode config (model, plugins, agents). Generated. | \`ao init\` |
| \`AGENTS.md\` | Constitution: modes, tiers, invariants, output contract. Edit to customize. | you (edit), \`ao init\` (template) |
| \`blackboard/\` | Append-only event log + per-task state. | the system |
| \`blackboard/events.jsonl\` | Source of truth. Every tool call, every agent event. | the system |
| \`blackboard/board.json\` | Snapshot derived from events. Bounded to last 200. | the system |
| \`blackboard/specs/\` | Per-task specs written by the ship command. | the system |
| \`blackboard/priors.md\` | Learned failure modes. Append-only. | the system (and you) |

## Common commands

From this project dir:

\`\`\`powershell
ao start      # launches dashboard on http://localhost:7777 + opencode TUI
ao stop       # stops the dashboard (never touches opencode)
ao status     # shows state
ao tui        # terminal ticker (in another terminal)
ao test       # runs the package's test suite
\`\`\`

## Editing AGENTS.md

The constitution (\`AGENTS.md\`) sets the rules every agent reads. Customize it for your project:

- Add project-specific invariants (e.g., "no console.log left in src/")
- Add project-specific tier rules (e.g., "schema changes always T2")
- Add project-specific conventions (e.g., "use Conventional Commits")

The system appends priors to \`blackboard/priors.md\` over time. Review it.

## Re-init

If you move the \`swarmsine\` package or update it, re-run \`ao init\` to regenerate \`opencode.json\`. Your \`AGENTS.md\`, \`blackboard/\`, and \`priors.md\` are preserved.
`
}

function buildProjectAgentsMd(overrides = ""): string {
  // The base constitution, with a clear "## Project-specific overrides" section
  // appended. The user fills in the overrides.
  const base = readFileSync(join(TEMPLATE, "constitution", "AGENTS.md"), "utf-8")
  const projectSection = `

---

## Project-specific overrides

The system reads the entire file above plus the section below. Add your project's rules here.

<!--
Examples:
- "All TypeScript files must pass tsc --noEmit before commit"
- "Database migrations: T2 always; require human approval"
- "Tests must use vitest, not jest"
- "Do not modify files in src/legacy/"
-->

${overrides.trim() ? overrides : "<!-- add overrides above this line -->"}
`
  return base + projectSection
}

function copyDir(src: string, dest: string): void {
  if (!existsSync(src)) return
  mkdirSync(dest, { recursive: true })
  cpSync(src, dest, { recursive: true, force: true })
}

function countFiles(dir: string): number {
  if (!existsSync(dir)) return 0
  let n = 0
  function walk(d: string) {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name))
      else n++
    }
  }
  walk(dir)
  return n
}

export default async function init(args: string[]): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log("usage: ao init [path]")
    console.log("")
    console.log("Initialize .opencode/ in a target project directory.")
    console.log("Default path: current directory.")
    process.exit(0)
  }

  const target = args[0] ? resolve(args[0]) : process.cwd()

  if (!existsSync(target)) {
    console.error(`\x1b[31merror:\x1b[0m target directory does not exist: ${target}`)
    process.exit(1)
  }

  const stat = statSync(target)
  if (!stat.isDirectory()) {
    console.error(`\x1b[31merror:\x1b[0m target is not a directory: ${target}`)
    process.exit(1)
  }

  const opencodeDir = join(target, ".opencode")
  const exists = existsSync(opencodeDir)

  if (exists) {
    warn(`.opencode/ already exists at ${opencodeDir}`)
    info("This will overwrite opencode.json (your AGENTS.md, blackboard/, priors.md are preserved).")
    process.stdout.write("> Continue? [y/N] ")
    if (!prompt("")) {
      console.log("aborted.")
      process.exit(1)
    }
  }

  log("")
  info(`initializing .opencode/ in ${target}`)
  log(`${DIM}package: ${PKG_ROOT}${RESET}`)
  log("")

  // 1. Create directory structure
  mkdirSync(opencodeDir, { recursive: true })
  mkdirSync(join(opencodeDir, "blackboard"), { recursive: true })
  mkdirSync(join(opencodeDir, "blackboard", "specs"), { recursive: true })
  ok(`created ${relative(process.cwd(), opencodeDir) || ".opencode"}`)

  // 2. Write opencode.json
  const opencodeJson = buildOpencodeJson(target, PKG_ROOT)
  writeFileSync(join(opencodeDir, "opencode.json"), opencodeJson, "utf-8")
  ok("wrote opencode.json (plugin paths → package lib)")

  // 3. Write AGENTS.md (preserves existing if present)
  const agentsPath = join(opencodeDir, "AGENTS.md")
  if (existsSync(agentsPath)) {
    ok("preserved existing AGENTS.md")
  } else {
    writeFileSync(agentsPath, buildProjectAgentsMd(), "utf-8")
    ok("wrote AGENTS.md (base constitution + override section)")
  }

  // 4. Write README
  writeFileSync(join(opencodeDir, "README.md"), buildProjectReadme(target, PKG_ROOT), "utf-8")
  ok("wrote README.md")

  // 4b. Copy system assets (agents, commands, skills) to the project so
  // opencode can auto-discover them. These are the canonical sources
  // from the package's lib/. Re-running `ao init` will refresh them.
  copyDir(join(TEMPLATE, "agents"), join(opencodeDir, "agent"))
  ok(`copied ${countFiles(join(opencodeDir, "agent"))} agent files to .opencode/agent/`)
  copyDir(join(TEMPLATE, "commands"), join(opencodeDir, "command"))
  ok(`copied ${countFiles(join(opencodeDir, "command"))} command files to .opencode/command/`)
  // Skills are at lib/skills/<name>/SKILL.md. opencode scans the skill dir
  // paths declared in opencode.json's skills.paths. We declare lib/ in
  // the generated config; opencode will walk it and find skills.

  // 5. Bootstrap priors.md if missing
  const priorsPath = join(opencodeDir, "blackboard", "priors.md")
  if (!existsSync(priorsPath)) {
    writeFileSync(priorsPath, "# Priors — learned failure modes\n\nAppend a one-line prior each time the system discovers a non-obvious failure mode. Format: `- <iso>  <mode>: <failure mode> — <check that catches it>`\n", "utf-8")
    ok("wrote blackboard/priors.md")
  } else {
    ok("preserved existing blackboard/priors.md")
  }

  // 6. Bootstrap board.json if missing
  const boardPath = join(opencodeDir, "blackboard", "board.json")
  if (!existsSync(boardPath)) {
    const initial = {
      cards: [],
      last_event_ts: null,
      uptime_started_at: new Date().toISOString(),
      counters: { build: 0, test: 0, review: 0, pipeline: 0, heal: 0 }
    }
    writeFileSync(boardPath, JSON.stringify(initial, null, 2), "utf-8")
    ok("wrote blackboard/board.json")
  } else {
    ok("preserved existing blackboard/board.json")
  }

  // 7. .gitkeep in specs/
  const specsDir = join(opencodeDir, "blackboard", "specs")
  if (existsSync(specsDir) && readdirSync(specsDir).length === 0) {
    writeFileSync(join(specsDir, ".gitkeep"), "", "utf-8")
    ok("wrote blackboard/specs/.gitkeep")
  }

  log("")
  ok(`${BOLD}done.${RESET}`)
  log("")
  log(`${CYAN}next:${RESET}`)
  log(`  cd ${relative(process.cwd(), target) || "."}`)
  log(`  ao start                   # dashboard on http://localhost:7777 + opencode`)
  log("")
  log(`${CYAN}in another terminal:${RESET}`)
  log(`  ao tui                     # terminal ticker`)
  log("")
  log(`${CYAN}customize:${RESET}`)
  log(`  edit .opencode/AGENTS.md to add project-specific rules`)
  log("")
}
