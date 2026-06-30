---
name: invariants-spec
description: Use when declaring what invariants the system must preserve. Bad invariants = noise. Good invariants = a system that catches its own breaks.
---

# Invariants: how to write them

An invariant is a property that **must** hold after every action. Bad invariants are vague ("code should be clean"). Good invariants are *machine-checkable*.

## The format

Each invariant is:

- **Numbered** for reference across runs
- **Stated as a binary condition** (pass or fail, not a gradient)
- **Has a check** (a grep, a test, a command) that returns boolean
- **Has an exception list** (when does it NOT apply?)

Example:
> 1. **No destructive ops without backup.** No `rm` of project files, no `git reset --hard`, no `DROP TABLE`, no deleting checkpoints. Move to `archive/` instead.
> - **Check**: `git diff --staged | grep -E "rm |DROP TABLE|git reset --hard" | wc -l` should be 0
> - **Exception**: `rm` in `node_modules/` is fine (gitignored anyway)

## The list in AGENTS.md

Keep it **short** (≤ 10 invariants). Each one costs attention. A 50-invariant system checks nothing because reviewers skim.

Each one **must**:
1. Be a property the system can break (not a stylistic preference)
2. Have a fast check (< 1 second) — if it takes 30s, it's a test, not an invariant
3. Have a clear violation response (what does the build agent do when it fails?)

## Anti-patterns

- ❌ "Code should be well-tested" → not a binary condition
- ❌ "Follow the style guide" → subjective
- ❌ "Don't break anything" → too vague to check
- ❌ "Use the latest version" → not a property of the system

## Good patterns

- ✅ "No `rm` of project files" → grep, fast, clear
- ✅ "Secrets stay out of code" → grep for `password|token|secret` in literal values
- ✅ "Public APIs have tests" → find public function defs, find test files
- ✅ "Schema changes are reversible" → check migration has `up` and `down`
