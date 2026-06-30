#!/usr/bin/env node
// bin/ao.cjs — CLI entry point for agent-orchestrator.
//
// CommonJS so this file always works, regardless of how the package
// was installed (globally, locally, via npx, from git). The TS code
// is spawned via the locally-installed tsx, NOT via npx — so this
// works in environments where npx isn't on PATH.
//
// Layout:
//   bin/ao.cjs       ← this file (the entry point)
//   src/cli.ts       ← the real CLI (TypeScript, executed via tsx)
//   lib/...          ← the rest of the package

const { spawn } = require("node:child_process")
const { existsSync, statSync, readFileSync } = require("node:fs")
const { join, resolve, dirname, isAbsolute } = require("node:path")

// Resolve the package root from this file's location.
// bin/ao.cjs → <pkg>/bin/ao.cjs → <pkg>
const PKG_ROOT = resolve(dirname(__filename), "..")
const CLI_TS = join(PKG_ROOT, "src", "cli.ts")

// -- First-run experience -----------------------------------------------
// If the user runs `ao` in a directory without `.opencode/` and the
// command isn't one of the bootstrap commands (help, version, init,
// or any sub-command that doesn't need project state), suggest
// running `ao init` first.

const argv = process.argv.slice(2)
const cmd = argv[0]
const sub = argv[1]

// Commands that work WITHOUT .opencode/ being initialized.
// These read package state (agent registry, skill registry, MCP config)
// rather than project state.
const INIT_OPTIONAL = new Set([
  // First arg is the command
  "help", "--help", "-h",
  "--version", "-v",
  "init", "version",
  "agents",   // agents list, agents show, agents spawn
  "swarm",    // swarm emits events but works with just package
  "mcp",      // mcp list works without init
  "skill"     // skill list, skill show work without init
])
// (args, optional second arg) combos that work without init
const INIT_OPTIONAL_PAIRS = new Set([
  "agents list",
  "agents show",
  "mcp list",
  "mcp tools",
  "mcp call",
  "skill list",
  "skill show"
])
const cmdKey = sub ? `${cmd} ${sub}` : cmd
const isBootstrap = !cmd || INIT_OPTIONAL.has(cmd) || INIT_OPTIONAL_PAIRS.has(cmdKey)

if (!isBootstrap) {
  const cwd = process.cwd()
  const opencodeDir = join(cwd, ".opencode")
  if (!existsSync(opencodeDir)) {
    console.error("\x1b[33m" + "─".repeat(60) + "\x1b[0m")
    console.error("\x1b[33m●  swarmsine: not initialized in this directory\x1b[0m")
    console.error("\x1b[2m  cwd: " + cwd + "\x1b[0m")
    console.error("")
    console.error("  Run one of:")
    console.error("\x1b[36m    ao init\x1b[0m              initialize .opencode/ here")
    console.error("\x1b[36m    ao init . /path\x1b[0m        initialize in another directory")
    console.error("\x1b[36m    ao help\x1b[0m               show all commands")
    console.error("")
    console.error("  Or use the deterministic pipeline without init:")
    console.error("\x1b[36m    ao pipeline \"your task\"  ao verify  ao otel-export\x1b[0m")
    console.error("\x1b[33m" + "─".repeat(60) + "\x1b[0m")
    process.exit(2)
  }
}

// -- Sanity checks --------------------------------------------------------

if (!existsSync(CLI_TS)) {
  console.error("\x1b[31mfatal:\x1b[0m cannot find CLI at " + CLI_TS)
  console.error("the package appears to be incomplete. try reinstalling.")
  process.exit(1)
}

// -- Find tsx (locally installed, not via npx) --------------------------

// Walk up from the package root to find node_modules/tsx.
// In an npm-installable layout, tsx is a runtime dep so it's in
// <pkg>/node_modules/tsx. In a vendored layout, it might be in a
// parent node_modules. We check several locations.

function findTsx() {
  const candidates = [
    join(PKG_ROOT, "node_modules", "tsx", "dist", "cli.mjs"),
    join(PKG_ROOT, "..", "node_modules", "tsx", "dist", "cli.mjs"),
    join(PKG_ROOT, "node_modules", ".bin", "tsx") + (process.platform === "win32" ? ".cmd" : "")
  ]
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  return null
}

const tsxPath = findTsx()
const isWin = process.platform === "win32"

let cmd_, args
if (tsxPath && tsxPath.endsWith("cli.mjs")) {
  // node_modules/tsx/dist/cli.mjs — invoke via node
  cmd_ = process.execPath
  args = [tsxPath, CLI_TS, ...argv]
} else if (tsxPath) {
  // node_modules/.bin/tsx — invoke directly
  cmd_ = tsxPath
  args = [CLI_TS, ...argv]
} else {
  // tsx not installed locally — fall back to npx (last resort)
  // (only works if npx is on PATH; the user will see an error otherwise)
  cmd_ = isWin ? "npx.cmd" : "npx"
  args = ["--no-install", "tsx", CLI_TS, ...argv]
}

const child = spawn(cmd_, args, {
  stdio: "inherit",
  shell: !tsxPath,  // only use shell if we fell back to npx
  windowsHide: true,
  env: {
    ...process.env,
    AO_PKG_ROOT: PKG_ROOT,
    AO_VERSION: readPkgVersion()
  }
})

// -- Signal forwarding ----------------------------------------------------

let exiting = false
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) {
  process.on(sig, () => {
    if (exiting) return
    exiting = true
    if (child && !child.killed) {
      try { child.kill(sig) } catch (_) {}
    }
  })
}

child.on("exit", (code, signal) => {
  if (signal) {
    // Mirror shell exit codes for signals
    const sigCode = signal === "SIGINT" ? 130
      : signal === "SIGTERM" ? 143
      : signal === "SIGHUP" ? 129
      : 1
    process.exit(sigCode)
  }
  process.exit(code == null ? 0 : code)
})

child.on("error", (err) => {
  console.error("\x1b[31mfatal:\x1b[0m failed to spawn " + cmd_ + ": " + err.message)
  console.error("")
  console.error("This usually means tsx could not be found or is not executable.")
  console.error("Try: npm install --save-dev tsx")
  process.exit(1)
})

function readPkgVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(PKG_ROOT, "package.json"), "utf-8"))
    return pkg.version || "0.0.0"
  } catch {
    return "0.0.0"
  }
}
