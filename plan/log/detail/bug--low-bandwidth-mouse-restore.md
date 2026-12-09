# Detailed development log: `bug/low-bandwidth-mouse-restore`

- **Branch:** `bug/low-bandwidth-mouse-restore`
- **Started:** 2026-11-24

## 2026-11-24 — Mouse stops working when low-bandwidth mode disables DECSET 1003

### Root cause

Xterm-family terminals (Ghostty, xterm, Kitty, WezTerm, Alacritty, VTE, tmux) store mouse tracking modes (`9`, `1000`,
`1002`, `1003`) as a single mutually exclusive enum rather than independent bitflags. When `createAnyMotionTracking`
called `setEnabled(false)` mid-session (e.g., toggling Low-bandwidth mode `On`, `Auto` engaging on live backpressure, or
a child exiting mode `1003`), it emitted bare `\x1b[?1003l` without re-asserting `\x1b[?1002h\x1b[?1006h`, turning all
host mouse reporting off. Sessions launched with low-bandwidth already active avoided the bug because `anyMotion` was
never enabled before `Tui.run()` sent `ENABLE_MOUSE`, explaining why the failure occurred intermittently.

### Fix

- `src/app/software_cursor.ts`: added `AnyMotionTrackingOptions.restoreSequence` (defaulting to
  `"\x1b[?1002h\x1b[?1006h"`) appended after `\x1b[?1003l` on `setEnabled(false)` so stepping down from any-motion
  always preserves button-drag + SGR mouse reporting while `dispose()` continues emitting bare `\x1b[?1003l`.
- `packages/exomux/app.ts`: also called `bumpInputRender()` inside `enqueue()` so mouse clicks/drags/scrolls wake the 12
  FPS low-bandwidth render loop within 20 ms.
- `tests/software_cursor.test.ts` & `packages/exomux/tests/low_bandwidth.test.ts`: added regression assertions covering
  mid-session step-down (`\x1b[?1003l\x1b[?1002h\x1b[?1006h`) and exit teardown (`\x1b[?1003l`).
