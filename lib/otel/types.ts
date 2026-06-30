// lib/otel/types.ts
// Type definitions shared by the OTel mapping and emitter.
//
// We model two things:
//   1. The shape of an event as it lands in .opencode/blackboard/events.jsonl.
//      We deliberately use a structural type (loose) because events come from
//      many sources (blackboard-writer plugin, pipeline.ts, agent .md files).
//   2. The minimum OTel types we need to emit OTLP/JSON without pulling in
//      the full @opentelemetry/* SDK. We don't need spans, only the wire shape.
//
// Reference: https://github.com/open-telemetry/semantic-conventions-genai
// (Apache-2.0). Repo created 2026-05-05. Spec is "Development" status.

/** Loose shape of a single line in events.jsonl. */
export type AoEvent = {
  ts: string
  type?: "tool" | "message" | "lifecycle" | "agent"
  // tool events
  tool?: string
  args?: Record<string, unknown>
  title?: string
  result?: string
  // message events
  role?: "user" | "assistant" | "system"
  text?: string
  agent?: string
  model?: string
  // lifecycle events
  event?: string
  // agent events (build.complete, test.complete, etc.)
  // everything else is event-specific
  [k: string]: unknown
}

/** OTel attribute value (union of the JSON wire types we emit). */
export type OtelAttrValue = string | number | boolean | string[] | number[] | boolean[]

/** OTel attribute key/value pair. */
export type OtelAttr = { key: string; value: { stringValue?: string; intValue?: number; doubleValue?: number; boolValue?: boolean; arrayValue?: { values: Array<{ stringValue?: string; intValue?: number; doubleValue?: number; boolValue?: boolean }> } } }

/** OTel event (log-style, attached to a span). */
export type OtelEvent = {
  timeUnixNano?: string
  name: string
  attributes?: OtelAttr[]
}

/** OTel span (subset of fields we populate). */
export type OtelSpan = {
  traceId: string
  spanId: string
  parentSpanId?: string
  name: string
  kind: "SPAN_KIND_INTERNAL" | "SPAN_KIND_CLIENT" | "SPAN_KIND_SERVER"
  startTimeUnixNano: string
  endTimeUnixNano: string
  attributes: OtelAttr[]
  events: OtelEvent[]
  status: { code: "STATUS_CODE_OK" | "STATUS_CODE_ERROR"; message?: string }
}

/** OTel scope (a single instrumenting library's spans). */
export type OtelScope = { name: string; version: string; attributes?: OtelAttr[] }

/** OTel resource (the entity producing the telemetry). */
export type OtelResource = { attributes: OtelAttr[] }

/** OTLP/JSON export request envelope. */
export type OtelExportRequest = {
  resourceSpans: Array<{
    resource: OtelResource
    scopeSpans: Array<{ scope: OtelScope; spans: OtelSpan[] }>
  }>
}
