// tests/otel-export.test.ts
// Tests for the OTel GenAI exporter. Pure-function tests plus one
// integration test that runs the CLI subcommand end-to-end.
//
// Matches the project's test style: no test framework, pass/fail helpers,
// exit 0 on success, 1 on failure. Run via:
//   npx tsx tests/otel-export.test.ts

import { readFile, writeFile, mkdir } from "node:fs/promises"
import { existsSync } from "node:fs"
import { execSync } from "node:child_process"
import { join, dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createServer, IncomingMessage, ServerResponse } from "node:http"

import type { AoEvent, OtelExportRequest, OtelSpan } from "../lib/otel/types.js"
import {
  stableId, attr, attrMany, isoToNanos,
  isMappableEvent, operationNameFor, agentNameFor,
  eventToSpan, buildSpans
} from "../lib/otel/mapping.js"
import {
  buildExportRequest, toJson, toNdJson,
  defaultResource, defaultScope,
  SCOPE_NAME, SCOPE_VERSION, SERVICE_NAME
} from "../lib/otel/emitter.js"

const __filename = fileURLToPath(import.meta.url)
const PKG_ROOT = resolve(dirname(__filename), "..")
const SRC = join(PKG_ROOT, "src", "commands", "otel-export.ts")
const ROOT = process.cwd()
const TEST_ROOT = join(ROOT, ".tmp-otel-test")
const EVENTS = join(TEST_ROOT, ".opencode", "blackboard", "events.jsonl")

// ---------- harness ----------

let passed = 0
let failed = 0
function pass(msg: string) { console.log(`  \x1b[32m✓\x1b[0m ${msg}`); passed++ }
function fail(msg: string): never { console.log(`  \x1b[31m✗\x1b[0m ${msg}`); failed++; throw new Error(msg) }
function eq<T>(actual: T, expected: T, label: string) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) fail(`${label}: expected ${e}, got ${a}`)
  pass(label)
}
function truthy(v: unknown, label: string) {
  if (!v) fail(`${label}: expected truthy, got ${JSON.stringify(v)}`)
  pass(label)
}
function hasKey(obj: any, key: string, label: string) {
  if (!(key in obj)) fail(`${label}: missing key "${key}" in ${JSON.stringify(obj).slice(0, 200)}`)
  pass(label)
}
function hasAttr(span: OtelSpan, key: string): { key: string; value: any } | undefined {
  return span.attributes.find((a) => a.key === key)
}

// ---------- pure-function tests ----------

function testStableId() {
  console.log(`\n  \x1b[1m─── stableId ───\x1b[0m`)
  const a = stableId("hello")
  const b = stableId("hello")
  if (a !== b) fail("stableId not deterministic")
  pass("same input → same output")
  if (!/^[0-9a-f]{32}$/.test(a)) fail(`stableId default not 32-hex: ${a}`)
  pass("default length is 32 hex chars")
  const short = stableId("hello", 8)
  if (!/^[0-9a-f]{16}$/.test(short)) fail(`stableId(8) not 16-hex: ${short}`)
  pass("custom byte length honored")
  if (a === stableId("world")) fail("different input should produce different id")
  pass("different input → different output")
}

function testAttr() {
  console.log(`\n  \x1b[1m─── attr() ───\x1b[0m`)
  eq(attr("k", "v").value, { stringValue: "v" }, "string → stringValue")
  eq(attr("k", 42).value, { intValue: 42 }, "integer → intValue")
  eq(attr("k", 3.14).value, { doubleValue: 3.14 }, "float → doubleValue")
  eq(attr("k", true).value, { boolValue: true }, "bool → boolValue")
  eq(attr("k", ["a", "b"]).value.arrayValue?.values.length, 2, "string array")
  eq(attr("k", [1, 2, 3]).value.arrayValue?.values.length, 3, "int array")
  eq(attr("k", null).value, { stringValue: "" }, "null → empty string")
  eq(attr("k", undefined).value, { stringValue: "" }, "undefined → empty string")
  eq(attr("k", { foo: "bar" }).value, { stringValue: '{"foo":"bar"}' }, "object → JSON string")
}

function testIsoToNanos() {
  console.log(`\n  \x1b[1m─── isoToNanos ───\x1b[0m`)
  const ns = isoToNanos("2026-06-28T12:00:00.000Z")
  truthy(/^\d+$/.test(ns), "returns numeric string")
  // 2026-06-28T12:00:00.000Z = 1782648000 seconds * 1e9 = 1782648000000000000 ns
  eq(ns, "1782648000000000000", "epoch conversion")
  eq(isoToNanos("not a date"), "0", "invalid date → 0")
}

function testIsMappableEvent() {
  console.log(`\n  \x1b[1m─── isMappableEvent ───\x1b[0m`)
  if (!isMappableEvent({ ts: "x", type: "tool", tool: "read" } as AoEvent)) fail("tool:read should map")
  pass("tool:read mappable")
  if (isMappableEvent({ ts: "x", type: "tool", tool: "todowrite" } as AoEvent)) fail("todowrite should NOT map")
  pass("todowrite filtered")
  if (isMappableEvent({ ts: "x", type: "tool", tool: "question" } as AoEvent)) fail("question should NOT map")
  pass("question filtered")
  if (!isMappableEvent({ ts: "x", type: "lifecycle", event: "session.created" } as AoEvent)) fail("lifecycle should map")
  pass("lifecycle mappable")
  if (isMappableEvent({ ts: "x", type: "message", role: "user", text: "hi" } as AoEvent)) fail("message off by default")
  pass("message off by default")
  if (!isMappableEvent({ ts: "x", event: "build.complete" } as AoEvent)) fail("agent event should map")
  pass("agent event mappable")
}

function testOperationNameFor() {
  console.log(`\n  \x1b[1m─── operationNameFor ───\x1b[0m`)
  eq(operationNameFor({ ts: "x", type: "tool", tool: "read" } as AoEvent), "execute_tool", "tool → execute_tool")
  eq(operationNameFor({ ts: "x", type: "lifecycle", event: "x" } as AoEvent), "system_event", "lifecycle → system_event")
  eq(operationNameFor({ ts: "x", type: "message" } as AoEvent), "chat", "message → chat")
  eq(operationNameFor({ ts: "x", event: "build.complete" } as AoEvent), "invoke_agent", "build.complete → invoke_agent")
  eq(operationNameFor({ ts: "x", event: "tier-gate.decision" } as AoEvent), "invoke_agent", "tier-gate.decision → invoke_agent")
  eq(operationNameFor({ ts: "x", event: "chaos.complete" } as AoEvent), "invoke_agent", "chaos.complete → invoke_agent")
  eq(operationNameFor({ ts: "x", event: "weird.unknown.event" } as AoEvent), "system_event", "unknown → system_event")
}

function testEventToSpan() {
  console.log(`\n  \x1b[1m─── eventToSpan ───\x1b[0m`)

  // build.complete → invoke_agent span with required gen_ai.* attrs
  const buildEv: AoEvent = {
    ts: "2026-06-28T12:00:00.000Z",
    type: "agent",
    agent: "build",
    event: "build.complete",
    artifacts: ["sandbox/server.ts"],
    tier: 1,
    ok: true
  }
  const buildSpan = eventToSpan(buildEv)
  hasKey(buildSpan, "traceId", "build span has traceId")
  hasKey(buildSpan, "spanId", "build span has spanId")
  eq(buildSpan.name, "invoke_agent build", "build span name follows OTel convention")
  eq(buildSpan.kind, "SPAN_KIND_INTERNAL", "build span kind")
  eq(buildSpan.status.code, "STATUS_CODE_OK", "build span status OK")
  truthy(hasAttr(buildSpan, "gen_ai.operation.name"), "build span has gen_ai.operation.name")
  eq(hasAttr(buildSpan, "gen_ai.operation.name")?.value.stringValue, "invoke_agent", "build op name")
  truthy(hasAttr(buildSpan, "gen_ai.provider.name"), "build span has gen_ai.provider.name")
  eq(hasAttr(buildSpan, "gen_ai.provider.name")?.value.stringValue, "agent_orchestrator", "provider name")
  truthy(hasAttr(buildSpan, "ao.build.artifacts"), "build span carries artifacts")

  // test.complete → invoke_agent with passed/failed
  const testEv: AoEvent = {
    ts: "2026-06-28T12:00:01.000Z",
    type: "agent",
    agent: "test",
    event: "test.complete",
    passed: 5,
    failed: 0,
    ok: true
  }
  const testSpan = eventToSpan(testEv)
  eq(hasAttr(testSpan, "ao.test.passed")?.value.intValue, 5, "test passed count")
  eq(hasAttr(testSpan, "ao.test.failed")?.value.intValue, 0, "test failed count")

  // invariant.complete with violations
  const invEv: AoEvent = {
    ts: "2026-06-28T12:00:02.000Z",
    type: "agent",
    agent: "invariant-check",
    event: "invariant.complete",
    violations: [{ rule: "no-eval", file: "x.ts", line: 1 }],
    ok: false
  }
  const invSpan = eventToSpan(invEv)
  eq(hasAttr(invSpan, "ao.invariant.violation_count")?.value.intValue, 1, "invariant violation count")
  eq(invSpan.status.code, "STATUS_CODE_ERROR", "invariant failure → STATUS_CODE_ERROR")

  // tool event → execute_tool with kind CLIENT
  const toolEv: AoEvent = {
    ts: "2026-06-28T12:00:03.000Z",
    type: "tool",
    tool: "read",
    args: { filePath: "x.ts" },
    sessionID: "sess-1",
    callID: "call-1"
  }
  const toolSpan = eventToSpan(toolEv)
  eq(toolSpan.kind, "SPAN_KIND_CLIENT", "tool span kind = CLIENT")
  eq(hasAttr(toolSpan, "gen_ai.tool.name")?.value.stringValue, "read", "tool name")
  eq(hasAttr(toolSpan, "gen_ai.tool.call.id")?.value.stringValue, "call-1", "tool call id")
  eq(hasAttr(toolSpan, "gen_ai.conversation.id")?.value.stringValue, "sess-1", "sessionID → conversation.id")

  // chaos.complete with H score
  const chaosEv: AoEvent = {
    ts: "2026-06-28T12:00:04.000Z",
    type: "agent",
    agent: "chaos-runner",
    event: "chaos.complete",
    H: 0.12,
    verdict: "antifragile",
    ok: true
  }
  const chaosSpan = eventToSpan(chaosEv)
  eq(hasAttr(chaosSpan, "ao.antifragility_score")?.value.doubleValue, 0.12, "H score")
  eq(hasAttr(chaosSpan, "ao.antifragility_verdict")?.value.stringValue, "antifragile", "verdict")

  // Determinism: same input → same span id
  const a = eventToSpan(buildEv)
  const b = eventToSpan(buildEv)
  if (a.spanId !== b.spanId) fail("eventToSpan not deterministic")
  pass("eventToSpan is deterministic (same input → same spanId)")
}

function testBuildSpans() {
  console.log(`\n  \x1b[1m─── buildSpans ───\x1b[0m`)
  const events: AoEvent[] = [
    { ts: "2026-06-28T12:00:00.000Z", type: "lifecycle", event: "session.created", sessionID: "s1" },
    { ts: "2026-06-28T12:00:01.000Z", type: "agent", agent: "build", event: "build.complete", ok: true, sessionID: "s1" },
    { ts: "2026-06-28T12:00:02.000Z", type: "agent", agent: "test", event: "test.complete", passed: 5, failed: 0, ok: true, sessionID: "s1" },
    { ts: "2026-06-28T12:00:03.000Z", type: "tool", tool: "read", sessionID: "s1" },
    { ts: "2026-06-28T12:00:04.000Z", type: "agent", agent: "orchestrator", event: "pipeline.complete", spec: "ship-test", ok: true, sessionID: "s1" },
    { ts: "2026-06-28T12:00:05.000Z", type: "tool", tool: "todowrite" } // should be filtered
  ]
  const spans = buildSpans(events)
  truthy(spans.length > 0, "spans produced")
  // 6 events in, 1 filtered (todowrite) → 5 spans
  eq(spans.length, 5, "todowrite filtered out")
  // Sort by start time
  for (let i = 1; i < spans.length; i++) {
    if (spans[i].startTimeUnixNano < spans[i - 1].startTimeUnixNano) {
      fail("spans not sorted by start time")
    }
  }
  pass("spans sorted by start time")
  // session.created should be a root (no parentSpanId)
  const root = spans.find((s) => s.events[0]?.name === "lifecycle.session.created")
  truthy(root, "session.created span exists")
  if (root?.parentSpanId) fail("session.created should have no parent")
  pass("session.created is a root span")
  // Child events should have parentSpanId set
  const child = spans.find((s) => s.name === "invoke_agent build")
  truthy(child?.parentSpanId, "build span has parent (session.created)")
}

function testBuildExportRequest() {
  console.log(`\n  \x1b[1m─── buildExportRequest ───\x1b[0m`)
  const req = buildExportRequest([
    eventToSpan({ ts: "2026-06-28T12:00:00.000Z", type: "agent", agent: "build", event: "build.complete", ok: true })
  ])
  truthy(req.resourceSpans, "has resourceSpans")
  eq(req.resourceSpans.length, 1, "one resource")
  const rs = req.resourceSpans[0]
  truthy(rs.resource, "has resource")
  eq(rs.scopeSpans.length, 1, "one scope")
  const ss = rs.scopeSpans[0]
  eq(ss.scope.name, SCOPE_NAME, "scope name")
  eq(ss.scope.version, SCOPE_VERSION, "scope version")
  eq(ss.spans.length, 1, "one span")
  // Resource should advertise our service name
  const svcName = rs.resource.attributes.find((a) => a.key === "service.name")
  eq(svcName?.value.stringValue, SERVICE_NAME, "service.name attribute")
}

function testToJsonAndNdJson() {
  console.log(`\n  \x1b[1m─── toJson / toNdJson ───\x1b[0m`)
  const req1 = buildExportRequest([eventToSpan({ ts: "2026-06-28T12:00:00.000Z", type: "agent", agent: "a", event: "a.complete" })])
  const req2 = buildExportRequest([eventToSpan({ ts: "2026-06-28T12:00:01.000Z", type: "agent", agent: "b", event: "b.complete" })])
  const single = toJson(req1)
  truthy(single.length > 0, "toJson returns string")
  // Must round-trip
  const parsed = JSON.parse(single) as OtelExportRequest
  eq(parsed.resourceSpans[0].scopeSpans[0].spans.length, 1, "toJson round-trip")

  const nd = toNdJson([req1, req2])
  const lines = nd.trim().split("\n")
  eq(lines.length, 2, "ndjson has 2 lines for 2 requests")
  // Each line must be valid JSON
  for (const line of lines) JSON.parse(line)
  pass("each ndjson line parses as JSON")
}

// ---------- CLI integration test ----------
//
// We import the handler directly and capture stdout via a hooked write.
// This avoids the spawn-with-shell issue on Windows sandboxes where
// `cmd.exe` may not be on PATH, while still exercising the real handler
// with real events.jsonl I/O.

import otelExport from "../src/commands/otel-export.js"

async function writeEventsToFixture(events: AoEvent[]) {
  await mkdir(join(TEST_ROOT, ".opencode", "blackboard"), { recursive: true })
  const lines = events.map((e) => JSON.stringify(e)).join("\n")
  // Overwrite (not append) so prior test runs don't pollute counts.
  await writeFile(EVENTS, lines + (lines ? "\n" : ""), "utf-8")
}

async function clearEvents() {
  await mkdir(join(TEST_ROOT, ".opencode", "blackboard"), { recursive: true })
  await writeFile(EVENTS, "", "utf-8")
}

interface CliRunResult { code: number; stdout: string; stderr: string; endpointRequests: OtelExportRequest[] }

async function runCli(args: string[], opts: { cwd?: string; captureEndpoint?: { port: number } } = {}): Promise<CliRunResult> {
  const prevCwd = process.cwd()
  process.chdir(opts.cwd ?? TEST_ROOT)

  // Hook stdout/stderr
  const origWrite = process.stdout.write.bind(process.stdout)
  const origErrWrite = process.stderr.write.bind(process.stderr)
  let stdout = ""
  let stderr = ""
  ;(process.stdout as any).write = (chunk: any, ..._rest: any[]): boolean => {
    stdout += typeof chunk === "string" ? chunk : chunk.toString("utf-8")
    return true
  }
  ;(process.stderr as any).write = (chunk: any, ..._rest: any[]): boolean => {
    stderr += typeof chunk === "string" ? chunk : chunk.toString("utf-8")
    return true
  }

  // Hook process.exit so it doesn't kill the test runner
  const origExit = process.exit
  let exitCode = 0
  ;(process as any).exit = (code: number) => { exitCode = code ?? 0; throw new Error("__EXIT__") }

  // Optional mock endpoint server
  const endpointRequests: OtelExportRequest[] = []
  let server: ReturnType<typeof createServer> | undefined
  if (opts.captureEndpoint) {
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      let body = ""
      req.on("data", (c) => { body += c.toString() })
      req.on("end", () => {
        try { endpointRequests.push(JSON.parse(body) as OtelExportRequest) } catch {}
        res.statusCode = 200
        res.end("ok")
      })
    })
    await new Promise<void>((resolve) => server!.listen(opts.captureEndpoint!.port, "127.0.0.1", () => resolve()))
    args = [...args, "--endpoint", `http://127.0.0.1:${opts.captureEndpoint.port}/v1/traces`]
  }

  try {
    try {
      await otelExport(args)
    } catch (e) {
      if ((e as Error).message !== "__EXIT__") throw e
    }
  } finally {
    ;(process.stdout as any).write = origWrite
    ;(process.stderr as any).write = origErrWrite
    ;(process as any).exit = origExit
    process.chdir(prevCwd)
    if (server) await new Promise<void>((r) => server!.close(() => r()))
  }
  return { code: exitCode, stdout, stderr, endpointRequests }
}

async function testCliHelp() {
  console.log(`\n  \x1b[1m─── CLI: help ───\x1b[0m`)
  const r = await runCli(["--help"])
  eq(r.code, 0, "exit 0")
  truthy(r.stdout.includes("ao otel-export"), "help mentions command")
  truthy(r.stdout.includes("--endpoint"), "help documents --endpoint")
  truthy(r.stdout.includes("--last"), "help documents --last")
}

async function testCliStdout() {
  console.log(`\n  \x1b[1m─── CLI: stdout (NDJSON) ───\x1b[0m`)
  await clearEvents()
  await writeEventsToFixture([
    { ts: "2026-06-28T12:00:00.000Z", type: "lifecycle", event: "session.created", sessionID: "s1" },
    { ts: "2026-06-28T12:00:01.000Z", type: "agent", agent: "build", event: "build.complete", ok: true, sessionID: "s1" },
    { ts: "2026-06-28T12:00:02.000Z", type: "agent", agent: "test", event: "test.complete", passed: 5, failed: 0, ok: true, sessionID: "s1" },
    { ts: "2026-06-28T12:00:03.000Z", type: "agent", agent: "orchestrator", event: "pipeline.complete", spec: "x", ok: true, sessionID: "s1" }
  ])
  const r = await runCli([])
  eq(r.code, 0, "exit 0")
  const lines = r.stdout.trim().split("\n")
  eq(lines.length, 1, "one OTLP envelope line")
  const req = JSON.parse(lines[0]) as OtelExportRequest
  truthy(req.resourceSpans, "valid OTLP envelope")
  const spans = req.resourceSpans[0].scopeSpans[0].spans
  eq(spans.length, 4, "4 spans emitted (session.created + 3 agents)")
  for (const s of spans) {
    const op = s.attributes.find((a) => a.key === "gen_ai.operation.name")
    if (!op) fail(`span "${s.name}" missing gen_ai.operation.name`)
  }
  pass("all spans carry gen_ai.operation.name")
}

async function testCliFileOutput() {
  console.log(`\n  \x1b[1m─── CLI: file output ───\x1b[0m`)
  await clearEvents()
  await writeEventsToFixture([
    { ts: "2026-06-28T12:00:00.000Z", type: "agent", agent: "build", event: "build.complete", ok: true }
  ])
  const outFile = join(TEST_ROOT, "traces.json")
  const r = await runCli(["--out", "file", "--file", outFile])
  eq(r.code, 0, "exit 0")
  if (!existsSync(outFile)) fail(`output file not written: ${outFile}`)
  pass("output file written")
  const content = await readFile(outFile, "utf-8")
  truthy(content.length > 0, "file non-empty")
  const req = JSON.parse(content.trim().split("\n")[0]) as OtelExportRequest
  truthy(req.resourceSpans, "valid envelope in file")
}

async function testCliEndpoint() {
  console.log(`\n  \x1b[1m─── CLI: HTTP endpoint ───\x1b[0m`)
  await clearEvents()
  await writeEventsToFixture([
    { ts: "2026-06-28T12:00:00.000Z", type: "lifecycle", event: "session.created", sessionID: "s1" },
    { ts: "2026-06-28T12:00:01.000Z", type: "agent", agent: "build", event: "build.complete", ok: true, sessionID: "s1" },
    { ts: "2026-06-28T12:00:02.000Z", type: "agent", agent: "test", event: "test.complete", passed: 5, failed: 0, ok: true, sessionID: "s1" },
    { ts: "2026-06-28T12:00:03.000Z", type: "agent", agent: "orchestrator", event: "pipeline.complete", spec: "x", ok: true, sessionID: "s1" }
  ])
  const r = await runCli([], { captureEndpoint: { port: 14318 } })
  eq(r.code, 0, "exit 0")
  truthy(r.endpointRequests.length > 0, "endpoint received payload")
  if (r.endpointRequests.length > 0) {
    const spans = r.endpointRequests[0].resourceSpans[0].scopeSpans[0].spans
    eq(spans.length, 4, "4 spans received by endpoint")
  }
}

async function testCliFilter() {
  console.log(`\n  \x1b[1m─── CLI: --last filter ───\x1b[0m`)
  await writeEventsToFixture([
    { ts: "2026-06-28T12:00:00.000Z", type: "agent", agent: "build", event: "build.complete", ok: true },
    { ts: "2026-06-28T12:00:01.000Z", type: "agent", agent: "test", event: "test.complete", ok: true, passed: 1, failed: 0 },
    { ts: "2026-06-28T12:00:02.000Z", type: "agent", agent: "review", event: "review.complete", ok: true, approved: true },
    { ts: "2026-06-28T12:00:03.000Z", type: "agent", agent: "invariant-check", event: "invariant.complete", ok: true, violations: [] },
    { ts: "2026-06-28T12:00:04.000Z", type: "agent", agent: "orchestrator", event: "pipeline.complete", ok: true }
  ])
  const r = await runCli(["--last", "2"])
  eq(r.code, 0, "exit 0")
  const req = JSON.parse(r.stdout.trim().split("\n")[0]) as OtelExportRequest
  const spans = req.resourceSpans[0].scopeSpans[0].spans
  eq(spans.length, 2, "--last 2 → 2 spans")
}

async function testCliEmptyEvents() {
  console.log(`\n  \x1b[1m─── CLI: empty events.jsonl ───\x1b[0m`)
  await writeFile(EVENTS, "", "utf-8")
  const r = await runCli([])
  eq(r.code, 0, "exit 0 on empty")
  truthy(r.stdout.includes("no mappable events"), "warns on empty")
}

async function cleanup() {
  if (existsSync(TEST_ROOT)) {
    try {
      if (process.platform === "win32") {
        execSync(`rmdir /S /Q "${TEST_ROOT}"`, { stdio: "ignore" })
      } else {
        execSync(`rm -rf "${TEST_ROOT}"`, { stdio: "ignore" })
      }
    } catch {}
  }
}

// ---------- main ----------

async function main() {
  const t0 = Date.now()
  console.log(`\n\x1b[1mo tel-export test suite\x1b[0m`)
  console.log(`\x1b[2msrc: ${SRC}\x1b[0m`)
  console.log(`\x1b[2mfixture: ${TEST_ROOT}\x1b[0m`)

  // Pure-function tests (no fixture needed)
  testStableId()
  testAttr()
  testIsoToNanos()
  testIsMappableEvent()
  testOperationNameFor()
  testEventToSpan()
  testBuildSpans()
  testBuildExportRequest()
  testToJsonAndNdJson()

  // CLI integration tests
  // Make sure the fixture dir exists (it may have been cleaned up by a prior test run)
  await mkdir(join(TEST_ROOT, ".opencode", "blackboard"), { recursive: true })
  await testCliHelp()
  await testCliStdout()
  await testCliFileOutput()
  await testCliEndpoint()
  await testCliFilter()
  await testCliEmptyEvents()

  await cleanup()

  const ms = Date.now() - t0
  console.log(`\n${failed === 0 ? "\x1b[32m" : "\x1b[31m"}─── ${passed} passed, ${failed} failed (${ms}ms) ───\x1b[0m`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((e) => {
  console.error(`\x1b[31mfatal:\x1b[0m ${(e as Error).message}`)
  if (process.env["DEBUG"]) console.error(e)
  process.exit(1)
})
