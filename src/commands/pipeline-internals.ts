// src/commands/pipeline-internals.ts
// Internal functions shared between pipeline.ts and verify.ts.
// Not exported via the CLI — not a user-facing command.

import { readFile, writeFile, mkdir, stat } from "node:fs/promises"
import { existsSync, appendFileSync, writeFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"

export const ROOT = process.cwd()
export const BB = join(ROOT, ".opencode", "blackboard")
export const EVENTS = join(BB, "events.jsonl")
export const BOARD = join(BB, "board.json")
export const SPECS = join(BB, "specs")
export const SNAPSHOTS = join(BB, "snapshots")

// ---------- event emission ----------

export async function emit(event: any): Promise<void> {
  if (!existsSync(BB)) await mkdir(BB, { recursive: true })
  const line = JSON.stringify({ ts: new Date().toISOString(), ...event }) + "\n"
  appendFileSync(EVENTS, line)
}

export async function ensureBoard(): Promise<void> {
  if (!existsSync(BB)) await mkdir(BB, { recursive: true })
  if (!existsSync(EVENTS)) writeFileSync(EVENTS, "")
  if (!existsSync(BOARD)) {
    const initial = {
      cards: [],
      last_event_ts: null,
      uptime_started_at: new Date().toISOString(),
      counters: { build: 0, test: 0, review: 0, pipeline: 0, heal: 0 }
    }
    writeFileSync(BOARD, JSON.stringify(initial, null, 2))
  }
  if (!existsSync(SPECS)) await mkdir(SPECS, { recursive: true })
  if (!existsSync(SNAPSHOTS)) await mkdir(SNAPSHOTS, { recursive: true })
}

// ---------- invariant + security patterns ----------

export interface InvariantViolation {
  invariant: number
  rule: string
  file: string
  line: number
  evidence: string
  severity: "blocker" | "major" | "minor"
}

export const INVARIANT_PATTERNS: { id: number; rule: string; pattern: RegExp; severity: "blocker" | "major" | "minor" }[] = [
  { id: 1, rule: "no destructive shell ops",         pattern: /\b(rm\s+-rf|git\s+reset\s+--hard|DROP\s+TABLE|TRUNCATE)\b/i,    severity: "blocker" },
  { id: 2, rule: "no hardcoded secrets",              pattern: /(api[_-]?key|secret|password|token)\s*[:=]\s*["'][a-zA-Z0-9_\-]{16,}["']/i, severity: "blocker" },
  { id: 3, rule: "no sql string concat",              pattern: /["'`]SELECT\s+.*["'`]\s*\+/i,                                  severity: "blocker" },
  { id: 4, rule: "no eval()",                          pattern: /\beval\s*\(/,                                                  severity: "blocker" },
  { id: 5, rule: "no innerHTML assignment",           pattern: /\.innerHTML\s*=/,                                              severity: "major" },
  { id: 6, rule: "no child_process.exec with string", pattern: /\bexec\s*\(\s*["'`]/,                                          severity: "major" },
  { id: 7, rule: "no console.log in committed code",  pattern: /\bconsole\.log\s*\(/,                                           severity: "minor" },
  { id: 8, rule: "no TODO without context",           pattern: /\bTODO\s*$/m,                                                  severity: "minor" }
]

export const SECURITY_PATTERNS = INVARIANT_PATTERNS.slice(0, 6)

export async function scanFile(filePath: string, absPath: string, patterns: typeof INVARIANT_PATTERNS): Promise<InvariantViolation[]> {
  const violations: InvariantViolation[] = []
  if (!existsSync(absPath)) return violations
  let content: string
  try {
    content = await readFile(absPath, "utf-8")
  } catch {
    return violations
  }
  const lines = content.split("\n")
  for (let i = 0; i < lines.length; i++) {
    for (const p of patterns) {
      if (p.pattern.test(lines[i])) {
        violations.push({
          invariant: p.id,
          rule: p.rule,
          file: filePath,
          line: i + 1,
          evidence: lines[i].trim().slice(0, 200),
          severity: p.severity
        })
      }
    }
  }
  return violations
}

export async function listScannableFiles(): Promise<string[]> {
  const skip = ["node_modules", ".git", "dist", "build", ".next", "coverage", ".opencode", "snapshots"]
  const out: string[] = []
  async function walk(dir: string) {
    let entries: import("node:fs").Dirent[] = []
    try { entries = await (await import("node:fs/promises")).readdir(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (skip.includes(e.name)) continue
      const full = join(dir, e.name)
      if (e.isDirectory()) await walk(full)
      else if (/\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go)$/i.test(e.name)) {
        out.push(relative(ROOT, full).replace(/\\/g, "/"))
      }
    }
  }
  await walk(ROOT)
  return out
}

export async function runInvariantCheck(): Promise<{ ok: boolean; violations: InvariantViolation[]; files: number }> {
  const files = await listScannableFiles()
  const all: InvariantViolation[] = []
  for (const f of files) {
    const v = await scanFile(f, join(ROOT, f), INVARIANT_PATTERNS)
    all.push(...v)
  }
  const blockers = all.filter((v) => v.severity === "blocker")
  const ok = blockers.length === 0
  await emit({
    agent: "invariant-check",
    event: "invariant.complete",
    checked: INVARIANT_PATTERNS.length,
    violations: all,
    files: files.length,
    tier: 1,
    ok,
    mode: "deterministic"
  })
  return { ok, violations: all, files: files.length }
}

export async function runSecurityCheck(): Promise<{ ok: boolean; issues: InvariantViolation[]; files: number }> {
  const files = await listScannableFiles()
  const all: InvariantViolation[] = []
  for (const f of files) {
    const v = await scanFile(f, join(ROOT, f), SECURITY_PATTERNS)
    all.push(...v)
  }
  const blockers = all.filter((v) => v.severity === "blocker")
  const ok = blockers.length === 0
  await emit({
    agent: "security",
    event: "security.complete",
    issues: all,
    files: files.length,
    tier: 1,
    ok,
    mode: "deterministic"
  })
  return { ok, issues: all, files: files.length }
}

export async function sha256(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256")
    const s = createReadStream(path)
    s.on("data", (c) => h.update(c))
    s.on("end", () => resolve(h.digest("hex")))
    s.on("error", reject)
  })
}
