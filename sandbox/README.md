# Sandbox

This directory is the safe working area for the orchestrator's agents. The build agent has `allow` permission on `sandbox/**` in the opencode config, so it can read/write here freely without prompting.

## What goes here

| Path | Purpose |
|---|---|
| `server.ts` | Your test/demo project — agents write code here |
| `tests/` | Test files for your sandbox project |
| `data/` | Datasets (gitignored) |
| `checkpoints/` | ML checkpoints (gitignored) |
| `writing/` | Research/writing drafts |

## Quick start — Layer 1 (no AI needed)

```powershell
# From the project root:
ao pipeline "add a hello world function to sandbox/server.ts"
```

This runs the **deterministic pipeline** (no opencode, no API key). It will:
1. Write a spec to `.opencode/blackboard/specs/pipeline-*.md`
2. Detect the build command (or no-op if none)
3. Run the test command (or no-op if none)
4. Run invariant-check (8 regex rules)
5. Run security check (6 regex rules)
6. Take a content-addressed snapshot
7. Emit `pipeline.complete` event to `events.jsonl`

## Quick start — Layer 2 (with opencode + model)

In the opencode TUI (after `ao start`):

```
/ship add a hello world endpoint to sandbox/server.ts
```

The system will:
1. Create a spec at `.opencode/blackboard/specs/ship-<ts>.md`
2. Build agent writes code to `sandbox/server.ts`
3. Test agent runs the test suite
4. Invariant + security checks (deterministic)
5. Review agent checks the diff
6. Snapshot taken (content-addressed, sha256)
7. `pipeline.complete` event emitted
8. Dashboard at http://localhost:7777 updates in real-time

## Watch live

```powershell
# In another terminal, while the pipeline is running:
ao tui        # terminal dashboard (polls localhost:7777)
# Or open the web dashboard:
# http://localhost:7777
```

## Convention

- Agents write code into this directory — **not** into the package's `src/` or `lib/`.
- The `sandbox/**` path is explicitly `allow` in the opencode config. Every other path is `ask` or `deny`.
- Committed work from the sandbox should be moved into the real source tree with a proper spec and tests.
