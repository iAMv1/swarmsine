// src/commands/otel-export.ts
// `ao otel-export` — emit OpenTelemetry GenAI semantic-conventions-compliant
// spans from the project's events.jsonl.
//
// Subcommands / flags:
//   --out <stdout|file>     default: stdout
//   --file <path>           output file when --out=file (default: .opencode/blackboard/otel-export.ndjson)
//   --endpoint <url>        POST the request to an OTLP/HTTP endpoint
//                           e.g. http://localhost:4318/v1/traces
//   --last <n>              only export the last N events (default: all)
//   --session <id>          only export events for this sessionID
//   --pretty                pretty-print JSON (default: compact, one per line)
//   --help, -h              show this help
//
// Examples:
//   ao otel-export                              # NDJSON to stdout
//   ao otel-export --pretty                     # pretty JSON to stdout
//   ao otel-export --out file --file traces.json
//   ao otel-export --endpoint http://localhost:4318/v1/traces
//   ao otel-export --last 100 --session abc123
//
// No external dependencies. Pure OTLP/JSON. Compatible with any OTLP/HTTP
// receiver (Datadog, Honeycomb, Grafana Tempo, New Relic, Traceloop, etc.).

import { readFile, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join, dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import type { AoEvent } from "../../lib/otel/types.js"
import { buildSpans, isMappableEvent } from "../../lib/otel/mapping.js"
import { buildExportRequest, toJson, toNdJson } from "../../lib/otel/emitter.js"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const PKG_ROOT = resolve(__dirname, "..", "..")

const HELP = `
\x1b[1mao otel-export\x1b[0m — emit OTel GenAI spans from events.jsonl

usage:
  ao otel-export [--out stdout|file] [--file <path>] [--endpoint <url>]
                 [--last <n>] [--session <id>] [--pretty]

options:
  --out <stdout|file>      output destination (default: stdout)
  --file <path>            output file when --out=file (default: .opencode/blackboard/otel-export.ndjson)
  --endpoint <url>         POST the OTLP/JSON request to this URL (e.g. http://localhost:4318/v1/traces)
  --last <n>               only export the last N events (default: all)
  --session <id>           only export events for this sessionID
  --pretty                 pretty-print JSON (default: compact NDJSON)
  -h, --help               show this help

emits OTel GenAI semantic-conventions-compliant spans. See:
  https://github.com/open-telemetry/semantic-conventions-genai
  ${PKG_ROOT}/OTEL_MAPPING.md
`.trim()

interface ParsedArgs {
  out: "stdout" | "file"
  file: string
  endpoint?: string
  last?: number
  session?: string
  pretty: boolean
  help: boolean
}

// Computed at call time so the handler is testable with chdir.
// Don't capture these at module load — that breaks under process.chdir.
function paths() {
  const root = process.cwd()
  return {
    ROOT: root,
    EVENTS: join(root, ".opencode", "blackboard", "events.jsonl"),
    DEFAULT_OUT_FILE: join(root, ".opencode", "blackboard", "otel-export.ndjson")
  }
}

function parseArgs(args: string[]): ParsedArgs {
  const out: ParsedArgs = { out: "stdout", file: paths().DEFAULT_OUT_FILE, pretty: false, help: false }
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === "--help" || a === "-h") out.help = true
    else if (a === "--out") out.out = (args[++i] as "stdout" | "file") ?? "stdout"
    else if (a === "--file") out.file = args[++i] ?? out.file
    else if (a === "--endpoint") out.endpoint = args[++i]
    else if (a === "--last") out.last = parseInt(args[++i] ?? "0", 10) || undefined
    else if (a === "--session") out.session = args[++i]
    else if (a === "--pretty") out.pretty = true
  }
  return out
}

async function readEvents(path: string): Promise<AoEvent[]> {
  if (!existsSync(path)) return []
  const raw = await readFile(path, "utf-8").catch(() => "")
  const events: AoEvent[] = []
  for (const line of raw.split("\n").filter(Boolean)) {
    try { events.push(JSON.parse(line)) } catch { /* skip malformed lines */ }
  }
  return events
}

function filterEvents(events: AoEvent[], args: ParsedArgs): AoEvent[] {
  let out = events.filter(isMappableEvent)
  if (args.session) out = out.filter((e) => String(e.sessionID ?? "") === args.session)
  if (args.last && args.last > 0) out = out.slice(-args.last)
  return out
}

async function postEndpoint(url: string, body: string): Promise<{ ok: boolean; status: number; text: string }> {
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body
    })
    const text = await r.text()
    return { ok: r.ok, status: r.status, text }
  } catch (e) {
    return { ok: false, status: 0, text: (e as Error).message }
  }
}

export default async function otelExport(args: string[]): Promise<void> {
  const opts = parseArgs(args)
  if (opts.help) { console.log(HELP); process.exit(0) }

  const { EVENTS } = paths()
  const events = await readEvents(EVENTS)
  const filtered = filterEvents(events, opts)

  if (filtered.length === 0) {
    console.log("\x1b[33mwarning:\x1b[0m no mappable events found in events.jsonl")
    console.log(`\x1b[2m  path: ${EVENTS}\x1b[0m`)
    process.exit(0)
  }

  const spans = buildSpans(filtered)
  const request = buildExportRequest(spans)
  const body = opts.pretty ? JSON.stringify(request, null, 2) : toNdJson([request])

  if (opts.endpoint) {
    const result = await postEndpoint(opts.endpoint, body)
    if (result.ok) {
      console.log(`\x1b[32m✓\x1b[0m exported ${spans.length} span(s) to ${opts.endpoint} (HTTP ${result.status})`)
    } else {
      console.error(`\x1b[31merror:\x1b[0m POST to ${opts.endpoint} failed: HTTP ${result.status} ${result.text}`)
      process.exit(1)
    }
    return
  }

  if (opts.out === "file") {
    await writeFile(opts.file, body, "utf-8")
    console.log(`\x1b[32m✓\x1b[0m exported ${spans.length} span(s) to ${opts.file}`)
  } else {
    // stdout — raw NDJSON, no decoration (so it can be piped)
    process.stdout.write(body)
  }
}
