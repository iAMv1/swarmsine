// lib/dashboard/panels/constitution.js
// The constitution panel. Collapsed by default.

import { subscribe, getState } from '../state.js'
import { card } from '../ui.js'
import { api } from '../api.js'
import { esc, fmtRel } from '../fmt.js'

export function mountConstitution(root) {
  const c = card({ id: 'constitution', title: 'Constitution', defaultOpen: false })
  root.appendChild(c.root)
  let data = null
  api.constitution().then(d => { data = d; render() }).catch(() => {})

  function render() {
    const s = getState()
    const c2 = s.board?.constitution
    const d = data ?? c2
    if (!d || !d.active) {
      c.body.innerHTML = `<div class="empty">no constitution file found — write AGENTS.md in your project root</div>`
      return
    }
    const rulesHtml = (d.rules ?? []).slice(0, 12).map(r =>
      `<div class="const-rule"><span class="n">${r.index}.</span> ${esc(r.text)}</div>`
    ).join('') || `<div class="empty">no numbered rules found</div>`
    c.body.innerHTML = `
      <div class="const-status">
        <div class="const-stat"><span class="k">hash</span><span class="v">${esc(d.hash)}</span></div>
        <div class="const-stat"><span class="k">changed</span><span class="v">${d.last_changed ? fmtRel(d.last_changed) + ' ago' : '—'}</span></div>
        <div class="const-stat"><span class="k">rules</span><span class="v">${(d.rules ?? []).length}</span></div>
      </div>
      <div class="const-rules">${rulesHtml}</div>
    `
  }
  subscribe(render); render()
}
