// lib/otel/mapping.ts
// Pure mapping from swarmsine events.jsonl events to OTel spans.
//
// Goal: emit OTel GenAI semantic-conventions-compliant spans so any
// OTel-native backend (Datadog, Honeycomb, Grafana Tempo, New Relic,
// Traceloop, etc.) can ingest the orchestrator's events without
// inventing a new format.
//
// Reference: https://github.com/open-telemetry/semantic-conventions-genai
//   docs/gen-ai/gen-ai-agent-spans.md  — create_agent / invoke_agent / invoke_workflow
//   docs/gen-ai/gen-ai-spans.md        — inference.client (model call)
//   docs/gen-ai/gen-ai-events.md        — gen_ai.evaluation.result event
//
// Key conventions used:
//   - gen_ai.operation.name      Required  e.g. "invoke_agent", "execute_tool", "chat"
//   - gen_ai.provider.name      Required  e.g. "agent_orchestrator" (custom for our system)
//   - gen_ai.agent.name         Optional  the human-readable agent name
//   - gen_ai.conversation.id    Optional  we map sessionID to this
//   - gen_ai.tool.name          Optional  for tool events
//   - gen_ai.tool.call.id       Optional  for tool events
//
// Pure functions only — no I/O, no side effects. Tested in isolation.

import { createHash } from "node:crypto"
import type { AoEvent, OtelAttr, OtelEvent, OtelSpan } from "./types.js"

// Deterministic hex id from an input string. Used for trace/span ids.
// Uses SHA-256 (cryptographic, but the security isn't the point — the
// point is *deterministic, low-collision* ids that are reproducible
// across runs of the exporter).
export function stableId(input: string, bytes = 16): string {
  return createHash("sha256").update(input).digest("hex").slice(0, bytes * 2)
}

export function attr(key: string, value: unknown): OtelAttr {
  if (value === null || value === undefined) {
    return { key, value: { stringValue: "" } }
  }
  if (typeof value === "string") return { key, value: { stringValue: value } }
  if (typeof value === "number") {
    if (Number.isInteger(value)) return { key, value: { intValue: value } }
    return { key, value: { doubleValue: value } }
  }
  if (typeof value === "boolean") return { key, value: { boolValue: value } }
  if (Array.isArray(value)) {
    return {
      key,
      value: {
        arrayValue: {
          values: value.map((v) => {
            if (typeof v === "string") return { stringValue: v }
            if (typeof v === "number") return Number.isInteger(v) ? { intValue: v } : { doubleValue: v }
            if (typeof v === "boolean") return { boolValue: v }
            return { stringValue: String(v) }
          })
        }
      }
    }
  }
  return { key, value: { stringValue: JSON.stringify(value) } }
}

export function attrMany(pairs: Array<[string, unknown]>): OtelAttr[] {
  return pairs.map(([k, v]) => attr(k, v))
}

/** ISO timestamp → nanoseconds since epoch (string, OTel wire format). */
export function isoToNanos(iso: string): string {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return "0"
  return String(BigInt(ms) * 1000000n)
}

/** Decide whether an event is "interesting" for OTel export. */
export function isMappableEvent(ev: AoEvent): boolean {
  // Skip raw tool calls with no useful payload (we want structure, not noise)
  if (ev.type === "tool") {
    const t = String(ev.tool ?? "")
    if (t === "todowrite" || t === "question") return false
    return true
  }
  if (ev.type === "lifecycle") return true
  if (ev.type === "message") return false // chat content is opt-in; off by default
  // Agent events: anything with a non-empty `event` field
  if (ev.type === "agent" || (ev.event && typeof ev.event === "string")) return true
  return false
}

/** Map an event to the OTel `gen_ai.operation.name` value. */
export function operationNameFor(ev: AoEvent): string {
  if (ev.type === "tool") return "execute_tool"
  if (ev.type === "lifecycle") return "system_event"
  if (ev.type === "message") return "chat"
  const e = String(ev.event ?? "")
  if (e === "build.complete") return "invoke_agent"
  if (e.endsWith(".complete") || e.endsWith(".update") || e.endsWith(".decision") || e.endsWith(".raised") || e.endsWith(".retry") || e.endsWith(".exhausted")) {
    return "invoke_agent"
  }
  return "system_event"
}

/** The "agent" attribute for an event. For agent events, it's the agent name. */
export function agentNameFor(ev: AoEvent): string {
  if (ev.type === "tool") return String(ev.tool ?? "unknown_tool")
  if (ev.type === "lifecycle") return "lifecycle"
  if (typeof ev.agent === "string" && ev.agent) return ev.agent
  return "orchestrator"
}

/** Map a single event to one or more OTel events (logs on a span). */
export function eventLogFor(ev: AoEvent): OtelEvent[] {
  const attrs: OtelAttr[] = []
  // Carry over the most-asked-for fields as event attributes
  for (const k of ["ok", "tier", "tier", "tier-gate.decision", "mode", "summary"]) {
    if (k in ev && ev[k] !== undefined) attrs.push(attr(`ao.${k}`, ev[k]))
  }
  if (ev.violations !== undefined) attrs.push(attr("ao.violations", Array.isArray(ev.violations) ? ev.violations.length : ev.violations))
  if (ev.issues !== undefined) attrs.push(attr("ao.issues", Array.isArray(ev.issues) ? ev.issues.length : ev.issues))
  if (ev.passed !== undefined) attrs.push(attr("ao.passed", ev.passed))
  if (ev.failed !== undefined) attrs.push(attr("ao.failed", ev.failed))
  if (ev.H !== undefined) attrs.push(attr("ao.antifragility_score", ev.H))
  if (ev.verdict !== undefined) attrs.push(attr("ao.antifragility_verdict", ev.verdict))
  if (ev.decision !== undefined) attrs.push(attr("ao.tier_gate.decision", ev.decision))
  if (ev.attempts !== undefined) attrs.push(attr("ao.retry_budget.attempts", ev.attempts))
  if (ev.severity !== undefined) attrs.push(attr("ao.escalation.severity", ev.severity))

  const name = ev.type === "tool"
    ? `tool.${ev.tool ?? "unknown"}`
    : ev.type === "lifecycle"
      ? `lifecycle.${ev.event ?? "unknown"}`
      : String(ev.event ?? "agent")

  return [{ timeUnixNano: isoToNanos(ev.ts), name, attributes: attrs }]
}

/** Span name (per OTel conventions: "{operation} {agent name}"). */
export function spanNameFor(ev: AoEvent): string {
  const op = operationNameFor(ev)
  const name = agentNameFor(ev)
  return `${op} ${name}`
}

/** Map a single event to a single OTel span. */
export function eventToSpan(ev: AoEvent, parentSpanId?: string): OtelSpan {
  const op = operationNameFor(ev)
  const name = agentNameFor(ev)
  const spanId = stableId(`${ev.ts}|${name}|${op}|${ev.callID ?? ""}`, 8)
  const traceId = parentSpanId
    ? stableId(parentSpanId + ev.ts.slice(0, 10), 16)
    : stableId(`${ev.sessionID ?? "session"}|${ev.ts.slice(0, 10)}`, 16)

  const baseAttrs: Array<[string, unknown]> = [
    ["gen_ai.operation.name", op],
    ["gen_ai.provider.name", "agent_orchestrator"],
    ["ao.event.type", ev.type ?? "agent"],
    ["ao.event.name", String(ev.event ?? "")],
    ["ao.agent.name", name],
  ]
  if (ev.sessionID) baseAttrs.push(["gen_ai.conversation.id", String(ev.sessionID)])
  if (ev.tool) baseAttrs.push(["gen_ai.tool.name", String(ev.tool)])
  if (ev.callID) baseAttrs.push(["gen_ai.tool.call.id", String(ev.callID)])
  if (ev.model) baseAttrs.push(["gen_ai.request.model", String(ev.model)])
  if (typeof ev.tier === "number") baseAttrs.push(["ao.tier", ev.tier])
  if (typeof ev.ok === "boolean") baseAttrs.push(["ao.ok", ev.ok])
  if (ev.H !== undefined) baseAttrs.push(["ao.antifragility_score", ev.H])
  if (typeof ev.verdict === "string") baseAttrs.push(["ao.antifragility_verdict", ev.verdict])
  if (typeof ev.decision === "string") baseAttrs.push(["ao.tier_gate.decision", ev.decision])
  if (typeof ev.severity === "string") baseAttrs.push(["ao.escalation.severity", ev.severity])

  // For build.complete etc., the "result" is a count of violations/issues
  if (ev.passed !== undefined) baseAttrs.push(["ao.test.passed", ev.passed])
  if (ev.failed !== undefined) baseAttrs.push(["ao.test.failed", ev.failed])
  if (Array.isArray(ev.violations)) baseAttrs.push(["ao.invariant.violation_count", ev.violations.length])
  if (Array.isArray(ev.issues)) baseAttrs.push(["ao.security.issue_count", ev.issues.length])
  if (Array.isArray(ev.artifacts)) baseAttrs.push(["ao.build.artifacts", ev.artifacts.map(String)])

  const ok = ev.ok === true || ev.ok === undefined
  return {
    traceId,
    spanId,
    parentSpanId,
    name: spanNameFor(ev),
    kind: op === "execute_tool" ? "SPAN_KIND_CLIENT" : "SPAN_KIND_INTERNAL",
    startTimeUnixNano: isoToNanos(ev.ts),
    endTimeUnixNano: isoToNanos(ev.ts), // events are point-in-time; same as start
    attributes: attrMany(baseAttrs),
    events: eventLogFor(ev),
    status: {
      code: ok ? "STATUS_CODE_OK" : "STATUS_CODE_ERROR",
      message: ok ? undefined : String(ev.summary ?? ev.error ?? "agent reported failure")
    }
  }
}

/** Group events into parent/child structure. Parent = pipeline.complete or session.created. */
export function buildSpans(events: AoEvent[]): OtelSpan[] {
  // First pass: build a map from event ts → span, find the "root" event
  // (pipeline.complete or first lifecycle event)
  const spans: OtelSpan[] = []
  let rootSpanId: string | undefined

  // Find a stable parent for orphan events. The orchestrator is single-session,
  // so we group by sessionID and use the first lifecycle event as the parent.
  const bySession = new Map<string, string>()
  for (const ev of events) {
    if (ev.type === "lifecycle" && ev.event === "session.created") {
      const span = eventToSpan(ev)
      spans.push(span)
      if (ev.sessionID) bySession.set(String(ev.sessionID), span.spanId)
    }
  }
  // Also accept pipeline.complete as a root
  for (const ev of events) {
    if (String(ev.event) === "pipeline.complete") {
      const span = eventToSpan(ev)
      spans.push(span)
      rootSpanId = span.spanId
    }
  }

  // Second pass: emit everything else
  for (const ev of events) {
    if (!isMappableEvent(ev)) continue
    if (ev.type === "lifecycle" && ev.event === "session.created") continue
    if (String(ev.event) === "pipeline.complete") continue
    const parent = ev.sessionID ? bySession.get(String(ev.sessionID)) : undefined
    spans.push(eventToSpan(ev, parent ?? rootSpanId))
  }

  // Sort by start time
  spans.sort((a, b) => a.startTimeUnixNano.localeCompare(b.startTimeUnixNano))
  return spans
}
