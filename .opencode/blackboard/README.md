# Blackboard (data model)

This directory is the **source of truth** for the orchestrator. The dashboard, agents, and any future tooling all read from here.

## Files

| File | Purpose | Mutability |
|---|---|---|
| `events.jsonl` | Append-only event log. One JSON object per line. Never edit, only append. | append-only |
| `board.json` | Current snapshot, derived from `events.jsonl`. Bounded, last 200 events. | rewritten on every event |
| `specs/<id>.md` | Per-task spec written by the ship command or build agent. | read-write |
| `priors.md` | Living file of learned failure modes and heuristics. Append-only. | append-only |

## Event shape

Each line in `events.jsonl` is a JSON object:

```json
{
  "ts": "2026-06-28T14:23:11.123Z",
  "tool": "read" | "edit" | "write" | "bash" | "grep" | "glob" | "task" | "todowrite" | "webfetch" | "question",
  "args": { "...": "truncated, secrets redacted" },
  "sessionID": "...",
  "callID": "..."
}
```

Some events have richer structure. The agents also emit custom events like:

```json
{ "ts": "...", "agent": "build", "event": "build.complete", "artifacts": [...], "summary": "...", "tier": 1, "ok": true }
{ "ts": "...", "agent": "test", "event": "test.complete", "passed": 47, "failed": 0, "details": "...", "tier": 1, "ok": true }
{ "ts": "...", "agent": "review", "event": "review.complete", "issues": [...], "approved": true, "tier": 1, "ok": true }
{ "ts": "...", "agent": "orchestrator", "event": "pipeline.complete", "spec": "ship-...", "ok": true, "cycles": 1 }
```

## Why event-sourced

- **Replay**: you can re-derive any past state from the log.
- **Postmortem**: failures have full provenance — which tool, which args, which prior events.
- **Audit**: every change is attributable. Useful for the review agent and for you.
- **Migration**: when the system upgrades, the events are stable; the projections can be re-derived.

## What's NOT here

- **Secrets**: redacted at write time by `blackboard-writer.ts`.
- **Large blobs**: tool output is truncated. If you need full output, write it to a file in the artifact's directory.

## Resetting

To start fresh:

```powershell
Remove-Item .opencode\blackboard\events.jsonl
Remove-Item .opencode\blackboard\board.json
```

Both files will be re-created on the next event. Specs and priors are preserved.
