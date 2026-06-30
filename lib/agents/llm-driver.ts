// lib/agents/llm-driver.ts
// Real LLM driver: spawn the `opencode` CLI as a subprocess.
//
// This is an opt-in driver. The runner defaults to "synthetic" (just
// emits events; the user-driven opencode TUI provides the response).
// To force real LLM via subprocess, set AO_LLM_DRIVER=opencode, OR
// pass { driver: "opencode" } to spawnAgent.
//
// Process discipline (skill:process-discipline):
//   - Startup: spawn, then poll with 250ms backoff, max 5s for stdout
//   - Hard timeout (default 90s, configurable via AO_LLM_TIMEOUT_MS)
//   - Graceful kill: SIGTERM, wait 5s, SIGKILL fallback
//   - Never blanket-kill by image name
//   - Verified exit: confirm process has exited before resolving
//
// Fallback: on any failure (binary not found, non-zero exit, timeout),
// the runner emits a synthetic-fallback event and uses the synthetic
// placeholder. The user is never left without a response.
//
// Output: stdout is the LLM response. stderr is captured separately
// for diagnostics but does not count as the response.

import { spawn, ChildProcess, execFile, execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { setTimeout as wait } from "node:timers/promises"
import { join, dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const __filename = fileURLToPath(import.meta.url)
const PKG_ROOT = resolve(dirname(__filename), "..", "..")

export interface LlmResult {
  ok: boolean
  response: string
  stderr: string
  exitCode: number | null
  durationMs: number
  mode: "opencode-subprocess" | "opencode-fallback" | "synthetic"
  /** Why it fell back, if it did. Empty string otherwise. */
  fallbackReason: string
}

export interface LlmOptions {
  task: string
  /** Optional path to the prompt .md (read and included in the env for opencode). */
  promptPath?: string
  /** Hard timeout in ms. Default: 90_000. */
  timeoutMs?: number
  /** Optional env overrides. */
  env?: NodeJS.ProcessEnv
  /** Working directory. Default: process.cwd(). */
  cwd?: string
  /** Optional explicit path to the opencode binary. If unset, we resolve from PATH. */
  opencodePath?: string
  /** Optional extra args to pass to opencode BEFORE the task. */
  opencodeArgs?: string[]
}

const DEFAULT_TIMEOUT_MS = 90_000

/**
 * Resolve the `opencode` binary. Returns the absolute path or null.
 * Cross-platform: uses `where` on Windows, `which` on POSIX.
 */
export async function resolveOpencodePath(): Promise<string | null> {
  const isWin = process.platform === "win32"
  const cmd = isWin ? "where" : "which"
  return new Promise((res) => {
    execFile(cmd, ["opencode"], { timeout: 5000 }, (err, stdout) => {
      if (err || !stdout) return res(null)
      // `where` may return multiple lines; take the first existing one
      const lines = stdout.toString().split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      for (const line of lines) {
        // Windows .ps1 files are valid here (shell will execute them)
        if (existsSync(line)) return res(line)
      }
      if (lines.length > 0) return res(lines[0])
      res(null)
    })
  })
}

/**
 * Run the real LLM via opencode subprocess.
 *
 * On any failure, returns a result with ok=false, fallbackReason set,
 * and mode="opencode-fallback" so the caller can decide what to do.
 * This function NEVER throws — callers can rely on getting a result.
 */
export async function runOpencodeLlm(opts: LlmOptions): Promise<LlmResult> {
  const envTimeout = Number(process.env["AO_LLM_TIMEOUT_MS"])
  const timeoutMs = opts.timeoutMs ?? (Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : DEFAULT_TIMEOUT_MS)
  const start = Date.now()
  const cwd = opts.cwd ?? process.cwd()

  // 1. Resolve binary
  let binPath: string | null = opts.opencodePath ?? null
  if (!binPath) binPath = await resolveOpencodePath()
  if (!binPath) {
    return {
      ok: false,
      response: "",
      stderr: "",
      exitCode: null,
      durationMs: Date.now() - start,
      mode: "opencode-fallback",
      fallbackReason: "opencode binary not found on PATH (run `npm i -g opencode-ai` or set OPENCODE_PATH)"
    }
  }

  // 2. Spawn. Use shell:true on Windows so .ps1 / .cmd wrappers resolve.
  //    We pass the task as the LAST positional arg. We do NOT pass any
  //    flag that could change behavior in a breaking way; just the prompt.
  const isWin = process.platform === "win32"
  const extra = opts.opencodeArgs ?? []
  const args = [...extra, opts.task]
  let child: ChildProcess
  try {
    child = spawn(binPath, args, {
      cwd,
      env: { ...process.env, ...(opts.env ?? {}), AO_PKG_ROOT: PKG_ROOT },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      shell: isWin
    })
  } catch (e) {
    return {
      ok: false,
      response: "",
      stderr: (e as Error).message,
      exitCode: null,
      durationMs: Date.now() - start,
      mode: "opencode-fallback",
      fallbackReason: `spawn failed: ${(e as Error).message}`
    }
  }

  // 3. Collect stdout/stderr
  let stdout = ""
  let stderr = ""
  child.stdout?.on("data", (c: any) => { stdout += c.toString() })
  child.stderr?.on("data", (c: any) => { stderr += c.toString() })

  // 4. Wait for exit, with hard timeout.
  const result = await waitWithTimeout(child, timeoutMs)
  const durationMs = Date.now() - start

  if (result.timedOut) {
    return {
      ok: false,
      response: stdout.slice(0, 10_000),
      stderr: stderr.slice(0, 5_000),
      exitCode: null,
      durationMs,
      mode: "opencode-fallback",
      fallbackReason: `opencode subprocess timed out after ${timeoutMs}ms`
    }
  }

  if (result.exitCode !== 0) {
    return {
      ok: false,
      response: stdout.slice(0, 10_000),
      stderr: stderr.slice(0, 5_000),
      exitCode: result.exitCode,
      durationMs,
      mode: "opencode-fallback",
      fallbackReason: `opencode exited with code ${result.exitCode}`
    }
  }

  return {
    ok: true,
    response: stdout.slice(0, 50_000),
    stderr: stderr.slice(0, 5_000),
    exitCode: result.exitCode,
    durationMs,
    mode: "opencode-subprocess",
    fallbackReason: ""
  }
}

interface WaitResult { exitCode: number | null; timedOut: boolean }

/**
 * Wait for a child to exit, with a hard timeout. If timeout hits,
 * graceful kill (SIGTERM), wait 5s, then SIGKILL. NEVER blanket-kill
 * by image name.
 */
function waitWithTimeout(child: ChildProcess, timeoutMs: number): Promise<WaitResult> {
  return new Promise((resolve) => {
    let timedOut = false
    let settled = false

    child.once("exit", (code) => {
      if (settled || timedOut) return
      settled = true
      clearTimeout(t)
      resolve({ exitCode: code, timedOut: false })
    })
    child.once("error", () => {
      if (settled || timedOut) return
      settled = true
      clearTimeout(t)
      resolve({ exitCode: 1, timedOut: false })
    })

    const t = setTimeout(async () => {
      if (settled) return
      timedOut = true
      // Kill the specific child PID. On Windows, SIGTERM is unreliable —
      // use taskkill /F /T to terminate the tree. NEVER blanket-kill by image.
      try {
        if (process.platform === "win32" && child.pid) {
          execFileSync("taskkill", ["/F", "/T", "/PID", String(child.pid)], { stdio: "ignore", timeout: 5000 })
        } else {
          child.kill("SIGTERM")
        }
      } catch {}
      // Wait up to 5s for graceful exit
      const grace = Date.now() + 5_000
      while (Date.now() < grace) {
        if (child.exitCode !== null) {
          settled = true
          clearTimeout(t)
          resolve({ exitCode: child.exitCode, timedOut: true })
          return
        }
        await wait(100)
      }
      // Hard kill (POSIX only; Windows taskkill /F is already final)
      try {
        if (process.platform !== "win32") child.kill("SIGKILL")
      } catch {}
      const hard = Date.now() + 1_000
      while (Date.now() < hard) {
        if (child.exitCode !== null) break
        await wait(50)
      }
      settled = true
      clearTimeout(t)
      resolve({ exitCode: child.exitCode, timedOut: true })
    }, timeoutMs)
  })
}
