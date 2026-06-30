---
name: process-discipline
description: Use whenever you start, test, or stop a long-running process in a script. Mandates startup timeout, graceful shutdown, hard-kill fallback, and verified exit. Includes the non-negotiable "NEVER KILL opencode" rule. Failure to apply = orphaned processes that consume the user's machine.
---

# Process Discipline

A non-negotiable rule for **every** test, script, or tool invocation that starts a long-running process.

## The rule

```
START process
   ↓
startup timeout (max 30s)         ← if not bound/listening by then: KILL, fail loudly
   ↓
verifies: port bound / PID alive  ← if no: KILL, fail loudly
   ↓
RUN assertions
   ↓
graceful stop (SIGTERM / Ctrl+C)  ← give it 5s
   ↓
verify exit (Process.HasExited)   ← if no: KILL -9
   ↓
END
```

## THE NON-NEGOTIABLE: NEVER KILL opencode

**You must NEVER, under any circumstance, kill the user's `opencode` PID.**

The opencode process is the user's **primary interactive interface**. If you kill it:

- The user's current TUI session is severed
- All in-flight work, todos, file edits in progress are lost
- The user has to re-launch and re-orient
- It is the equivalent of yanking the power cord on a senior dev's machine

### What this means in practice

- When killing stray `node.exe` processes, **never use a blanket `taskkill /IM node.exe`** — opencode is also a node process. Filter by command line.
- When stopping the dashboard, **only target the dashboard's own PID** (or the dashboard's specific port 7777). Do not sweep the process tree.
- When using `wmic` / `Get-Process` to find "stragglers", filter by command-line content, not by image name.
- When running tests, **spawn only what the test needs** (a dashboard on a specific port). Do not kill anything you did not start.
- If you discover opencode is using port 7777 or another port you need, **change your port, do not kill opencode**.

### Port assignment (avoid the "incrementing ports" trap)

The production dashboard defaults to **7777** (`AO_DASHBOARD_PORT` overrides). But **opencode itself can occupy 7777** (it's a node process). So:

- **Tests MUST NOT use 7777.** Each test suite gets its own deterministic, disjoint port:
  - `dashboard.test.ts` → **8781**
  - `architecture.test.ts` → **8782**
  - `multi-opencode.test.ts` → **8783**
  - `dashboard-actions.test.ts` → **8784**
  - `dashboard-modules.test.ts` → **8785**
- Tests read `AO_DASHBOARD_PORT` (with the above as fallback) AND pass it in `env` to the spawned dashboard, so server and client always agree on the same port.
- **Do NOT "solve" a port collision by bumping the global port number** (7777→7778→7779→…). That leaves orphans on every bumped port and the test files ignored the env var anyway, so nothing actually got fixed. The fix is per-suite disjoint ports + verified teardown, not more port numbers.

### The wrong way (banned)

```powershell
# NEVER DO THIS — kills opencode too
taskkill /F /IM node.exe

# NEVER DO THIS — wmic without filter
wmic process where "name='node.exe'" delete
```

### The right way

```powershell
# Target a specific PID
taskkill /F /T /PID 12345

# Target by port (this finds PIDs from netstat, doesn't enumerate all node)
$out = netstat -aon | findstr :7777 | findstr LISTENING
foreach ($line in $out) {
  $pid = ($line -split '\s+')[-1]
  taskkill /F /T /PID $pid
}

# wmic with command-line filter (NOT name)
wmic process where "name='node.exe' and commandline like '%%dashboard-server%%'" get processid
```

## Why

A test that starts a process and doesn't tear it down **leaks resources**. After 10 such tests, the user's machine is choked with zombie Node processes on port 7777. After 50, the OS is unstable. This is the #1 way "just a quick test" turns into "my laptop is slow today."

The user explicitly called this out: **no sleep or timeout for the frozen processes = a bug, not a feature**.

The user also called out: **killing the opencode PID = the worst possible bug**. It destroys the user's working session.

## Concrete shape (PowerShell + Windows)

```powershell
# 1. Pre-clean: kill anything on the target port (NEVER blanket kill)
Get-NetTCPConnection -LocalPort 7777 -EA SilentlyContinue |
  ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -EA SilentlyContinue }
Start-Sleep -Milliseconds 300

# 2. Start with redirected streams (otherwise you can't see errors)
$proc = Start-Process -FilePath "node.exe" `
  -ArgumentList "server.js" `
  -RedirectStandardOutput "out.log" -RedirectStandardError "err.log" `
  -NoNewWindow -PassThru

# 3. Wait for ready, with timeout
$ready = $false
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Milliseconds 500
  if (Test-NetConnection -ComputerName 127.0.0.1 -Port 7777 -InformationLevel Quiet 2>$null) {
    $ready = $true; break
  }
}
if (-not $ready) {
  Stop-Process -Id $proc.Id -Force -EA SilentlyContinue
  throw "process did not bind within 15s. stderr: $(Get-Content err.log -Raw)"
}

# 4. Run assertions
try {
  # ... test code ...
} finally {
  # 5. Graceful then hard kill — ONLY this process
  Stop-Process -Id $proc.Id -Force -EA SilentlyContinue
  $proc.WaitForExit(3000) | Out-Null
  if (-not $proc.HasExited) {
    Stop-Process -Id $proc.Id -Force -EA SilentlyContinue
  }
}

# 6. Verify the port is free (and only this port)
$stillBound = Test-NetConnection -ComputerName 127.0.0.1 -Port 7777 -InformationLevel Quiet 2>$null
if ($stillBound) {
  # Last-resort: find the actual PID and kill ONLY that
  Get-NetTCPConnection -LocalPort 7777 | ForEach-Object {
    Stop-Process -Id $_.OwningProcess -Force
  }
}
```

## Common mistakes

| Mistake | What happens | Fix |
|---|---|---|
| `Start-Process $x; do stuff` | No teardown. Process orphans. | Always `try { ... } finally { Stop-Process }` |
| `Stop-Process -Id $pid` without `WaitForExit` | Returns immediately. Process may still be running. | Call `$proc.WaitForExit(3000)` then check `$proc.HasExited` |
| `taskkill /F /IM node.exe` | **KILLS opencode**. | Never blanket-kill by image name. Filter by PID or port. |
| `taskkill /F /PID x` returns success but PID 0 | Wrong PID or already dead. Don't trust. | Verify with `Get-Process -Id $pid` |
| `& node script.js` in foreground | Your shell hangs forever. | Always `-NoNewWindow` + `-PassThru` + redirected streams |
| `Start-Job` with no `Stop-Job` | Job runs in another runspace. Process leak. | `Stop-Job` + `Remove-Job` + `Get-Process` check |
| `& tsx x.ts` where x.ts has no top-level await | Process exits before you can observe it | Use `-PassThru` and check `$proc.HasExited` |
| `wmic process where "name='node.exe'" delete` | **KILLS opencode** + everything else | Filter by commandline like 'dashboard' |

## What NEVER to do

- ❌ Start a process and assume `Ctrl+C` will work (it doesn't in non-interactive shells)
- ❌ Use `2>$null` to silence errors (you'll miss the real failure)
- ❌ Trust that `Stop-Process` succeeded (always check `HasExited`)
- ❌ Re-run a test without first cleaning up the previous run
- ❌ Use a single long `timeout` for the whole test instead of per-phase timeouts
- ❌ **Blanket-kill processes by image name** (kills opencode)
- ❌ **Kill a process you didn't start** without explicit user permission
- ❌ **Sweep /F /T (task tree kill) on a PID you didn't start**

## The 5-second rule

Every long-running operation in a test should have a **maximum wait** of:

- Startup: 30s (network/server) or 5s (script)
- Health check: 5s per request
- Graceful shutdown: 5s
- Hard kill: 1s

If you find yourself writing `Start-Sleep -Seconds 60`, you're doing it wrong. Use exponential backoff on a check, not a single single sleep.
