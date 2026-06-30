// lib/dashboard/modals/event-detail.js
// Modal that shows the full JSON of one event, with a copy-to-clipboard button.

import { esc } from '../fmt.js'

let currentModal = null

export function openEventDetail(ev) {
  closeModal()
  const json = JSON.stringify(ev, null, 2)

  const modal = document.createElement('div')
  modal.className = 'modal-bg open'
  modal.innerHTML = `
    <div class="modal">
      <div class="modal-head">
        <div class="t">Event: ${esc(ev.event ?? ev.tool ?? '?')}</div>
        <div class="x" data-close>×</div>
      </div>
      <div class="modal-body"><pre>${esc(json)}</pre></div>
      <div class="modal-foot">
        <button class="copy-btn" data-copy>Copy JSON</button>
        <button class="btn" data-close>Close</button>
      </div>
    </div>
  `
  document.body.appendChild(modal)
  currentModal = modal

  // Copy to clipboard
  modal.querySelector('[data-copy]').addEventListener('click', async (e) => {
    try {
      await navigator.clipboard.writeText(json)
      const btn = e.target
      btn.textContent = 'Copied'
      btn.classList.add('copied')
      setTimeout(() => { btn.textContent = 'Copy JSON'; btn.classList.remove('copied') }, 1500)
    } catch {
      // Fallback for non-secure contexts
      const ta = document.createElement('textarea')
      ta.value = json
      document.body.appendChild(ta)
      ta.select()
      try { document.execCommand('copy') } catch {}
      ta.remove()
    }
  })

  // Close handlers
  for (const el of modal.querySelectorAll('[data-close]')) {
    el.addEventListener('click', closeModal)
  }
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal() })
}

export function closeModal() {
  if (currentModal) { currentModal.remove(); currentModal = null }
}
