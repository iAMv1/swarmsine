// src/mcp/client.ts
// Minimal MCP (Model Context Protocol) client.
//
// Reads MCP server config from .opencode/mcp.json, lists configured
// servers, and can invoke tools via the JSON-RPC interface over HTTP.
//
// MCP wire format (per the spec):
//   POST {endpoint}
//   Content-Type: application/json
//   Accept: application/json, text/event-stream
//   Body: { jsonrpc: "2.0", id, method, params }
//
// In v0 we implement the bare minimum: list tools and call a tool.
// Authentication, streaming, and notifications are out of scope.

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { homedir } from "node:os"

export interface McpServerConfig {
  name: string
  /** HTTP endpoint, e.g. "http://localhost:3000/mcp" or "stdio://npx ..." */
  endpoint: string
  /** Optional auth token. */
  auth?: string
  /** Whether this server is enabled. */
  enabled?: boolean
}

export interface McpTool {
  name: string
  description?: string
  inputSchema?: any
}

export interface McpConfig {
  servers: McpServerConfig[]
}

const DEFAULT_PATHS = [
  join(process.cwd(), ".opencode", "mcp.json"),
  join(homedir(), ".ao", "mcp.json")
]

export function loadMcpConfig(): McpConfig {
  for (const p of DEFAULT_PATHS) {
    if (existsSync(p)) {
      try {
        const raw = JSON.parse(readFileSync(p, "utf-8"))
        return { servers: Array.isArray(raw.servers) ? raw.servers : [] }
      } catch {
        return { servers: [] }
      }
    }
  }
  return { servers: [] }
}

export function getMcpServer(name: string): McpServerConfig | undefined {
  return loadMcpConfig().servers.find((s) => s.name === name)
}

/** Send a JSON-RPC request to an MCP server. */
export async function mcpCall(endpoint: string, method: string, params: any = {}, auth?: string): Promise<any> {
  if (endpoint.startsWith("stdio://")) {
    throw new Error("stdio MCP transport is not supported in v0; use HTTP endpoints")
  }
  const id = Math.random().toString(36).slice(2)
  const body = JSON.stringify({ jsonrpc: "2.0", id, method, params })
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  if (auth) headers["Authorization"] = `Bearer ${auth}`

  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), 30_000)
  try {
    const r = await fetch(endpoint, { method: "POST", headers, body, signal: ctrl.signal })
    if (!r.ok) {
      return { error: { code: r.status, message: `HTTP ${r.status} ${r.statusText}` } }
    }
    const text = await r.text()
    try {
      return JSON.parse(text)
    } catch {
      return { error: { code: -32700, message: "invalid JSON from MCP server", raw: text.slice(0, 200) } }
    }
  } catch (e) {
    return { error: { code: -32000, message: (e as Error).message } }
  } finally {
    clearTimeout(t)
  }
}

/** List tools from an MCP server. */
export async function listMcpTools(server: McpServerConfig): Promise<McpTool[]> {
  const r = await mcpCall(server.endpoint, "tools/list", {}, server.auth)
  if (r.error) throw new Error(`MCP list error: ${r.error.message}`)
  return Array.isArray(r.result?.tools) ? r.result.tools : []
}

/** Call a tool on an MCP server. */
export async function callMcpTool(server: McpServerConfig, tool: string, args: any): Promise<any> {
  const r = await mcpCall(server.endpoint, "tools/call", { name: tool, arguments: args }, server.auth)
  if (r.error) throw new Error(`MCP call error: ${r.error.message}`)
  return r.result
}
