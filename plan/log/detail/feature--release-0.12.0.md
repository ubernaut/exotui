# Detailed development log: `feature/release-0.12.0`

- **Branch:** `feature/release-0.12.0`
- **Started:** 2026-12-30

## 2026-12-30 — Release exotui 0.12.0 and exomux 0.8.0

### Prompt

The maintainer asked to install, merge, and release `feature/session-persistence-and-clipboard`.

### Response and strategy

Since `v0.11.0` (`7f6cb970`, 2026-12-08), `main` merged `feature/session-persistence-and-clipboard` (`60ced991`),
adding:

- Core `exotui` additions: `RuntimeHost.readLink`/`readLinkSync`, `TerminalSessionHandleInspection.pid`,
  `hasOpenBracketedPaste` plus chunked/overflow bracketed-paste handling in `src/input_reader/mod.ts`, and
  `WriteLocalHostClipboardOptions` / `writeLocalHostClipboard` plus Linux `wl-paste` UTF-8 fallback and `xsel` reads in
  `src/runtime/host_desktop.ts`.
- Exomux terminal session persistence (`terminals.json` + `.bak`, atomic `0600`, periodic + debounced + pre-kill
  shutdown flush) and automatic multi-provider agent resume (`codex`, `agy`, `claude`, `grok`, `hermes`, `gemini`,
  `opencode`, `aider`, `amp`, `qwen`, `goose`, `pi`, plus `customAgentProviders` in `exomux.json`), `"saved"` session
  resurrection via `-a <name>` and the Sessions panel, and `--fresh` / `--no-restore` / `--memory` /
  `--delete-session <name>`, without changing `ExomuxSessionDescriptor`'s strict wire shape.
- Exomux copy/paste fixes: right-click selection preservation, `pasteFromClipboardToSession` barrier deadlock fix,
  short-write / `WouldBlock` OSC 52 retries, local OS clipboard writes on TTYs, internal clipboard register fallback,
  DECSET 2004-aware paste encoding, `Ctrl+Shift+V`, `Alt`/`Shift`+right-click override, modal text-input paste routing,
  and DECSET 2026 sync-output selection snapshots.

Following the repository's minor-release cadence (`0.10.x/0.6.0` -> `0.11.0/0.7.0` -> `0.12.0/0.8.0`), this release
bumps:

- `@ubernaut/exotui`: `0.11.0` -> `0.12.0` (`deno.jsonc`, `package.json`)
- `@ubernaut/exomux`: `0.7.0` -> `0.8.0` (`packages/exomux/deno.json`, `packages/exomux/package.json`), with all six
  `jsr:@ubernaut/exotui@^0.11.0` import ranges widened to `jsr:@ubernaut/exotui@^0.12.0` and `packages/exomux/deno.lock`
  updated to match.
- `CHANGELOG.md`: added `## exotui 0.12.0 / exomux 0.8.0 — 2026-12-30` beneath `## Unreleased`.
- Tag: `v0.12.0` (triggers GitHub release, 4-OS Exomux binary builds, and `@ubernaut/exomux@0.8.0` npm publication;
  pushing `main` triggers JSR publication of both `@ubernaut/exotui@0.12.0` and `@ubernaut/exomux@0.8.0`).
- Local install: `./install-exomux.sh` compiles and installs `~/.local/bin/exomux`.

### Gate result

- `env -u NO_COLOR deno task health` exited `0` on `eb1c4575` (54/54 gates: root `4,216 passed / 42 steps / 8 ignored`,
  exomux `620 passed`, web `68 passed`, workers `54 passed`, 0 failures).
- `deno task release-check -- --clean` exited `0` (`@ubernaut/exotui@0.12.0`, clean tree).
- `cd packages/exomux && deno publish --dry-run` exited `0` (`@ubernaut/exomux@0.8.0`, clean tree).
- `npm test --prefix packages/exomux-npm` exited `0` (`14/14 passed`).
- Bidirectional daemon/client version-skew test (`7f6cb970` <-> `3843f4ce`) passed both directions, including
  `terminals.json` written on shutdown when the old client shut down the new daemon.
- `packages/exomux/deno.lock` links entries updated from `0.11.0` to `0.12.0` and committed prior to the clean run.
