# Detailed development log: `feature/session-persistence-and-clipboard`

- **Branch:** `feature/session-persistence-and-clipboard`
- **Started:** 2026-12-30

A chronological record of prompts, strategies, attempts, failures, and pivots for this branch.

## 2026-12-30 — Exomux session persistence, automatic multi-provider agent resume, and copy/paste fixes

### Prompt

Add session persistence to exomux across reboot or termination of an exomux session, with automatic resume of agent
sessions across providers (`codex`, `agy`, `claude`, `grok`, `hermes`, etc.). Also fix remaining copy/paste bugs.

### Response and strategy

- Root causes verified before editing:
  - Exomux persisted window layout in `layout.json` and preferences in `~/.config/exomux/exomux.json`, but daemon PTY
    state lived solely in memory; dead named sessions were swept by `probeExomuxSessions()`.
  - `src/input_reader/mod.ts` read stdin in 1024-byte chunks and applied `ESCAPE_FLUSH_MS = 40` to any pending tail,
    corrupting chunked or delayed bracketed pastes into garbage keypresses.
  - `packages/exomux/app.ts` unconditionally cleared `terminalSelection` in `modalTrackPointer()` even when opening the
    terminal right-click context menu, turning Copy into Paste.
  - `packages/exomux/app.ts` called raw `stdout.writeSync()` once for OSC 52 writes (no short-write / `WouldBlock`
    retry), bypassed DECSET 2004 framing on bracketed paste events, dropped pastes on modal text inputs, and lacked an
    internal clipboard fallback when `wl-paste`/`xclip` are absent.
  - `packages/exomux/terminal_selection.ts` snapshotted raw screen cells instead of active `syncOutput.snapshot.cells`
    and could leave synthetic `softWrapped` flags on cropped right edges.
- Planned work:
  1. Core runtime plumbing (`RuntimeHost.readLink`/`readLinkSync`, `TerminalSessionHandleInspection.pid`, input reader
     bracketed-paste timeout/buffer fix, `writeLocalHostClipboard` and improved Linux clipboard reads).
  2. Multi-provider agent detector (`packages/exomux/agent_providers.ts`) covering `codex`, `agy`, `claude`, `grok`,
     `hermes`, `gemini`, `opencode`, `aider`, `amp`, `qwen`, `goose`, `pi`, and custom providers in `exomux.json`.
  3. Session persistence engine (`packages/exomux/session_persistence.ts`) with atomic `terminals.json` snapshots,
     read-only SQLite via `node:sqlite`/`bun:sqlite`, argv-only resume wrapper falling back to interactive shell, and
     `layout.json` session-ID remapping.
  4. Daemon/client/CLI integration (`host.ts`, `client.ts`, `sessions.ts`, `main.ts`, `model.ts`, `config.ts`) without
     changing the strict `ExomuxSessionDescriptor` wire shape.
  5. Copy/paste fixes across `clipboard.ts`, `controller.ts`, `terminal_selection.ts`, and `app.ts`.
  6. Focused tests, Bun compat checks, `env -u NO_COLOR deno task health`, docs, and ICC verification.

### Implementation and bugs found/fixed

- **Core (`src/`):**
  - Added `RuntimeHost.readLink` / `readLinkSync` (`src/runtime/host_types.ts`, `src/runtime/bun_host.ts`).
  - Added optional `pid?: number` to `TerminalSessionHandleInspection` (`src/runtime/terminal_backend.ts`, populated in
    `src/runtime/pty_backend.ts` and `src/runtime/bun_pty_backend.ts`).
  - Upgraded `src/input_reader/mod.ts`: raised read buffer from 1024 to `16_384` bytes, exported
    `hasOpenBracketedPaste`, gave open bracketed pastes `BRACKETED_PASTE_FLUSH_MS = 5_000`, and bounded pending paste
    bytes at `512 KiB` with an `inOverflowPaste` streaming state so oversized unterminated pastes never leak trailing
    bytes as raw keypresses (caught by new test in `tests/input_reader_keyboard.test.ts`).
  - Upgraded `src/runtime/host_desktop.ts`: added `wl-paste --type text/plain;charset=utf-8` / fallback and `xsel` reads
    on Linux, plus `WriteLocalHostClipboardOptions` and `writeLocalHostClipboard` (`pbcopy`, `wl-copy`, `xclip`, `xsel`,
    Windows PowerShell `Set-Clipboard`) with error-path `writer.abort()` + `child.status` cleanup to prevent leaked
    handles on immediate `EPIPE`.
- **Exomux persistence & agent resume (`packages/exomux/`):**
  - Added `agent_providers.ts` (12 built-in providers: `codex`, `agy`, `claude`, `grok`, `hermes`, `gemini`, `opencode`,
    `aider`, `amp`, `qwen`, `goose`, `pi`, plus `normalizeCustomAgentProviders`).
  - Added `session_persistence.ts` (atomic `0600` `terminals.json` + `.bak`, Linux `/proc` and POSIX `ps` tree readers,
    dynamic read-only SQLite via `node:sqlite` / `bun:sqlite`, argv-only `exomux-resume` POSIX wrapper dropping back to
    `$EXOMUX_RESTORE_SHELL`, `remapExomuxLayoutSessionIds`, and `restorePersistedExomuxTerminals`).
  - Wired `persistSessions` and `autoResumeAgents` (both default `true` in `model.ts`), optional `customAgentProviders`
    (`config.ts`), `--memory` passthrough (`client.ts`), `"saved"` session preservation (`sessions.ts`, `controller.ts`,
    `app.ts`), `--fresh`/`--no-restore` and `--delete-session <name>` (`main.ts`), and periodic + debounced + pre-kill
    shutdown persistence (`host.ts`) with zero extra fields on `ExomuxSessionDescriptor` (preserving strict wire
    compatibility).
- **Copy/paste fixes (`packages/exomux/`):**
  - `clipboard.ts`: added `isExomuxRemoteTerminalSession`, `writeExomuxLocalClipboard`, `extractExomuxPastePayload`, and
    `encodeExomuxPasteForChild` (unwrap outer `\x1b[200~...\x1b[201~` for non-2004 children; strip embedded markers and
    re-frame for DECSET 2004 children).
  - `terminal_selection.ts`: snapshot `runtime.syncOutput.snapshot?.cells` during DECSET 2026 updates and clear
    synthetic `softWrapped` / split wide glyphs at cropped right edges.
  - `controller.ts`: added `#lastCopiedText` internal clipboard fallback (`readClipboardWithSource()`) and local OS
    clipboard writes when running locally on a TTY.
  - `app.ts`: fixed `modalTrackPointer` unconditionally clearing selection (which turned right-click Copy into Paste),
    added short-write + `WouldBlock`/`EAGAIN` retry loop to `writeHostTerminal`, wired DECSET 2004 paste encoding and
    modal text-input paste routing, added `Ctrl+Shift+V` paste shortcut, and added `Alt`/`Shift`+right-click
    `forceLocal` menu override.
  - **Self-deadlock caught & fixed during testing:** `pasteFromClipboardToSession` awaited `enqueueRaw(...)` while
    running inside `operationQueue`'s barrier (`choosePopupItem("terminal-paste")`). Fixed by writing directly via
    `controller.writeSession(terminalId, chunk)` in `EXOMUX_PROTOCOL_LIMITS.inputBytes` chunks and wrapping
    `Ctrl+Shift+V` in `enqueue(...)` to preserve FIFO ordering with subsequent keystrokes.
- **Test setup fixes caught on rerun:**
  - `packages/exomux/tests/app.test.ts`: `holdFrame()` requires DECSET 2026 active on `inspection` (moved
    `\x1b[?2026h\x1b[2J` before `holdFrame`).
  - `packages/exomux/tests/session_persistence.test.ts`: added live Linux `/proc` capture test using
    `bash -c 'exec 9<"$1"; exec -a "$2" sleep 30'` so the OS process actually presents `<dir>/bin/agy` in `argv[0]`
    while holding the `presence/<uuid>.lock` FD open (a `#!/bin/sh` shebang presented `/bin/sh`, which
    `selectAgentProcessCandidates` intentionally skips).
- **API baselines regenerated (additive only, 0 removals):**
  - `docs/api-stable-baseline.json`, `docs/api-reference.md`, `budgets/public_api.json`, and `budgets/entrypoints.json`
    updated for `hasOpenBracketedPaste`, `writeLocalHostClipboard`, and `WriteLocalHostClipboardOptions`.

### Verification summary

- **Focused root clipboard/input tests:**
  `deno test -A tests/input_reader_keyboard.test.ts tests/host_desktop_clipboard.test.ts tests/clipboard.test.ts` →
  `31 passed | 0 failed`.
- **Full Exomux Deno suite:** `deno task exomux:test` → `620 passed | 0 failed` (1m57s), including the live Linux
  `/proc` capture test and 8-part copy/paste regression test.
- **Bun suite:** `cd packages/exomux && bun run test` → blocked by host Bun `1.3.9` (`createBunHost()` requires Bun
  `1.4.0+`; guard intentionally left untouched). Static `rg "\bDeno\."` check across all 19 modified/new runtime modules
  confirmed zero unguarded `Deno.` globals.
- **First `env -u NO_COLOR deno task health`:** 51/54 steps `ok` (including `exomux-tests`, `web-tests`, `worker-tests`,
  `web-api`, `web-pages-build`, `release-check`, `package-check`, `reachability`, `e2e`, `benchmarks`); root tests
  `4214 passed | 2 failed | 8 ignored` — failures were strictly the stale API baselines/budgets (`api-inventory`,
  `api-reference`, `tests/downstream_compat_matrix.test.ts`, `tests/entrypoint_budgets.test.ts`), then regenerated.
- **Final `env -u NO_COLOR deno task health`:** **54/54 steps `ok`** (exit code `0`, 8m0s):
  - `tests`: `4216 passed (42 steps) | 0 failed | 8 ignored (4m44s)`
  - `exomux-tests`: `620 passed | 0 failed (2m40s)`
  - `web-tests`: `68 passed | 0 failed (1s)`
  - `worker-tests`: `54 passed | 0 failed (450ms)`
  - `format`, `public-api`, `focused-app-api`, `api-inventory`, `reachability`, `package-check`, `release-check`,
    `api-reference`, `web-api`, `web-pages-build`, `e2e`, and `benchmarks` all `ok`.
- **Bidirectional version-skew check (`7f6cb970` ↔ branch):** passed both ways over isolated temp loopback WebSocket
  hosts and `host.json` descriptors (temporary worktree and state dir cleaned up afterward):
  - Old daemon (`7f6cb970`) ← new client (branch): `list`, `spawn`, `shutdownHost` succeeded (`SERVER_EXITED_OK`).
  - New daemon (branch with `sessionPersistence: true`) ← old client (`7f6cb970`): old client cleanly ignored the new
    descriptor field, `list`/`spawn`/`shutdownHost` succeeded (`SERVER_EXITED_OK`), and `terminals.json` was written on
    shutdown with `reason: "shutdown"` (`TERMINALS_SNAPSHOT_OK`).
- **Live-environment checks still needed from maintainer:**
  - Real Ghostty OSC 52 copy/paste (including large multi-KB selections) and `Alt+Right-click` inside active TUI apps.
  - Real daemon restart / host reboot with live `codex`, `agy`, `claude`, `grok`, and `hermes` sessions.
  - Bun `1.4.0+` test and `test:compat` run once host Bun is upgraded.
