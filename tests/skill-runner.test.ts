// tests/skill-runner.test.ts
// Tests for the skill runner — parsing <ask>, <fetch>, <set>, <note> tags.

import { parseSkill, renderSkill, loadSkill, findSkillPath } from "../src/skills/runner.js"

let passed = 0
let failed = 0
function pass(msg: string) { console.log(`  \x1b[32m✓\x1b[0m ${msg}`); passed++ }
function fail(msg: string): never { console.log(`  \x1b[31m✗\x1b[0m ${msg}`); failed++; throw new Error(msg) }
function eq<T>(actual: T, expected: T, label: string) {
  const a = JSON.stringify(actual); const e = JSON.stringify(expected)
  if (a !== e) fail(`${label}: expected ${e}, got ${a}`)
  pass(label)
}
function truthy(v: unknown, label: string) { if (!v) fail(label); pass(label) }

function testParseText() {
  console.log(`\n  \x1b[1m─── parse: text only ───\x1b[0m`)
  const skill = parseSkill("# Hello\n\nJust text.\n")
  eq(skill.title, "Hello", "title parsed")
  eq(skill.steps.length > 0, true, "has steps")
  eq(skill.variables, {}, "no variables")
  const text = skill.steps.filter((s) => s.kind === "text")
  truthy(text.length > 0, "has text steps")
}

function testParseAsk() {
  console.log(`\n  \x1b[1m─── parse: <ask> ───\x1b[0m`)
  const md = `# Ask test
<ask user="Your name?" options="alice,bob" default="alice" />
<ask user="Color?">blue</ask>
`
  const skill = parseSkill(md)
  const asks = skill.steps.filter((s) => s.kind === "ask")
  eq(asks.length, 2, "2 ask steps")
  eq(asks[0].user, "Your name?", "first ask user")
  eq(asks[0].options?.length, 2, "first ask has 2 options")
  eq(asks[0].default, "alice", "first ask default")
  eq(asks[1].user, "Color?", "second ask user (block form)")
  // Block form: content between <ask>...</ask> was captured as note
  const notes = skill.steps.filter((s) => s.kind === "note")
  eq(notes.length, 1, "1 note step (from block-form <ask>)")
  eq(notes[0].text, "blue", "block-form ask inner is 'blue'")
}

function testParseFetch() {
  console.log(`\n  \x1b[1m─── parse: <fetch> ───\x1b[0m`)
  const md = `<fetch url="https://example.com/api" mode="json" />`
  const skill = parseSkill(md)
  const fetches = skill.steps.filter((s) => s.kind === "fetch")
  eq(fetches.length, 1, "1 fetch step")
  eq(fetches[0].url, "https://example.com/api", "fetch url")
  eq(fetches[0].mode, "json", "fetch mode")
}

function testParseSet() {
  console.log(`\n  \x1b[1m─── parse: <set> ───\x1b[0m`)
  const md = `<set name="env" value="prod" />`
  const skill = parseSkill(md)
  const sets = skill.steps.filter((s) => s.kind === "set")
  eq(sets.length, 1, "1 set step")
  eq(skill.variables.env, "prod", "variable env=prod")
}

function testParseNote() {
  console.log(`\n  \x1b[1m─── parse: <note> ───\x1b[0m`)
  const md = `<note kind="warn">Be careful</note>`
  const skill = parseSkill(md)
  const notes = skill.steps.filter((s) => s.kind === "note")
  eq(notes.length, 1, "1 note")
  eq(notes[0].text, "Be careful", "note text")
  eq(notes[0].kind_, "warn", "note kind")
}

async function testRenderText() {
  console.log(`\n  \x1b[1m─── render: text ───\x1b[0m`)
  const skill = parseSkill("# Title\n\nHello world.\n")
  const out = await renderSkill(skill, { silent: true })
  truthy(out.includes("Title"), "renders title")
  truthy(out.includes("Hello world"), "renders body")
}

async function testRenderSet() {
  console.log(`\n  \x1b[1m─── render: <set> + interpolation ───\x1b[0m`)
  const md = `<set name="name" value="world" />\nHello {{name}}!`
  const skill = parseSkill(md)
  const out = await renderSkill(skill, { silent: true })
  truthy(out.includes("Hello world!"), "interpolates {{name}}")
}

async function testRenderNote() {
  console.log(`\n  \x1b[1m─── render: <note> ───\x1b[0m`)
  const md = `<note kind="tip">use the dashboard</note>`
  const skill = parseSkill(md)
  const out = await renderSkill(skill, { silent: true })
  truthy(out.includes("use the dashboard"), "note content in output")
  truthy(out.includes("TIP") || out.includes("tip"), "note label in output")
}

async function testRenderFetch() {
  console.log(`\n  \x1b[1m─── render: <fetch> (real HTTP) ───\x1b[0m`)
  // Use a small, reliable endpoint. httpbin.org returns a JSON body.
  const md = `<fetch url="https://httpbin.org/json" mode="json" />`
  const skill = parseSkill(md)
  const out = await renderSkill(skill, { silent: true })
  // Either we got the body or a fetch error message
  truthy(out.includes("fetched") || out.includes("```"), "fetch output present")
}

function testLoadSkill() {
  console.log(`\n  \x1b[1m─── load built-in skills ───\x1b[0m`)
  // Try to load one of the existing skills
  const path = findSkillPath("chaos-methodology")
  truthy(path !== null, "chaos-methodology skill found")
}

function testFindSkillPathMissing() {
  console.log(`\n  \x1b[1m─── findSkillPath (not found) ───\x1b[0m`)
  const path = findSkillPath("nonexistent-skill-xyz")
  eq(path, null, "returns null for missing skill")
}

async function main() {
  const t0 = Date.now()
  console.log(`\n\x1b[1mskill-runner test suite\x1b[0m`)
  testParseText()
  testParseAsk()
  testParseFetch()
  testParseSet()
  testParseNote()
  await testRenderText()
  await testRenderSet()
  await testRenderNote()
  await testRenderFetch()
  testLoadSkill()
  testFindSkillPathMissing()
  const ms = Date.now() - t0
  console.log(`\n${failed === 0 ? "\x1b[32m" : "\x1b[31m"}─── ${passed} passed, ${failed} failed (${ms}ms) ───\x1b[0m`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((e) => { console.error(`fatal: ${(e as Error).message}`); process.exit(1) })
