// lib/dashboard/app.js
// The orchestrator. Wires every panel, runs the polling loop, connects
// to the SSE stream, handles global keyboard shortcuts.

import { getState, setState, subscribe, patchEventStream } from './state.js'
import { api } from './api.js'
import { closeModal } from './modals/event-detail.js'
import { toast } from './ui.js'
import { mountHeader } from './panels/header.js'
import { mountSessionTabs } from './panels/sessions.js'
import { mountTiles } from './panels/tiles.js'
import { mountEvents } from './panels/events.js'
import { mountActions } from './panels/actions.js'
import { mountAlerts } from './panels/alerts.js'
import { mountPipeline } from './panels/pipeline.js'
import { mountConstitution } from './panels/constitution.js'
import { mountSnapshots } from './panels/snapshots.js'
import { mountPriors } from './panels/priors.js'
import { mountPostmortems } from './panels/postmortems.js'
import { mountLedger } from './panels/ledger.js'
import { mountSwarms } from './panels/swarms.js'
import { mountMcp } from './panels/mcp.js'
import { mountSkills } from './panels/skills.js'

// ---------- DOM scaffold ----------

const app = document.getElementById('app')
app.innerHTML = `
  <div id="hdr"></div>
  <div id="session-tabs"></div>
  <main>
    <div id="tiles"></div>
    <div id="actions"></div>
    <details class="events-card" open>
      <summary>Live event stream — click any event for full JSON (<span id="event-count">0</span>)</summary>
      <div id="events"></div>
    </details>
    <div id="panels"></div>
  </main>
`

mountHeader(document.getElementById('hdr'))
mountSessionTabs(document.getElementById('session-tabs'))
mountTiles(document.getElementById('tiles'))
mountEvents(document.getElementById('events'))

// Action panel first (open by default — it's the user-facing surface)
mountActions(document.getElementById('actions'))

// Progressive disclosure: every other panel is collapsed by default
const panelsRoot = document.getElementById('panels')
mountAlerts(panelsRoot)
mountPipeline(panelsRoot)
mountConstitution(panelsRoot)
mountSnapshots(panelsRoot)
mountSwarms(panelsRoot)
mountMcp(panelsRoot)
mountSkills(panelsRoot)
mountPriors(panelsRoot)
mountPostmortems(panelsRoot)
mountLedger(panelsRoot)

// Update event count in the details summary
subscribe((s) => {
  const el = document.getElementById('event-count')
  if (el) el.textContent = s.eventStream.length
})

// ---------- polling ----------

async function poll() {
  try {
    const board = await api.board()
    setState({ board, lastUpdate: Date.now(), connection: 'live' })
  } catch (e) {
    setState({ connection: 'offline' })
  }
}
poll()
setInterval(poll, 2_000)

// ---------- SSE: live event stream ----------

let es = null
function connectSSE() {
  try {
    es = new EventSource('/api/events')
    es.onopen = () => setState({ connection: 'live' })
    es.onerror = () => {
      setState({ connection: 'offline' })
      if (es) es.close()
      setTimeout(connectSSE, 3_000)
    }
    es.onmessage = (ev) => {
      try {
        const lines = String(ev.data ?? '').split('\n').filter(Boolean)
        for (const l of lines) {
          try { JSON.parse(l) } catch {}
        }
        // Fetch the last events file directly to get the full stream
        // (SSE sends raw newlines; for the stream we re-read)
        refreshEventStream()
      } catch {}
    }
  } catch {
    setTimeout(connectSSE, 3_000)
  }
}

async function refreshEventStream() {
  // Re-read events.jsonl via a synthetic endpoint — but we already
  // have board.cards (the last 200 events) in state.board. Use that.
  const cards = getState().board?.cards
  if (Array.isArray(cards)) patchEventStream(cards)
}
connectSSE()

// Periodic full refresh as a backstop (SSE may miss events on reconnect)
setInterval(() => { poll(); refreshEventStream() }, 5_000)

// ---------- global keyboard shortcuts ----------

document.addEventListener('keydown', (e) => {
  // Don't handle when typing in an input/textarea
  const tag = document.activeElement?.tagName
  const inField = tag === 'INPUT' || tag === 'TEXTAREA'

  if (e.key === '?' && !inField) {
    e.preventDefault()
    showHelp()
  } else if (e.key === '/' && !inField) {
    e.preventDefault()
    const f = document.getElementById('hdr-filter')
    if (f) f.focus()
  } else if (e.key === 'Escape') {
    closeModal()
  } else if (e.key === 'r' && !inField) {
    e.preventDefault()
    poll(); refreshEventStream()
    toast('refreshed', 'ok')
  }
})

function showHelp() {
  const modal = document.createElement('div')
  modal.className = 'modal-bg open'
  modal.innerHTML = `
    <div class="modal">
      <div class="modal-head">
        <div class="t">Keyboard shortcuts</div>
        <div class="x" data-close>×</div>
      </div>
      <div class="modal-body" style="white-space: pre-wrap;">
<b>Navigation</b>
  /            focus the filter input
  j / k        next / previous event in the live stream
  Enter        open drill-down for the selected event
  esc          close any open modal

<b>Actions</b>
  r            refresh now

<b>UI</b>
  ?            this help
  Click any event    full JSON + copy button
  Click any session  filter the event stream to that session
  Click any card     expand / collapse (progressive disclosure)

<b>Tips</b>
  • Sessions are derived from sessionIDs in events.jsonl. A swarm of 3
    workers produces 1 swarm session + 3 worker sessions — click each
    tab to see its events.
  • The Actions panel is open by default; everything else is collapsed.
    Progressive disclosure: status by default, action on demand.
  • The dashboard is a witness, not a controller. Heavy actions
    (publish, deploy) use the CLI, not the dashboard.
      </div>
      <div class="modal-foot">
        <button class="btn" data-close>Close</button>
      </div>
    </div>
  `
  document.body.appendChild(modal)
  for (const el of modal.querySelectorAll('[data-close]')) {
    el.addEventListener('click', () => modal.remove())
  }
  modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove() })
}
