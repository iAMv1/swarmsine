// lib/dashboard/ui.js
// Small DOM helpers: $ for querySelector, h() for safe HTML strings, toast().

// Escape user-controlled text. Use for any text inserted via innerHTML.
export function $ (sel, root = document) { return root.querySelector(sel) }
export function $$ (sel, root = document) { return Array.from(root.querySelectorAll(sel)) }

export function h(strings, ...values) {
  // Tagged-template HTML. Use esc() on any value that may be user-controlled.
  return strings.reduce((acc, s, i) => acc + s + (i < values.length ? String(values[i] ?? '') : ''), '')
}

/** Show a transient toast. `kind` = 'ok' | 'error' | '' */
export function toast(msg, kind = '') {
  const el = document.createElement('div')
  el.className = 'toast' + (kind ? ' ' + kind : '')
  el.textContent = msg
  document.body.appendChild(el)
  setTimeout(() => el.remove(), 4500)
}

/** Build a collapsible card. Returns { root, body, setOpen(bool) }. */
export function card({ id, title, badge, defaultOpen = false, onToggle }) {
  const root = document.createElement('div')
  root.className = 'card' + (defaultOpen ? ' open' : ' collapsed')
  root.dataset.cardId = id
  root.innerHTML = `
    <div class="card-head" data-card-toggle>
      <span class="caret">▸</span>
      <h2>${title}</h2>
      ${badge ? `<span class="badge">${badge}</span>` : ''}
    </div>
    <div class="card-body"></div>
  `
  const body = root.querySelector('.card-body')
  const head = root.querySelector('[data-card-toggle]')
  head.addEventListener('click', () => {
    setOpen(!root.classList.contains('open'))
    if (onToggle) onToggle(!root.classList.contains('open'))
  })
  function setOpen(open) {
    root.classList.toggle('open', open)
    root.classList.toggle('collapsed', !open)
  }
  return { root, body, setOpen }
}
