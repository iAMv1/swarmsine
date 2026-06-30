// src/commands/verify.ts
// `ao verify` — run just the deterministic verifiers (no build/test).
// Useful for quick sanity checks: "is my code clean?" without doing a full pipeline.

import { join, relative, resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { ensureBoard, listScannableFiles, runInvariantCheck, runSecurityCheck } from "./pipeline-internals.js"

const __filename = fileURLToPath(import.meta.url)
const ROOT = process.cwd()

export default async function verify(_args: string[]): Promise<void> {
  await ensureBoard()

  console.log(`\x1b[1;36m─── verify (deterministic, no AI) ───\x1b[0m`)
  console.log(`\x1b[2mroot: ${ROOT}\x1b[0m`)
  console.log("")

  const files = await listScannableFiles()
  console.log(`\x1b[2m  scanning ${files.length} files\x1b[0m`)

  const inv = await runInvariantCheck()
  const sec = await runSecurityCheck()

  const allViolations = [...inv.violations, ...sec.issues]
  const blockers = allViolations.filter((v) => v.severity === "blocker")
  const majors = allViolations.filter((v) => v.severity === "major")
  const minors = allViolations.filter((v) => v.severity === "minor")

  console.log("")
  console.log(`  invariant: ${inv.violations.length} violations (${inv.ok ? "PASS" : "FAIL"})`)
  console.log(`  security:  ${sec.issues.length} issues (${sec.ok ? "PASS" : "FAIL"})`)
  console.log("")
  console.log(`  blockers: ${blockers.length}, majors: ${majors.length}, minors: ${minors.length}`)

  if (allViolations.length === 0) {
    console.log("")
    console.log(`\x1b[32m✓ all checks passed\x1b[0m`)
    process.exit(0)
  }

  console.log("")
  console.log("\x1b[33missues:\x1b[0m")
  for (const v of allViolations) {
    const color = v.severity === "blocker" ? "\x1b[31m" : v.severity === "major" ? "\x1b[33m" : "\x1b[2m"
    console.log(`  ${color}[${v.severity}]\x1b[0m ${v.file}:${v.line}  ${v.rule}`)
    console.log(`         ${v.evidence.slice(0, 100)}`)
  }

  process.exit(blockers.length > 0 ? 1 : 0)
}
