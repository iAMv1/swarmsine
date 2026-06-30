---
name: chaos-methodology
description: Use when designing or running chaos experiments. Chaos is a *measurement* of fragility, not a way to break things.
---

# Chaos Methodology

Antifragility is a property: a system that *gains* from disorder. To measure it, perturb the system, measure the outcome distribution, and check whether perturbation improves things (H > 0 in Taleb's heuristic).

## The formula

```
H = [f(a - Δ) + f(a + Δ)] / 2 - f(a)
```

- H < 0: fragile (perturbation hurts)
- H = 0: robust (perturbation doesn't matter)
- H > 0: antifragile (perturbation helps)

## What to perturb

For an LLM agent system, perturb:

- **Temperature** (0.0 → 0.7)
- **Model** (haiku → sonnet → opus)
- **Prompt order** (read files in different order)
- **Tool latency** (add 100-500ms artificial delay)
- **Partial tool failure** (make 1 in 10 tool calls fail)
- **Context truncation** (drop last 20% of conversation)

## How to measure

Pick a fixed benchmark task (e.g., "add a hello-world endpoint to this server"). Run it 10 times under each condition. Measure success rate, latency, token cost.

```
baseline (a):     10/10 pass, avg 12s, 4k tokens
hot (a + Δ):      9/10 pass, avg 15s, 4.5k tokens
cold (a - Δ):     10/10 pass, avg 10s, 3.8k tokens
```

H = (0.9 + 1.0) / 2 - 1.0 = -0.05

Slightly fragile. The system prefers low temperature. That's fine for production but signals: don't expect it to improve under novel conditions.

## When H < 0

If your system is fragile, you have three options:

1. **Stabilize it.** Add retries, fallbacks, dedup, caching. Move H toward 0.
2. **Tighten the perturbation range.** Smaller Δ, more sensitive system.
3. **Accept the fragility.** If the production environment is stable, fragile systems are fine.

## When H > 0

If your system is antifragile, you can:

1. **Expose it to more chaos** (with safety bounds). It will get better.
2. **Use chaos as a feature.** Run chaos in production, gain from real-world variance.

## Anti-patterns

- ❌ Confusing chaos with breakage — chaos measures fragility, doesn't cause harm
- ❌ Running chaos without measuring — you learn nothing
- ❌ Running chaos without safety — chaos on production is fine if the system is monitored
- ❌ Running chaos once — you need a distribution, not a single sample
