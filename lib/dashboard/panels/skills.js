// lib/dashboard/panels/skills.js
// Skills list with a "Run" button per skill. Collapsed by default.

import { subscribe, getState } from '../state.js'
import { card } from '../ui.js'
import { api } from '../api.js'
import { esc } from '../fmt.js'
import { toast } from '../ui.js'
import { openEventDetail } from '../modals/event-detail.js'

export function mountSkills(root) {
  const c = card({ id: 'skills', title: 'Skills', defaultOpen: false })
  root.appendChild(c.root)
  let skills = []
  api.skills().then(d => { skills = d.skills ?? []; render() }).catch(() => {})

  async function runSkill(name, btn) {
    if (btn) { btn.disabled = true; btn.classList.add('spinner') }
    try {
      const r = await api.runSkill(name, {})
      openEventDetail({ name, type: 'skill-output', output: r.output })
    } catch (e) {
      toast('skill failed: ' + e.message, 'error')
    } finally {
      if (btn) { btn.disabled = false; btn.classList.remove('spinner') }
    }
  }

  function render() {
    const badge = skills.length ? `<span class="badge">${skills.length}</span>` : ''
    c.root.querySelector('.card-head').innerHTML = `
      <span class="caret">▸</span>
      <h2>Skills</h2>
      ${badge}
    `
    if (skills.length === 0) {
      c.body.innerHTML = `<div class="empty">no skills found — add a SKILL.md to <code>lib/skills/</code> or <code>.opencode/skill/</code></div>`
      return
    }
    c.body.innerHTML = `<div class="row-list">${skills.map(s => `
      <div class="item skill-row" data-skill="${esc(s.name)}">
        <span class="skill-name">${esc(s.name)}</span>
        <span class="skill-path" title="${esc(s.path)}">${esc(s.path)}</span>
        <button class="btn" data-run="${esc(s.name)}">Run</button>
      </div>
    `).join('')}</div>`

    for (const el of c.body.querySelectorAll('[data-run]')) {
      el.addEventListener('click', (e) => runSkill(el.dataset.run, e.target))
    }
  }
  subscribe(render); render()
}
