// src/agents/registry.ts
// Single source of truth for the 13+ agents in the orchestrator.
// Every agent has: name, description, prompt-file (markdown), tier
// (T0/T1/T2 default), and category (build, verify, learn, heal, observe).

export type AgentCategory = "build" | "verify" | "learn" | "heal" | "observe" | "coordinate"
export type AgentTier = 0 | 1 | 2

export interface AgentDefinition {
  name: string
  description: string
  category: AgentCategory
  tier: AgentTier
  /** Path to the .md file (relative to package root). */
  promptFile: string
  /** Whether the agent can run without an LLM (purely deterministic). */
  deterministic: boolean
}

export const AGENTS: AgentDefinition[] = [
  { name: "spec-writer",     description: "Writes per-task spec.md from a description", category: "build",     tier: 0, promptFile: "lib/agents/spec-writer.md",    deterministic: true  },
  { name: "build",           description: "Implements a spec: writes code, edits files", category: "build",     tier: 1, promptFile: "lib/agents/build.md",        deterministic: false },
  { name: "test",            description: "Runs the test suite, returns pass/fail",    category: "verify",    tier: 1, promptFile: "lib/agents/test.md",         deterministic: false },
  { name: "review",          description: "Reviews a diff and returns issues",        category: "verify",    tier: 1, promptFile: "lib/agents/review.md",       deterministic: false },
  { name: "invariant-check", description: "Checks diff against AGENTS.md invariants", category: "verify",    tier: 1, promptFile: "lib/agents/invariant-check.md", deterministic: true  },
  { name: "security",        description: "Pattern-based security scan",                category: "verify",    tier: 1, promptFile: "lib/agents/security.md",     deterministic: true  },
  { name: "differential",    description: "Cross-model verification (T2 only)",        category: "verify",    tier: 2, promptFile: "lib/agents/differential.md", deterministic: false },
  { name: "snapshot",        description: "Takes a content-addressed snapshot",         category: "heal",      tier: 0, promptFile: "lib/agents/snapshot.md",     deterministic: true  },
  { name: "rollback",        description: "Restores from a prior snapshot",             category: "heal",      tier: 2, promptFile: "lib/agents/rollback.md",     deterministic: true  },
  { name: "postmortem",      description: "Writes a blameless postmortem on failure",   category: "learn",     tier: 0, promptFile: "lib/agents/postmortem.md",   deterministic: true  },
  { name: "ledger",          description: "Maintains tech-debt ledger",                category: "learn",     tier: 0, promptFile: "lib/agents/ledger.md",       deterministic: true  },
  { name: "red-team",        description: "Adversarial review (after review passes)",   category: "verify",    tier: 2, promptFile: "lib/agents/red-team.md",     deterministic: false },
  { name: "consolidator",    description: "Generalizes priors from incidents",          category: "learn",     tier: 0, promptFile: "lib/agents/consolidator.md", deterministic: true  },
  { name: "baseline-shadow", description: "Detects drift vs. baseline (rollup)",       category: "observe",   tier: 0, promptFile: "lib/agents/baseline-shadow.md", deterministic: true  },
  { name: "chaos-runner",    description: "Measures antifragility (H metric)",          category: "observe",   tier: 0, promptFile: "lib/plugins/chaos-runner.ts", deterministic: true  },
  { name: "coordinator",     description: "Orchestrates a swarm of agents in parallel", category: "coordinate", tier: 1, promptFile: "lib/agents/coordinator.md",  deterministic: false }
]

export function getAgent(name: string): AgentDefinition | undefined {
  return AGENTS.find((a) => a.name === name)
}

export function listAgents(opts: { category?: AgentCategory; deterministic?: boolean } = {}): AgentDefinition[] {
  return AGENTS.filter((a) => {
    if (opts.category && a.category !== opts.category) return false
    if (opts.deterministic !== undefined && a.deterministic !== opts.deterministic) return false
    return true
  })
}

export function groupByCategory(): Record<AgentCategory, AgentDefinition[]> {
  const out: Partial<Record<AgentCategory, AgentDefinition[]>> = {}
  for (const a of AGENTS) {
    if (!out[a.category]) out[a.category] = []
    out[a.category]!.push(a)
  }
  return out as Record<AgentCategory, AgentDefinition[]>
}
