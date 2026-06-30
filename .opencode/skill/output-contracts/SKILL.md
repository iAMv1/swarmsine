---
name: output-contracts
description: Use when emitting structured output between agents. Defines the JSON shape, field semantics, and what the next agent needs. Required by the build → test → review pipeline.
---

# Output Contracts

Every agent emits a JSON object on completion. The contract is defined in `AGENTS.md`; this skill is the practical guide.

## The shape

```json
{
  "ok": true | false,
  "summary": "one-line description of result",
  "artifacts": ["sandbox/path/to/file1", "sandbox/path/to/file2"],
  "metrics": { "...": "agent-specific numbers" },
  "risk_notes": "anything the next agent should know, or empty string",
  "next_action": "test" | "review" | "build" | "wait_human" | "done"
}
```

## Field-by-field

- `ok` — boolean. Did this agent succeed? `false` if anything went wrong, even partially. **Required.** No `null`, no `undefined`.
- `summary` — string, one line. State the *result*, not the work. Bad: "I wrote the function and added tests." Good: "47/50 tests pass; 3 in edge case handlers fail."
- `artifacts` — array of strings, file paths. Paths relative to project root. Empty array if no files.
- `metrics` — object, agent-specific. Tests: `{passed, failed, duration_ms}`. Build: `{lines_changed, files_changed, tests_added}`. Review: `{blockers, majors, minors, nits}`. Empty object if not applicable.
- `risk_notes` — string, free-form. Empty string if nothing. The next agent reads this. If you discovered something the next agent should know (a flaky test, a deprecated API, a missing dependency), say it here.
- `next_action` — string enum. Drives the orchestrator. The orchestrator's only job is to look at this field and decide what to do next.

## `next_action` semantics

- `test` — proceed to the test agent
- `review` — proceed to the review agent
- `build` — go back to the build agent (something failed)
- `wait_human` — stop and surface to the user (irreversible action, T2 confirmation, or 3+ failed cycles)
- `done` — finished, no further action

## Why this matters

The orchestrator is dumb. It reads JSON, makes a decision, calls the next agent. If the contract is wrong, missing, or ambiguous, the orchestrator guesses. Guessing wastes tokens and time.

## Don't

- Don't emit prose where JSON is expected. The reviewer will parse this.
- Don't omit `ok`. If you don't know, say `ok: false, summary: "unknown state, see risk_notes"`.
- Don't put secrets in `artifacts` or `risk_notes`. The event log captures both.
- Don't set `next_action: "done"` if you haven't actually finished. The orchestrator trusts you.
- Don't use nested objects more than one level deep. The next agent's parser is also dumb.
