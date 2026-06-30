// lib/dashboard/panels/ledger.js
// Tech-debt ledger. Collapsed by default.

import { subscribe, getState } from '../state.js'
import { card } from '../ui.js'
import { api } from '../api.js'
import { esc } from '../fmt.js'

export function mountLedger(root) {
  const c = card({ id: 'ledger', title: 'Tech-debt ledger', defaultOpen: false })
  root.appendChild(c.root)
  let lines = []
  api.ledger().then(d => { lines = d.lines ?? []; render() }).catch(() => {})

  function render() {
    const badge = lines.length ? `<span class="badge">${lines.length}</span>` : ''
    c.root.querySelector('.card-head').innerHTML = `
      <span class="caret">▸</span>
      <h2>Tech-debt ledger</h2>
      ${badge}
    `
    if (lines.length === 0) {
      c.body.innerHTML = `<div class="empty">ledger empty — the ledger agent appends tech-debt items as the system runs</div>`
      return
    }
    c.body.innerHTML = lines.slice(0, 20).map(l =>
      `<div class="item">${esc(l)}</div>`
    ).join('')
  }
  subscribe(render); render()
}
