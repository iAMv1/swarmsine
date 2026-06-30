// lib/dashboard/state.js
// Global dashboard state with a simple event emitter.
// Components subscribe to changes; the app re-renders on state change.

const listeners = new Set()

const state = {
  /** Full CommandCenter view from /api/board. Refreshed every 2s. */
  board: null,
  /** Recent swarms from /api/swarm. Refreshed every 5s. */
  swarms: [],
  /** Agents from /api/agents. Loaded once. */
  agents: [],
  /** Skills from /api/skills. Refreshed every 30s. */
  skills: [],
  /** MCP servers from /api/mcp/servers. Refreshed every 30s. */
  mcpServers: [],
  /** Selected session for the event stream. null = "All sessions". */
  selectedSessionID: null,
  /** Free-text filter for the event stream. */
  filterText: "",
  /** Live event stream (last 200 events). */
  eventStream: [],
  /** Currently-selected event (for drill-down modal). */
  selectedEvent: null,
  /** Set of expanded card IDs (progressive disclosure). null = use default. */
  expandedCards: new Set(),
  /** Map of sessionID -> most recent event (for session-tab status dots). */
  sessionStatus: new Map(),
  /** Last successful poll timestamp. */
  lastUpdate: 0,
  /** Connection state: 'connecting' | 'live' | 'offline'. */
  connection: 'connecting',
}

export function getState() { return state }
export function setState(patch) {
  Object.assign(state, patch)
  for (const fn of listeners) {
    try { fn(state) } catch (e) { console.error('listener error', e) }
  }
}
export function subscribe(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Update a single nested value without losing other state. */
export function patchEventStream(events) {
  state.eventStream = events.slice(-200)
  // Update session status dots: each session's most recent event type
  const newStatus = new Map(state.sessionStatus)
  for (const e of state.eventStream) {
    const sid = String(e.sessionID ?? 'no-session')
    const ev = String(e.event ?? '')
    let kind = 'idle'
    if (ev.endsWith('.error') || ev.endsWith('.exhausted')) kind = 'failed'
    else if (ev.endsWith('.complete')) kind = (e.ok === false) ? 'failed' : 'passed'
    else if (ev.endsWith('.started') || ev.endsWith('.spawned')) kind = 'running'
    newStatus.set(sid, kind)
  }
  state.sessionStatus = newStatus
  setState({})
}
