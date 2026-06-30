// lib/plugins/provenance.ts
// Provenance: signs each event with an HMAC over the previous event's hash.
// This creates a tamper-evident chain — modifying any past event invalidates
// all subsequent signatures.
//
// In v0, the signing key is derived from the package path. In production,
// this would come from a TPM, HSM, or a user-supplied secret.
//
// This is NOT a substitute for a real PKI. It detects *casual* tampering,
// not a determined attacker with the key. The point is: if someone edits
// events.jsonl by hand, the next event's signature won't verify.

import type { Plugin } from "@opencode-ai/plugin"
import { createHmac, createHash, randomBytes } from "node:crypto"
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join } from "node:path"

export default (async ({ directory }: { directory?: string }) => {
  const root = directory ?? process.cwd()
  const bbDir = join(root, ".opencode", "blackboard")
  const eventsPath = join(bbDir, "events.jsonl")
  const chainPath = join(bbDir, "chain.json")
  if (!existsSync(bbDir)) await mkdir(bbDir, { recursive: true })

  // Derive a signing key. In production, use a TPM or external secret.
  // For v0: hash the package path + a per-project salt.
  const salt = await (async () => {
    if (existsSync(join(bbDir, ".salt"))) {
      return (await readFile(join(bbDir, ".salt"), "utf-8")).trim()
    }
    const s = randomBytes(32).toString("hex")
    await writeFile(join(bbDir, ".salt"), s, "utf-8")
    return s
  })()
  const KEY = createHash("sha256").update(root + salt).digest()

  // Read the latest chain head
  let lastHash = "0".repeat(64)
  if (existsSync(chainPath)) {
    try {
      const chain = JSON.parse(await readFile(chainPath, "utf-8"))
      lastHash = chain.last_hash ?? lastHash
    } catch {}
  }

  async function sign(event: any): Promise<{ signed: any; newLast: string }> {
    const payload = JSON.stringify({ prev: lastHash, event })
    const sig = createHmac("sha256", KEY).update(payload).digest("hex")
    const signed = { prev: lastHash, sig, event }
    const newLast = createHash("sha256").update(JSON.stringify(signed)).digest("hex")
    return { signed, newLast }
  }

  async function recordRaw(signed: any) {
    try {
      await appendFile(eventsPath, JSON.stringify(signed) + "\n", "utf-8")
    } catch (e) {
      // Log but don't crash — provenance is best-effort in v0.
      // Constitution Invariant 7: no silent failures.
      console.warn(`[provenance] failed to append event: ${(e as Error).message}`)
    }
  }

  async function updateChain(newLast: string) {
    try {
      await writeFile(
        chainPath,
        JSON.stringify({ last_hash: newLast, ts: new Date().toISOString() }, null, 2),
        "utf-8"
      )
    } catch (e) {
      console.warn(`[provenance] failed to update chain.json: ${(e as Error).message}`)
    }
  }

  // Public helper for other plugins/agents to sign their events
  async function signAndAppend(event: any): Promise<void> {
    const { signed, newLast } = await sign(event)
    await recordRaw(signed)
    lastHash = newLast
    await updateChain(newLast)
  }

  return {
    "tool.execute.after": async (input: any, output: any) => {
      // Sign every tool event
      const event = {
        tool: String(input?.tool ?? "unknown"),
        args: output?.args,
        sessionID: input?.sessionID
      }
      try {
        await signAndAppend(event)
      } catch (e) {
        console.warn(`[provenance] failed to sign tool event: ${(e as Error).message}`)
      }
    },
    "experimental.session.compacting": async () => {
      try {
        await signAndAppend({
          kind: "compaction",
          ts: new Date().toISOString(),
          last_hash: lastHash
        })
      } catch (e) {
        console.warn(`[provenance] failed to sign compaction event: ${(e as Error).message}`)
      }
    }
  }
}) satisfies Plugin
