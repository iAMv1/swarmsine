// lib/dashboard/panels/pipeline.js
// The 16-agent pipeline grid. Collapsed by default.

import { subscribe, getState } from '../state.js'
import { card } from '../ui.js'
import { esc, fmtRel } from '../fmt.js'

export function mountPipeline(root) {
  const c = card({ id: 'pipeline', title: 'Pipeline (16 agents)', defaultOpen: false })
  root.appendChild(c.root)

  function render() {
    const s = getState()
    const pipeline = s.board?.pipeline ?? []
    const passed = pipeline.filter(p => p.status === 'passed').length
    const failed = pipeline.filter(p => p.status === 'failed').length
    const running = pipeline.filter(p => p.status === 'running').length
    const badge = failed > 0
      ? `<span class="badge error">${failed} failed</span>`
      : running > 0
        ? `<span class="badge warn">${running} running</span>`
        : `<span class="badge ok">${passed} passed</span>`

    c.root.querySelector('.card-head').innerHTML = `
      <span class="caret">▸</span>
      <h2>Pipeline (16 agents)</h2>
      ${badge}
    `

    if (pipeline.length === 0) {
      c.body.innerHTML = `<div class="empty">no agents have run yet</div>`
      return
    }
    c.body.innerHTML = `<div class="pipeline-grid">${pipeline.map(p => `
      <div class="agent-pill ${esc(p.status)}" title="${esc(p.details)} @ ${esc(p.last_run ?? '—')}">
        <span class="dot"></span>
        <span class="name">${esc(p.agent)}</span>
        <span class="time">${p.last_run ? fmtRel(p.last_run) + ' ago' : '—'}</span>
      </div>
    `).join('')}</div>`
  }
  subscribe(render); render()
}
