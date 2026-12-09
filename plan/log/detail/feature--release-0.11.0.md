# Detailed development log: `feature/release-0.11.0`

- **Branch:** `feature/release-0.11.0`
- **Started:** 2026-12-08

## 2026-12-08 — Release exotui 0.11.0 and exomux 0.7.0

### Prompt

The maintainer asked to merge `bug/agy-resize-scrollback` into `main` and push a new deploy and release.

### Response and strategy

Since `v0.10.1` (2026-11-19), `main` accumulated major new capabilities and pre-1.0 behavior changes across both
`exotui` (`src/`) and `exomux` (`packages/exomux/`):

- Kitty chained placement anchor & warning retirement timer disposal fixes (`387d6944`).
- Native Mermaid line stroke joining and arrowheads (`0a8121cd`).
- Terminal-app compatibility, `agy` fixes, Shift+Alt window chords, multi-client PTY ownership, daemon shadow screen
  snapshots, and core runtime upstreaming (`d0201b3c`).
- Three-position Low-bandwidth mode (`Auto` / `On` / `Off`) across `exotui` and `exomux` (`133c575e`).
- Mouse step-down restoration (`1003l` -> `1002h+1006h`), anchored copy-mode backscroll, middle-line center resize
  anchoring, ~13.5× full-history redraw speedup, drag-resize recursion fix, truncated-attach wiggle scoping,
  unsynchronized `CSI 3 J` redraw burst coalescing, and Bun timer test compatibility (`fd3af903`).

Following the repository's minor-release cadence (`0.8.0/0.4.0` -> `0.9.0/0.5.0` -> `0.10.0/0.6.0`), this release bumps:

- `@ubernaut/exotui`: `0.10.1` -> `0.11.0` (`deno.jsonc`, `package.json`)
- `@ubernaut/exomux`: `0.6.0` -> `0.7.0` (`packages/exomux/deno.json`, `packages/exomux/package.json`), with all six
  `jsr:@ubernaut/exotui@^0.10.0` import ranges widened to `jsr:@ubernaut/exotui@^0.11.0` and `packages/exomux/deno.lock`
  updated to match.
- `CHANGELOG.md`: moved Unreleased entries under `## exotui 0.11.0 / exomux 0.7.0 — 2026-12-08`.
- Tag: `v0.11.0` (triggers GitHub release, 4-OS Exomux binary builds, and `@ubernaut/exomux@0.7.0` npm publication;
  pushing `main` triggers JSR publication of both `@ubernaut/exotui@0.11.0` and `@ubernaut/exomux@0.7.0` plus GitHub
  Pages deployment of Exowebtui).

### Gate result

- `deno task health` exited `0` on `f0501055` (53/53 gates: root `4,212 passed / 42 steps / 8 ignored`, exomux
  `606 passed`, web `68 passed`, workers `54 passed`, 0 failures).
- `deno task release-check -- --clean` exited `0` (`@ubernaut/exotui@0.11.0`, clean tree).
- `cd packages/exomux && deno publish --dry-run` exited `0` (`@ubernaut/exomux@0.7.0`, clean tree).
- `npm test --prefix packages/exomux-npm` exited `0` (`14/14 passed`).
- `packages/exomux/deno.lock` links entries updated from `0.10.1` to `0.11.0` and committed prior to the clean run.
