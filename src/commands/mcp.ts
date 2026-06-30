// src/commands/mcp.ts
// `ao mcp list|tools|call` — interact with MCP servers.

import { loadMcpConfig, getMcpServer, listMcpTools, callMcpTool } from "../mcp/client.js"

const HELP = `
\x1b[1bao mcp\x1b[0m — list, inspect, and call MCP (Model Context Protocol) servers

usage:
  ao mcp list
  ao mcp tools <server>
  ao mcp call <server> <tool> '<args-json>'

config:
  Reads .opencode/mcp.json (or ~/.ao/mcp.json) with shape:
  {
    "servers": [
      { "name": "filesystem", "endpoint": "http://localhost:3000/mcp", "auth": "..." }
    ]
  }

examples:
  ao mcp list
  ao mcp tools filesystem
  ao mcp call filesystem read_file '{"path":"/etc/hostname"}'
`.trim()

const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m",
  green: "\x1b[32m",
  red: "\x1b[31m"
}

export default async function mcp(args: string[]): Promise<void> {
  const sub = args[0]
  if (!sub || sub === "help" || sub === "--help" || sub === "-h") {
    console.log(HELP)
    return
  }

  if (sub === "list") {
    const config = loadMcpConfig()
    if (config.servers.length === 0) {
      console.log(`${C.dim}no MCP servers configured. create .opencode/mcp.json to add some.${C.reset}`)
      console.log("")
      console.log(`example config:`)
      console.log(`  { "servers": [{ "name": "filesystem", "endpoint": "http://localhost:3000/mcp" }] }`)
      return
    }
    console.log(`${C.bold}${config.servers.length} MCP servers${C.reset}`)
    for (const s of config.servers) {
      const enabled = s.enabled !== false
      const tag = enabled ? `${C.green}✓${C.reset}` : `${C.dim}○${C.reset}`
      const auth = s.auth ? `${C.dim} (auth)${C.reset}` : ""
      console.log(`  ${tag} ${C.bold}${s.name.padEnd(20)}${C.reset} ${C.dim}${s.endpoint}${C.reset}${auth}`)
    }
    return
  }

  if (sub === "tools") {
    const name = args[1]
    if (!name) { console.error("usage: ao mcp tools <server>"); process.exit(1) }
    const server = getMcpServer(name)
    if (!server) { console.error(`unknown server: ${name}`); process.exit(1) }
    try {
      const tools = await listMcpTools(server)
      if (tools.length === 0) {
        console.log(`${C.dim}server has no tools${C.reset}`)
        return
      }
      console.log(`${C.bold}${tools.length} tools on ${name}${C.reset}`)
      for (const t of tools) {
        console.log(`  ${C.cyan}${t.name}${C.reset} ${C.dim}${t.description ?? ""}${C.reset}`)
      }
    } catch (e) {
      console.error(`${C.red}error:${C.reset} ${(e as Error).message}`)
      process.exit(1)
    }
    return
  }

  if (sub === "call") {
    const name = args[1]
    const tool = args[2]
    const argsJson = args[3]
    if (!name || !tool || !argsJson) {
      console.error("usage: ao mcp call <server> <tool> '<args-json>'")
      process.exit(1)
    }
    const server = getMcpServer(name)
    if (!server) { console.error(`unknown server: ${name}`); process.exit(1) }
    let parsed: any
    try {
      parsed = JSON.parse(argsJson)
    } catch (e) {
      console.error(`invalid JSON: ${(e as Error).message}`)
      process.exit(1)
    }
    try {
      const result = await callMcpTool(server, tool, parsed)
      console.log(JSON.stringify(result, null, 2))
    } catch (e) {
      console.error(`${C.red}error:${C.reset} ${(e as Error).message}`)
      process.exit(1)
    }
    return
  }

  console.error(`unknown subcommand: ${sub}`)
  console.log(HELP)
  process.exit(1)
}
