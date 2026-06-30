// lib/dashboard/panels/actions.js
// The "Actions" panel — quick spawn + swarm + skill-run buttons.
// OPEN by default (this is the user-facing action surface).

import { subscribe, getState } from '../state.js'
import { card } from '../ui.js'
import { api } from '../api.js'
import { esc } from '../fmt.js'
import { toast } from '../ui.js'

export function mountActions(root) {
  const c = card({ id: 'actions', title: 'Actions — spawn agents, run swarms, execute skills', defaultOpen: true })
  root.appendChild(c.root)
  let agents = []
  api.agents().then(d => { agents = d.agents ?? []; render() }).catch(() => {})

  c.body.innerHTML = `
    <div class="row-flex">
      <input class="input" id="actions-task" placeholder="task description (used by spawn + swarm)" />
      <button class="btn" id="actions-spawn">Spawn selected</button>
      <button class="btn primary" id="actions-swarm">Swarm (3)</button>
    </div>
    <div class="actions-grid" id="actions-grid"><div class="empty">loading agents…</div></div>
  `

  function render() {
    const grid = c.body.querySelector('#actions-grid')
    if (agents.length === 0) {
      grid.innerHTML = `<div class="empty">no agents loaded</div>`
      return
    }
    grid.innerHTML = agents.map(a => `
      <button class="agent-tile t${a.tier}" data-name="${esc(a.name)}" title="click to select">
        <span class="name">${esc(a.name)}</span>
        <span class="tier">T${a.tier} · ${a.deterministic ? 'deterministic' : 'LLM'}</span>
        <span class="desc">${esc(a.description)}</span>
      </button>
    `).join('')
    for (const el of grid.querySelectorAll('.agent-tile')) {
      el.addEventListener('click', () => selectAgent(el.dataset.name))
    }
    highlightSelected()
  }

  let selected = null
  function selectAgent(name) {
    selected = name
    highlightSelected()
  }
  function highlightSelected() {
    for (const el of c.body.querySelectorAll('.agent-tile')) {
      el.classList.toggle('selected', el.dataset.name === selected)
    }
  }

  // Spawn button
  c.body.querySelector('#actions-spawn').addEventListener('click', async () => {
    if (!selected) { toast('pick an agent first (click a tile)', 'error'); return }
    const task = (c.body.querySelector('#actions-task').value || '').trim() || '(no task)'
    try {
      const r = await api.spawnAgent(selected, { task, synthetic: true })
      toast(`spawned ${r.agent} (${r.durationMs}ms, ${r.synthetic ? 'synthetic' : 'real'})`, 'ok')
    } catch (e) { toast('spawn failed: ' + e.message, 'error') }
  })

  // Swarm button
  c.body.querySelector('#actions-swarm').addEventListener('click', async (e) => {
    const task = (c.body.querySelector('#actions-task').value || '').trim()
    if (!task) { toast('enter a task first', 'error'); return }
    const btn = e.target
    btn.disabled = true; btn.classList.add('spinner')
    try {
      const r = await api.runSwarm({ task, agents: 'build,test,review', synthetic: true })
      toast(`swarm done: ${r.results.filter(x => x.ok).length}/${r.results.length} ok in ${r.durationMs}ms`, r.ok ? 'ok' : 'error')
    } catch (e) { toast('swarm error: ' + e.message, 'error') }
    finally { btn.disabled = false; btn.classList.remove('spinner') }
  })

  subscribe(render); render()
}
