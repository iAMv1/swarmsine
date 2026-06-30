---
name: parallel-tasks
description: Use when you have multiple independent file reads, searches, glob operations, or any tool calls that don't depend on each other. Always batch them in a single message.
---

# Parallel Tasks

When you have multiple independent operations, **batch them in a single message**. Do not serialize operations that have no data dependency.

## Why

- Wall-clock time: parallel calls finish in the time of the slowest, not the sum.
- Context usage: same. You read fewer "in-between" tokens waiting for results.
- Cost: same. The model is the bottleneck; tool calls are essentially free.

## When to parallelize

**Yes:**
- Multiple `read` of different files
- Multiple `grep` with different patterns
- Multiple `glob` patterns
- Independent `bash` commands that don't read each other's output
- A `read` and a `grep` (they don't depend on each other)

**No:**
- A `read` then `edit` on the same file (the edit needs the read result)
- A `bash` that produces a path, then a `read` of that path
- A `grep` then a more targeted `grep` based on the first result

## Examples

### Bad: serial
Message 1: read file1
Message 2: read file2
Message 3: read file3
Message 4: edit file1

### Good: parallel where possible
Message 1: [read file1, read file2, read file3] (all in one block)
Message 2: edit file1 (after the read result is in context)

## Cost model

Parallel calls don't save *tokens* — they save *time*. For very long-running calls (e.g., `npm install`), parallel still wins because you get the result faster. For short calls, the savings are mostly perceived latency.

## When NOT to use the small model

Use the small model via `task(model: "small", ...)` for:
- "Find all places X is used" (exploration)
- "Summarize this 500-line file"
- "What does this regex mean?"

Use the big model (default) for:
- Synthesis, design, code generation, complex reasoning
- Anything where the small model's blind spots will cost you more time than the model switch saves
