// lib/dashboard/panels/header.js
// The sticky top bar: title, status pulse, counters, filter input, help button.

import { getState, setState, subscribe } from '../state.js'
import { fmtUptime, fmtTime } from '../fmt.js'

export function mountHeader(root) {
  root.innerHTML = `
    <header class="app-header">
      <h1><span id="hdr-dot" class="pulse"></span>SWARMSINE</h1>
      <span class="stat" style="color:#aaa">self-healing · event-sourced · tier-gated</span>
      <span style="flex:1"></span>
      <div class="filter-bar">
        <input id="hdr-filter" placeholder="filter events (agent, type, session) — press / to focus" />
        <span class="hint"><kbd>/</kbd> filter · <kbd>?</kbd> help · <kbd>esc</kbd> close</span>
      </div>
      <span class="stat">uptime <span class="v" id="hdr-uptime">—</span></span>
      <span class="stat">events <span class="v" id="hdr-events">0</span></span>
      <span class="stat">sessions <span class="v" id="hdr-sessions">0</span></span>
      <span class="stat">last <span class="v" id="hdr-last">—</span></span>
      <a href="/api/board" target="_blank" class="stat" style="font-size:10px">JSON</a>
    </header>
  `

  const dot = root.querySelector('#hdr-dot')
  const filterInput = root.querySelector('#hdr-filter')

  // Wire up filter: typed → update state (debounced)
  let filterTimer
  filterInput.addEventListener('input', () => {
    clearTimeout(filterTimer)
    filterTimer = setTimeout(() => {
      setState({ filterText: filterInput.value })
    }, 120)
  })

  // Re-render counters on every state change
  subscribe((s) => {
    if (s.connection === 'live') dot.classList.remove('off')
    else if (s.connection === 'offline') dot.classList.add('off')

    root.querySelector('#hdr-uptime').textContent = s.board?.uptime_started_at
      ? fmtUptime(s.board.elapsed_seconds) : '—'
    root.querySelector('#hdr-events').textContent = s.board?.counters?.total_events ?? 0
    root.querySelector('#hdr-sessions').textContent = s.board?.sessions?.length ?? 0
    root.querySelector('#hdr-last').textContent = s.lastUpdate
      ? fmtTime(new Date(s.lastUpdate).toISOString()) : '—'
  })
}
