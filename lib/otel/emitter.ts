// lib/otel/emitter.ts
// Pure OTLP/JSON envelope builder.
// No I/O, no dependencies. Just builds the wire format.
//
// Reference: OTLP/JSON spec
//   https://github.com/open-telemetry/opentelemetry-proto/blob/main/docs/specification.md
//
// We emit one "ExportTraceServiceRequest" per call. The CLI subcommand
// can wrap many of these in NDJSON (one per line) for streaming to
// collectors that don't speak HTTP/OTLP, or POST them as a single
// JSON object to an OTLP/HTTP endpoint.

import type { OtelExportRequest, OtelResource, OtelScope, OtelSpan } from "./types.js"

export const SCOPE_NAME = "agent-orchestrator.otel"
export const SCOPE_VERSION = "0.1.0"
export const SERVICE_NAME = "agent-orchestrator"

export function defaultResource(): OtelResource {
  return {
    attributes: [
      { key: "service.name", value: { stringValue: SERVICE_NAME } },
      { key: "service.version", value: { stringValue: SCOPE_VERSION } },
      { key: "deployment.environment.name", value: { stringValue: "personal-use" } }
    ]
  }
}

export function defaultScope(): OtelScope {
  return { name: SCOPE_NAME, version: SCOPE_VERSION }
}

export function buildExportRequest(spans: OtelSpan[], resource: OtelResource = defaultResource()): OtelExportRequest {
  return {
    resourceSpans: [
      {
        resource,
        scopeSpans: [
          {
            scope: defaultScope(),
            spans
          }
        ]
      }
    ]
  }
}

/** Serialize a single request to compact JSON. */
export function toJson(req: OtelExportRequest): string {
  return JSON.stringify(req)
}

/** Serialize a list of requests to NDJSON (one per line). */
export function toNdJson(requests: OtelExportRequest[]): string {
  return requests.map(toJson).join("\n") + (requests.length > 0 ? "\n" : "")
}
