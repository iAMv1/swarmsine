// lib/dashboard/api.js
// Thin fetch wrappers for the dashboard server. All endpoints timeout after 5s.

const TIMEOUT_MS = 5_000

async function getJson(path) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const r = await fetch(path, { signal: ctrl.signal, cache: 'no-store' })
    if (!r.ok) throw new Error(`${path}: ${r.status} ${r.statusText}`)
    return await r.json()
  } finally { clearTimeout(t) }
}

async function postJson(path, body) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const r = await fetch(path, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {})
    })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(j.error || `${path}: ${r.status}`)
    return j
  } finally { clearTimeout(t) }
}

export const api = {
  board: () => getJson('/api/board'),
  sessions: () => getJson('/api/sessions'),
  snapshots: () => getJson('/api/snapshots'),
  priors: () => getJson('/api/priors'),
  postmortems: () => getJson('/api/postmortems'),
  postmortem: (id) => getJson(`/api/postmortems/${encodeURIComponent(id)}`),
  ledger: () => getJson('/api/ledger'),
  constitution: () => getJson('/api/constitution'),
  agents: () => getJson('/api/agents'),
  skills: () => getJson('/api/skills'),
  mcpServers: () => getJson('/api/mcp/servers'),
  swarms: () => getJson('/api/swarm'),
  spawnAgent: (name, body) => postJson(`/api/agents/${encodeURIComponent(name)}/spawn`, body),
  runSwarm: (body) => postJson('/api/swarm', body),
  runSkill: (name, body) => postJson(`/api/skills/${encodeURIComponent(name)}/run`, body),
  health: () => getJson('/api/health'),
}
