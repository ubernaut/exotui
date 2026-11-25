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
