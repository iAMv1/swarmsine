# Priors

- 2026-07-01  SE: port-collision 'fix' that just increments 7777->7780->7783 is a band-aid; root cause is test suites hardcoding PORT=7777 and NOT passing AO_DASHBOARD_PORT in env to the spawned dashboard (server binds 7777, client fetches 7777, collides with opencode which owns 7777). Real fix: per-suite disjoint ports (8781-8785) + env pass-through + verified-dashboard-only kill. Also: process.exit() racing undici socket close crashes mcp.test on Windows (libuv assertion) -> use process.exitCode and let loop drain.

