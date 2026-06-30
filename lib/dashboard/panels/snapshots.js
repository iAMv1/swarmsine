// lib/dashboard/panels/snapshots.js
// Snapshots list. Collapsed by default.

import { subscribe, getState } from '../state.js'
import { card } from '../ui.js'
import { api } from '../api.js'
import { esc, fmtTime, shortId, fmtBytes } from '../fmt.js'

export function mountSnapshots(root) {
  const c = card({ id: 'snapshots', title: 'Snapshots', defaultOpen: false })
  root.appendChild(c.root)
  let snaps = []
  api.snapshots().then(d => { snaps = d.snapshots ?? []; render() }).catch(() => {})

  function render() {
    const badge = snaps.length ? `<span class="badge">${snaps.length}</span>` : ''
    c.root.querySelector('.card-head').innerHTML = `
      <span class="caret">▸</span>
      <h2>Snapshots</h2>
      ${badge}
    `
    if (snaps.length === 0) {
      c.body.innerHTML = `<div class="empty">no snapshots yet — run <code>ao pipeline</code> to create one</div>`
      return
    }
    c.body.innerHTML = `<div class="row-list">${snaps.slice(0, 5).map(s => `
      <div class="item" style="grid-template-columns: 1fr 70px 70px 60px;">
        <span style="color:#5af; font-family: monospace;">${esc(s.id)}</span>
        <span style="color:#888; font-size:10px;">${s.files} files · ${fmtBytes(s.bytes)}</span>
        <span style="color:#888; font-size:10px;">${fmtTime(s.ts)}</span>
        <span style="color:#5f5; font-size:9px; text-transform:uppercase;">${esc(s.scope)}</span>
      </div>
    `).join('')}</div>`
  }
  subscribe(render); render()
}
