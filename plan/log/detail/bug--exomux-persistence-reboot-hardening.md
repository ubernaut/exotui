# Detailed development log: `bug/exomux-persistence-reboot-hardening`

- **Branch:** `bug/exomux-persistence-reboot-hardening`
- **Started:** 2027-01-01

A chronological record of prompts, strategies, attempts, failures, and pivots for this branch.

## 2027-01-01 — Fix Exomux reboot SIGTERM snapshot race and stale-daemon persistence warnings

### Prompt

User rebooted and Exomux did not restore the previous session after installing 0.8.0 on Dec 30. Asked what went wrong,
then asked to fix the bugs uncovered and whether the previous session could be recovered.

### Root cause diagnosis

- Pre-reboot `journalctl -b -1` showed only one running `exomux` daemon at reboot: PID `48434` in `session-30.scope`
  (started Dec 25 at 22:21, before the Dec 30 11:02 `0.8.0` binary install). Installing `0.8.0` replaced
  `/home/cos/.local/bin/exomux` on disk without restarting PID `48434`, so every launch attached to the old `0.7.0`
  daemon which never wrote `terminals.json`.
- Post-reboot, the new `0.8.0` daemon (PID `6859`) created `terminals.json` and `terminals.json.bak` for the first time
  with `"sessionPersistence": true` in `host.json`.
- Two real bugs/gaps in `0.8.0` were exposed:
  1. `journalctl -b -1` showed systemd stopping `session-30.scope` by sending `SIGTERM` simultaneously to `exomux` and
     every child (`bash`, `agy`, `codex`). In `packages/exomux/host.ts`, `#performShutdown` forced a fresh live capture
     that skipped `!inspection.running` sessions and overwrote `terminals.json` without preserving cached `agent`/
     `sshCommand` metadata or protecting against writing `terminals: []` over a valid on-disk snapshot.
  2. `packages/exomux/main.ts` only warned `"daemon predates this client"` when `sanitizedChildEnv !== true` (which
     `0.7.0` already advertised), staying silent when `sessionPersistence` was missing. `install-exomux.sh` also gave no
     notice about live daemons remaining on the old binary.

### Changes

- `packages/exomux/host.ts`: added `ExomuxHostShutdownOptions` (`fromSignal?: boolean`), tracked `closedAt`,
  `lastCaptured`, and `lastCapturedAt` on `HostSession`, preserved cached `agent`/`sshCommand` + non-generic title on
  signal shutdown races, kept sessions exited within a 5 s grace window (`SHUTDOWN_SIGNAL_RACE_GRACE_MS`), and refused
  to overwrite a non-empty on-disk `terminals.json` with `terminals: []` during signal shutdown. RPC shutdowns
  (`fromSignal` omitted/false) continue to trust live capture.
- `packages/exomux/main.ts`: passed `{ fromSignal: true }` from `bindExomuxDaemonSignals` and exported
  `describeExomuxStaleDaemonWarning` to warn on missing `sanitizedChildEnv`/`queryArbitration`/`screenSnapshot` or
  missing `sessionPersistence` (when `persistSessions` is true).
- `install-exomux.sh`: added `warn_running_daemons()` after installing the binary (read-only; never signals daemons),
  checking `host.json` and `sessions/*/host.json` with `/proc/$pid/cmdline` `--daemon` verification.
- `packages/exomux/tests/session_persistence.test.ts`: added 5 regression tests covering signal-shutdown agent/title
  preservation, 5 s exit grace window vs stale exits, non-empty snapshot no-clobber, RPC shutdown trusting live capture,
  and all `describeExomuxStaleDaemonWarning` branches.
- `packages/exomux/README.md`: documented signal-shutdown race preservation and stale-daemon restart warnings.

### Verification

- `deno fmt --check` on all modified/added files: passed (6 files).
- `bash -n install-exomux.sh`: passed.
- Isolated `warn_running_daemons` probe (`XDG_STATE_HOME` temp dir with fake `--daemon` processes, a non-daemon process,
  a dead PID, and an empty `sessions/` dir): emitted `warning:` for missing `sessionPersistence`, `note:` for present
  `sessionPersistence`, ignored dead/foreign PIDs, and handled empty `sessions/`.
- Static `rg -n '\bDeno\.' packages/exomux/host.ts packages/exomux/main.ts packages/exomux/session_persistence.ts`: 0
  matches.
- Focused tests (`cd packages/exomux && deno test -A --unstable-webgpu ./tests/session_persistence.test.ts`):
  `13 passed | 0 failed (542ms)`.
- Full Exomux package suite (`deno task exomux:test`): `625 passed | 0 failed (1m58s)`.
- Full health gate (`env -u NO_COLOR deno task health`): exit `0`, **53/53 steps `ok`** (0 failed):
  - `tests`: `4216 passed (42 steps) | 0 failed | 8 ignored (4m31s)`
  - `exomux-tests`: `625 passed | 0 failed (2m28s)`
  - `web-tests`: `68 passed | 0 failed (1s)`
  - `worker-tests`: `54 passed | 0 failed (459ms)`
  - `benchmarks`: `87 cases, 0 failed`
  - `format`, `public-api`, `focused-app-api`, `api-inventory`, `reachability`, `package-check`, `release-check`,
    `api-reference`, `web-api`, `mermaid-api`, `remote-api`, `web-demo`, `web-pages-build`, `e2e`, `desktop-check`,
    `desktop-console`, and all example/showcase checks `ok`.
- Merged locally to `main` via `--no-ff` (not pushed); ICC reindex/receipts and `install-exomux.sh` reinstall follow
  merge. Live daemon PID `6859` left untouched during verification and reinstall.
