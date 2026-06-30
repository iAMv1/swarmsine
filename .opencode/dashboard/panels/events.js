// lib/dashboard/panels/events.js
// The live event stream. Always visible. Click any event to drill in.
// Keyboard: j/k to navigate, esc to close the detail modal.

import { subscribe, getState, setState } from '../state.js'
import { esc, fmtTime, toolCls } from '../fmt.js'
import { openEventDetail } from '../modals/event-detail.js'

export function mountEvents(root) {
  let selectedIdx = -1

  function render() {
    const s = getState()
    const all = s.eventStream ?? []
    // Filter by selected session
    const filtered = (s.selectedSessionID == null)
      ? all
      : all.filter(e => String(e.sessionID ?? 'no-session') === s.selectedSessionID)
    // Filter by text (agent, tool, type, summary)
    const q = (s.filterText ?? '').toLowerCase()
    const visible = q
      ? filtered.filter(e =>
          (e.tool ?? '').toLowerCase().includes(q) ||
          (e.event ?? '').toLowerCase().includes(q) ||
          (e.agent ?? '').toLowerCase().includes(q) ||
          (e.title ?? '').toLowerCase().includes(q) ||
          (e.summary ?? '').toLowerCase().includes(q) ||
          (e.sessionID ?? '').toLowerCase().includes(q))
      : filtered

    // newest first, cap at 60
    const rows = visible.slice(-60).reverse()

    // Distinguish "no events at all" from "no events match filter"
    let emptyMsg = 'no events yet — run <code>ao pipeline "hello"</code> to get started'
    if (all.length > 0 && (s.selectedSessionID != null || q)) {
      const parts = []
      if (s.selectedSessionID != null) parts.push('for the selected session')
      if (q) parts.push(`matching "${esc(q)}"`)
      emptyMsg = `no events ${parts.join(' ')} — try <code>All sessions</code> or clearing the filter`
    }

    root.innerHTML = `
      <div class="stream" id="stream">
        ${rows.length === 0 ? `<div class="empty">${emptyMsg}</div>` :
          rows.map((e, i) => {
            const tool = e.tool ?? e.event ?? '?'
            const sum = e.title ?? e.summary ?? e.event ?? ''
            const toolClass = toolCls(tool)
            return `<div class="line ${i === selectedIdx ? 'selected' : ''}" data-idx="${i}" data-evtidx="${visible.length - 1 - i}">
              <span class="ts">${fmtTime(e.ts)}</span>
              <span class="tool ${toolClass}">${esc(tool)}</span>
              <span class="summary" title="${esc(JSON.stringify(e).slice(0, 500))}">${esc(sum)}</span>
            </div>`
          }).join('')
        }
      </div>
    `

    for (const el of root.querySelectorAll('.line')) {
      el.addEventListener('click', () => {
        const idx = parseInt(el.dataset.evtidx, 10)
        const ev = visible[idx]
        if (ev) openEventDetail(ev)
      })
    }
  }

  function keydown(e) {
    // Only handle if no input is focused
    if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return
    if (e.key === 'j') { selectedIdx = Math.min(selectedIdx + 1, 59); render(); e.preventDefault() }
    else if (e.key === 'k') { selectedIdx = Math.max(selectedIdx - 1, -1); render(); e.preventDefault() }
    else if (e.key === 'Enter' && selectedIdx >= 0) {
      const all = (getState().eventStream ?? [])
      const filtered = (getState().selectedSessionID == null) ? all : all.filter(x => String(x.sessionID ?? 'no-session') === getState().selectedSessionID)
      const visible = (getState().filterText ?? '').toLowerCase()
        ? filtered.filter(...) : filtered
      const ev = visible[visible.length - 1 - selectedIdx]
      if (ev) openEventDetail(ev)
      e.preventDefault()
    }
  }

  document.addEventListener('keydown', keydown)
  subscribe(render)
  render()
}
