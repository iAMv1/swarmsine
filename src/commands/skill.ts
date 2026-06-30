// src/commands/skill.ts
// `ao skill list|show|run` — interact with skills.

import { existsSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { findSkillPath, loadSkill, parseSkill, renderSkill } from "../skills/runner.js"

const HELP = `
\x1b[1mao skill\x1b[0m — list, show, and run skills

usage:
  ao skill list
  ao skill show <name>
  ao skill run <name> [--silent] [--var key=value]

supported skill tags (in SKILL.md):
  <ask user="?" options="a,b" default="a" />     interactive prompt
  <fetch url="https://..." mode="text|json" />  HTTP fetch, inlined
  <set name="key" value="value" />               set a variable
  <note kind="info|warn|tip">text</note>        visual callout
  {{variable}}                                   interpolation

skill discovery:
  1. <pkg>/lib/skills/<name>/SKILL.md
  2. <pkg>/lib/skills/<name>.md
  3. .opencode/skill/<name>.md
  4. .opencode/skill/<name>/SKILL.md
`.trim()

const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m"
}

function listSkills(): { name: string; path: string }[] {
  const seen = new Map<string, string>()
  // Check the lib/skills/ folder
  const candidates: string[] = []
  // PKG_ROOT would be cleaner; we fall back to cwd-relative paths for now.
  candidates.push(join(process.cwd(), "lib", "skills"))
  candidates.push(join(process.cwd(), ".opencode", "skill"))
  // We can't easily get PKG_ROOT here, so use a couple of guesses + cwd
  candidates.push(join(process.cwd(), "lib", "skills"))
  candidates.push(join(process.cwd(), ".opencode", "skill"))

  for (const dir of candidates) {
    if (!existsSync(dir)) continue
    let entries: string[]
    try { entries = readdirSync(dir) } catch { continue }
    for (const e of entries) {
      const full = join(dir, e)
      let isSkill = false
      let name = e
      try {
        const st = statSync(full)
        if (st.isDirectory()) {
          if (existsSync(join(full, "SKILL.md"))) {
            isSkill = true
            name = e
          }
        } else if (e.endsWith(".md")) {
          isSkill = true
          name = e.replace(/\.md$/, "")
        }
      } catch {}
      if (isSkill && !seen.has(name)) seen.set(name, full)
    }
  }
  return Array.from(seen.entries()).map(([name, path]) => ({ name, path }))
}

export default async function skill(args: string[]): Promise<void> {
  const sub = args[0]
  if (!sub || sub === "help" || sub === "--help" || sub === "-h") {
    console.log(HELP)
    return
  }

  if (sub === "list") {
    const skills = listSkills()
    if (skills.length === 0) {
      console.log(`${C.dim}no skills found in lib/skills/ or .opencode/skill/${C.reset}`)
      return
    }
    console.log(`${C.bold}${skills.length} skills${C.reset}`)
    for (const s of skills) {
      console.log(`  ${C.cyan}${s.name.padEnd(20)}${C.reset} ${C.dim}${s.path}${C.reset}`)
    }
    return
  }

  if (sub === "show") {
    const name = args[1]
    if (!name) { console.error("usage: ao skill show <name>"); process.exit(1) }
    const path = findSkillPath(name)
    if (!path) { console.error(`skill not found: ${name}`); process.exit(1) }
    const fs = await import("node:fs")
    const content = fs.readFileSync(path, "utf-8")
    console.log(content)
    return
  }

  if (sub === "run") {
    const name = args[1]
    if (!name) { console.error("usage: ao skill run <name>"); process.exit(1) }
    let silent = false
    const variables: Record<string, string> = {}
    for (let i = 2; i < args.length; i++) {
      if (args[i] === "--silent") silent = true
      if (args[i] === "--var") {
        const kv = args[++i] ?? ""
        const idx = kv.indexOf("=")
        if (idx > 0) variables[kv.slice(0, idx)] = kv.slice(idx + 1)
      }
    }
    let skill
    try {
      skill = loadSkill(name)
    } catch (e) {
      console.error(`${(e as Error).message}`)
      process.exit(1)
    }
    const output = await renderSkill(skill, { silent, variables })
    console.log(output)
    return
  }

  console.error(`unknown subcommand: ${sub}`)
  console.log(HELP)
  process.exit(1)
}
