// src/skills/runner.ts
// Skill runner: reads a SKILL.md file, processes the tag extensions
// (<ask>, <fetch>, <set>, <note>), and runs the skill interactively.
//
// Supported tags (extension to plain markdown):
//   <ask user="Your question" options="a,b,c" default="a" />
//     Interactive prompt. In TTY: asks via readline. In pipe: uses default.
//     The chosen value replaces the tag in the rendered output.
//
//   <fetch url="https://..." mode="text|json" />
//     HTTP fetch. The body (or JSON value) is inlined as a fenced code block.
//     Default mode: text. Timeout: 15s.
//
//   <set name="key" value="value" />
//     Sets a variable. Later <ask> tags can reference it as {{key}}.
//
//   <note kind="info|warn|tip" />
//     Visual callout in the rendered output.
//
// The output is a "rendered" version of the skill, with tags expanded.
// Future: <exec> tags that run shell commands. <mcp> tags that call
// MCP tools. <agent> tags that spawn agents. (v0 keeps the tag set
// minimal but extensible.)

import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createInterface } from "node:readline"

const __filename = fileURLToPath(import.meta.url)
const PKG_ROOT = resolve(__filename, "..", "..", "..")

export interface SkillStep {
  /** Either a literal markdown line, or a tag operation. */
  kind: "text" | "ask" | "fetch" | "set" | "note"
  text?: string
  // ask
  user?: string
  options?: string[]
  default?: string
  // fetch
  url?: string
  mode?: "text" | "json"
  // set
  name?: string
  value?: string
  // note
  kind_?: "info" | "warn" | "tip"
}

export interface ParsedSkill {
  title: string
  steps: SkillStep[]
  variables: Record<string, string>
}

const TAG_RE = /<(ask|fetch|set|note)\b([^>]*?)\/>|<(ask|fetch|set|note)\b([^>]*?)>([\s\S]*?)<\/\3>/g
const ATTR_RE = /(\w+)="([^"]*)"/g

function parseAttrs(s: string): Record<string, string> {
  // ATTR_RE is module-scoped, but it's used locally and never has /g,
  // so lastIndex doesn't persist in a problematic way. Still, reset
  // for safety.
  ATTR_RE.lastIndex = 0
  const out: Record<string, string> = {}
  let m: RegExpExecArray | null
  while ((m = ATTR_RE.exec(s)) !== null) out[m[1]] = m[2]
  return out
}

export function parseSkill(md: string): ParsedSkill {
  const steps: SkillStep[] = []
  const variables: Record<string, string> = {}

  // Critical: TAG_RE has /g flag, so lastIndex is stateful. Reset
  // it at the start of every parseSkill call so we always start
  // matching from the beginning of the input.
  TAG_RE.lastIndex = 0

  // Walk the file line by line. Inline tags within text lines are
  // split into separate steps. This keeps the simple model: each step
  // is either text or one tag.
  const lines = md.split("\n")
  let title = ""
  for (const raw of lines) {
    if (!title && /^#\s+/.test(raw)) {
      title = raw.replace(/^#\s+/, "").trim()
      steps.push({ kind: "text", text: raw + "\n" })
      continue
    }
    if (raw.trim() === "") {
      steps.push({ kind: "text", text: "\n" })
      continue
    }
    // Find any tag in this line. Reset lastIndex for each line so we
    // don't carry state across lines.
    TAG_RE.lastIndex = 0
    const matches: { tag: string; attrs: Record<string, string>; start: number; end: number; _match: RegExpExecArray }[] = []
    let m: RegExpExecArray | null
    let lastMatch: RegExpExecArray | null = null
    while ((m = TAG_RE.exec(raw)) !== null) {
      lastMatch = m
      const tag = m[1] ?? m[3]
      const attrStr = m[2] ?? m[4]
      const inner = m[5]  // undefined for self-closing tags
      matches.push({ tag, attrs: parseAttrs(attrStr ?? ""), start: m.index, end: m.index + m[0].length, _match: m })
      if (inner) {
        // Inline-block tag like <note>text</note>
        steps.push({ kind: "note", kind_: (parseAttrs(attrStr ?? "").kind as any) || "info", text: inner })
      }
    }
    if (matches.length === 0) {
      steps.push({ kind: "text", text: raw + "\n" })
    } else {
      // Text before, between, and after tags
      let cursor = 0
      for (const mt of matches) {
        if (mt.start > cursor) {
          steps.push({ kind: "text", text: raw.slice(cursor, mt.start) + "\n" })
        }
        if (!mt.end) {
          // block tag without inner (e.g., <ask ... />) — already captured
        }
        if (mt.tag === "ask") {
          steps.push({
            kind: "ask",
            user: mt.attrs.user,
            options: mt.attrs.options ? mt.attrs.options.split(",").map((s) => s.trim()) : undefined,
            default: mt.attrs.default
          })
        } else if (mt.tag === "fetch") {
          steps.push({ kind: "fetch", url: mt.attrs.url, mode: (mt.attrs.mode as any) || "text" })
        } else if (mt.tag === "set") {
          steps.push({ kind: "set", name: mt.attrs.name, value: mt.attrs.value })
          if (mt.attrs.name) variables[mt.attrs.name] = mt.attrs.value ?? ""
        } else if (mt.tag === "note" && mt._match && !mt._match[5]) {
          // Self-closing note, no inner text
          steps.push({ kind: "note", kind_: (mt.attrs.kind as any) || "info", text: "" })
        }
        cursor = mt.end
      }
      if (cursor < raw.length) {
        steps.push({ kind: "text", text: raw.slice(cursor) + "\n" })
      }
    }
  }
  return { title, steps, variables }
}

/** Interactive prompt. TTY: ask via readline. Pipe: use default. */
export async function promptUser(question: string, options: string[] | undefined, def: string | undefined): Promise<string> {
  const opts = options && options.length > 0 ? options : undefined
  if (!process.stdin.isTTY) {
    // No TTY — use default
    return def ?? opts?.[0] ?? ""
  }
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    const optStr = opts ? ` [${opts.join("/")}]` : ""
    const defStr = def ? ` (default: ${def})` : ""
    rl.question(`\x1b[36m? ${question}${optStr}${defStr}: \x1b[0m`, (answer) => {
      rl.close()
      const v = answer.trim()
      if (v === "") {
        resolve(def ?? opts?.[0] ?? "")
      } else if (opts && !opts.includes(v)) {
        console.log(`  (not in options; using as-is)`)
        resolve(v)
      } else {
        resolve(v)
      }
    })
  })
}

/** HTTP fetch. */
export async function fetchUrl(url: string, mode: "text" | "json" = "text"): Promise<string> {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), 15_000)
  try {
    const r = await fetch(url, { signal: ctrl.signal })
    if (!r.ok) return `(fetch failed: ${r.status} ${r.statusText})`
    const body = await r.text()
    if (mode === "json") {
      try {
        return "```json\n" + JSON.stringify(JSON.parse(body), null, 2) + "\n```"
      } catch {
        return "```\n" + body.slice(0, 5000) + "\n```"
      }
    }
    return "```\n" + body.slice(0, 5000) + "\n```"
  } catch (e) {
    return `(fetch error: ${(e as Error).message})`
  } finally {
    clearTimeout(t)
  }
}

/** Render a parsed skill to text, executing ask/fetch interactively. */
export async function renderSkill(skill: ParsedSkill, opts: { silent?: boolean; variables?: Record<string, string> } = {}): Promise<string> {
  const variables = { ...skill.variables, ...(opts.variables ?? {}) }
  const out: string[] = []
  for (const step of skill.steps) {
    if (step.kind === "text") {
      out.push(interpolate(step.text ?? "", variables))
    } else if (step.kind === "ask") {
      const answer = await promptUser(step.user ?? "?", step.options, step.default)
      if (step.user) variables[`_ask_${hashKey(step.user)}`] = answer
      out.push(`> ${step.user} → ${answer}`)
    } else if (step.kind === "fetch") {
      if (!step.url) { out.push("(fetch: missing url)"); continue }
      const body = await fetchUrl(step.url, step.mode)
      out.push(`> fetched: ${step.url}\n${body}`)
    } else if (step.kind === "set") {
      if (step.name) variables[step.name] = step.value ?? ""
    } else if (step.kind === "note") {
      const k = step.kind_ ?? "info"
      const color = k === "warn" ? "\x1b[33m" : k === "tip" ? "\x1b[36m" : "\x1b[2m"
      out.push(`${color}[${k.toUpperCase()}] ${step.text ?? ""}\x1b[0m`)
    }
  }
  return out.join("")
}

function interpolate(s: string, vars: Record<string, string>): string {
  return s.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? `{{${k}}}`)
}

function hashKey(s: string): string {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return Math.abs(h).toString(36)
}

/** Find a skill by name. Looks in lib/skills/<name>/SKILL.md or lib/skills/<name>.md */
export function findSkillPath(name: string): string | null {
  const candidates = [
    join(PKG_ROOT, "lib", "skills", name, "SKILL.md"),
    join(PKG_ROOT, "lib", "skills", `${name}.md`),
    join(process.cwd(), ".opencode", "skill", `${name}.md`),
    join(process.cwd(), ".opencode", "skill", name, "SKILL.md")
  ]
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  return null
}

export function loadSkill(name: string): ParsedSkill {
  const path = findSkillPath(name)
  if (!path) throw new Error(`skill not found: ${name}`)
  const content = readFileSync(path, "utf-8")
  return parseSkill(content)
}
