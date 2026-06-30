// lib/dashboard/panels/alerts.js
// Active alerts panel. Collapsed by default (progressive disclosure).

import { subscribe, getState } from '../state.js'
import { card } from '../ui.js'
import { esc, fmtTime } from '../fmt.js'

export function mountAlerts(root) {
  const c = card({ id: 'alerts', title: 'Active alerts', defaultOpen: false })
  root.appendChild(c.root)

  function render() {
    const s = getState()
    const alerts = s.board?.alerts ?? []
    const errors = alerts.filter(a => a.severity === 'error').length
    const badge = alerts.length === 0 ? '<span class="badge ok">all clear</span>'
      : errors > 0 ? `<span class="badge error">${errors} error${errors > 1 ? 's' : ''}</span>`
      : `<span class="badge warn">${alerts.length}</span>`

    c.root.querySelector('.card-head').innerHTML = `
      <span class="caret">▸</span>
      <h2>Active alerts</h2>
      ${badge}
    `

    if (alerts.length === 0) {
      c.body.innerHTML = `<div class="empty">no alerts — all clear</div>`
      return
    }
    c.body.innerHTML = alerts.slice(0, 10).map(a => `
      <div class="alert-row" title="${esc(JSON.stringify(a.context ?? {}))}">
        <span class="alert-dot ${esc(a.severity)}"></span>
        <span class="alert-title">${esc(a.title)}</span>
        <span class="alert-source">${esc(a.source)}</span>
        <span class="alert-time">${fmtTime(a.ts)}</span>
      </div>
    `).join('')
  }
  subscribe(render); render()
}
