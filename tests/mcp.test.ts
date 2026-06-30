// tests/mcp.test.ts
// Tests for the MCP client (config loading + JSON-RPC calls against a mock server).

import { loadMcpConfig, mcpCall, listMcpTools, callMcpTool } from "../src/mcp/client.js"
import { writeFile, mkdir, rm } from "node:fs/promises"
import { mkdtempSync } from "node:fs"
import { join } from "node:path"
import { createServer, Server, IncomingMessage, ServerResponse } from "node:http"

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

function testLoadConfigEmpty() {
  console.log(`\n  \x1b[1m─── load config (no file) ───\x1b[0m`)
  // No .opencode/mcp.json in cwd or homedir by default
  const config = loadMcpConfig()
  // If the dev env has a mcp.json, this might not be empty — but typically it is
  truthy(Array.isArray(config.servers), "config.servers is an array")
}

async function testMcpCallSuccess() {
  console.log(`\n  \x1b[1m─── mcpCall: mock server returns tools/list ───\x1b[0m`)
  // Spin up a mock MCP server
  const port = 14319
  const received: any[] = []
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = ""
    req.on("data", (c) => { body += c.toString() })
    req.on("end", () => {
      try { received.push(JSON.parse(body)) } catch {}
      // Return a tools/list response
      res.setHeader("Content-Type", "application/json")
      res.end(JSON.stringify({
        jsonrpc: "2.0",
        id: "test-1",
        result: { tools: [{ name: "echo", description: "echoes input" }] }
      }))
    })
  })
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", () => r()))
  try {
    const r = await mcpCall(`http://127.0.0.1:${port}/mcp`, "tools/list", {})
    eq(r.error, undefined, "no error")
    truthy(Array.isArray(r.result?.tools), "result.tools is an array")
    eq(r.result.tools[0].name, "echo", "tool name")
    eq(received.length, 1, "server received 1 request")
    eq(received[0].method, "tools/list", "method is tools/list")
  } finally {
    // Await close: process.exit() racing with an in-flight close triggers
    // libuv assertion `!(handle->flags & UV_HANDLE_CLOSING)` on Windows.
    await new Promise<void>((r) => server.close(() => r()))
  }
}

async function testMcpCallError() {
  console.log(`\n  \x1b[1m─── mcpCall: HTTP error ───\x1b[0m`)
  // Use a port that nothing is listening on
  try {
    const r = await mcpCall("http://127.0.0.1:1/mcp", "tools/list", {})
    truthy(r.error, "got an error for unreachable server")
  } catch (e) {
    // Some implementations throw — that's also fine
    pass("threw on unreachable server")
  }
}

async function testMcpCallStdio() {
  console.log(`\n  \x1b[1m─── mcpCall: stdio:// not supported ───\x1b[0m`)
  let threw = false
  try {
    await mcpCall("stdio://npx something", "x", {})
  } catch (e) {
    threw = true
    truthy((e as Error).message.includes("stdio"), "throws stdio error")
  }
  if (!threw) fail("should have thrown")
}

async function testListMcpTools() {
  console.log(`\n  \x1b[1m─── listMcpTools ───\x1b[0m`)
  const port = 14320
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = ""
    req.on("data", (c) => { body += c.toString() })
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json")
      res.end(JSON.stringify({
        jsonrpc: "2.0", id: "x",
        result: { tools: [
          { name: "read_file", description: "read a file" },
          { name: "write_file", description: "write a file" }
        ]}
      }))
    })
  })
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", () => r()))
  try {
    const tools = await listMcpTools({ name: "fs", endpoint: `http://127.0.0.1:${port}/mcp` })
    eq(tools.length, 2, "2 tools returned")
    eq(tools[0].name, "read_file", "first tool name")
  } finally {
    await new Promise<void>((r) => server.close(() => r()))
  }
}

async function testCallMcpTool() {
  console.log(`\n  \x1b[1m─── callMcpTool ───\x1b[0m`)
  const port = 14321
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = ""
    req.on("data", (c) => { body += c.toString() })
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json")
      const parsed = JSON.parse(body)
      res.end(JSON.stringify({
        jsonrpc: "2.0", id: parsed.id,
        result: { content: [{ type: "text", text: `echo: ${JSON.stringify(parsed.params?.arguments)}` }] }
      }))
    })
  })
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", () => r()))
  try {
    const r = await callMcpTool({ name: "fs", endpoint: `http://127.0.0.1:${port}/mcp` }, "echo", { x: 1 })
    truthy(r.content, "result has content")
  } finally {
    await new Promise<void>((r) => server.close(() => r()))
  }
}

async function main() {
  const t0 = Date.now()
  console.log(`\n\x1b[1mmcp test suite\x1b[0m`)
  testLoadConfigEmpty()
  await testMcpCallSuccess()
  await testMcpCallError()
  await testMcpCallStdio()
  await testListMcpTools()
  await testCallMcpTool()
  const ms = Date.now() - t0
  console.log(`\n${failed === 0 ? "\x1b[32m" : "\x1b[31m"}─── ${passed} passed, ${failed} failed (${ms}ms) ───\x1b[0m`)
  // Set exitCode and let the event loop drain naturally — DO NOT call
  // process.exit(). Forcing exit while undici/fetch keep-alive sockets are
  // still closing triggers libuv assertion `!(handle->flags & UV_HANDLE_CLOSING)`
  // on Windows (crash code 0xC0000409). Letting it drain is the Node-recommended
  // pattern and keeps the `npm test` && chain honest.
  process.exitCode = failed > 0 ? 1 : 0
}

main().catch((e) => { console.error(`fatal: ${(e as Error).message}`); process.exit(1) })
