# Detailed development log: `bug/agy-resize-scrollback`

- **Branch:** `bug/agy-resize-scrollback` (branched from `bug/low-bandwidth-mouse-restore` `0c28df82`)
- **Started:** 2026-11-25

## 2026-11-25 — Fix `agy` resize scroll storms, snap scrolled terminals to bottom on resize, and anchor copy-mode backscroll during streaming output

### Prompt

User asked to fix `agy`'s annoying perpetual scroll behavior whenever the window changes size, make scrolled terminals
snap to the bottom when window size changes, and prevent backscroll from scrolling around when viewing history while
output is printing out.

### Empirical findings

1. **Live PTY captures of `/home/cos/.local/bin/agy` in inline main-screen mode (`alt=false`):**
   - On every `SIGWINCH`, `agy` immediately blanks its inline composer (`ESC[?25l ... ESC[22A ESC[J`), and ~180–200 ms
     after the last `SIGWINCH` emits `ESC[2J ESC[3J ESC[H ESC[?2026h` followed by replaying its entire conversation
     transcript from turn 1 to the bottom (`ESC[?2026l`).
   - During a mouse border drag or tile separator drag (`packages/exomux/app.ts`) or outer host-terminal drag,
     `ExomuxController.syncTerminalGeometry()` previously fired `client.resize()` -> `TIOCSWINSZ` -> `SIGWINCH` on every
     intermediate cell, causing repeated composer blanking and full-history `3J` replays.
   - Large `agy` replays split across multiple 64 KiB daemon output frames could also trip
     `TerminalSynchronizedOutputController`'s 150 ms safety hold and visibly scroll mid-replay over slower links.
2. **Copy-mode viewport drift while output prints (`src/runtime/terminal_scrollback.ts`,
   `src/runtime/terminal_screen.ts`):**
   - `TerminalScrollbackController` indexes `#offset` and `#selection` from the top of `[...scrollback, ...live]`. Once
     `#scrollback.length` reaches `#scrollbackLimit` (2,000 rows in Exomux), every new line calls `#scrollback.shift()`,
     shifting every row's index down by 1 while `#offset` stayed fixed — continuously scrolling the user's backscroll
     viewport downward line by line as output streamed.
   - Furthermore, explicit scrollback clears (`CSI 3 J` / `RIS`) dropped `#scrollback` to `0`, clamping `#offset` to `0`
     while remaining in `"copy"` mode and stranding the viewport at turn 1 of subsequent output.
3. **No snap-to-bottom on window resize (`packages/exomux/controller.ts`, `src/runtime/terminal_scrollback.ts`):**
   - Neither `syncTerminalGeometry()` nor `#setHostSummary()` exited copy mode when a terminal window or PTY changed
     dimensions, leaving scrolled windows stranded in copy mode at a stale offset (or clamped to row `0` after `agy`'s
     `CSI 3 J`).

### Changes implemented (core-first)

1. **`src/runtime/terminal_screen.ts`:**
   - Added monotonic `scrollbackEvictedRows` and `scrollbackClearedCount` read-only getters on
     `TerminalScreenController`.
   - Incremented `#scrollbackEvictedRows` on every front-of-ring eviction (`#scrollRegionUp`, `setScrollbackLimit`,
     `#resizeMainState`, `#reflowMainState`) and guarded `#scrollRegionUp` against unnecessary push/shift when
     `#scrollbackLimit === 0`.
   - Incremented `#scrollbackClearedCount` on `CSI 3 J` (`#eraseDisplay(3)`) and full reset (`#reset()`).
2. **`src/runtime/terminal_scrollback.ts`:**
   - Added optional `snapToLiveOnResize?: boolean` (default `false` for backward compatibility with
     `TerminalShellController`) on `TerminalScrollbackControllerOptions`.
   - Replaced `#enforceLiveWhileAlternate()` with `#syncScreen()` called across all read/write methods:
     - Anchors copy-mode `#offset` and `#selection` by subtracting front-of-ring eviction deltas
       (`scrollbackEvictedRows`), pinning viewed lines in place while output streams past `scrollbackLimit` (clamping
       cleanly at row `0` if viewed rows age off the ring).
     - Snaps copy mode back to `"live"` on `CSI 3 J` / reset clears and (when `snapToLiveOnResize` is enabled) on screen
       dimension or `setViewportRows` changes.
3. **`packages/exomux/controller.ts`, `packages/exomux/app.ts`, `packages/exomux/main.ts`:**
   - Enabled `snapToLiveOnResize: true` on each terminal runtime's `TerminalScrollbackController` and raised
     `TerminalSynchronizedOutputController` safety timeout to `500 ms` for multi-frame `agy` resize replays.
   - Updated `syncTerminalGeometry(projection, focusIn, deferPtyResize)` and `#setHostSummary()` to snap scrolled
     windows immediately back to `"live"` (and clear stale `"Copy mode · ..."` status text) whenever dimensions change.
   - Deferred child PTY `client.resize()` during active interactive window-border / tile-separator drags
     (`isInteractiveWindowResize()` in `app.ts`), flushing a single final PTY resize on release/cancel.
   - Added opt-in `resizeDebounceMs` on `ExomuxControllerOptions` (default `0`; set to `120 ms` in
     `packages/exomux/main.ts`) so discrete resizes fire immediately at 0 ms while rapid outer host-terminal resize
     drags coalesce follow-ups into one trailing PTY resize.

### Verification

- Added unit and mounted tests in `tests/terminal_screen.test.ts`, `packages/exomux/tests/controller.test.ts`, and
  `packages/exomux/tests/app.test.ts`.
- Passed:
  - `deno test -A tests/terminal_screen.test.ts tests/terminal_shell.test.ts` (`97 passed, 0 failed`)
  - `deno fmt --check`
  - `deno lint src/runtime/terminal_screen.ts src/runtime/terminal_scrollback.ts`
  - `deno task api-inventory --quiet --check` (`100.0%` documentation coverage)
  - `deno task release-check` (`ok release dry run`)
  - `deno test -A tests/entrypoint_budgets.test.ts` (`3 passed, 0 failed`)
  - `deno task e2e` (`pass`, `10/10` commands, `6/6` artifacts)
  - `deno task exomux:test` (`603 passed, 0 failed`)
- Reinstalled `/home/cos/.local/bin/exomux` via `./install-exomux.sh`.

## 2026-11-25 — Fix `SignalRecursiveUpdateError` crash during interactive window resize drag

### Prompt

User reported: "I just resized a window and exomux crashed".

### Root cause

In `ExomuxController.syncTerminalGeometry()` (`packages/exomux/controller.ts`), the `if (deferPtyResize)` branch bumped
`runtime.renderRevision.value += 1` without updating `runtime.requestedColumns`/`requestedRows`. Because
`windowProjection` (`packages/exomux/app.ts`) reads `runtime.renderRevision.value` inside `windowTitleAdornments` and
subscribes `scheduleGeometry -> syncTerminalGeometry(..., isInteractiveWindowResize())`, dragging any window border or
split separator past its current size re-entered `syncTerminalGeometry` 32 times synchronously and threw
`SignalRecursiveUpdateError`. Any mid-drag output frame or non-caught `windowProjection` propagation threw it directly
as an uncaught error and crashed Exomux.

### Fix & verification

- Removed the unconditional `runtime.renderRevision.value += 1` from `if (deferPtyResize)` (the drag itself already
  dirties `windowProjection` and schedules a repaint; only an actual copy-mode exit bumps `renderRevision` once) and
  added a `#syncingTerminalGeometry` re-entrancy guard in `syncTerminalGeometry()`.
- Strengthened the mounted drag-resize regression test in `packages/exomux/tests/app.test.ts` to wait for
  `windowProjection` dependency tracking, drag to a genuinely larger rect, emit child output mid-drag, assert
  `dragResult.handled === true`, and verify no `renderRevision` recursion occurs.

## 2026-11-25 — Eliminate long-backscroll `agy` resize slowdown & mid-transcript scroll flash (13.5× pipeline speedup)

### Prompt

User reported: "agy is still doing some wacky scroll behavior that slows things down a lot" on chats with a long
backscroll, and asked to troubleshoot read-only against an inactive `agy` conversation in a dedicated isolated Exomux
session.

### Empirical findings (read-only live capture of 38.7 MB inactive chat `aee3f7f9-...`)

1. **What `agy` emits on resize (both width and height-only):**
   - On any `SIGWINCH`, `agy` clears history (`ESC[2J ESC[3J ESC[H`) and replays its entire ~12,168-line conversation
     (`6.1–7.1 MB` raw ANSI, `492,559` SGR sequences — 97.2% of escapes — and `1,908` BEL-terminated OSC 8 hyperlinks,
     `10,410` `CSI K` line erases) inside a `DECSET 2026` synchronized-output block (`?2026h ... ?2026l`), with up to a
     `588–1,000 ms` gap between the opening and closing writes.
   - Idle (`0 B/2s`) and typing (`171 B`) emit no scroll bursts; the slowdown and visible mid-transcript scroll replay
     occur specifically when `agy` emits those multi-megabyte `?2026h ... ?2026l` full-history redraws.
2. **Measured Exomux CPU hotspots on the captured `6.64 MB` `agy` burst (64 KiB protocol chunks):**
   - Client `TerminalScreenController.write()` (`scrollbackLimit=2000`): **`1,894 ms`** (per-char graphic/grapheme
     checks, `sgrParameters().split(";")` + `sgrColor()` allocations × 492k, O(2000) `#scrollback.shift()` × 10.5k, and
     `#repairRow` running `measureCharacterWidth` on 1.33M ASCII cells across 10.4k `CSI K` erases).
   - Daemon shadow `TerminalScreenController.write()` (`scrollbackLimit=200`): **`1,759 ms`**.
   - Daemon `TerminalModeTracker.write()`: **`613 ms`** (parsing 492k SGRs it discards, plus quadratic double-`indexOf`
     in `parseOscSequence` across 1.9k BEL-only OSCs, plus V8 TurboFan OOB `charCodeAt` deopt loops on split chunks).
   - Exomux wire base64 (`encodeExomuxData` + `decodeExomuxData` × 2 via `String.fromCharCode`/`btoa`/`atob`/regex
     round-trip): **`~800 ms`**.
   - Combined Exomux CPU per resize: **`~5.07 seconds`**, while `TerminalSynchronizedOutputController`'s fixed `500 ms`
     hold expired mid-stream and visibly scrolled mid-transcript frames across the window for seconds.

### Changes implemented

1. **`src/runtime/terminal_sequences.ts`:**
   - Dispatched `parseTerminalControlSequence` on `charCodeAt(start)` + `charCodeAt(start + 1)` with CSI (`[`) checked
     first, added explicit bounds checks before every `charCodeAt` (eliminating V8 TurboFan eager OOB deopts), and
     replaced double unbounded `indexOf` in `parseOscSequence` with a single linear scan to BEL or ST.
2. **`src/runtime/terminal_modes.ts`:**
   - Added a bounds-checked, zero-allocation fast-skip for plain unmarked CSI sequences without intermediates (SGR,
     cursor moves, erases) in `TerminalModeTracker.write()`.
3. **`src/runtime/terminal_screen.ts`:**
   - Added a zero-allocation plain CSI SGR fast path (`#applyPlainSgr`, sharing `#applySgrCode` with colon-subparam
     `#applySgr`) and `#styleEmpty` tracking so unstyled spaces reuse `BLANK_CELL` without object spread.
   - Added a tight printable-ASCII run fast path inside `#writeDecoded` preserving wide-pair breaking, combining-mark
     attachment (`#graphemeCell`), `CSI b` (`#lastPrintableCell`), soft-wrap, and `pendingWrap`.
   - Replaced O(N) `#scrollback.shift()` with an O(1) `#scrollbackHead` ring offset (amortized compaction at ≥1,024
     evictions), shifted `#scrollRegionUp` rows in-place without `.splice()`, skipped ASCII cells in `#repairRow`, and
     early-returned in `#accountGlyphRow`/`#releaseGlyphRow` when `#retainedGlyphExtraUtf16Units === 0`.
   - Added optional `maxHoldMs` on `TerminalSynchronizedOutputControllerOptions` so active streaming chunks inside an
     open `?2026h` refresh the inactivity `timeoutMs` timer up to `maxHoldMs`.
4. **`packages/exomux/protocol.ts` & `packages/exomux/controller.ts`:**
   - Used native `Uint8Array.prototype.toBase64` / `Uint8Array.fromBase64(..., { lastChunkHandling: "strict" })` with an
     O(1) canonical-length whitespace guard (falling back to `btoa`/`atob` where unavailable).
   - Configured Exomux terminal `TerminalSynchronizedOutputController` with `timeoutMs: 1_500` and `maxHoldMs: 5_000` so
     `agy`'s multi-megabyte `?2026h ... ?2026l` redraws stay frozen across its inter-chunk gap and snap atomically to
     the bottom prompt with zero mid-transcript scroll flash.

### Measured results & verification

- **Bit-exact differential check** on the real `6.64 MB` `agy` capture (all 35 live rows, all 2,000 scrollback rows,
  styles, cursor, glyph counts, private modes, mode preamble): **100% identical** (both single-write and 64 KiB
  chunked).
- **End-to-end 64 KiB pipeline timing on `6.64 MB` capture:**
  - `TerminalModeTracker`: `613 ms` -> **`47–59 ms`** (~11× faster)
  - Daemon `TerminalScreenController` (`sb=200`): `1,759 ms` -> **`154 ms`** (11.4× faster)
  - Client `TerminalScreenController` (`sb=2000`): `1,894 ms` -> **`158 ms`** (12.0× faster)
  - Base64 encode + decode: `~800 ms` -> **`3.5 ms`** (~228× faster)
  - Combined Exomux CPU: **`~5,066 ms` -> `375 ms` (13.5× faster)**
- **Live isolated `exomux` + read-only `agy` (38.7 MB chat) verification:** both `[M]` Maximize and scrollback -> `[R]`
  Restore held cleanly with **zero mid-transcript scroll flash**, exited `[SCROLL]` immediately on resize, and snapped
  directly to the bottom prompt.

## 2026-11-25 — Stop truncated-attach resize wiggle from triggering full `agy` re-dumps on resume

### Prompt

User detached/reattached their existing `exomux` session and reported: "it still did the massive scroll thing as soon as
I resumed on all the agy windows."

### Root cause

- Inspecting `~/.local/state/deno-tui/exomux/host.json` (read-only) confirmed the user's running daemon predates
  `screenSnapshot: true`.
- On reattach, every long `agy` window had rotated past the daemon's 2 MiB replay buffer (`truncated: true`,
  `snapshotRestored: false`). Although the daemon replayed the 2 MiB retained tail — which already populated the visible
  main-screen transcript and bottom prompt — `#attachRuntime()` in `packages/exomux/controller.ts` unconditionally set
  `needsWiggle = truncated && !snapshotRestored`, firing a two-step `(rows - 1) -> rows` resize wiggle on **every**
  `agy` window simultaneously.
- Each wiggle sent two `SIGWINCH`es to every `agy` window (triggering back-to-back `CSI 3 J` + 6–7 MB history re-dumps
  through the older daemon) while the second resize's `#setHostSummary()` called `syncOutput.reset()` mid-dump.

### Fix & verification

- Scoped `needsWiggle` in `packages/exomux/controller.ts` (`#attachRuntime`) to sessions that actually require a repaint
  on truncated non-snapshot attach: alternate-screen TUIs (`runtime.screen.alternate`), skipped replays, empty replays,
  or blank screens (`isScreenBlank(runtime.screen)`). Populated main-screen inline apps (`agy`, shells, logs) skip the
  wiggle entirely.
- Skipped redundant same-size `resize` on focused attach when `!needsWiggle` and requested dimensions already match host
  dimensions.
- Seeded `runtime.syncOutput.recordStableFrame(...)` right after attach replay and after `#setHostSummary` screen
  resizes, and raised `maxHoldMs` to `15_000 ms` (keeping `timeoutMs: 1_500 ms` for stalls) so active streaming redraws
  stay frozen even across slow/older daemons or multi-window resizes.
- Added regression coverage in `packages/exomux/tests/controller.test.ts` and live isolated detach/reattach verification
  against an emulated legacy daemon (`screenSnapshot` stripped) running read-only `agy --conversation aee3f7f9-...`.

## 2026-11-25 — Keep middle backscroll line centered on resize and eliminate remaining resize scroll storms

### Prompt

User asked: "also maybe a resize event shouldn't trigger a full scroll to the bottom. it should try to keep the line in
the middle of the screen on the screen after a resize. we're still seeing scroll storms when resize events happen"

### Root causes found

1. **Year-2026 false negative in `chunkMayLeaveSynchronizedOutputOpen()` (`src/runtime/terminal_screen.ts`):**
   - The backward scanner looked for any literal `"2026"` followed by `'h'`/`'l'` before any byte in `0x40..0x7e`.
   - Because dates like `"2026-11-25 live"` contain only `< 0x40` bytes (`-`, digits, space) before `'l'`, any 64 KiB
     chunk opening `\x1b[?2026h` that also contained a 2026 date followed by `'l'` falsely returned `false`, skipping
     pre-sync snapshot capture and painting every subsequent mid-transcript chunk live!
2. **Leading-edge resize debounce + mid-sync `syncOutput.reset()`:**
   - Leading-edge `resizeDebounceMs` fired `SIGWINCH` #1 immediately on the first pixel of an outer terminal drag and
     `SIGWINCH` #2 at the end. When `SIGWINCH` #2's `session-state` arrived while dump #1 still had mode 2026 open,
     `#setHostSummary()` called `syncOutput.reset()`, clearing `#snapshot` and `#lastStableFrame` so the remaining
     frames of dump #1 painted live as a full scroll storm.
3. **Copy-mode resize snap vs middle-line preservation:**
   - `snapToLiveOnResize: true` snapped scrolled-back windows to the live bottom on resize instead of keeping the middle
     line on screen.

### Changes implemented (core-first)

1. **`src/runtime/terminal_screen.ts`:**
   - Fixed `chunkMayLeaveSynchronizedOutputOpen()` to match only DEC private mode 2026 (`?2026...` / `;2026...` with
     strict digit/semicolon scanning before `h`/`l`).
   - Added `synchronizedOutput`, `reflowGeneration`, and `mapRowFromLastReflow(previousRow)` on
     `TerminalScreenController` (recording exact pre-to-post-reflow row mapping inside `#reflowMainState`).
   - Added `captureRows` option and `holdFrame(cells, inspection)` on `TerminalSynchronizedOutputController` so
     copy-mode viewports and mid-sync resizes stay cleanly frozen until `?2026l`.
2. **`src/runtime/terminal_scrollback.ts`:**
   - Added `TerminalScrollbackResizeAnchor` (`"top" | "center" | "live"`), `resizeAnchor` option, and `prepareResize()`
     method.
   - `"center"` keeps the middle visible line centered across viewport height changes, width reflows
     (`mapRowFromLastReflow`), and resize-triggered `CSI 3 J` full-history redraws (such as `agy`), while non-resize
     `CSI 3 J` clears and missing anchors still fall back cleanly to `"live"`.
3. **`packages/exomux/controller.ts`, `packages/exomux/app.ts`, `packages/exomux/main.ts`:**
   - Switched Exomux terminals to `resizeAnchor: "center"`, wired `prepareResize()` before screen/viewport resizes,
     switched `resizeDebounceMs` to pure trailing debounce (`180 ms` in `main.ts`), raised `syncOutput` inactivity hold
     to `3_000 ms` (`maxHoldMs: 15_000 ms`), preserved mid-sync holds via `holdFrame()` on resize, and extended
     `paintTerminal` sync-frame freezing to copy mode as well.

## 2026-11-25 — Coalesce unsynchronized `CSI 3 J` redraw bursts for legacy `agy` sessions without `DECRQM ?2026`

### Prompt

User tested and reported: "scrollback resize lands on the right spot but both still create a scroll storm"

### Root cause

- The user's running Exomux daemon (`startedAt: 2026-11-22T21:27:10Z`) predated `DECRQM ?2026$p` query replies
  (`df6b49b0`, `2026-11-23T18:02:51Z`).
- Direct PTY probing of read-only `agy --conversation aee3f7f9-...` with no `DECRQM ?2026$p` reply confirmed that `agy`
  completely omits `\x1b[?2026h` and `\x1b[?2026l` on resize and streams `\x1b[2J\x1b[3J\x1b[H` + `7.1 MB`
  (`109 × 64 KiB` frames) completely unsynchronized. Because mode 2026 was never opened,
  `TerminalSynchronizedOutputController` never froze and painted all 109 intermediate frames live.

### Fix & verification

- Added opt-in `clearBurstQuietMs` on `TerminalSynchronizedOutputControllerOptions` (`src/runtime/terminal_screen.ts`):
  when `> 0` and a `CSI 3 J` scrollback clear is accompanied or followed (within `2,000 ms`) by `>= 4 KiB` of
  unsynchronized output without mode 2026, the pre-clear frame stays held until output goes quiet for
  `clearBurstQuietMs` (capped at `maxHoldMs`), while plain `< 4 KiB` `clear` commands paint at `0 ms` and explicit
  `?2026h ... ?2026l` blocks still release immediately on `?2026l`.
- Added `isOutputHeld` callback on `TerminalScrollbackControllerOptions` (`src/runtime/terminal_scrollback.ts`) so
  pending post-resize `CSI 3 J` center re-anchoring waits until both explicit `?2026h` and implicit clear-burst holds
  finish before searching retained scrollback.
- Wired `clearBurstQuietMs: 800` and `isOutputHeld` in `packages/exomux/controller.ts`.
- Added unit tests in `tests/terminal_screen.test.ts` and verified end-to-end on real unsynchronized `agy` (`NO-DECRQM`)
  64 KiB streams in both live and deep-scrollback modes.

## 2026-12-08 — Pre-merge reconciliation and full gate verification

- Regenerated `docs/api-stable-baseline.json` (adding documented stable type `TerminalScrollbackResizeAnchor`) and
  `docs/api-reference.md`.
- Added branch summary entries to `CHANGELOG.md` and `plan/log/log-summary.md`.
- Replaced the Deno-only `https://deno.land/std@0.192.0/testing/time.ts` `FakeTime` import in
  `packages/exomux/tests/controller.test.ts` with a scoped deterministic timer interceptor so Bun CI runs the full suite
  cleanly.
- Verified on `205fb048`:
  - `deno task health` exited `0` (53/53 gates: root `4,212 passed / 42 steps / 8 ignored`, exomux `606 passed`, web
    `68 passed`, workers `54 passed`, 0 failures).
  - `deno task release-check -- --clean` exited `0` (`ok release dry run`).
  - `npm test --prefix packages/exomux-npm` exited `0` (`14/14 passed`).
  - `cd packages/exomux && deno publish --dry-run` exited `0`.
