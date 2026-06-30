---
name: differential-prompts
description: Use when running the same task on two different models. The prompt must be IDENTICAL or you're not measuring what you think.
---

# Differential Prompts

Differential execution only works if the **input** to both models is identical. One word different and you're measuring prompt sensitivity, not model agreement.

## Rules

- **Same prompt to both models. Verbatim.** No "let me rephrase for the second model."
- **Same files. Same order.** If you read file A, then file B for model A, read A then B for model B.
- **Same temperature, same model settings.** Otherwise you're not comparing the models.
- **Different provider if possible.** Same-provider models share weights, weights share blind spots. Cross-provider gives the most signal.

## What differential catches

- **Visible disagreements** — model A says "this is fine", model B says "this breaks X"
- **Both fail** — usually a real bug, since two independent models flagged it
- **Confidence signal** — agreement is a (weak) sign the answer is right

## What differential does NOT catch

- **Co-failure ceiling** — both models can share systematic blind spots
- **Prompt injection** — both models can be fooled the same way
- **Adversarial inputs** — neither model is hardened against targeted attacks

Differential is a *cheap* check that catches *some* divergence. It's not a substitute for:
- Property-based tests (catch more classes of bug deterministically)
- Formal verification (proves it)
- Human review (catches what the LLM doesn't know to look for)

Use differential as **one signal among many**, not as a primary defense.
