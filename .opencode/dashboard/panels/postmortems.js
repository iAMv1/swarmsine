// lib/dashboard/panels/postmortems.js
// Postmortem list. Collapsed by default. Click to read.

import { subscribe, getState } from '../state.js'
import { card } from '../ui.js'
import { api } from '../api.js'
import { esc, fmtRel } from '../fmt.js'
import { toast } from '../ui.js'
import { openEventDetail } from '../modals/event-detail.js'

export function mountPostmortems(root) {
  const c = card({ id: 'postmortems', title: 'Postmortems', defaultOpen: false })
  root.appendChild(c.root)
  let pms = []
  api.postmortems().then(d => { pms = d.postmortems ?? []; render() }).catch(() => {})

  function render() {
    const badge = pms.length ? `<span class="badge">${pms.length}</span>` : ''
    c.root.querySelector('.card-head').innerHTML = `
      <span class="caret">▸</span>
      <h2>Postmortems</h2>
      ${badge}
    `
    if (pms.length === 0) {
      c.body.innerHTML = `<div class="empty">no postmortems — written after 3+ failed cycles in a row</div>`
      return
    }
    c.body.innerHTML = `<div class="row-list">${pms.map(p => `
      <div class="item" style="grid-template-columns: 1fr 80px 80px; cursor:pointer;" data-pm="${esc(p.id)}">
        <span style="color:#5af;">${esc(p.id)}</span>
        <span style="color:#888; font-size:10px;">${Math.round((p.size ?? 0) / 10) / 100}KB</span>
        <span style="color:#666; font-size:10px;">${p.ts_ms ? fmtRel(new Date(p.ts_ms).toISOString()) + ' ago' : '—'}</span>
      </div>
    `).join('')}</div>`

    for (const el of c.body.querySelectorAll('[data-pm]')) {
      el.addEventListener('click', async () => {
        const id = el.dataset.pm
        try {
          const j = await api.postmortem(id)
          // Show as a "pseudo-event" so we reuse the JSON modal
          openEventDetail({ id, type: 'postmortem', content: j.content })
        } catch (e) { toast('failed to load postmortem: ' + e.message, 'error') }
      })
    }
  }
  subscribe(render); render()
}
