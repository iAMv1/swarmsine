// lib/dashboard/panels/tiles.js
// The 6 big-number tiles. Always visible (the "what's happening at a glance").

import { subscribe, getState } from '../state.js'
import { fmtUptime } from '../fmt.js'

export function mountTiles(root) {
  function render() {
    const s = getState()
    const b = s.board
    if (!b) {
      root.innerHTML = `<div class="row"><div class="card tile muted"><div class="l">loading…</div><div class="v">—</div></div></div>`
      return
    }
    const h = b.h ?? { value: 0, verdict: 'unknown' }
    const hSign = h.value >= 0 ? '+' : ''
    const trust = b.trust ?? { value: 0 }
    const tier = b.current_tier ?? {}
    const cost = b.cost ?? {}
    const alerts = b.alerts ?? []
    const hClass = h.verdict === 'antifragile' ? 'good' : h.verdict === 'fragile' ? 'bad' : h.verdict === 'robust' ? 'warn' : 'muted'
    const trustClass = trust.value >= 0.8 ? 'good' : trust.value >= 0.5 ? 'warn' : 'bad'
    const tierClass = tier.tier === 2 ? 'bad' : tier.tier === 1 ? 'warn' : 'good'
    const alertClass = alerts.length === 0 ? 'good' : alerts.length > 3 ? 'bad' : 'warn'

    root.innerHTML = `
      <div class="row" id="tiles">
        <div class="card tile ${hClass}" data-tile="h">
          <div class="l">H (antifragility)</div>
          <div class="v">${h.verdict === 'unknown' ? '—' : hSign + h.value.toFixed(2)}</div>
          <div class="s">${h.verdict}${h.ts ? ' · ' + fmtRel(h.ts) + ' ago' : ''}</div>
        </div>
        <div class="card tile ${trustClass}" data-tile="trust">
          <div class="l">Trust score</div>
          <div class="v">${(trust.value ?? 0).toFixed(2)}</div>
          <div class="s">tests: ${(trust.components?.tests ?? 0).toFixed(2)} · esc: ${(trust.components?.escalations ?? 0).toFixed(2)}</div>
        </div>
        <div class="card tile ${tierClass}" data-tile="tier">
          <div class="l">Current tier</div>
          <div class="v">${tier.tier != null ? 'T' + tier.tier : '—'}</div>
          <div class="s">${tier.decision ? 'decision: ' + tier.decision : 'no tier-gate yet'}</div>
        </div>
        <div class="card tile muted" data-tile="cost">
          <div class="l">Run cost</div>
          <div class="v">${cost.tracked ? '$' + (cost.dollars ?? 0).toFixed(2) : 'n/a'}</div>
          <div class="s">${cost.tracked ? (cost.tokens + ' tokens') : (cost.note ?? '').slice(0, 60)}</div>
        </div>
        <div class="card tile muted" data-tile="elapsed">
          <div class="l">Elapsed</div>
          <div class="v">${b.uptime_started_at ? fmtUptime(b.elapsed_seconds) : '—'}</div>
          <div class="s">${b.uptime_started_at ? 'since first event' : ''}</div>
        </div>
        <div class="card tile ${alertClass}" data-tile="alerts">
          <div class="l">Alerts</div>
          <div class="v">${alerts.length}</div>
          <div class="s">${alerts.length === 0 ? 'all clear' : alerts.filter(a => a.severity === 'error').length + ' errors'}</div>
        </div>
      </div>
    `
  }

  subscribe(render)
  render()
}

function fmtRel(ts) {
  if (!ts) return ''
  const s = Math.floor((Date.now() - Date.parse(ts)) / 1000)
  if (s < 60) return s + 's'
  if (s < 3600) return Math.floor(s / 60) + 'm'
  return Math.floor(s / 3600) + 'h'
}
