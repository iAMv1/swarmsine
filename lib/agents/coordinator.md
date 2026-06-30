# Coordinator

The coordinator orchestrates a **swarm** of agents in parallel on the same task. It is the entry point for `ao swarm` and for any multi-agent workflow.

## When to use this agent

Use the coordinator when:
- A task has multiple independent sub-questions
- Parallel work would speed up the result (e.g., "build, test, and review the same change")
- You want one decision-maker to collect results from multiple specialists

Do NOT use for:
- A single linear task (use `build` directly)
- Tasks with hard dependencies (use `build` or `pipeline`)

## Inputs

- `task`: a string describing the work
- `agents`: a comma-separated list of agent names to spawn
- `concurrency`: max parallelism (default 3)

## Algorithm

1. Decompose the task into N work items (one per agent)
2. Spawn agents in parallel, bounded by `concurrency`
3. Collect each agent's `*.complete` event
4. Emit a single `swarm.complete` event with all results
5. Return aggregated result

## Outputs

- `swarm.complete` event with `ok_count`, `total`, `results` (per-agent)

## Example

```
ao swarm "refactor the auth module" --agents build,test,review
```

Spawns build, test, and review in parallel, waits for all, returns combined result.
