#!/usr/bin/env node
// bin/postinstall.cjs — runs after `npm install` (or `npm install -g`).
//
// Does NOT auto-initialize a project. The user must run `ao init`
// in each project they want to use it in. This file just:
//
//   1. Verifies the install worked
//   2. Prints a short "next steps" message
//   3. Stays silent if NO_POSTINSTALL_HINT=1 (e.g., in CI)

const { existsSync } = require("node:fs")
const { join, resolve, dirname } = require("node:path")

if (process.env.NO_POSTINSTALL_HINT === "1") process.exit(0)
if (process.env.npm_config_silent) process.exit(0)
if (process.env.AO_SKIP_POSTINSTALL) process.exit(0)

const PKG_ROOT = resolve(dirname(__filename), "..")
const pkg = require(join(PKG_ROOT, "package.json"))
const isGlobal = process.env.npm_config_global === "true" || !!process.env.NPM_GLOBAL

// Verify the install: tsx and the CLI file should both exist.
const tsxOk = existsSync(join(PKG_ROOT, "node_modules", "tsx", "dist", "cli.mjs"))
const cliOk = existsSync(join(PKG_ROOT, "src", "cli.ts"))

if (!tsxOk || !cliOk) {
  // Don't fail the install — just warn. Some users install with
  // --omit=dev or in restricted environments.
  if (tsxOk === false) {
    process.stderr.write("[ao] warning: tsx not installed. `ao` may not work.\n")
  }
  if (cliOk === false) {
    process.stderr.write("[ao] warning: src/cli.ts missing. package may be incomplete.\n")
  }
}

// Pretty banner — only for interactive installs (TTY + not CI).
const isTTY = !!process.stdout.isTTY
const isCI = !!process.env.CI
if (!isTTY || isCI) process.exit(0)

const banner = [
  "",
  "  \x1b[1;36m┌────────────────────────────────────────────┐\x1b[0m",
  "  \x1b[1;36m│\x1b[0m  \x1b[1mao\x1b[0m \x1b[2mv" + pkg.version + "\x1b[0m installed" + (isGlobal ? " globally" : "") + "                  \x1b[1;36m│\x1b[0m",
  "  \x1b[1;36m│\x1b[0m                                            \x1b[1;36m│\x1b[0m",
  "  \x1b[1;36m│\x1b[0m  Get started:                            \x1b[1;36m│\x1b[0m",
  "  \x1b[1;36m│\x1b[0m    cd your-project                      \x1b[1;36m│\x1b[0m",
  "  \x1b[1;36m│\x1b[0m    " + (isGlobal ? "ao" : "npx ao") + " init                            \x1b[1;36m│\x1b[0m",
  "  \x1b[1;36m│\x1b[0m    " + (isGlobal ? "ao" : "npx ao") + " pipeline \"your task\"            \x1b[1;36m│\x1b[0m",
  "  \x1b[1;36m│\x1b[0m                                            \x1b[1;36m│\x1b[0m",
  "  \x1b[1;36m│\x1b[0m  Docs: " + (pkg.homepage || "").padEnd(36) + "\x1b[1;36m│\x1b[0m",
  "  \x1b[1;36m└────────────────────────────────────────────┘\x1b[0m",
  ""
].join("\n")
process.stdout.write(banner + "\n")
