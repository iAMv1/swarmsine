// lib/dashboard/panels/swarms.js
// Recent swarms. Collapsed by default. Shows per-worker sessionIDs.

import { subscribe, getState } from '../state.js'
import { card } from '../ui.js'
import { api } from '../api.js'
import { esc, shortId, fmtMs, fmtRel } from '../fmt.js'

export function mountSwarms(root) {
  const c = card({ id: 'swarms', title: 'Recent swarms', defaultOpen: false })
  root.appendChild(c.root)
  let swarms = []
  function refresh() {
    api.swarms().then(d => { swarms = d.swarms ?? []; render() }).catch(() => {})
  }
  refresh()
  subscribe((s) => { if (s.connection === 'live') refresh() })

  function render() {
    const badge = swarms.length ? `<span class="badge">${swarms.length}</span>` : ''
    c.root.querySelector('.card-head').innerHTML = `
      <span class="caret">▸</span>
      <h2>Recent swarms</h2>
      ${badge}
    `
    if (swarms.length === 0) {
      c.body.innerHTML = `<div class="empty">no swarms yet — try the Swarm button in the Actions panel above</div>`
      return
    }
    c.body.innerHTML = `<div class="row-list">${swarms.slice(0, 5).map(s => {
      const status = s.ok === true ? 'ok' : s.ok === false ? 'fail' : 'running'
      const statusText = s.ok === true ? '✓ ok' : s.ok === false ? '✗ fail' : 'running'
      const workers = (s.workerSessionIDs ?? []).map(w => `${w.agent}=${shortId(w.sessionID)}`).join(', ')
      return `
        <div class="item swarm-row" title="${esc(s.task)} · workers: ${esc(workers)}">
          <span class="session-id">${esc(shortId(s.sessionID))}</span>
          <span class="swarm-task">${esc(s.task || '(no task)')}</span>
          <span class="swarm-status ${status}">${statusText}${s.ok_count != null ? ' ' + s.ok_count + '/' + s.total : ''}</span>
          <span class="swarm-meta">${s.durationMs != null ? fmtMs(s.durationMs) : '—'}</span>
        </div>
      `
    }).join('')}</div>`
  }
  subscribe(render); render()
}
