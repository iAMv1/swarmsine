# OpenTelemetry GenAI Mapping — `swarmsine`

This document describes how the orchestrator's `events.jsonl` events are
mapped to OpenTelemetry GenAI semantic-convention spans. The exporter
lives in `lib/otel/` and the CLI subcommand is `ao otel-export`.

## Reference

- **OpenTelemetry GenAI semantic conventions:** https://github.com/open-telemetry/semantic-conventions-genai
  (Apache-2.0, CNCF, created 2026-05-05, status: Development)
- **Spans defined:** `gen-ai-spans.md` (inference), `gen-ai-agent-spans.md` (invoke_agent, execute_tool)
- **Events defined:** `gen-ai-events.md` (`gen_ai.evaluation.result`)

## Scope

The exporter implements a **subset** of the GenAI conventions focused on
what agent-orchestrator actually produces:

- `gen_ai.operation.name` — Required by the spec
- `gen_ai.provider.name` — Always `"agent_orchestrator"`
- `gen_ai.conversation.id` — Maps from `sessionID` in events
- `gen_ai.agent.name` — The agent name (e.g., `build`, `test`, `review`)
- `gen_ai.tool.name` / `gen_ai.tool.call.id` — For raw tool events
- `gen_ai.request.model` — The model when known

Custom `ao.*` attributes carry orchestrator-specific data not in the
upstream spec (H score, tier, etc.) — these are namespace-prefixed so they
won't conflict.

## Event → Span mapping

### Agent events (the core)

| events.jsonl event | OTel operation | Span name | Required attrs |
|---|---|---|---|
| `build.complete` | `invoke_agent` | `invoke_agent build` | `gen_ai.operation.name`, `gen_ai.provider.name`, `ao.build.artifacts` |
| `test.complete` | `invoke_agent` | `invoke_agent test` | + `ao.test.passed`, `ao.test.failed` |
| `review.complete` | `invoke_agent` | `invoke_agent review` | + `ao.review.approved` |
| `invariant.complete` | `invoke_agent` | `invoke_agent invariant-check` | + `ao.invariant.violation_count` |
| `security.complete` | `invoke_agent` | `invoke_agent security` | + `ao.security.issue_count` |
| `differential.complete` | `invoke_agent` | `invoke_agent differential` | (T2 only) |
| `snapshot.complete` | `invoke_agent` | `invoke_agent snapshot` | + `ao.snapshot.id`, `ao.snapshot.scope` |
| `rollback.complete` | `invoke_agent` | `invoke_agent rollback` | + `ao.rollback.to` |
| `postmortem.complete` | `invoke_agent` | `invoke_agent postmortem` | (after 3+ failed cycles) |
| `red-team.complete` | `invoke_agent` | `invoke_agent red-team` | (after review passes) |
| `consolidation.complete` | `invoke_agent` | `invoke_agent consolidator` | + `ao.consolidation.priors_added` |
| `chaos.complete` | `invoke_agent` | `invoke_agent chaos-runner` | + `ao.antifragility_score`, `ao.antifragility_verdict` |
| `antifragility-gate.snapshot` | `invoke_agent` | `invoke_agent antifragility-gate` | + `ao.antifragility_score`, `ao.antifragility_verdict` |
| `antifragility-gate.block-merge` | `invoke_agent` | `invoke_agent antifragility-gate` | status: ERROR |
| `tier-gate.decision` | `invoke_agent` | `invoke_agent tier-gate` | + `ao.tier`, `ao.tier_gate.decision` |
| `retry-budget.retry` | `invoke_agent` | `invoke_agent retry-budget` | + `ao.retry_budget.attempts` |
| `retry-budget.exhausted` | `invoke_agent` | `invoke_agent retry-budget` | status: ERROR |
| `escalation.raised` | `invoke_agent` | `invoke_agent escalation` | + `ao.escalation.severity` |
| `pipeline.complete` | `invoke_agent` | `invoke_agent orchestrator` | + `ao.orchestrator.cycles` |
| `ledger.update` | `invoke_agent` | `invoke_agent ledger` | (tech-debt ledger entries) |
| `snapshot.complete` (from snapshot-manager) | `invoke_agent` | `invoke_agent snapshot-manager` | (content-addressed snapshots) |

### Tool events (raw tool calls)

| events.jsonl event | OTel operation | Span name | Notes |
|---|---|---|---|
| `tool.execute.after` (type=tool) | `execute_tool` | `execute_tool <name>` | Span kind: CLIENT. `gen_ai.tool.name` and `gen_ai.tool.call.id` set. |
| `tool:read` filtered out? NO | (mapped) | | |
| `tool:write` filtered out? NO | (mapped) | | |
| `tool:edit` filtered out? NO | (mapped) | | |
| `tool:bash` filtered out? NO | (mapped) | | |
| `tool:todowrite` filtered out? **YES** | (skipped) | | UI noise, no value for observability |
| `tool:question` filtered out? **YES** | (skipped) | | Same |

### Lifecycle events

| events.jsonl event | OTel operation | Span name | Notes |
|---|---|---|---|
| `session.created` (type=lifecycle) | `system_event` | `system_event lifecycle` | Becomes the root span for its `sessionID`. Children attach via `parentSpanId`. |
| `session.idle` (type=lifecycle) | `system_event` | `system_event lifecycle` | |
| `session.deleted` (type=lifecycle) | `system_event` | `system_event lifecycle` | |
| `message.updated` (type=lifecycle) | `system_event` | `system_event lifecycle` | |
| `message.completed` (type=lifecycle) | `system_event` | `system_event lifecycle` | |

### Message events (chat content)

**Off by default.** Set `gen_ai.output.type=json` and a future flag in
the exporter to include `chat.message` events with full content. The
off-by-default is to keep PII out of the OTel stream by accident.

## Status code mapping

| events.jsonl field | OTel status |
|---|---|
| `ok: true` | `STATUS_CODE_OK` |
| `ok: false` | `STATUS_CODE_ERROR`, message = `summary` or `error` field |
| `ok` absent | `STATUS_CODE_OK` (point-in-time events default to OK) |

## Span kind mapping

| OTel kind | When |
|---|---|
| `SPAN_KIND_INTERNAL` | Agent events (build, test, review, etc.) — same-process logic |
| `SPAN_KIND_CLIENT` | Tool events — call to an external system (file I/O, shell, etc.) |
| `SPAN_KIND_SERVER` | (not currently used) |

## Trace structure

- `session.created` is a **root span** (no `parentSpanId`).
- All other events with that `sessionID` become **children** of `session.created`.
- `pipeline.complete` is also a root span (for deterministic pipelines that don't have a session.created — the `ao pipeline` flow).
- Tool events are children of the most recent agent span in the same session (in v0, we just attach them to the session root — refining the parent-finding logic is a future improvement).

## Custom `ao.*` attributes (not in upstream spec)

These carry orchestrator-specific data. We namespace them with `ao.` to
avoid conflicts and to make it clear they're not upstream conventions.

| Attribute | Type | When | Meaning |
|---|---|---|---|
| `ao.event.type` | string | always | Original event type from events.jsonl |
| `ao.event.name` | string | always | Original event name (e.g., "build.complete") |
| `ao.agent.name` | string | always | Agent name (e.g., "build") |
| `ao.tier` | int | when set | T0/T1/T2 tier classification |
| `ao.ok` | bool | when set | Agent's self-reported ok status |
| `ao.antifragility_score` | double | chaos/antifragility | The H metric (can be negative) |
| `ao.antifragility_verdict` | string | chaos/antifragility | "antifragile" / "robust" / "fragile" |
| `ao.tier_gate.decision` | string | tier-gate | "allow" / "ask" / "block" |
| `ao.retry_budget.attempts` | int | retry-budget | Number of attempts so far |
| `ao.escalation.severity` | string | escalation | "info" / "warn" / "error" |
| `ao.test.passed` | int | test.complete | Tests passed |
| `ao.test.failed` | int | test.complete | Tests failed |
| `ao.invariant.violation_count` | int | invariant.complete | Number of violations |
| `ao.security.issue_count` | int | security.complete | Number of issues |
| `ao.build.artifacts` | string[] | build.complete | Paths to artifacts |
| `ao.review.approved` | bool | review.complete | Approval status |
| `ao.rollback.to` | string | rollback.complete | Target snapshot id |
| `ao.snapshot.id` | string | snapshot.complete | Snapshot id |
| `ao.snapshot.scope` | string | snapshot.complete | "files" or "full" |
| `ao.orchestrator.cycles` | int | pipeline.complete | Number of build→test cycles |
| `ao.consolidation.priors_added` | int | consolidation.complete | New priors appended |

## How to consume the output

### Stream to stdout (default)
```powershell
ao otel-export > traces.ndjson
```

### Write to a file
```powershell
ao otel-export --out file --file traces.ndjson
```

### POST to an OTel collector (HTTP/OTLP)
```powershell
ao otel-export --endpoint http://localhost:4318/v1/traces
```

The default endpoint path is `/v1/traces` (the OTLP standard). Compatible
with any OTLP/HTTP receiver: Datadog Agent, Honeycomb, Grafana Tempo,
New Relic, Traceloop, OpenTelemetry Collector, etc.

### Filter to a session
```powershell
ao otel-export --session sess-abc123
```

### Last N events only
```powershell
ao otel-export --last 100
```

## What's NOT yet mapped

These are gaps in v0 — the exporter emits what it can, the rest is
left as comments for future iterations:

- Streaming chunks (the OTel spec has guidance for streaming, but events.jsonl doesn't currently distinguish streamed vs buffered)
- Full chat content (off by default for PII reasons; needs an opt-in flag)
- Token usage (when the model API returns usage, but we don't currently capture it)
- Model parameters (temperature, top_p, etc.) — same as above
- Multi-agent coordination spans (the spec has a `plan` span; we don't currently emit it)
- Memory operations (the spec has `gen_ai.retrieval` and `gen_ai.memory` spans; we don't yet track them)

These are all additive. The v0 mapping covers the core "did the agent
work, how well, in what order" questions, which is what most
observability backends are set up to answer today.
