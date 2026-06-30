// lib/dashboard/panels/mcp.js
// MCP server list. Collapsed by default.

import { subscribe, getState } from '../state.js'
import { card } from '../ui.js'
import { api } from '../api.js'
import { esc } from '../fmt.js'

export function mountMcp(root) {
  const c = card({ id: 'mcp', title: 'MCP servers', defaultOpen: false })
  root.appendChild(c.root)
  let servers = []
  api.mcpServers().then(d => { servers = d.servers ?? []; render() }).catch(() => {})

  function render() {
    const badge = servers.length ? `<span class="badge">${servers.length}</span>` : ''
    c.root.querySelector('.card-head').innerHTML = `
      <span class="caret">▸</span>
      <h2>MCP servers</h2>
      ${badge}
    `
    if (servers.length === 0) {
      c.body.innerHTML = `<div class="empty">no MCP servers configured — add <code>.opencode/mcp.json</code> with <code>{ "servers": [...] }</code></div>`
      return
    }
    c.body.innerHTML = `<div class="row-list">${servers.map(s => `
      <div class="item mcp-row" title="${esc(s.endpoint)}">
        <span class="mcp-dot ${s.enabled !== false ? 'on' : 'off'}"></span>
        <span class="mcp-name">${esc(s.name)}</span>
        <span class="mcp-endpoint">${esc(s.endpoint)}</span>
        <span class="alert-source">${s.auth ? 'auth' : 'open'}</span>
      </div>
    `).join('')}</div>`
  }
  subscribe(render); render()
}
