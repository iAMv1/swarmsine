// lib/dashboard/panels/priors.js
// Priors feed (learned rules). Collapsed by default.

import { subscribe, getState } from '../state.js'
import { card } from '../ui.js'
import { api } from '../api.js'
import { esc } from '../fmt.js'

export function mountPriors(root) {
  const c = card({ id: 'priors', title: 'Priors (learned rules)', defaultOpen: false })
  root.appendChild(c.root)
  let lines = []
  api.priors().then(d => { lines = d.lines ?? []; render() }).catch(() => {})

  function render() {
    const badge = lines.length ? `<span class="badge">${lines.length}</span>` : ''
    c.root.querySelector('.card-head').innerHTML = `
      <span class="caret">▸</span>
      <h2>Priors (learned rules)</h2>
      ${badge}
    `
    if (lines.length === 0) {
      c.body.innerHTML = `<div class="empty">no priors yet — the system learns from past failures, give it a few runs</div>`
      return
    }
    c.body.innerHTML = lines.slice(0, 20).map(l =>
      `<div class="item">${esc(l)}</div>`
    ).join('')
  }
  subscribe(render); render()
}
