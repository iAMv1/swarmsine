// lib/dashboard/fmt.js
// Pure formatters. No DOM, no side effects.

export function esc(s) {
  return String(s ?? '').replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))
}

export function fmtTime(ts) {
  if (!ts) return '—'
  return String(ts).slice(11, 19)  // HH:MM:SS
}

export function fmtRel(ts) {
  if (!ts) return '—'
  const s = Math.floor((Date.now() - Date.parse(ts)) / 1000)
  if (s < 0) return 'now'
  if (s < 5) return 'just now'
  if (s < 60) return s + 's ago'
  const m = Math.floor(s / 60)
  if (m < 60) return m + 'm ago'
  const h = Math.floor(m / 60)
  if (h < 24) return h + 'h ago'
  return Math.floor(h / 24) + 'd ago'
}

export function fmtUptime(sec) {
  if (sec < 60) return sec + 's'
  const m = Math.floor(sec / 60)
  if (m < 60) return m + 'm'
  const h = Math.floor(m / 60)
  if (h < 24) return h + 'h ' + (m % 60) + 'm'
  return Math.floor(h / 24) + 'd ' + (h % 24) + 'h'
}

export function fmtBytes(n) {
  if (n < 1024) return n + 'B'
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + 'KB'
  return (n / 1024 / 1024).toFixed(1) + 'MB'
}

export function fmtMs(ms) {
  if (ms == null) return '—'
  if (ms < 1000) return Math.round(ms) + 'ms'
  return (ms / 1000).toFixed(2) + 's'
}

export function shortId(id) {
  if (!id) return '—'
  return id.length > 14 ? id.slice(0, 12) + '…' : id
}

/** Tiles (status) color class for a numeric value. */
export function tileClass(v, thresholds = { good: 0.7, warn: 0.4 }) {
  if (v == null) return 'muted'
  if (v >= thresholds.good) return 'good'
  if (v >= thresholds.warn) return 'warn'
  return 'bad'
}

/** Tool tag class (e.g. "tool.execute.before" → "t-execute"). */
export function toolCls(tool) {
  const t = String(tool ?? '?').split('.')[0]
  return 't-' + t
}
