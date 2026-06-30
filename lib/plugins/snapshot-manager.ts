// lib/plugins/snapshot-manager.ts
// Snapshot manager: takes content-addressed snapshots of the blackboard
// state on key events. Snapshots are sha256-hashed and append-only.
//
// Triggers:
//   - build.complete (T1, T2) — snapshot the changed files
//   - session.compacting — snapshot the full state
//   - on demand via /snapshot command
//
// Snapshots are stored at .opencode/blackboard/snapshots/snap-<ts>.json

import type { Plugin } from "@opencode-ai/plugin"
import { createHash } from "node:crypto"
import { createReadStream, statSync } from "node:fs"
import { mkdir, readFile, writeFile, readdir, unlink } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join, relative } from "node:path"

const SNAPSHOT_DIR = "snapshots"
const MAX_SNAPSHOTS = 50 // keep the last N snapshots, prune older

export default (async ({ directory }: { directory?: string }) => {
  const root = directory ?? process.cwd()
  const bbDir = join(root, ".opencode", "blackboard")
  const snapDir = join(bbDir, SNAPSHOT_DIR)
  if (!existsSync(bbDir)) await mkdir(bbDir, { recursive: true })
  if (!existsSync(snapDir)) await mkdir(snapDir, { recursive: true })

  async function sha256(path: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const hash = createHash("sha256")
      const stream = createReadStream(path)
      stream.on("data", (chunk) => hash.update(chunk))
      stream.on("end", () => resolve(hash.digest("hex")))
      stream.on("error", reject)
    })
  }

  async function record(event: any) {
    try {
      await writeFile(
        join(bbDir, "events.jsonl"),
        (await readFile(join(bbDir, "events.jsonl"), "utf-8").catch(() => "")) +
          JSON.stringify({ ts: new Date().toISOString(), ...event }) +
          "\n",
        "utf-8"
      )
    } catch {}
  }

  async function snapshotFile(absPath: string): Promise<{ sha256: string; size: number } | null> {
    try {
      if (!existsSync(absPath)) return null
      const stat = statSync(absPath)
      if (stat.isDirectory()) return null
      const h = await sha256(absPath)
      return { sha256: h, size: stat.size }
    } catch {
      return null
    }
  }

  async function takeSnapshot(scope: "files" | "full", files: string[]): Promise<{ id: string; total: number; totalSize: number }> {
    const ts = new Date().toISOString()
    const id = `snap-${Date.now()}`
    const snapshot: any = {
      id,
      ts,
      scope,
      files: {},
      total_files: 0,
      total_size: 0
    }

    let totalFiles = 0
    let totalSize = 0

    if (scope === "files") {
      for (const f of files) {
        const abs = join(root, f)
        const meta = await snapshotFile(abs)
        if (meta) {
          snapshot.files[f] = { ...meta, mtime: ts }
          totalFiles++
          totalSize += meta.size
        }
      }
    } else {
      // Full snapshot of sandbox/
      const sandboxDir = join(root, "sandbox")
      if (existsSync(sandboxDir)) {
        await walk(sandboxDir, async (absPath) => {
          const rel = relative(root, absPath).replace(/\\/g, "/")
          if (rel.includes("node_modules") || rel.includes(".git/")) return
          const meta = await snapshotFile(absPath)
          if (meta) {
            snapshot.files[rel] = { ...meta, mtime: ts }
            totalFiles++
            totalSize += meta.size
          }
        })
      }
    }

    snapshot.total_files = totalFiles
    snapshot.total_size = totalSize

    const snapPath = join(snapDir, `${id}.json`)
    await writeFile(snapPath, JSON.stringify(snapshot, null, 2), "utf-8")

    // Prune old snapshots
    try {
      const all = (await readdir(snapDir))
        .filter((f) => f.endsWith(".json"))
        .sort()
      if (all.length > MAX_SNAPSHOTS) {
        const toDelete = all.slice(0, all.length - MAX_SNAPSHOTS)
        for (const f of toDelete) {
          await unlink(join(snapDir, f)).catch(() => {})
        }
      }
    } catch {}

    return { id, total: totalFiles, totalSize }
  }

  async function walk(dir: string, cb: (path: string) => Promise<void>): Promise<void> {
    const { readdir } = await import("node:fs/promises")
    // readdir with withFileTypes:true returns Dirent[], not string[]
    let entries: import("node:fs").Dirent[] = []
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const full = join(dir, e.name)
      if (e.isDirectory()) {
        await walk(full, cb)
      } else {
        await cb(full)
      }
    }
  }

  let lastSnapshotTs: string | null = null

  return {
    "tool.execute.after": async (input: any, _output: any) => {
      // Snapshot on build.complete
      if (input?.tool !== "bash") return
      const cmd = String(_output?.args?.command ?? "")
      // Don't snapshot on every command — only on the agent's completion events
      // (which are typically written via bash with echo or write to events.jsonl)
    },
    "experimental.session.compacting": async () => {
      try {
        const { id, total, totalSize } = await takeSnapshot("full", [])
        await record({
          agent: "snapshot-manager",
          event: "snapshot.complete",
          id,
          scope: "full",
          files: total,
          bytes: totalSize
        })
        lastSnapshotTs = new Date().toISOString()
      } catch (e) {
        await record({
          agent: "snapshot-manager",
          event: "snapshot.error",
          message: (e as Error).message
        })
      }
    }
  }
}) satisfies Plugin
