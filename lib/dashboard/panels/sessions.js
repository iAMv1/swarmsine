// lib/dashboard/panels/sessions.js
// The session tab bar — always visible, just below the header.
// "All sessions" tab + one tab per session. Click to filter the event stream.

import { getState, setState, subscribe } from '../state.js'
import { shortId, fmtRel } from '../fmt.js'

export function mountSessionTabs(root) {
  function render() {
    const s = getState()
    const sessions = s.board?.sessions ?? []
    const activeSID = s.selectedSessionID
    const filter = s.filterText?.toLowerCase() || ''

    // Apply text filter to the list
    const visible = sessions.filter(sess => {
      if (!filter) return true
      return String(sess.id).toLowerCase().includes(filter)
        || String(sess.last_tool ?? '').toLowerCase().includes(filter)
    })

    const tabs = []
    // "All" tab
    tabs.push(`
      <div class="session-tab ${activeSID == null ? 'active' : ''}" data-sid="">
        <span class="status-dot"></span>
        <span>All sessions</span>
        <span class="count">${sessions.length}</span>
      </div>
    `)
    for (const sess of visible) {
      const status = s.sessionStatus.get(sess.id) || 'idle'
      const dotClass = status === 'failed' ? 'failed' : status === 'running' ? 'running' : 'passed'
      tabs.push(`
        <div class="session-tab ${activeSID === sess.id ? 'active' : ''}" data-sid="${esc(sess.id)}" title="last event: ${esc(sess.last_event?.event ?? sess.last_tool ?? '?')}">
          <span class="status-dot" style="background:${statusColor(status)}"></span>
          <span>${shortId(sess.id)}</span>
          <span class="count">${sess.count} ev</span>
        </div>
      `)
    }
    root.innerHTML = tabs.join('')

    // Click to select
    for (const el of root.querySelectorAll('.session-tab')) {
      el.addEventListener('click', () => {
        const sid = el.dataset.sid || null
        setState({ selectedSessionID: sid })
      })
    }
  }

  function statusColor(status) {
    if (status === 'failed') return '#f44'
    if (status === 'running') return '#fa5'
    if (status === 'passed') return '#4f4'
    return '#555'
  }

  function esc(s) {
    return String(s ?? '').replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))
  }

  subscribe(render)
  render()
}
