# Project log — summary

The narrative history. Read this to see where things stand; the branch logs under `detail/` have the decisions, dead
ends, and repro details behind it. Newest first.

## January 1 Fix Exomux reboot SIGTERM snapshot race and stale-daemon persistence warnings

`bug/exomux-persistence-reboot-hardening`: hardened Exomux `0.8.0` session persistence after diagnosing that the Dec 30
install left a pre-`0.8.0` daemon (`48434`) running until reboot and exposed two gaps: (1) on OS signal shutdowns
(`fromSignal: true` from `SIGINT`/`SIGTERM`), `ExomuxHostController` now preserves cached `agent`/`sshCommand` metadata
and non-generic titles when children exit first, retains sessions exited within a 5-second grace window, and never
overwrites a non-empty `terminals.json` with an empty list (while RPC shutdowns still trust live capture); (2)
`describeExomuxStaleDaemonWarning` in `main.ts` warns when attaching to a daemon missing `sessionPersistence` (or
earlier capability flags), and `install-exomux.sh` reports live daemons staying on the previous binary without killing
them. See `log/detail/bug--exomux-persistence-reboot-hardening.md`.

## December 30 release 0.12.0 / exomux 0.8.0

`feature/release-0.12.0`: exotui `0.12.0` and exomux `0.8.0` (`v0.12.0`), shipping
`feature/session-persistence-and-clipboard` (`60ced991`): Exomux terminal session persistence with automatic
multi-provider agent resume (`codex`, `agy`, `claude`, `grok`, `hermes`, etc. plus `customAgentProviders`), core
`readLink`/PTY PID/bracketed-paste/local clipboard write primitives, and Exomux copy/paste fixes (right-click selection
preservation, barrier deadlock fix, OSC 52 retries, DECSET 2004 framing, internal fallback, `Ctrl+Shift+V`,
`Alt`/`Shift`+right-click, modal paste, and DECSET 2026 selection snapshots). See
`log/detail/feature--release-0.12.0.md`.

## December 30 Exomux session persistence, automatic agent resume, and copy/paste fixes

`feature/session-persistence-and-clipboard`: added automatic terminal session persistence (`terminals.json` + `.bak`,
atomic `0600`, flushed periodically, on debounced lifecycle events, and before killing PTYs on shutdown/reboot) without
changing the strict `ExomuxSessionDescriptor` wire shape. Added built-in multi-provider agent resume detection (`codex`,
`agy`, `claude`, `grok`, `hermes`, `gemini`, `opencode`, `aider`, `amp`, `qwen`, `goose`, `pi`) plus
`customAgentProviders` in `exomux.json`, argv-only `exomux-resume` shell wrapper fallback, `"saved"` session recovery
via `-a <name>` and the Sessions panel, `--fresh`/`--no-restore` and `--delete-session <name>`, and dynamic read-only
SQLite (`node:sqlite` / `bun:sqlite`). Fixed copy/paste bugs across core and Exomux: chunked/overflow bracketed-paste
handling in `src/input_reader/mod.ts`, local OS clipboard writes + `xsel` reads in `src/runtime/host_desktop.ts`,
right-click selection preservation and `pasteFromClipboardToSession` barrier deadlock in `packages/exomux/app.ts`,
short-write / `WouldBlock` retries for OSC 52, DECSET 2004-aware paste encoding, internal clipboard fallback,
`Ctrl+Shift+V`, `Alt`/`Shift`+right-click override, modal text-input paste, and DECSET 2026 sync-output selection
snapshots. See `log/detail/feature--session-persistence-and-clipboard.md`.

## December 8 release 0.11.0 / exomux 0.7.0

`feature/release-0.11.0`: exotui `0.11.0` and exomux `0.7.0` (`v0.11.0`), shipping all work merged since `v0.10.1`:
kitty chained placement & warning-timer hardening, native Mermaid line glyphs & arrowheads, terminal-app compatibility
(DECCKM, DECSET 1004, OSC 52, DECSCUSR, width reflow, OSC 4/104, DECLRMM/DECSLRM, ANSI snapshot serialization, Shift+Alt
window chords, Kitty keyboard/modifyOtherKeys, multi-client PTY ownership, promoted core host primitives),
three-position Low-bandwidth mode (`Auto`/`On`/`Off`) with mouse step-down restoration, and `bug/agy-resize-scrollback`
(O(1) anchored copy-mode scrollback, middle-line center resize anchoring, ~13.5× redraw speedup, and unsynchronized
`CSI 3 J` burst coalescing). See `log/detail/feature--release-0.11.0.md`.

## November 25–December 8 Anchor copy-mode backscroll, center scrollback on resize, and stop `agy` resize storms

`bug/agy-resize-scrollback` (carrying `bug/low-bandwidth-mouse-restore`): added O(1) scrollback ring eviction tracking
(`scrollbackEvictedRows`, `scrollbackClearedCount`), reflow row mapping (`mapRowFromLastReflow`),
`resizeAnchor: "center"` on `TerminalScrollbackController`, fast-path CSI SGR / ASCII parsing and native base64 framing
(~13.5× faster on 6.64 MB `agy` redraws), fixed the year-2026 false negative in `chunkMayLeaveSynchronizedOutputOpen()`
and a drag-resize `SignalRecursiveUpdateError`, deferred PTY resize during border drags with trailing outer debounce,
skipped truncated attach wiggles on populated main screens, and added `clearBurstQuietMs` coalescing for legacy
unsynchronized `CSI 3 J` redraw bursts. Also replaced the Deno-only `std/testing/time.ts` import in
`packages/exomux/tests/controller.test.ts` so Bun CI runs the full suite cleanly. See
`log/detail/bug--agy-resize-scrollback.md`.

## November 24 Fix mouse loss on low-bandwidth step-down (`1003l` → `1002h+1006h`)

`bug/low-bandwidth-mouse-restore`: xterm-family terminals treat mouse tracking modes (`1000`/`1002`/`1003`) as mutually
exclusive, so `createAnyMotionTracking.setEnabled(false)` emitting bare `\x1b[?1003l` mid-session disabled all mouse
reporting whenever low-bandwidth mode engaged after launch. `setEnabled(false)` now re-asserts `\x1b[?1002h\x1b[?1006h`
(configurable via `restoreSequence`) while `dispose()` still emits bare `\x1b[?1003l`, and `enqueue()` in Exomux now
also wakes the 12 FPS render loop promptly for mouse interactions. See `log/detail/bug--low-bandwidth-mouse-restore.md`.

## November 23 Low-bandwidth mode (`Auto` / `On` / `Off`)

`feature/low-bandwidth-mode`: added core wire-efficiency upgrades to `AnsiCanvasSink` (cross-range SGR persistence,
partial fg/bg deltas, runtime xterm-256 color quantization, and ECMA-48 `REP` run-length compression), zero-byte `rttMs`
latency measurement in `probeHostTerminal()`, core `LowBandwidthController` (combining startup RTT, SSH/Mosh hints, and
live `AnsiFlushTelemetry` backpressure with hysteresis), `RenderLoop.requestSoon()` / `deferNext()` and `Tui`
degraded-flush congestion backoff, plus Exomux's three-position `Low-bandwidth mode` (`Auto` / `On` / `Off`) setting
with non-destructive visual/input/transport mitigations and hidden-window render suppression. See
`log/detail/feature--low-bandwidth-mode.md`.

## November 23 Terminal app compatibility, agy fixes, and core runtime upstreaming

`bug/exomux-agy-compat` and `feature/terminal-app-compat`: resolved `agy` visual corruption inside Exomux (tab-stop
preservation on widen, scrollback-preserving height resize, deferred wrap, split main/alt `DECSC`, DECSET `2026`/`2027`
synchronized output & grapheme clustering, `OSC 8` hyperlink passthrough, wide-follower cursor isolation, single-client
query arbitration, and paired ST-terminated OSC stripping) and delivered 8 focused terminal-app compatibility upgrades
core-first across `exotui`, `exowebtui`, and `exomux`: `DECCKM` application cursor keys, `DECSET 1004` focus reporting,
bounded write-only `OSC 52` clipboard forwarding, `DECSCUSR` cursor shapes, main-screen logical-line reflow on resize,
Kitty flag-4 alternate keys + `OSC 4`/`104` palette overrides + `DECRQSS m`, `DECLRMM`/`DECSLRM` left/right margins, and
reusable ANSI screen snapshot serialization with version-skew-safe daemon rotated-replay fallback. Followed by an
upstreaming pass promoting `TerminalModeTracker`, `terminalChildEnvironment`, `probeHostTerminal`,
`readLocalHostClipboard`/`sanitizeTerminalClipboardPaste`/`openLocalTerminalLink`, and `formatAnsiFlushTelemetry` into
core (and exposing `terminal_modes.ts` + `terminal_palette.ts` on `mod.web.ts`). See
`log/detail/feature--terminal-app-compat.md`.

## November 19 Mermaid native line glyphs

`feature/mermaid-native-line-glyphs`: the maintainer asked for work on the terminal ("ASCII") Mermaid renderer to
continue. Rendering all 57 catalogue examples to cells showed that the most visible defects were not the MathML and
typography threads the October log ends on, but basic line drawing. Strokes sharing a cell now resolve to one corner,
tee or crossing; arrow markers are arrow glyphs; tight curves are rounded corners; start and end states are `●` and `◉`;
a line no longer overwrites a label. Not merged: it changes what every native diagram looks like, so it waits for the
maintainer's eye. See `log/detail/feature--mermaid-native-line-glyphs.md`.

## November 19 kitty chained placement and the warning timer, rebased

`bug/kitty-chained-placement-anchor` (August 30, never merged) is rebased onto 0.10.1. A chained kitty display command
is relayed transmit-only and placed explicitly at the cell where the chain opened, so a streamed frame in the active
window no longer lands at the parked cursor for a frame. Nothing else enters the stream while a chain is open. The
warning-retirement timer no longer writes to a disposed runtime, which crashed the client and looped on reattach. The
maintainer checked it on their terminal and it was merged the same day; it ships with the next exomux release. See
`log/detail/bug--kitty-chained-placement-anchor.md`.

## November 19 release 0.10.1

`feature/release-0.10.1`: exotui 0.10.1, cut from the web desktop work below. No `src/` change since 0.10.0, so the JSR
package differs only in its version and changelog; exomux stays at 0.6.0 and npm is not republished. See
`log/detail/feature--release-0.10.1.md`.

## November 19 web desktop scroll speed, loading bar, longer coast and full snap preview

`feature/web-loading-scroll-speed`: one wheel event now moves two application ticks by default, with a saved Settings →
Windows scroll speed of slow (the earlier pace), medium or fast (four times). The landing page shows a retro loading bar
that follows the bundle's bytes; `examples/web/boot_progress.ts` produces it for any page that hosts the desktop. The
desktop bundle is 899,972 bytes, inside its unchanged 900,000 limit. See
`log/detail/feature--web-loading-scroll-speed.md`.

Later the same day, after the maintainer tried it on a phone: the touch coast has half the friction. One named constant,
`TOUCH_COAST_MS`, went from 90 to 180 ms, so the same flick goes twice as far for twice as long (17 rows in 540 ms from
a full-speed flick). The flick threshold and the top speed are unchanged. Bundle 899,979 bytes. Health passes.

Also that day: the preview shown while a window is dragged to an edge or a corner is the whole outline of where it will
land, not only its top edge. It goes through the shared border painter, which made the bundle smaller: 899,897 bytes.

Merged into `main` the same day at the maintainer's request, after `deno task health` on the tree that landed.

## November 18 complete Markdown table cells

`feature/markdown-table-wrap` adds opt-in `tableCells: "wrap"` (wrapped cells keeping marks and links, labelled records
when too narrow) and word-wrapped plain headings for the tech-stack consumer's information packet. Default rendering is
unchanged. Focused document tests (36), types, format, lint and the API reference/inventory gates pass; full health not
run on the branch. The maintainer merged it (`be847f67`) and released it in 0.10.0.

## October 6 approved official-SVG browser pivot

Implementation complete under the approved browser-SVG scope. Renewed53unique health gates pass (root4131/42steps,
Exomux559, web63, workers54); fallback hosts and final SVG57/lifecycle7/isolation4 pass. Late bounded Unicode-error
message change is separately type/lint/API/package/release and consumer build/HTTP/HTTPS/Copy/prefix verified. All jobs
reaped; default899760bytes, owner plans/PDF/MD unchanged. Private visual review/publication are separate; no push.

Shared optional SVG/flex stages are implemented and served privately in tech-stack with local Mermaid12.1.0 chunks.
Shadow DOM avoids iframe history/CSS leakage; real template parsing preserves HTML labels and measured viewport covers
info. Charts retain intrinsic scale, theme replacements retain accepted heights, and native SVG selection/cursor feeds
shared context Copy. SVG57/lifecycle6/isolation4, HTTP/HTTPS chart4/width4, actual HTTP copy, history/243scroll/eight
resize, 15routes/prefix and transition/glass32/reduced motion pass. Browser/headless native fallback catalogues also
pass. An expected additive-API baseline is reviewed/regenerated for three experimental classes; final full health
renewal is running. No public push/publication; owner plans/PDF/Markdown unchanged. Crisp SVG is not CRT-warped or
sampled into cell glass; all previous native-parity chronology remains optional rather than claimed complete.

The user approved using upstream Mermaid SVG in browser ExotUI windows and retaining terminal/circuit output only as an
optional fallback. Exhaustive native SVG/CSS/MathML parity is no longer the browser goal. Stop bespoke fidelity
research; implement shared SVG/flex integration and rebuild/verify tech-stack privately before owner review. Existing
desktop, Markdown, source content and publication gate remain. Removed the unfinished radical-atlas draft only.

## October 6 native ink ownership and fractional repaint

Final complete browser/headless/53audited health gates pass on1468unchanged inputs: root4131/42steps, Exomux559, web63,
workers54/87benchmarks.600ink/3600repaint,15plane/390repaint/87172solid pixels and48actual disposed-MathML
profiles/288sparse frames pass. Original16carrier controls now have0residue. Fonts/counters/66focused/types/API/
package/release681files7.79MiB dry-run pass. Strict five-module lint passes; unchanged legacy desktop-test import
remains separately flagged. All jobs reaped; default899391bytes (+109), consumer/downloads/private preview/owner
plans/protocol unchanged. Next independent18pixel controls prove12wrong radical thicknesses/all18wrong centers,
with0source/paint changes. All original full-standard requirements remain open; no publication. Earlier pending notes
below are chronology. Receipt: mermaid-ink-repaint.woAffJ/.

Advance-only clipping is replaced by owned ink planes with finally-restored clips. Independent DPR1.25/9px sparse paint
and solid-block seam failures require rounded device partitions for clears/geometry, retaining logical font
anchors.600ink/3600repaint,15plane/390repaint/87172solid pixels and30focused tests pass. Eight actual MathML diagrams
add48disposed browser profiles/288sparse frames; final scroll correction and broad frozen verification follow.
Default899391bytes; consumer/downloads/private preview/owner plans/protocol unchanged. All original full-standard
requirements remain open; no publication. Receipt: mermaid-ink-repaint.woAffJ/.

## October 6 detached mark ink projection

Final browser1354/headless16883/health82634 exit0/reaped; independent53/53audit confirms root4128/42steps, Exomux559,
web63, workers54/87benchmarks. Fonts/counters/types/lint/API/73focused/format1595/scoped diff/package/release681files
7.79MiB dry-run pass. Actual1468membership/content equals freeze; protected/default hashes match, all jobs reaped.
Progress, not full-standard completion: next independent16-case Canvas11768repro finds eight Liberation Mono cases
leave2–35overhang pixels after owner clear (93total). The sink measures advance, not ink. Fix native repaint bounds and
retain every original requirement. No consumer/preview/publication change; pending notes below are chronological.

Portable ready-font ink boxes repair the clipped carrier without changing old ink/link assertions or clipping. Native
density reuses conservative filter clip bounds and actual silhouettes; original logical anchors/style/links stay intact.
32original0paint-change controls,32DOM/96snapshots and41actual656disposed frames pass targeted checks; earlier62focused
tests pass. Guarded-source broad/type/font/counter/package checks follow on frozen source. Exact outlines/shaping and
all original task050 acceptance requirements remain open. Default/consumer/services/owner plans unchanged, no
publication. Receipt: mermaid-glyph-ink.AAgopd/.

## October 6 fraction metrics and clipped ink

Fraction thickness/axis now follows original browser MathML via an inert bounded owned probe; screen-space affine
metrics survive native transport. Percent/default/invalid/zero/negative values, transforms, padding and in-flow child
counts have regressions. Original336pixel/676DOM/1344native/four refusal controls and16real compiles/256disposed
snapshots pass. ForeignObject clipping is corrected; ordinary math density preserves a denominator at the clip edge.
Broad verification is not yet green: correct clipping exposes a zero-advance combining-carrier defect in an unchanged
old assertion. Original Liberation Mono U+0333 paints20pixels inside the viewport, but its previous-cell NBSP carrier is
omitted. Repair that, retaining the assertion and clipping, then renew frozen complete verification. Initial health
passes but source changed during it. All ten original gates stay open; no consumer/service/owner-plan/publication
change. Receipt: mermaid-math-rules.mlQmiM/.

## October 6 operator ink and original bounds

Corrected RTL native fence mirroring and fabricated parent/base extents. Zero-advance vector accents retain logical
source with portable arrow ink at styled font bounds; one lazy unregistered1x1 canvas measures ink. Original pixels
prove15mirrored fence cases and six accents;144DOM/300snapshots and12real/192disposed snapshots pass. Automatic density
preserves all fence pieces within original bounds without weakening old matrix checks. Complete browser/headless, all53
audited health gates, types/lint/fonts/counters/30narrow pass on unchanged1467-input freeze; all jobs terminal/ reaped.
Root4124/42steps, Exomux559, web63, workers54/87benchmarks; protected/default artifacts and exports unchanged.
Read-only20original fraction controls prove eight4px/8px rules are captured as1px: next retain actual rule thickness,
then all original structural/font/family/feature/capability/consumer/review requirements. All ten gates remain open; no
owner-plan, consumer, preview or publication change. Receipt: mermaid-operator-fidelity.DIS5BS/.

## October 6 RTL radical placement

Final complete browser/headless runs and all53 independently audited health gates pass on unchanged1467-source freeze:
root4123/42steps, Exomux559, web63, workers54/87benchmarks. Fonts/counters/types/lint/29narrow checks pass; all jobs
terminal/reaped, protected/default hashes match. Next ten original-pixel controls prove RTL fence mirror and fallback
extent defects (4,405 wrong-ink pixels); fix before remaining original feature/capability/consumer/review work. All ten
full-standard gates stay open; no website/package publication. Older pending notes are chronological.

Corrected missing RTL root surds/overbars and fraction-boundary native overwrites. Original glyph pixels rule out an
assumed reflection; 48 direct cases/144 snapshots and six actual Mermaid compiles/96 disposed snapshots pass, including
local direction overrides and nested roots. Public exports remain unchanged; 29 narrow tests and types/lint pass. Fresh
broad verification follows. Full-standard feature/fidelity/capability/consumer/review work remains active; no consumer,
private preview or publication change. Receipt: mermaid-rtl-radicals.AaPNJ1/.

## October 6 horizontal MathML token order

Final health18114/browser85350/headless53490 exit0/reaped; independent audit proves53/53named gates, root4123/42steps,
Exomux559, web63, workers54/87benchmarks. Final701focused/fonts/counters/types/lint/seven peers pass;1467source input
membership/content independently matches freeze, default/protected artifacts unchanged, all owned handles reaped. Final
prose/handoff follows. This turn is progress; next original-DOM-proven RTL radical/bar loss and every original task050
requirement. All ten acceptance gates stay open; no consumer/preview/publication change. Older pending notes are
history.

Final focused catches only a stale optional-module size record (+290B); regenerate after final source and five budget
tests pass. Prior owned corrected browser/headless/health trees are cancelled/reaped143, retaining138semantic successes
without claiming full receipts. Final1467source re-frozen; corrected final full checks are running, private peers pass.
All original scope remains; no consumer/preview/publication change.

Ordinary implicit/explicit RTL math now retains original glyph positions across all five unstretched token types, with
normal baselines/stretch assemblies/styles/links/sequences/budgets intact and no false supported-token RTL warning.
Thirty DOM/90density/three diagnostic and15actual compiler cases pass;33combined diagrams survive528disposed snapshots.
Initial full hosts catch legacy-space loss; original line-box overlap fixes it without changing old oracles. Old health
is cancelled/reaped143; final types/lint/API checks/seven peers pass,1467source re-frozen and corrected broad checks
run. All ten original acceptance gates remain open; no consumer/preview/publication change. Receipt:
mermaid-math-order.LnshhZ/.

## October 6 scoped casing and MathML cluster transport

Final postprose/handoff passes1594format/scoped diff/strict inventory/package/release680files7.77MiB@0.8.1; independent
1467source membership/content and protected/default hashes match. All owned handles reaped; nine metadata files recorded
separately. No runtime/test change after complete verified gates. Next ordinary MathML ordering; all original scope
stays open, no consumer/preview/publication change.

Corrected ordinary casing's false shaping warning and preserved measured plain/generated MathML fragments, base ink,
styles and links under unique native label sequences and the shared scene text budget. Permanent direct/browser/
compiler/disposed regressions and701focused tests pass, as do types/lint/fonts/counters/seven private peers. Final
1467source inputs are independently rediscovered and unchanged; complete browser43850/headless61920/health15275 finish0/
reaped. Independent audit confirms all53named gates, root4123/42steps, Exomux559, web63, workers54/87benchmarks.
Protected/default artifacts stay unchanged; format1594/scoped diff/strict inventory/package/release680files7.77MiB pass.
Read-only original MathML geometry proves ordinary RTL-override/implicit-Hebrew tokens still paint logical rather than
visual order, so that correction is next. Source DOM stays unchanged. All ten original full-standard gates remain open,
including broader ordering/shaping/feature/consumer/review work. No consumer, preview or publication change. Receipt:
mermaid-casing-layout.StN3HC/.

## October 6 separated combining-cluster ink

Final handoff passes1594format/scoped diff/inventory/package/release680files7.77MiB; independent1467source membership/
content and protected/default hashes match. All owned handles reaped; nine metadata files recorded separately. Goal turn
is progress, all original scope remains. Nothing published or changed in consumer/private preview artifacts.

Final complete browser24359/headless31452/health14782 exit0/reaped. Independent53/53gate audit confirms root4123/
42steps, Exomux559, web63, workers54/87benchmarks;701focused/font/counter/types/lint/seven private peers pass. Actual
1467-input membership/content matches freeze; default/protected artifacts unchanged, all jobs terminal/reaped. Final
prose checks follow. Original-pixel/native evidence fixes bracket ink and nonadjacent neighbor loss; exact mark/carrier
shaping and all ten original acceptance gates remain. Read-only casing audit also finds correct STRASSE ink with a
spurious temporary-layout warning; fix before consumer/publication. Earlier pending notes below are chronology.

Separate scalar evidence fixes bracket mirrors/positions hidden by combining-mark union boxes. Portable fragments and a
bounded visual label collision sweep preserve nonadjacent Hebrew/Arabic neighbors; HTML split labels carry all run
positions under unique sequences. Targeted20original-pixel/20DOM/60density/34compiler/68Markdown/544disposed checks
pass. Full hosts then reproduce Indic-conjunct splitting; final guard preserves multi-base/variation-selector units.
Corrected frozen-source full verification follows. Exact mark/carrier shaping, broader contexts and all ten original
acceptance gates remain open. No consumer/preview/publication change. Receipt: mermaid-bidi-clusters.5PpkSL/.

## October 6 HTML caret-affinity fallback

Final postprose23787 exits0/reaped: format1594/scoped diff/inventory/package/release680files7.76MiB pass. Independent
1467-input handoff matches frozen membership/content; protected/default desktop hashes unchanged. All owned handles
terminal/reaped; metadata separate. Progress is the proved affinity correction plus new grapheme evidence; next original
font/shaping controls for five combining clusters, then all original scope. All ten acceptance checks remain open.

Final health1121/browser5199/headless90332 exit0/reaped; independent audit confirms53/53gates, root4116/Exomux559/web63/
workers54/87benchmarks. Fonts/counters/694focused/five types/lint/seven pinned private peers/regeneration
pass;1467source and protected hashes match, desktop unchanged. Final prose/package checks follow.
Off-viewport2000-case/6733-position audit resolves the tab unknown, retaining89grapheme versus84codepoint level
disagreements. Five new combining-cluster cases need original-font/shaping evidence; whole-label1018pixel controls are
inconclusive. All original requirements/ ten acceptance checks remain open; no consumer/preview/publication change.

Status-only previous turn is no progress; prior1467-source freeze revalidates. Production graphemes resolve the earlier
combining-mark unknown, but preserved-tab/Arabic-digit HTML brackets reproduce wrong native ink. Failed-before test,
exact original pixels (incorrect bracket404pixels), lazy bounded private text-node splitting and permanent
selection/focus/cache/quota guards now pass. Targeted coverage is26DOM/18anchors/four probes/eight guards, 24compiler
labels/48Markdown/384disposed snapshots. Fresh frozen-source full verification follows. All ten full-standard checks
remain open; no consumer/preview/publication change. Receipts: projects/.scratch/mermaid-bidi-graphemes.NfQYHY/.

## October 6 ordinary SVG mirror anchors

Final postprose12804 exits0/reaped with format1594/scoped diff/inventory/package/release680files7.75MiB green.
Independently discovered1467-source handoff matches freeze exactly; protected hashes/desktop unchanged, all handles
terminal/reaped, nine metadata hashes recorded separately. No verified runtime/test input changes. Next advanced
control/grapheme/shaping cases and every remaining original requirement; allten acceptance checks stay open.

Corrected full health84157 exits0/reaped; independent audit confirms53/53gates (root4116/42steps, Exomux559, web63,
workers54/87benchmarks). Both complete hosts/fonts/counters/four types/three-file lint/seven peers/694focused/package/
release680files7.75MiB/generators pass. Actual1467-input membership independently rebuilt and hashes/protected files
match; desktop unchanged and all handles terminal/reaped. Initial52/53color-disabled failure and baseline/current19-test
color controls stay preserved. Final prose/metadata follows. Goal turn is progress: reproduced row-shift fix and
stronger original-context pixel evidence; broader control/grapheme/shaping/full-standard/consumer/review requirements
remain open, all ten acceptance checks unchecked. No consumer/publication change; older pending notes are chronology.

Current browser/headless/font/counter/package/generator/seven-peer checks pass on1467matching source inputs. Corrected
76-file focused96049 passes694/10steps (first693-run omitted a singular test heading). Initial health54738 is52/53: five
ANSI assertions fail under inherited NO_COLOR=1/TERM=dumb, reproducing on clean3bb38c64; all current/baseline19tests
pass with color enabled, unchanged code/assertions. Optimistic commentary is corrected. Complete corrected health84157
is live; final audit/prose/handoff follows. Desktop/protected inputs unchanged, all original gates remain open.

Status-only turn is no progress;1467source/protected hashes revalidate and prior postprose72611 passes1594format,
inventory/scoped diff/package/release680files7.75MiB. Stronger same-font/surface whole-SVG controls match five sampled
advanced bidi labels exactly; sixth differs by two pixels. Both direction APIs retain84normative-level disagreements
across2000cases/6733positions; do not waive them or confuse host fidelity with full Unicode/shaping conformance.
Independent equal-bounds single-glyph controls fail first89151 on one-row native drift. Ordinary SVG renderedText now
preserves original placement without changing genuinely irregular per-glyph layout. Targeted checks pass18anchors,
18compiler labels/36Markdown/288disposed native snapshots plus all old pixels/DOM/guards and15pure tests/types/lint.
Fresh final-source full gates follow; all original requirements/ten gates stay open, default/consumers/publication
unchanged. Receipts: projects/.scratch/mermaid-bidi-context.iXx7dK/.

## October 6 measured bidi glyph ink

Final browser75900/headless58318/health65570 exit0/reaped. Independent audit confirms53/53gates, root4116/ 42steps,
Exomux559, web63, workers54/87benchmarks. Fonts/counters/eight types/12-file lint/seven peers/
694focused/package/release680files7.75MiB/both generators pass;1467source/protected hashes match and desktop unchanged.
Every handle terminal/reaped; final prose follows. Next stronger original-context font evidence for 84advanced
caret/level disagreements in2000cases/6733positions; cropped glyph probes are inconclusive, not permission to waive
cases. Full original scope/all ten checks remain open; no consumer/publication changes.

Previous goal turn is progress;1461source/nine metadata/protected hashes revalidate. Two native regressions fail first;
separate renderedText/per-glyph ink now preserves logical text, styles/links and JSON transport. Local SVG
advance/consistent HTML caret edges select428Unicode17 mirrors;126font-only/ambiguous cases keep diagnostics.15pure
tests, six compiler cases/12Markdown snapshots/96disposed checks and six original pixel controls/5066pixels/20mixed DOM
cases/two guards pass; eight types/12-file lint/generator pass. Full frozen-source gates follow. All original
requirements/all ten acceptance checks stay open; no consumer/publication changes.

## October 6 narrow Kanban transport verification

Final postprose41376 exits0/reaped with format1589/scoped diff/inventory/package/release678files7.74MiB green.
Actual1461-source handoff matches freeze exactly; protected hashes pass, metadata recorded separately. Every owned
handle terminal/reaped, desktop unchanged. Current goal turn is progress; next confirmed RTL mirroring.

Final health86205 exits0/reaped; independent audit confirms53/53gates, root4108/42steps, Exomux559, web63,
workers54/87benchmarks. Package/release43243 pass678files7.74MiB@0.8.1. Format/inventory/worker reproduction
and1461source/protected hashes pass; desktop899282bytes unchanged. Every owned handle terminal/reaped; final
prose/metadata checks follow. Earlier pending notes are chronological. Next RTL mirroring, then all original
full-standard scope/all ten acceptance checks; no consumer/publication changes.

Corrected full browser31982/headless91139 exit0/reaped:57examples/38IDs and all old oracles,138disposed semantic
scenes/552ordinary Markdown+flex snapshots each/20decorated checks each/four pans each. Nine terminal diagrams
preserve197marked cells/138240ANSI comparisons. Fonts/counters/eight types/seven-file lint/seven peers/686focused
pass;1461source/protected hashes match, desktop unchanged. Full health/audit/handoff follows. Next original Mermaid SVG
pixels prove missing RTL punctuation mirroring (zero difference for mirrored forms versus117/112/ 122pixels for native
forms); ordering alone is insufficient. All ten original full-standard checks remain open.

Status-only turn is no progress. Both full browser/headless runs fail because Full Kanban ticket ink is beyond
their80/35-column zero-offset views. Extend the fixture with actual-native-run pan/mounted-ink checks and exact
left-view restoration, preserving old oracles. Targeted disposed transport69213 passes four panned checks per
Markdown/flex surface; types/lint48536 pass. Known-invalid owned health74358 is cancelled/reaped143 after exact
process-group validation. Corrected-source full gates follow; all ten full-standard gates remain open.

## October 6 rendered decoration paint context

Previous turn is progress; all1461source/nine metadata/protected hashes revalidate. Five new browser cases reproduce
SVG-to-HTML wrong white ink/stroke before implementation. Separate pure paint projections and bounded per-extraction
caches select HTML CSS ink while retaining original SVG/sibling descriptors. Three new pure tests plus existing checks
pass31tests; six-file lint and32original-browser cases/7guards pass. Exact pinned full Kanban extends
catalogue57fixtures/ 38IDs and disposed semantic/Markdown/flex/terminal/remote probes; source audit now
has21black-underlined ticket cells/no warnings. Full final-source gates follow. Allten original acceptance gates/full
feature/fidelity/capability/consumer/ review scope remain open; no consumer/publication. Receipts:
projects/.scratch/mermaid-decoration-context.HM8bFo/.

## October 6 charged clip traversal and marker references

Final source verifies: browser88823/headless48194/health1489 exit0/reaped; independent audit matches53/53gates,
root4105/42steps, Exomux559, web63, workers54/87benchmarks. Both hosts retain56fixtures/38IDs/all original oracles;
61references/2196pixels/26169disposed cells and zero missing-marker allocation pass. Fonts/counters/seven
types/eight-file lint/seven peers/683focused pass. All1461source/protected hashes match; desktop899282bytes unchanged.
Package/release 678files7.73MiB/worker reproduction/format1589 pass; all handles terminal/reaped. Final
prose/format/metadata handoff passes. Next confirmed Kanban decoration ink, then full remaining
standard/capability/consumer/review scope/allten gates. No consumer/publication changes; prior pending notes are
chronology.

Status-only preceding turn is no progress; prior metadata/protected hashes match and source differs only in seven
expected existing inputs plus the new private URL helper. Four permanent read-count/pre-walk-budget/shared-bound
controls close uncharged clip traversal; preserve failed-before evidence. Shared original-tree CSS/UTF-8 resolution
fixes missing-marker warnings without borrowing resources or inventing arrows. Targeted47tests,61browser cases
(43filter+18marker)/2196pixels/26169disposed cells/zero missing-marker allocations and seven-source types pass. Exact
pinned vertical timeline expands the full catalogue to56fixtures/38IDs. Full frozen-source gates pass above; allten
original acceptance gates and feature/fidelity/capability/consumer/review scope remain open. No consumer/publication.
Receipts: projects/.scratch/mermaid-filter-work.bTQYjj/.

Next source/pixel audit confirms a real Kanban HTML-label decoration gap. Pinned SHA matches; native underlines select
white SVG fill/purple stroke versus original black. Removing decorations changes201pixels (195solid black), and changing
only SVG fill/stroke affectszeroof those201pixels across1800000original pixels. Fix context-sensitive paint, not
warnings; no runtime fix enters this freeze. Broader full-standard/consumer/review scope remains open.

## October 6 primitive inputs and off-frame filter buffers

Final source verifies: browser19838/headless24234/health39844 exit0/reaped. Independent health audit matches53/53gates,
root4101/42steps, Exomux559, web63, workers54/87benchmarks. Both hosts retain55fixtures/38IDs/all original oracles;
43reference/input/buffer cases/1548pixels/18447disposed cells pass. Fonts/counters/seven types/eight-file lint/seven
peers/679focused pass. All1460source/protected hashes match; desktop899282bytes unchanged. Package/release677files
7.73MiB/worker reproduction/format1588 pass; all handles terminal/reaped. Final prose/format/metadata handoff passes.
Next audit repeated clip-bound walk charging and missing-marker policy: pinned timeline's unresolved arrows equal none
at 1920000original browser pixels/zero differing channels. Full goal/allten gates remain open; no consumer/publication.

Status-only preceding turn is no progress; prior inputs differ only at the two expected primitive-input files and
protected hashes match. Unknown/forward result names and missing in2 now follow previous-input defaults. Six new native
groups and original browser paint reproduce off-frame loss; an origin-aware sparse working grid retains sources,
generated paint and offset/blur/nested intermediates before unchanged viewport cropping. Existing resource guards and
ordinary unfiltered clipping stay intact. Targeted checks pass 41 browser cases/1,476 pixels/17,589 disposed cells and
58 native tests. Preserve failed first runs/new-oracle corrections. Full frozen-source checks follow; every original
full-standard/fidelity/consumer/review requirement remains open. No owner-plan, consumer/service/publication changes.
Receipts: projects/.scratch/mermaid-filter-buffer.zv0TRN/.

## October 6 local filter reference continuation

Corrected handoff is verified: health84471 independently matches53/53gates, root4091/42steps, Exomux559, web63,
workers54/87benchmarks. Browser12173/headless37000 retain55fixtures/38IDs/all original oracles plus24reference cases/
864pixels/10296disposed cells. Fonts69913/counters74193/six-source types80583/seven peers/669focused46208 pass.
All1459source/protected hashes match; every handle terminal/reaped. Lint/generator/inventory/package/release676files
7.73MiB pass; desktop899282bytes unchanged. Final prose/format/metadata handoff passes. Earlier failures/cancellation/
pending notes below are chronology. Full goal/allten gates remain open; next measured primitive-input/off-frame fixes,
then every original feature/fidelity/native/capability/consumer/review requirement. No consumer/publication changes.

Full browser27389 fails three original scenes: duplicate original/compiler IDs trigger correct borrowed-definition
denial. Separate original mounting until compiler disposal, retaining every pixel/ownership oracle. First headless/
types/seven peers pass; cancel/reap only known-invalid owned health56200/143, never call it green. Corrected1459-input
browser12173/headless37000/health84471 live; six-source types80583 pass. Independent34-doc audit covers546fences/
545compiles/3446740visible native cells,11diagnostics and one default resource failure—not fidelity proof. Separate
pixels prove four primitive-input fallback and one off-frame source mismatch; next implement without scope reduction.

Status-only turn is no progress;1457source/metadata/protected hashes revalidate. Seven actual native/browser cases fail
first. Namespace-safe tree lookup, base-local flags and CSS/UTF-8/BOM ID decoding fix content disappearance and rejected
valid filters. Original mixed-chain pixels contradict normative whole-chain invalidation; cached detached1x1Canvas
skip/discard/unavailable profiling retains ownership denial/caps and finally clears pixels. Permanent24cases/864pixels/
10296disposed cells,256/257list bounds,17profile/native tests and types pass. Preserve quoted fixture HTML/inline-layout
failures and measured shadow-tree isolation. Full frozen-source verification follows; allten original gates/full
feature/fidelity/native/capability/consumer/review remain open. No owner-plan, consumer/service/daemon, version/push/
publication change. Receipts:mermaid-local-filter.5KHJ9j/.

## October 6 ZenUML rejection lifetime continuation

Final source is verified: health96743 independently matches53/53gates (root4087/42steps, Exomux559, web63, workers54,
87benchmarks). Both complete compilers pass55fixtures/all38IDs/every original oracle; new71case SDK parity, zero
rejection retention, actual worker abort/disposal/30s timeout, cache and exact URL ownership/CSP checks pass. Fonts,
counters/five types/seven peers/665focused pass. All1457 frozen/protected hashes match; every handle terminal/reaped.
Format1585/lint/generator reproduction/inventory/package/release676files7.72MiB pass; desktop899282bytes is unchanged.
Preserve initial async-CSP and borrowed-fetch test failures and deliberate old-source cancellations. Independent
upstream sequence pixels prove its missing #drop-shadow note is identity; later mixed-chain pixels above supersede the
whole-chain assumption. Every remaining original feature/fidelity/native/capability/consumer/review requirement and ten
gates remain open; no owner-plan, consumer/services/daemon, version/push/publication change.

The preceding status-only turn is no progress; all1452 handoff/protected hashes revalidate. Private CDP proves the SDK
retains1101 rejection errors despite intervening valid parses. Full SDK worker loading fails on localStorage; no global
shim is used. Bundle its three exact generated grammar files and pinned ANTLR runtime with hash-verified provenance and
full MIT/BSD notices. Disposable parser workers, ten successful source entries, abort/disposal/timeout and unconditional
cleanup avoid persistent rejected state; SVG rendering stays upstream-owned. Initial scratch audit fails from early CDP
detach; corrected actual factory audit proves20rejections add no SDK errors and all21workers close. Four new actual
parser tests plus six factory tests pass. Permanent actual SDK parity/paused-worker lifecycle and full frozen-source
verification follow. All ten original gates remain open; owner plans, consumer/services/daemon/publication unchanged.
Receipts: mermaid-zenuml-lifetime.AtvgZi/.

## October 6 documented ZenUML and root viewport continuation

Verified corrected handoff: independent health20044 audit matches53/53 gates (root4082/42steps, Exomux559, web63,
workers54/87benchmarks). Both complete compilers pass55examples/38IDs/38negative+native recoveries and every original
oracle;168flex compiles/337snapshots, six root-clip pixels and SDK ownership realms pass. Fonts/counters/fourtypes/
16-filelint/sevenpeers/660focused pass; every handle is terminal/reaped. All1452 handoff/protected hashes match. One
auto-normalized linked noble dependency declaration is proven by exact old checksum reconstruction; no resolution record
changes. Final format1580/package/release674files7.46MiB/inventory pass; desktop899282bytes is byte-identical. First
three-line reconstruction and prose-format checks fail; corrected exact checks pass. Next audit published SDK Errors
retention and every remaining original feature/fidelity/native/capability/consumer/review item. Allten gates remain
open; no owner-plan, consumer/service/daemon, version, push or publication change.

Initial frozen broad compilers fail on SDK-injected legacy viewer CSS; deliberately cancel/reap only the known-invalid
owned health run (44711/143). A new next-family counter regression fails first. Exact newly observed SDK stylesheet
SHA-256 cleanup preserves borrowed/host/same-sized unrelated styles and all existing CSS budgets, with lazy pure hashing
for insecure HTTP. Both strengthened actual ZenUML tests pass; fresh browser ownership tests and corrected complete
refrozen verification follow. Initial green partial results and 1,451-input freeze do not establish final verification.

Lazy default registration now includes the pinned ZenUML descriptor/core; actual public upstream grammar validation
replaces the plugin's no-op without constructing React/portal DOM. Malformed bodies fail first. All sixteen exact pinned
doc examples join the original catalogue and retain disposed JSON/native scenes; early 38-family grammar/recovery and
text/clip checks pass. Original browser paint proves the reply comment is clipped by upstream. Reproduce/fix missing
root viewport constraints with cleanup, rotated/meet/visible checks and an original-pixel oracle; preserve full text,
363.5x457 bounds and all old oracles. Common accessibility metadata also fails first and uses the existing inert gap
adapter. Metadata/fresh frozen complete verification follows; all original full-standard/consumer/review gates remain
open. No owner-plan, service/consumer/daemon, push or publication change. Receipts: mermaid-zenuml.5ZJUTD/.

## October 6 family grammar and portable parser diagnostics

Final metadata handoff is complete: formatting (1,577 files), scoped diff, package and release dry-run pass. All 1,449
frozen inputs and owner/consumer/download hashes still match. Every owned handle is terminal/reaped. Earlier
pending/failure notes below are revision-specific chronology, not current jobs; all original full-standard requirements
and ten unchecked acceptance gates remain open.

Final frozen-source verification is terminal zero/reaped: health 30897 independently matches all 53 gates (root 4,077/42
steps, Exomux 559, web 63, workers 54; 87 benchmarks). Both complete compiler hosts retain all 39 fixtures/37 IDs and
every original source/AX/remote/pixel/ANSI oracle; the new grammar matrix passes 37 parse rejections, 37 compile
rejections and 37 next-valid native recoveries (browser 311,218/headless 301,376 cells). Fonts/counters/four script
types, five-file lint, strict inventory, dry-run and 635 focused tests/ten steps pass. All 1,449 frozen inputs and
owner/consumer/download hashes match; desktop remains 899,282 bytes under the unchanged 900,000 ceiling. Initial
metadata command uses an unsupported --include flag; preserve that failure and rerun the actual strict health inventory
command, which passes. Nothing is pushed/published or switched in previews.

The documented-family audit finds ZenUML missing from the default registry despite its pinned syntax document. Do not
close the first acceptance gate merely because every built-in ID is covered. An isolated no-lock prototype registers
@mermaid-js/mermaid-zenuml@1.0.1 (metadata MIT, Mermaid ^10/^11/^12 peer support); the resulting local bundle is
8,875,236 bytes, below the unchanged 32 MiB ceiling, and all sixteen pinned ZenUML examples compile into JSON/native
path/text scenes. Case seven reports native text outside measured bounds. This is prototype evidence, not library or
consumer integration or fidelity approval. Next integrate the extension, prove valid/invalid/native/semantic/resource/
lifecycle behavior and resolve the warning, alongside every remaining original feature/fidelity/width/shaping/
capability/consumer/review requirement. All ten original gates remain open. Final metadata/format/hash checks follow.

The preceding status-only goal turn made no progress. Revalidate and finish the width continuation: all 1,447 frozen
inputs and owner/consumer/download hashes match. Both complete compilers, fonts/counters/four types and seven pinned
peer scenarios pass. Focused first run is 632 plus a Chromium GPU-startup crash; unchanged-source retry is 633/ten
steps. Actual health 90805 exits zero/reaped: independent audit matches all 53 gates, root 4,075/42 steps, Exomux 559,
web 63, workers 54 and 87 benchmarks. Desktop remains 899,282 bytes. Width receipts: mermaid-width.TV0k7K/.

A pinned sweep covers 32 syntax documents/521 fences: 520 compile; one external image fails decode under default
resource denial and 27 cases report icon/filter diagnostics. Initial size reporting uses nonexistent width/height fields
(null); correct the scratch probe to columns/rows and do not call successful compilation fidelity evidence.

Fifteen parsers lose useful errors because Playwright serializes their cyclic/deep Error parse results. Both permanent
regressions fail first (zero pass/two fail). The owned headless page now wraps engine operations and transports fresh
Errors with data-only diagnostic fields: four-level lookup, branded native DOMException access, no custom getters/
coercion/cause/result graph, visible control/surrogate escapes, 8,192 message/80 name UTF-16 limits including
truncation. Direct browser errors remain upstream-owned. All 37 proper-header malformed body/context cases check
original diagnostics and next-valid visible JSON/native recovery; timeline explicitly preserves upstream's
missing-period TypeError. Replace generic header/metadata-only candidates, not the upstream parser. Both complete
conformance hosts run this matrix.

Initial ten new/existing transport tests pass; final two tests also pass with CR/name control, revoked-proxy and native
DOMException guards. One multi-file note patch fails atomically on a wrapped documentation anchor; correct the anchor.
Regenerate metadata and perform fresh complete frozen-source verification next. Keep all ten original acceptance gates,
full feature/fidelity, host width/shaping/capabilities, consumer and human review open. No owner-plan, consumer/service/
daemon, version, push or publication changes. New receipts: projects/.scratch/mermaid-grammar.X7nIhC/.

## October 6 complete default scalar width continuation

The previous goal turn is verified implementation progress. Revalidate all 1,445 prior source hashes and owner/consumer
hashes before editing. Four new regressions genuinely fail first: complete scalar policy, missed wide symbols/scripts,
over-wide block holes/symbols and mounted wide followers. Generate a reviewed offline 130-range assigned W/F projection,
sharing a private decoder/lookup with the zero projection. Exhaustive comparison of all 1,112,064 Unicode scalars
matches the pinned narrow policy with only 26 RI two-cell and five modifier zero-cell explicit exceptions. The old
66,364 raw policy differences become exactly those 31 documented scalar-tailoring differences. This is not complete
font/variation shaping or host-profile selection.

First focused run is 49/ten steps plus one new test that wrongly expects no padding when clipping a wide half. Preserve
the established one-space crop contract and test widths zero/one/two explicitly; corrected broader native/layout checks
pass 245/ten steps. Existing official-data checks, seven-file lint, stable inventory and early release pass. Add three
wide captions to actual disposed SVG/HTML fixtures without removing any original caption or raw/source/remote/ANSI/
pixel oracle; browser guards now require 28 graphemes/eighteen wide glyphs. Default rebuild is 899,282 bytes under the
unchanged 900,000 ceiling; source/package metadata is regenerated. Complete frozen-source compiler/font/counter/
focused/health verification follows. All ten original full-standard gates, host width/shaping/capability, every family/
fidelity/negative-grammar/consumer/review requirement remain open. No owner-plan, consumer/service/daemon, version, push
or publication changes. Receipts: projects/.scratch/mermaid-width.TV0k7K/.

## October 6 2026 — Native input and authored cell boundaries

Final corrected native-boundary verification is terminal zero/reaped: independently audited health 78707 matches all 53
expected/actual/unique gates (4,071 root/42 steps, Exomux 559, web 63, workers 54; 87 benchmarks, zero failures).
Complete browser/headless/font/counter hosts, four script types, sixteen-file lint, 629 focused tests/ten steps and
seven actual pinned private peer scenarios pass. Both hosts retain all 39 fixtures/37 IDs, original source/remote/
pixel/AX oracles and 122,880 additional addressed ANSI-cell/style comparisons. All 1,445 frozen inputs and owner/
consumer/download hashes match. Every owned handle is terminal/reaped. Default desktop is 898,777 bytes under the
unchanged 900,000 ceiling. Earlier failure/pending notes below are revision-specific chronology, not current jobs.

This completes the bounded native input/cell-transport continuation, not the full standard. Keep all ten original gates
open. The read-only scalar audit finds 8,495 assigned wide scalars measured narrow by legacy display helpers, alongside
separate ambiguous/neutral/unassigned and emoji-tailoring policy differences; its 66,364 total differences are not a
claim of 66,364 shaping bugs. Next complete host-selectable width/shaping/capability behavior and feature-by-feature
family/negative-grammar evidence, retaining every fidelity, consumer and maintainer-review requirement. No owner-plan,
consumer/service switch, live daemon, version bump, push or publication. Receipts:
projects/.scratch/mermaid-native-labels.uWZnyh/.

The new actual Mermaid ANSI-cell/style oracle exposes combined-SGR bold leakage in both complete hosts, despite 628
focused tests/ten steps and green fonts/counters/types/seven pinned peer scenarios. Preserve strict original cell/style
comparisons and add an independently failing combined-attribute matrix. Shared atomic SGR parsing permits reset elision
only for complete color-only prefixes; channels/colon groups never become attributes. Forty-four narrow tests pass.
Purposefully cancel only verified owned health PGID 2939637 for this known invalid revision (85026/143), not a timeout
or full-health receipt. All first jobs are terminal/reaped. Regenerate, freeze corrected source and repeat every
complete check; all original full-standard/consumer/review requirements remain open.

After status-only no progress, revalidate frozen inputs/owner-consumer hashes. Prior corrected health is independently
51/53 (API inventory plus intrinsic tab), not green; complete hosts and 490 focused tests pass. Preserve the historical
eight-column layout expectation by normalizing authoring tabs, not reverting raw zero-width controls. Regenerate two new
stable symbols; 112 layout/API checks pass. Reproduce both UTF-16 and both ANSI sink failures before changing them. One
pending high surrogate and explicit EOF flush retain complete input across writes/resize; cursor-addressed Unicode cells
preserve leading marks/separate emoji/wide followers while printable ASCII stays compact. Mounted independent
TextObjects and 231 focused native/layout tests pass. Add actual sink-path oracles to disposed Mermaid fixtures without
dropping original raw/source/remote/pixel checks. Final complete verification follows; desktop remains 898,553 bytes
under unchanged limit. All original gates and full width/shaping/capabilities/family/fidelity/consumer/review work
remain open; no owner-plan, service/daemon, consumer switch, publication, version or push.

## October 6 2026 — Native zero-width and long-label retention

Initial complete compiler hosts, font/counter hosts, four script types and thirteen-file lint finish zero/reaped. Keep
full catalogues and original source/AX/pixel oracles: eight terminal diagrams/178 marked/61,440 original and remote
cells; browser adds long clusters (22 graphemes/twelve wide) across 22,720 remote cells/twenty frames. Focused 92400 is
488/ten steps plus one historical zero-control expectation. Audit every immutable fixture; exactly old CRLF and new
zero-control cases differ. Explicit old/new offsets/bytes and independent control/source tests pass all six narrow wrap
tests, without changing the golden file. Purposefully cancel/reap only owned initial health group 2886916 for the known
regression (79501/143), not a timeout or finished gate result. Production unchanged; corrected-source freeze and fresh
final checks follow. All earlier jobs are terminal; all original full-standard gates remain open.

Revalidate previous final-source/consumer/owner hashes after the status-only no-progress turn. Four new regressions
first fail. Shared display zeros use a 379-range projection of complete pinned assignment/width data, checked offline
and compared across every scalar. Text-free boundary/width cursors preserve accepted 65,536-unit glyphs without growing
rescans, including insert mode; main/alternate/history share explicit extra-text ledgers and whole-cluster refusal. The
original cap test now retains all 64 accents and checks U+FFFD overflow, not the old truncation. A follow-up audit
requires the first positive width and one bounded held zero prefix before a visible spacing mark. The final narrow
selection passes 132/ten steps, including official corpus, budget/accounting/copy tests. Real disposed SVG/HTML captions
add long narrow/wide clusters; complete hosts/focused/health/source freeze follow. Direct UTF-16 split-surrogate and
zero-prefix ANSI-padding seams still reproduce, and full width/shaping/family/fidelity/consumer/review plus all ten
original gates remain open. No consumer/service/owner-plan/publication change. Receipts:
projects/.scratch/mermaid-native-labels.uWZnyh/.

## October 6 2026 — Explicit negotiated remote cells

Final metadata handoff passes formatting (1,565 files), scoped diff and package/release checks; all frozen source and
owner/consumer/download hashes still match. Every owned handle is terminal/reaped. Pending notes below are chronology,
not remaining work on this remote slice; all original full-standard requirements remain open.

Final verified handoff: whole-health 74548 exits zero/reaped, with independently matched 53/53 named gates, 4,043 root/
42 steps, Exomux 559, web 63, workers 54/87 benchmarks. Final complete browser/headless/fonts/counters, 466 focused/ten
steps, ten-file lint/four script types and seven actual pinned private peer scenarios pass on all 1,437 matching frozen
inputs. Both compilers retain 39 fixtures/37 IDs and original source/AX/fidelity checks; remote transport compares
61,440 nested-terminal source cells and 22,720 browser cells before original pixel oracles. Owner plans,
consumer/downloads and private services are unchanged; default desktop remains 896,082 bytes. Every owned handle is
terminal/reaped. Older failures/pending notes are chronology. All ten original full-standard gates remain open; next fix
native standalone zero-width/cap loss alongside remaining family/fidelity/consumer/review work. Final format/metadata
handoff follows prose reconciliation. No push, version bump or publication.

Latest source adds v1 same-style/cross-row lone-surrogate run splitting: a genuine failing test now passes, and an
actual old client proves full/delta/coalesced/resize/resync/reconnect without merged cells. All 24 codec/flow tests and
seven pinned private peer scenarios pass. Explicit limits typing fixes JSR's unrelaxed slow-type gate; dry-run/ten-file
lint pass. First health is independently 51/53 (implicit-v1 fixture plus slow type); preserve its v1/style oracle with
explicit v1 options. Corrected health is 52/53: all 4,042 root/42 steps, other suites and 87 benchmarks pass, but
release had already loaded the untyped constant. Pre-surrogate typed-source compiler/font/counter/465-focused/lint/type
checks pass on 1,437 matching inputs. Final-source generation/freeze/verification follows; all earlier jobs are
terminal/reaped. Current-source audit still exposes standalone zero-width and >16-unit terminal loss despite exact
remote strings; every original acceptance/family/fidelity/consumer/review requirement stays open.

Revalidate after the status-only turn: six failures still reproduce. Generic experimental remote codec v2 now retains
explicit UTF-16 cell lengths/empty followers, length-prefixes checksum fields and distinguishes stale bases from corrupt
results. Bounded descriptor-only validation requests resync without getters/partial mutation; flow owns immutable
snapshots, validates windows/ACKs and clears pending state. Exact scalar-only v1 is selected from the existing ready
handshake when v2 capability is absent; compound/empty v1 cells reject before emission/queuing. All 23 focused tests
pass, including ten new version/limits/ownership/random-chain tests. Six actual clean pinned old/new private TCP peer
scenarios pass both directions, reconnect/resync/fallback and mandatory rejection before frames. Real disposed Mermaid
fixtures now cross JSON full/delta before original source-cell/ANSI/native/browser pixel checks.

API/budget/reference and pre-1.0 migration notes are regenerated. Complete compiler/font/counter/focused/health runs on
frozen final source remain pending; all ten original standard gates and remaining family/fidelity/consumer/review/
width/terminal-cap work stay open. No live daemon, consumer/service switch, owner-plan edit, push or publication.
Receipts: projects/.scratch/mermaid-remote.su1UT5/.

## October 5 2026 — Pinned grapheme transport continuation

Final corrected health exits zero, with all 53 independently matched gates: root 4,026/42 steps, Exomux 559, web 63,
workers 54 and 87 benchmarks. Corrected complete browser/headless, fonts/counters and 410 focused tests/ten steps pass;
all 1,432 final inputs plus consumer/download/owner hashes match. Every owned handle is terminal/reaped. Older pending
notes are chronology. The original golden is preserved, with exactly one explicit CRLF semantic correction/pre-1.0 note.
Default build is 896,082 bytes; no consumer/preview/publication change. Remote boundary/skew, standalone zero-width
marks, terminal cap and every original full-standard/family/fidelity/consumer/review gate remain open.

First complete compiler/font/counter/type and 405 focused tests/ten steps finish zero on 1,432 matching inputs. Full
health finishes 52/53: only one historical CRLF crop expectation fails (4,025 root/42 steps, Exomux 559/web 63/workers
54/87 benchmarks otherwise pass). Preserve the original twelve-case golden; explicitly pin its old dangling CR and the
corrected output for exactly one case, add boundary-width checks/pre-1.0 notes. Nine narrow checks pass. Production is
unchanged after the first freeze; corrected broad verification is pending. Remote audit retains six failures and
explicit-boundary ambiguity; standalone virama/ZWNJ widths and >16-unit terminal clusters also remain unfinished.

Connect shared render helpers to the existing Unicode 17 segmenter; four regressions first fail, then pass the full
766-case corpus in three ANSI/plain forms plus widths/crops/mounted cells. Five terminal failures drive incremental
joining and width/cursor/follower/REP/insert/wrap repair; a sixth edge fixture fixes DECAWM-off lookup and whole
clipping. Actual compiled keycaps expose the compositor's ASCII-base follower loss, now fixed with a pure overlay
regression. Focused checks pass 140 tests/ten steps; eight disposed diagrams compare 61,440 source cells/170 decorated
cells. Final complete-host/health/API/budget verification remains pending. Existing sixteen-unit terminal cap, full
width policy, remote version/boundary work and all original full-standard gates remain open. No
consumer/service/owner-plan/ publication change. Receipts: projects/.scratch/mermaid-graphemes.OclEF9/.

## October 5 2026 — Browser atomic wide spans (verified partial capability)

Final whole-health 6022 finishes zero/reaped with all 53 configured gates independently matched, 4,015 root/42 steps,
559 Exomux, 63 web, 54 workers and 87 benchmarks. All 1,430 frozen inputs match after generation. Complete compiler/
font/counter/focused/lint/type jobs are terminal/reaped, not inferred from interim logs. Earlier pending notes below are
chronology. Next fix full grapheme segmentation and explicit remote boundaries with old/new compatibility, while keeping
all ten original full-standard gates and other fidelity/family/consumer/review requirements open. Default artifact is
896,153 bytes under the unchanged ceiling; consumer/download/owner plans/private services are unchanged. Final
format/metadata handoff follows prose reconciliation. No push, bump or release.

Both complete compiler hosts finish zero/reaped on 1,430 frozen inputs: full 39-fixture/37-ID catalogues, 137 semantic
scenes/548+16 snapshots per surface, eight nested-terminal diagrams/151 cells and two disposed Unicode diagrams/ten real
browser frames. Fonts/counters, seven-file lint/types and 307 focused tests/ten steps pass. Whole-health 6022 is still
live. Read-only audits independently preserve the next remote boundary/version-skew and broader UAX #29 label
segmentation failures (long combining/Indic/Hangul). Current default artifact is 896,153 bytes under the unchanged
900,000 ceiling; consumer/download/owner plans and services stay unchanged. All original standard gates remain open.

Revalidate the status-only turn and take forward the reproduced glyph/follower loss. Browser source retention and dirty
pair closure paint whole wide glyphs, backgrounds and both decorations; replacement/resize clear old tails while
ordinary blanks/missing cells/narrow overhang remain clipped. Actual TextObject initially fails on ANSI-styled empty
markers; inspecting its frame drives the production correction. All 23 focused tests pass. Real Canvas2D passes 45
cases/405 exact repaint comparisons, 2,044 independent follower pixels and 24 TextObject frames at DPR 1/1.5/2. Actual
Unicode Mermaid/compiler/disposed Markdown transport and broad frozen-source verification are pending. Keep remote
Unicode/version-skew and all original full-standard requirements open. No consumer/private service/owner-plan/release
change. Receipts: projects/.scratch/mermaid-wide-spans.wQX5f0/.

Actual Unicode Mermaid labels expose a second genuine production defect in styled text: an ASCII shortcut splits the
letter and combining accent. Correct it without weakening the existing mounted decoration assertion. All 36 focused
tests/ten steps and eight actual disposed diagrams now pass (32 snapshots per surface/sixteen marked per surface, 151
nested terminal cells). Final complete hosts and whole-health remain pending on the corrected source.

## October 5 2026 — Nested terminal decoration transport

Final-source verification passes all 53 independently matched health gates (4,007 root/42 steps, 559 Exomux, 63 web, 54
workers/87 benchmarks), 428 focused/API tests, eight-file lint/types, both complete 39-fixture/37-ID compiler hosts, six
real disposed nested-terminal diagrams/112 marked cells and font/counter hosts. All 1,428 frozen inputs match and all
handles are terminal/reaped. Final formatting/scoped diff checks pass. Earlier pending notes below are chronology. Next
actual gaps are browser wide-span/dirty-tail loss and remote run codec grapheme/follower loss; all original
full-standard gates and complete decorated geometry remain open. Default artifact/consumer/downloads/owner plans and
private services are unchanged, with no publication.

The status-only turn makes no goal progress; revalidate and fix the reproduced controller/component/Exomux style loss.
Atomic typed SGR preserves RGB-zero colors, faint/italic, underline style/ink, overline/strike/inverse and ordered
resets. Palette/caches retain decoration identity; inverse resolves actual ground without reversing explicit ink,
cursor/dim preserves typography, and ordinary Exomux cells keep their numeric cache fast path. Nine new tests plus
existing terminal checks pass 95; mounted fake-client Exomux/app/resize passes 105. Actual-diagram disposed
compiler/native terminal probes are added, with broad final-source checks pending. No protocol shape, daemon, consumer,
private service, owner-plan, push or publication changes. Full-standard acceptance stays open. Receipts:
projects/.scratch/mermaid-terminal-styles.NTBQp0/.

Actual-browser nested mounting exposes the offscreen surface's Deno handle default; supply inert I/O and fix its
color-only reader's atomic colon/SGR58 consumption. Correct fixture wiring to the prepared Markdown style adapter; six
disposed real diagrams preserve 112 styled cells. Two more unit cases pass; final focused/API tests pass 428 with
eight-file lint/types and 1,428 frozen inputs. Complete hosts/whole-health still run. Independent twenty-case xterm
attribute comparison passes. A fresh actual Canvas2D audit proves 界/🌈 second-cell glyph and underline loss, the next
required span/dirty-tail step. No consumer/download/owner-plan hashes change and no original acceptance gate closes.

## October 5 2026 — Extended decorated-text transport (verified partial capability)

Revalidate after a status-only no-progress turn. Preserve independent thirty-case original style/ink pixels and the
initial clipped HTML overline audit; inset its positive fixture. ANSI controls genuinely lose colon underline styles,
clear prior attributes on zero RGB channels and reorder mixed resets. Implement shared atomic color decoding, sequential
canonicalization, native/Markdown separate underline ink/five styles and solid same-ink overline; browser painting uses
bounded cell geometry and continuous dirty-range phase. Exact CSS geometry, layers, separate strike/ overline paint,
filtered/grouped/transparent decoration ink, wide browser spans and host capability parity remain open. Initial mounted
assertions assumed the former RGB bug removed host backgrounds; compare glyph typography while retaining that
background. A TextObject erase is not a plain repaint; replace its style through the live Signal instead. Fifteen
focused integration tests pass; final corrected-source selection passes 329 tests and twelve-file lint/types. Both
complete compiler catalogues, 135 actual/115 direct AX trees, 540+12 snapshots per surface and font/counter hosts pass.
Fresh whole-health finishes all 53 independently matched gates (3,996 root/42 steps, 558 Exomux, 63 web, 54 workers/ 87
benchmarks), with all 1,426 frozen inputs matching and every handle terminal/reaped. The isolated terminal-host audit
still drops decorations and glyph color/bold; its typed SGR/component/remote fix is the concrete next step. All original
full-standard gates remain open. Consumer/preview/publication unchanged.

## October 5 2026 — Decorated text continuation (verified partial capability)

Implement bounded decorating-box descriptors in portable scenes and conventional native/Markdown underline/strike flags;
clear lower-cell typography when foreground glyphs replace it. Preserve source-proved SVG decorating fill/stroke versus
HTML CSS color, captured use/marker descriptors, and cell-center text clipping. The shared browser sink now paints/
resets italic/underline/strike SGR, including whitespace and font-aware measurements. All 322 focused/API tests,
seventeen original-pixel cases/five guards/nine real canvas samples and six actual class/flow cases pass. Both hosts add
twelve disposed decoration-style snapshots per surface. Both complete compiler catalogues finish zero with all 39
fixtures/37 IDs and 135 actual/115 direct AX trees. Font/counter hosts and fifteen-file lint pass. Fresh
corrected-source whole-health finishes all 53 gates (3,989 root/42 steps, 558 Exomux, 63 web, 54 workers/87 benchmarks);
all 1,424 frozen inputs match and all handles are terminal/reaped. The compiler-stage original audit explains SVG
italic: inner spans explicitly override their parent with normal, and capture matches those leaves. Do not invent
inherited italic. Complete decorated paint and all ten full-standard gates remain open; previews and publication are
unchanged. Receipts: projects/.scratch/mermaid-text-decoration.nNMyH3/.

The initial lint run refuses one test-only type import. Correct it, pass fifteen-file lint, freeze all 1,424 inputs
again and renew final-source verification. Normal health generation rebuilds the local default desktop to 893,476 bytes,
below its unchanged 900,000 budget. Consumer/PDF/Markdown/owner-plan hashes stay unchanged; there is no preview
replacement, push or publication.

## October 5 2026 — Source configuration preservation and class-style audit

Use official upstream preflight/effective sanitized config to preserve empty-plural themeCSS through front matter and
init/initialize directives. Only changed CSS becomes a bounded escaped owned directive; original returned source, other
settings and host secure-key additions remain intact. Independent original/native text now agrees at 249:inside for
host/front-matter/directive paths. Both complete catalogues pass 39 fixtures/37 IDs, 23 source-config cases, 129 actual/
115 direct AX trees and 516 disposed snapshots per surface. Font/counter hosts, 292 focused tests and lint/types pass;
all 1,419 frozen inputs match. Fresh whole-health finishes all 53 gates (3,980 root/42 steps, 558 Exomux, 63 web, 54
workers). A separate read-only audit compiles 38 pinned class-doc examples with no diagnostics, not full per-feature
visual parity. Original-browser pixels then prove native drops static-class/HTML/SVG flow underlines without a
diagnostic; decorated-text transport and the observed SVG-label italic discrepancy are required next. Preserve initial
lookup/title failures and upstream CSS filtering. All ten full-standard gates remain open; previews/publication are
unchanged. Receipts: projects/.scratch/mermaid-source-config.Gvo0q9/.

## October 5 2026 — Native counter metadata and inherited shaping

Wire the counter ledger/formatter into bounded original-cascade native/semantic capture. Seventeen original/native/
restored/real-companion cases and ten metadata guards pass on the preceding focused revision, with 286 focused/API
tests. Preserve empty plural themeCSS metadata before upstream CSSOM serialization; original/native 249:inside now
agree. Pinned upstream intentionally filters custom-style at-rules; preserve that negative engine fixture rather than
restoring a filtered rule. Raw SVG custom styles remain positive. Complete compiler runs expose a quote-layout
regressions; owned first-layer suppression must retain matching inherited font features and sizes. Independent trials
preserve both originals; four new actual/direct cases cover inherited/distinct features, distinct size and important
layers. Current 106 actual/115 direct AX trees, 424 disposed Markdown/424 flex snapshots, counter/font hosts, 286
focused tests and lint/types pass on 1,416 matching inputs. Both complete catalogues finish all 39 fixtures/37 IDs.
Fresh whole-health finishes all 53 gates (3,974 root/42 steps, 558 Exomux, 63 web, 54 workers); all inputs match
afterwards. Receipts: projects/.scratch/mermaid-layout-regression.krk2nJ/. A next original audit preserves source-config
plural loss: host 249:inside is fixed, front matter/directives still read 9:inside. Remaining source
configuration/styles/ provenance/profiles and all original full-standard gates remain open. Previews are unchanged;
nothing is published.

## October 5 2026 — Counter formatting foundation

Continuation: add bounded read-only counter inheritance/flattened host capture. All 35 original AX-text cases match in
both default legacy and explicitly enabled CSS-accounting/reversed profiles; 26 guards retain markup, selection/focus,
quotas/recovery, shadow/slot and cross-Window safety. Preserve and fix the three initial list/display:contents errors.
Implement seven previously missing Chromium legacy styles; the formatter matrix now matches 2,670 original outputs plus
two oversized refusals across 76 styles/twelve content cases. All 276 focused/API/contract tests pass. Final full health
passes all 53 gates (3,966 root/42 steps, 558 Exomux, 63 web, 54 workers), with both compiler/font hosts and 1,389
matching frozen inputs in projects/.scratch/mermaid-counter-context-final.p02YAA/. The ledger is not integrated into
native capture; original content/cascade/plural metadata, complex/anonymous systems and every original full-standard
requirement remain open. No consumer, preview or publication change.

Implement bounded inert formatting for all seven generic counter systems, range/sign/grapheme padding, inherited
descriptors/cycles and supplied nested counter functions/alternatives. Eight pure tests pass; independent original
Chromium comparison matches 2,425 outputs and confirms two oversized refusals across 69 style names/twelve content
cases. The initial 84 differences correct normative CJK range and measured Chromium defaults, without normalizing AX.
Preserve the newly exposed empty-separator serialization loss (original 249 versus computed-only 9). Counter-state/
cascade/plural metadata and remaining complex styles are not integrated yet; native diagnostics and all full-standard
gates remain open. That formatting-only revision's final whole-health rerun passed all 53 gates (3,958 root/42 steps) on
1,385 matching input hashes; the newer state continuation has separate verification above. Preview/publication are
unchanged.

## October 5 2026 — External quotation context

The preserved outside no-open-quote failure now matches original browser text. Read-only flattened order captures
incoming per-side depths, containment inheritance/isolation, hidden/nonbox exclusions, marker tokens and shadow/slot
order. Fix tree-scoped suppression and cross-Window checks; protect authored host attributes. Twenty-eight independent
AX-text/native cases and seventeen cleanup/quota/recovery guards pass. Both compiler/font hosts, 243 focused/API tests
and all 53 health gates pass (3,950 root/42 steps, 558 Exomux, 63 web, 54 workers) with all 1,381 input hashes matching.
Original/companion structure remains independently checked in the separate 85 actual/94 direct AX-tree suite. A renewed
actual-engine counter audit measures source 5:inside versus native inside with a diagnostic; complete counter capture
next. Other host profiles, inaccessible closed context, full marker ink and every original full-standard gate remain
required. No consumer or preview rebuild, publication or owner-plan change. Details and receipts are in task 050.

## October 5 2026 — Quotation keywords, host data and generic serif fidelity

Generated quote keywords now retain source-order nesting, silent/hidden depth, explicit pairs and visual/semantic
alternatives through native measurement. Replace CLDR-only predictions with a desktop-Chromium profile generated from
pinned ICU sources/filter/build; preserve excluded aliases, filtered parents and removed synthetic locales. Original AX
matches all 930 locale/alias/default cases, including the expanded Arabic failure. Inherit a matching owner font family
to preserve language-dependent generic serif provenance; direct Chinese geometry is exact without wider tolerances. Both
compiler catalogues/all 37 IDs, 85 actual/94 direct AX cases, 340 disposed Markdown/340 flex semantic snapshots per
compiler and 222 focused/API tests pass. Both font hosts and all 53 full health gates pass: 3,949 root/42 steps, 558
Exomux, 63 web and 54 worker tests, with all 1,379 source/config/test/API hashes matching. A next actual AX audit
reproduces outside no-open-quote context yielding silently wrong local-depth punctuation despite equal geometry;
implement bounded host-context handling next. Other browser/mobile profiles, counters and all original full-standard
gates remain open. No consumer migration, preview refresh, push, publication or owner-plan edit.

## October 5 2026 — Default desktop animations and overlapping glass

Tasks 052/053 are complete in the portable default desktop and re-vendored into tech-stack: Exomux's existing surface
engine supplies styled lifecycle/focus/taskbar effects, persisted speed/effect Settings and off/reduced-motion/resize
cleanup without delaying state or input. Shared shellCellImpression preserves Exomux's blank/shade/ordinary-ink
convention; immutable prepaint sampling fixes wallpaper-only glass and recursively blends lower windows without
duplicating glyphs/copy text. Default/HTTP/HTTPS actual browsers each check 32 independent overlap colors alongside
transitions/off persistence/reduced motion. Forty-two focused and 15 consumer source/export tests, all routes/history,
243 scroll samples, eight resize frames/47,134 cells, copy/prefix/pinned TLS pass. Broad suites pass 3,940 root/42
steps, 558 Exomux, 63 web and 54 workers. Initial combined health is 52/53 due only to the missing generated
stable-symbol entry; record that addition, then all 49 non-suite gates and 25 API/budget tests pass on unchanged
production source. All 16 final hashes match. Keep the bundle ceiling at 900,000; reuse existing Unicode width logic to
bring the artifact to 892,885 bytes. Plans/report exports/private service PIDs remain intact; no publication or
live-daemon changes. Full-Mermaid task 050 and owner GPU/theme/hardware visual review remain separate unfinished work.

## October 4 2026 — Shared desktop UX and report menu

Task 051 is implemented in the portable default desktop and consumed by tech-stack: slower/version-migrated drift,
native centered maximum degauss modal, focus before client actions, selection-safe release links and HTTP context-copy,
default generator noise with deliberate mic switching, and Small/Graffiti/Standard FIGlet generator. Small opening
banners retain one-title/width fallback behavior. Consumer menus contain all fifteen products and branded offline
HTML/PDF/complete-Markdown exports, with exact 1920/1280 pixel policies including unchanged-grid crossings and safe
fullscreen restore geometry. Fifty-nine focused document/desktop tests, default-browser real clipboard/noise checks,
eleven consumer verification tests, actual UX/routes, 243 scroll snapshots, eight resize frames/47,134 cells and all
three formats under Pages-prefix routing pass. Final frozen-source health passes all 53 gates: 3,927 root/42 steps, 558
exomux, 63 web, 54 worker; all 22 hashes match. The initial obsolete-height failures remain in the earlier log. Preview
stays live, PDF/complete-Markdown bytes are unchanged, user-owned plans are preserved and nothing is published.
Full-Mermaid task 050, hardware/theme/shader visual review and library release remain separate unfinished work.

## October 4 2026 — CSS-generated labels and final verification

Bounded literal/attr() capture now preserves styled generated HTML/MathML text in native cells and semantic content,
with measured source geometry, safe hidden staging and owned cleanup. Preserve exact root stylesheet text across
HTML-to-SVG serialization without restoring upstream sanitization. Eleven actual/direct fixtures and fifteen safety
guards plus three stylesheet guards pass without probe-only URL requests. Source/companion AX checks 55 actual/63 direct
trees; four exact Chromium source discrepancies are separately checked against correct companion text. Final
verification passes 178 focused tests, both full compiler/font hosts and all 53 health gates on 111 unchanged hashes
(3,918 root/41 steps, 558 exomux, 63 web, 54 worker). Disposed transport, every-row scrolling, native viewer and resize
pixel checks pass. Fresh live resize revalidation also passes eight full-desktop frames/47,134 cells and sixteen DPR 1/2
presenter frames/94,268 cells and pixels. Next reproduced required gaps are counters, quote keywords and alternative
content; all ten original full-standard gates remain open. The working bounded-renderer preview stays live and
unchanged; nothing is pushed or published.

## October 4 2026 — Mixed MathML ordering and string quotes

Resume the full-standard goal after the completed chart/resize work. Mixed MathML tokens now retain ordered inert
`#text` leaves through bounded JSON and real DOM text children, rather than concatenating parent text ahead of child
elements or introducing shaping-changing wrappers. Preserve whitespace-only HTML children within MathML. Native ms uses
authored text/quotes, not obsolete default/lquote/rquote glyphs. Thirteen actual and thirteen direct cases compare
source/companion AX, casing/automatic identifiers, whitespace, native quotes and disposed Markdown/flex transport. Two
pure security/JSON tests and two source quota/recovery checks supplement them. Final frozen verification passes 174
focused tests, seven-file lint/six types, both full engine/font hosts, 1,036 every-row scroll snapshots and sixteen
real-presenter resize/pixel frames. All 98 source hashes match. Initial health's five colour assertions reproduce
NO_COLOR=1; all nineteen affected-file tests pass with colours enabled, then the renewed full health finishes zero: all
53 gates, 3,914 root/41 steps, 558 exomux, 63 web and 54 worker. Next measured gap is CSS-generated label text absent
from native content/paint despite source AX, with no diagnostic. All ten original gates remain open; the preview is
unchanged and nothing is pushed/published.

## October 4 2026 — Tech-stack circuit-chart review

The user asks for a visual pass on tech-stack charts. Baseline browser screenshots expose long support loops, floating
captions and a flattened optional scientific chain. Shared bounded circuit layout now orders optional-only graphs,
aligns consumer/rail pins, centers core axes, shortens unlabelled channels and separates independent services below
horizontal chains. Captions use nearby free rows without erasing other edges; constrained legends retain project names.
Tech-stack's Mermaid/Markdown sources are rebalanced and the private preview rebuilt. Thirty-one focused document/
circuit/scroll tests, site source/artifact/window/mobile/subpath and 229 actual scrolling checks pass. Chart-source
health passes all 53 gates (3,912 root/41 steps, 558 exomux, 63 web, 54 worker). The subsequent browser-growth report
reproduces 1,944 blank cells: shared presenter row widths used a nonreactive size read. A tracked read fixes existing
rows; the rebuilt site passes eight resize frames/47,134 populated cells, and an isolated real presenter passes sixteen
DPR 1/2 frames/94,268 cells and pixels. All 51 renewed final-source gates pass; this is combined proof across the later
small fix, not a single unchanged-source health receipt. Human visual approval and full-standard completion remain open.
No push/publication.

## October 4 2026 — Styled semantic text and referenced names

Measured AX casing now reaches portable semantic content and local references through a shared bounded per-label
resolver. Literal ARIA/title/description values retain authored casing/multiline metadata; hidden roots/descendants and
named references follow independent actual Chromium probes. Explicit MathML casing reaches native text and a validated
MathML-only none override, while default logical operands preserve math-auto. Unhidden definition text follows actual AX
exposure; explicit CSS/ARIA hiding remains enforced. New engine/AX/quota/security regressions pass; 31 actual
diagrams/39 direct SVG subtrees and named generic roles/descriptions have browser-stage proof. Final selection passes
172 tests/87-file lint/three types, font hosts and mounted 1,036-snapshot scroll audit on 98 frozen source files; both
complete compiler catalogues finish zero and health passes all 53 gates (3,908 root/41 steps, 558 exomux, 63 web, 54
worker). The user next requests a visual pass on the tech-stack charts. All original full-standard gates remain open;
the preview was unchanged during this semantic slice and nothing is published.

## October 3 2026 — Caption verification and CSS-transformed labels

Ordinary single dy positioning no longer falsely invokes proportional glyph spacing. Renewed caption-corrected source
passes 169 focused tests, 82-file lint/three types, both full engine catalogues/all 37 IDs/font hosts and all 53 health
gates (3,905 root/558 exomux/63 web/54 worker), with all 96 source hashes unchanged. The every-row disposed scroll audit
passes 1,036 snapshots/12,328 rows. This closes that regression, not the full standard.

Actual themeCSS labels then reproduce wrong casing and fatal SVG Straße → STRASSE expansion. Bounded text-only owned
selection now obtains browser-resolved SVG/HTML Unicode/language/context casing without changing application focus or
selection, copying source URLs/styles/fonts or measuring native geometry in the probe. One HTML pass preserves nested
context. Targeted proof passes 24 raw cases/six refusal-recovery checks, the prior 20 position cases and eight actual
headless labels. Final combined-source verification passes regenerated records/strict inventory, 169 tests/84-file
lint/three types, both complete engines/font hosts and all 53 health gates (3,905 root/558 exomux/63 web/54 worker) on
98 unchanged hashes. Both hosts add 128 disposed casing snapshots; native viewer retains STRASSE/MIXED CASE and forty
120-column rows. A read-only actual Chromium AX audit next proves source-cased portable semantic text differs from
displayed STRASSE. Fix that semantic gap next; all original full-standard gates remain open. The private preview stays
on its existing build; no consumer/push/publication/version change.

## October 3 2026 — Measured SVG text, unfinished broad verification

Portable measured grapheme centers/UTF-16 offsets correct rotated/reflected/vertical/path label geometry, nested styles
and collision density. The actual XY chart shrinks from 601x216 to 100x72 with its vertical label intact. Six pure
regressions pass in 169 focused tests; nineteen independent Range/native cases pass 119 centers/109 painted glyphs and
two bounded refusal/recovery cases. Both hosts pass three actual XY examples/25 glyphs/48 disposed Markdown/flex
snapshots. A separate every-row forward/backward mounted audit passes 1,036 snapshots/12,328 compared rows after
compiler disposal. Broader corrected engine checks remain red on architecture Custom icon-caption paint, despite the
complete catalogue; corrected full health passes all 53 gates (3,905 root/558 exomux/63 web/54 worker) on 96 unchanged
source hashes. Health does not include these failing actual-engine feature probes. All original task 050 gates remain
open. The user explicitly requests and receives restored Tailscale preview, serving the existing bounded-renderer site
without rebuild, consumer switch, push or publication.

## October 3 2026 — Host-space strokes and shape/marker paint order

Portable host-space stroke metrics and separate contour distances preserve non-scaling width/dash phase without
overwriting authored geometry. Computed paint-order shorthand positions expanded marker items between split source
operations under shared source composites and numeric animation targets. Independent paint exposes and fixes non-scaling
strokeWidth marker sizing using measured Chromium RMS-CTM normalization, not a uniform or determinant guess. Four pure
regressions gain a fifth for zero-pathLength solid capture and unchanged pattern bounds. Document Chromium's zero/
percentage calibration differences from SVG2. Fifty-six decoded SVG cases, 42 split-animation samples and two
limit/cleanup/recovery probes pass. Both actual engines cover all 39 examples/all 37 IDs; six style examples retain 806
wide cells and 96 disposed Markdown/flex snapshots per host. Final verification on 92 frozen source files passes 163
focused tests, 62-file lint, three type checks, both font hosts and all 53 health gates: 3,899 root/41 steps, 558
exomux, 63 web and 54 worker tests. All hashes match after health. The first health attempt fails only a stale raw-byte
budget after intentional comments; regeneration plus independent budget tests and the fresh full run prove correction.
Final receipts are in task 050/the branch log. Next actual xychart audit reveals negative rotated-label dimensions and
inflated 601x216 native density; portable orientation/layout and correct density metrics need completion. Native review
preserves forty 120-column rows, 131 outline cells and both captions. Full text/advanced stroke/animation/
asset/font/family/configuration/AT/consumer/review scope and all ten original acceptance boxes remain open. Site stays
down; no index/plan.md/ICC/consumer/version/push/publication change.

## October 3 2026 — Semantic exposure and wide native stroke geometry

Replace the weak preorder/whitespace-stripped content oracle with actual nested Chromium trees preserving whitespace.
Meaningful inline/preformatted/non-breaking spaces, named SVG groups and bounded local use/symbol text now survive
transport; presentational roots retain content without an invented graphic name. Twenty-one engine examples and twelve
direct SVG cases pass, including reference bounds/cleanup/recovery. none/presentation role-union typing additions are
explicitly documented pre-1.0; the single-argument ARIA helper remains unchanged.

Native wide strokes now retain authored affine metrics and union real segment/cap/join/dash silhouettes, rather than
only swapping thicker glyphs. Independent browser geometry and decoded SVG paint probes guard transformed width,
opacity, closed seams, caps/joins/miter limits and zero-length marks. Thin circuit glyphs keep a useful footprint. An
actual calibration case catches and fixes a positive dash starting at the exact endpoint being painted as a dot. Final
verification passes 158 focused tests, eighteen-file lint/three script checks, both full engine/font hosts and 37 SVG
outline cases (369,372 geometry/371,546 stable RGBA samples, 18,224 colored). Three actual styled diagrams retain 496
wide cells and 48 disposed native Markdown/flex snapshots per host. Full health passes all 53 gates: 3,894 root/41
steps, 558 exomux, 63 web, 54 worker; all 89 frozen source hashes match afterward. Native 120x40 review retains captions
and plain fallback for the too-wide opening banner. Detailed receipts are in task 050/the branch log. Full advanced
stroke/ family/native/assets/fonts/animation/configuration/AT/consumer/review requirements and all ten original gates
stay open. Website stays down; no publication/push/version/staging/consumer/plan.md change.

## October 3 2026 — Native Mermaid root accessibility

Structured-content continuation now retains bounded inert label/MathML/action trees through native scenes and
Markdown/flex JSON transport. Explicit browser action hooks require matching current paint; owned focus survives reflow,
stale/offscreen/disposed actions refuse activation, and no raw resource/source markup or global callback lookup occurs.
Five new pure regressions and 18 independent Chromium content subtrees pass, including nine math cases and flow/class/
Gantt actions. Final verification passes 146 focused tests, 13-file lint, three script/viewer checks, both full engine/
font hosts and all 53 health gates (3,882 root/41 steps, 558 exomux, 63 web, 54 worker), with all 84 frozen source
hashes preserved. The AX signature verifies role preorder/whitespace-elided text, not all parent relationships or
meaningful inline whitespace. Full semantics/source-placement/AT/consumer/visual coverage and all original task 050
gates remain open. Website stays down; no push/publication/version/staging/consumer/plan.md changes.

Root-local references/direct metadata replace broad descendant extraction; title/description/graphics-role/fallbacks
survive portable native scenes/cells/Markdown rows and solved flex semantic targets. Nine measured pinned-engine
common-preamble family gaps have an initial-only adapter; indentation grammars require physical line removal, while
returned source/policy/body grammar remain unchanged. An explicit owned browser companion reuses DOM/ARIA projections,
binds descriptions, preserves borrowed roots/models and clears stale semantics on failure. Hosts own update events;
terminal output remains plain title/announcement only. Corrected focused tests pass 178; both engines verify 39
preambles/nine unchanged visual baselines/five invalid cases and 40 disposed JSON scenes with 160 Markdown/160 flex
wheel/resize snapshots each. Actual Chromium AX-tree metadata passes; root scans occur once per diagram. Final
verification passes 16-file lint/three type checks, both full catalogues/font hosts and all 53 health gates (3,877 root/
41 steps, 558 exomux, 63 web, 54 worker), with all 80 source hashes preserved. Nine queued distinct-title/untitled-reset
cases rule out cross-request metadata leakage. A late TypeScript callback probe restores the original one-argument ARIA
signature; an additive owned-description helper preserves callback/utility/bind compatibility. Its regression/checked
caller and inventory/e2e pass, along with renewed broad receipts. Full source placements/structured
semantics/AT/consumer review and all original task 050 gates stay open. No preview restart,
publication/version/staging/push/consumer or plan.md change. See [task 050](../todo/050-full-mermaid-standard.md).

## October 3 2026 — Native hand-drawn geometry and flow features

Adaptive control-hull Bézier extraction fixes rough hatch paths exceeding the unchanged native point budget. Actual
partial-curve DOM lengths preserve dash distance; loops/reversal and reflected/relative commands remain intact.
Independent browser sampling exposes and fixes endpoint snapping shifting a curve cell. Lazy unsnapped traversal retains
exact cell intervals, while measured tangent glyphs preserve hatches without grid-corner noise. The installed pinned
registry checks all 53 shapes/87 aliases. Both hosts exercise canonical shapes in three looks, aliases in classic,
eleven themes/two HTML-label modes, invalid/recovery and native Markdown/flex after compiler disposal.

Current verification: eleven new tests within a 170-test focused selection, ten-file lint/four type checks, both full
catalogues/font hosts, 312 flow feature cases/two invalid cases and 1,904 disposed-compiler wheel/resize snapshots per
host. Independent Chromium checks 194 arclength vertices, 153 painted dash cells, 94 empty gap cells and failed-budget
cleanup. A native 120x40 frame retains captions and tangent hatches. Full health exits zero: 3,870 root/41 steps, 558
exomux, 63 web, 54 worker and all 53 gates/49 non-suite. All 73 runtime/test/driver hashes remain frozen. Full stroke
outlines, exhaustive family/features, assets/fonts/animation/accessibility/consumer and maintainer review stay open.
Preview stays down; no publication/version/staging/push/consumer change or user-owned plan.md edit. See
[task 050](../todo/050-full-mermaid-standard.md).

## October 3 2026 — Portable native Mermaid paint animation

Official default/fast/slow and authored class edge keyframes now become bounded, JSON-portable numeric paint/group
tracks. Pure time-aware projection preserves measured geometry, labels, clips and interaction metadata. Borrowed
Markdown/flex clocks repaint without compilation generations/jobs; hosts own timers, pause, frame rate and reduced
motion. Capture temporarily disables supported effects and restores them on success/failure. Numeric opacity and dash
paint use actual CSS timing/cubic/step easing rather than the toolkit's approximate curves. Mounted evidence exposes and
fixes phase quantization at ordinary density and link styles hiding explicit native paint. Unsupported advanced
geometry/SMIL/inherited/coupled/additive effects and easing/rates remain diagnosed.

Final verification: 170 focused tests (nine new), fourteen-file lint, four type checks, both complete catalogues/font
hosts; six official animation examples/66 native phases and 48 disposed-compiler Markdown/flex snapshots per host.
Independent Chromium compares 26 timing cases/468 samples and checks opacity, pause, restoration/failure and unsupported
geometry/stack diagnostics. Four native 120x40 phase frames retain captions; the CLI viewer also succeeds with explicit
installed Chromium. Health exits zero: 3859 root/41 steps, 558 exomux, 63 web, 54 worker, all 53 gates/49 non-suite. A
browser-driver-only mistaken composite expectation is corrected to its actual 10s dash/5-unit midpoint and the driver is
rechecked; runtime/test hashes stay frozen. Documentation reconciliation is checked separately. Full-standard
acceptance, advanced animation/native/family/accessibility/assets/fonts/configuration, consumer and human review stay
open. Site stays down; no ICC/plan.md/consumer/version/staging/push/publication changes. See
[task 050](../todo/050-full-mermaid-standard.md).

## October 3 2026 — Native document tooltip and keyboard interaction

View-local action focus and bounded native tooltip chrome now compose through existing Text/cell renderers in Markdown
and flex documents. Left/Right select/reveal, Enter/Space dispatch existing explicit host hooks, Escape dismisses;
Tab/window modifiers remain host-owned. Painted-range identity preserves wrapped/styled links, distinct equal links and
fence/panel-scoped Mermaid nodes. Tooltip control sanitation, wide-edge repair, trigger avoidance, popup click-through
and source/focus/disposal/borrowed ownership have ten pure/mounted tests. Malformed adapter probes also exposed and
fixed partial-construction queued mounting with explicit cleanup. Native frame review improves placement outside the
selected node when space permits; transactional cache stamps prevent a failed frame's retry exposing old actions.

Final frozen-source evidence: 167 focused tests, eight-file lint, three-script type checks, both catalogues/font hosts,
12 keyboard activations/12 tooltip snapshots per host and three keyboard activations after compiler disposal. The native
120x40 frame preserves six exact title rows, visible caption/tooltip and one disposed-compiler callback. Renewed health
exits zero: 3850 root/41 steps, 558 exomux, 63 web, 54 worker, all 53 gates/49 non-suite. Earlier helper/setup/budget
failures and superseded health runs are recorded in the branch detail; no subsequent production change. Full-standard
coverage and all ten acceptance gates remain open, including advanced family/animation/accessibility/native/assets/
fonts/configuration, consumer and human review. Preview stays down; no push/publication/version/consumer change or user
plan.md edit. See [task 050](../todo/050-full-mermaid-standard.md).

## October 3 2026 — Portable native Mermaid interaction hooks

Flowchart/class/Gantt links retain targets, plain tooltips and bounded callback names/arguments through scenes/cells/
Markdown and private-page JSON transport. Explicit Markdown/flex onActivate/onHover hooks reuse painted hit geometry,
preserve legacy links and clear stale hover on scrolling, movement, focus/visibility changes and disposal. Callback data
requires trusted/loose policy and never evaluates source or looks up globals. The pinned semantic DB adapter handles
fresh flow/class versus singleton Gantt, restores descriptors and resets on font passes; extra upstream discovery parse
is a named cost. Final review fixes aggregate accounting for anchor-free declarations and all nested SVG instances.

Final frozen-source evidence: 151 focused tests, 13-file lint, three-script type checks, both full catalogues, actual
font hosts and a 40x120/six-title-row viewer. Both interaction probes pass 16 compiles, 12 native mounts/activations and
24 snapshots; three JSON scenes activate after each compiler is disposed. Direct DOM bounds/inert conversion preserve
source markup. Renewed full health exits zero: 3840 root/41 steps, 558 exomux, 63 web, 54 worker, all 53 gates and 87
benchmarks. Cross-realm error assertion and missing viewer browser path were measured/corrected; no automatic browser
install or production transport normalization. Tooltip chrome, keyboard navigation, advanced
family/animation/native/assets/ font/feature evidence, consumer and human review remain open. All full-standard
acceptance boxes stay unchecked. Preview remains down; no push, publication, staging, version bump or consumer switch.
See [task 050](../todo/050-full-mermaid-standard.md) and [branch detail](detail/feature--document-renderers.md).

## October 3 2026 — Authored and nested native Mermaid markers

Reproduced missing mid-vertex paint against independently decoded SVG output. Native markers now use authored vertices
and analytic directions, freeze original styles, preserve source-coordinate context gradients and compose with source/
viewport clips. Nested local definitions remain visible while cycles and node/instance/style/depth work are bounded;
temporary clones stay inert and clean up. Empty viewBoxes/zero units remain invisible, and percentage stroke widths use
viewport-resolved lengths. Tests exposed ignored shorthand attributes and wrong moveto/zero-vector/half-turn rules;
corrected fixtures follow Chromium's actual paint rather than claiming universal SVG2 equivalence.

Seven new pure tests and the final focused selection's 145 tests pass. Both 39-example/all-37-ID catalogues and
responsive flex probes pass; two marker fixtures add 5528 stable RGBA comparisons and JSON-after-disposal/source-cleanup
checks. Five marker budget probes and prior paint/image/math/icon/font checks remain green. Seven touched files pass
lint, three conformance scripts type-check, and the fresh viewer retains forty 120-column rows/six exact title rows.
Frozen-source full health exits zero: 3834 root/41 steps, 558 exomux, 63 web, 54 worker, all 53 gates and 87 benchmarks.
Other shape equivalents, advanced text/context/stroke/paint order, animation/interactions, exhaustive feature evidence,
consumer integration and human review remain open; all full-standard acceptance boxes stay unchecked. Preview remains
inactive/dead/MainPID0 with no 4173 listener. No push, staging, publication, version bump or consumer switch. See
[task 050](../todo/050-full-mermaid-standard.md) and [branch detail](detail/feature--document-renderers.md).

## October 3 2026 — Font readiness before authoritative Mermaid layout

A gated registered-font probe reproduces fallback-sized compilation before loading. Both factories now accept
snapshotted host font bytes/descriptors, decode owned faces transactionally and wait for current document fonts before
layout. Font identity/status changes trigger bounded upstream relayout after late use/reinsertion/native probes,
including SVG-only output. Abort/timeout/disposal clean up observers/DOM without revoking borrowed faces; owned browser
fonts remove precisely, private headless fonts restore after page recovery and retained bytes clear on disposal. Ten
actual-browser font cases and private Deno geometry/isolation/recovery/JSON portability pass using an existing pinned
KaTeX asset. Final focused selection passes 138 tests; both 39-example/all-37-ID catalogues and responsive flex probes
remain green. Seven changed files pass lint, three conformance scripts type-check and the native viewer validates forty
120-column rows with six title rows. Frozen-source full health exits zero: 3827 root/41 steps, 558 exomux, 63 web, 54
worker, all 53 gates and 87 benchmarks. Encoded-byte bounds do not prove decoded-font/shaping memory or complete
typography; advanced assets/native paint, interaction/animation, exhaustive configuration/features, consumer and human
review remain open. The full-standard goal and all acceptance boxes stay active. No site restart, push/version bump/
publication or consumer switch; user-owned plan.md is untouched. See [task 050](../todo/050-full-mermaid-standard.md)
and [branch detail](detail/feature--document-renderers.md).

## October 3 2026 — Full-Mermaid flex panels and Unicode cell alignment

Task 050 now wires full Mermaid into continuous flex documents using one owned measurement/painting model per panel.
Source/native-frame changes remeasure at the same width; earlier content growth preserves visible panel/local-row
anchors. Structural snapshots retain matching models, replace source/title bindings and dispose removed leases without
consuming borrowed signals/cache/compiler. Lazy views mount at solved content widths; stale-width views are released
before their reactive rows restart old resize generations. A reproduced pre-ready source miss and real catalogue
wide-label corruption are fixed. Canvas text now retains wide continuation cells; native oracles pad display columns,
not UTF-16 lengths. Both engine hosts pass 39 examples/all 37 IDs in flex cards at 120/48/160 columns, 120 compiles/241
snapshots each, source/theme/error recovery and panel cleanup. Final focused selection passes 126 tests, sixteen files
pass lint and conformance scripts type-check. Initial health fails only generated public types for guarded super calls;
direct-super construction preserves cleanup and fixes release generation without suppressions. Final full health exits
zero: 3823 root/41 steps, 558 exomux, 63 web, 54 worker, all 53 gates and 87 benchmarks. Regenerated API records and
source hashes verify the frozen final source; the configured native viewer retains forty 120-column rows and six exact
opening title rows. Full feature/readiness/animation/interaction/native-fidelity/consumer/review work remains open; no
full-standard acceptance box is inferred. Preview stays down; no push/version bump/publication or consumer switch. See
[task 050](../todo/050-full-mermaid-standard.md) and [branch detail](detail/feature--document-renderers.md).

## October 3 2026 — Reactive Mermaid windows and bounded shared cache

Task 050 now adds MermaidMarkdownController on ordinary native Markdown, with reactive source/theme/width refresh,
generation cancellation and native loading/error cells. Borrowed host-scoped cache entries snapshot source/config/trust/
measuring width, coalesce equal jobs through independent window leases, retain immutable portable scenes, and enforce
LRU entry/byte/job/timeout bounds. Last-lease cancellation refuses late retention; host icon/font/resource invalidation
refreshes subscribed windows. Backdrop-only changes reproject cached paint without recompilation. Both compiler hosts
transport real measuring width; no alternate grammar/layout or squeezed glyphs. MarkdownSurface borrows controllers;
initial pre-ready sizing now preserves every opening title row. Ten lifecycle/API tests plus that first-frame regression
join a 120-test passing focused selection. Both actual-engine hosts pass twelve lifecycle compiles/ten snapshots, theme
isolation, source/error recovery and live shared/last-lease cancellation. Existing family/math/image/icon/paint probes
remain green; current scripts type-check and ten files pass lint. A fresh native viewer validates 120x40 rows/title.
Final full health exits zero: 3809 root/41 steps, 558 exomux, 63 web, 54 worker, all 53 gates/49 non-suite and 87
benchmarks. Production code stays frozen after final type correction and record generation; final fixture/docs get fresh
catalogue/type/format/package/release checks. Full feature scope/all acceptance checks stay active: flex wiring,
font/assets, animation/interactions, advanced native fidelity, consumer integration and human review remain. Internal
preview stays down; no push, version bump, publication or consumer switch. See
[task 050](../todo/050-full-mermaid-standard.md) and [branch detail](detail/feature--document-renderers.md).

## October 3 2026 — Host icon packs and native vector details

Task 050 now registers snapshotted static/lazy Iconify packs, retaining aliases/transforms and upstream cache semantics.
Browser runtime registries are explicitly shared host capabilities; headless compilers isolate packs and bridge lazy
host callbacks by name. Coalesced loaders receive owned abort/timeout signals, failed loads retry, and cached effective
packs restore after private page recovery. Retained byte/count budgets, missing/failure diagnostics and disposal cleanup
remain observable. Small icon viewport density retains native color detail; inline SVG text avoids duplicate HTML
capture. Ten real-engine syntax cases retain labels and pass 40 immediate native scroll/resize frames in each host, with
32,025 independent stable-interior Chromium paint comparisons. Eleven JSON icon scenes paint after disposal. Separate
actual-engine lazy/failure/timeout/cancellation/recovery probes and six pure icon tests pass; 109 focused tests, ten
touched-file lint checks and both conformance script type checks pass. Both full catalogues/all 37 IDs and existing
math/image/DOM oracle coverage remain green. A fresh 120x40 native viewer passes after compiler disposal. Final full
health exits zero: 3,798 root/41 steps, 558 exomux, 63 web, 54 worker, all 53 gates/49 non-suite and 87 benchmarks.
Runtime source is frozen after generation/broad verification. CSS icon fonts and earlier advanced fidelity/animation/
lifecycle/interaction/consumer/review gates remain open; full goal/all acceptance checks remain active. Internal preview
stays down; no version bump, consumer switch, push or release. See [task 050](../todo/050-full-mermaid-standard.md) and
[branch detail](detail/feature--document-renderers.md).

## October 3 2026 — Native structural MathML labels

Task 050 now captures default MathML tokens and fraction/radical rules with actual baseline probes, portable density
hints and bounded native fence/accent assemblies. Scripts, limits, matrices, indexed roots, nested fractions,
overbars/vectors and hidden phantom/annotation content have direct regressions. Nine real-engine math fixtures each pass
four immediate mounted Markdown scroll/resize snapshots in browser and Deno hosts; nine JSON math scenes paint after
compiler disposal. Invalid KaTeX rejection/recovery, explicit legacy diagnostics, direct source cleanup and
node/layout-work limits pass. The final selection passes 102 focused tests; nineteen DOM fixtures retain 34,712 paint
oracle samples and both 39-example/all-37-ID catalogues pass. A fresh 120x40 viewer retains its one opening title and
native math notation. Nine touched files pass lint. Full health exits zero: 3,791 root/41 steps, 558 exomux, 63 web, 54
worker, all 49 non-suite gates and 87 benchmarks. Final records were generated before broad verification; runtime source
stayed frozen. Structural math coverage does not prove complete KaTeX/legacy typography or full Mermaid parity;
icons/animation/lifecycle/interactions/consumer integration and human review remain open. Internal tech-stack preview
remains down as requested; no push, version bump or release. See [task 050](../todo/050-full-mermaid-standard.md) and
[branch detail](detail/feature--document-renderers.md).

## October 3 2026 — Portable captured native images

Task 050 now paints bounded serializable RGBA image assets with native affine placement, aspect ratio, transparency,
clipping/compositing and separate links. SVG assets capture per embedding viewport; PNG/JPEG and HTML images share
natural-size pixels. Host capture capabilities stay separate from diagram config, and approved headless image bytes are
cached only during one operation. PNG/JPEG HTTP headers preflight dimensions; complete embedded/vector pre-decode
guarantees remain open. Eighteen DOM fixtures pass, including 8,632 new stable-interior image comparisons (34,712
total), mixed SVG/HTML selection and capture budget/timeout/abort/cleanup/recovery probes. Nine pure image tests and the
98-test final focused feature/API/budget selection pass. Both 39-example/all-37-ID catalogues remain green, with six
actual-engine image checks and three JSON image scenes rendered after compiler disposal. Final full health exits zero:
3,787 root/41 steps, 558 exomux, 63 web, 54 worker, all 49 non-suite gates and 87 benchmark cases. Eleven touched files
pass lint; a fresh 40-row viewer and four immediate image Markdown scroll/resize snapshots pass. Intentional API/budget
records are regenerated before broad verification; no later production changes. Final format/diff checks pass. Advanced
fidelity/animation/lifecycle/interactions, consumer integration, feature audit and human review remain open. No preview
switch or push/release. See [task 050](../todo/050-full-mermaid-standard.md) and
[branch detail](detail/feature--document-renderers.md).

## October 3 2026 — Bounded local SVG reference instancing

Task 050 now expands local use references into native scene paint order, including nested shapes/groups/text and
symbol/SVG viewports. Real shadow style scoping preserves inheritance/currentColor and excludes outside selectors; Typed
OM retains percentage transforms. Browser probes own actual viewport sizing, including CSS/SVG differences. Instances
preserve opacity/filter/clipping/link semantics, while standalone symbols remain unpainted. Cycles/external references
are diagnosed; scripts/events stay inert. Shared limits and sibling preflight reject excessive work, with
failure-cleaned probes. Fifteen DOM fixtures add 10,080 use/symbol paint comparisons (26,080 total), plus text/links,
invalid references and four budget probes. Both 39-example/all-37-ID catalogues, 156 immediate headless snapshots, 103
focused tests and a configured 40-row native viewer snapshot pass. Four changed files pass lint. Final full health exits
zero: 3,778 root/41 steps, 558 exomux, 63 web, 54 worker, all 49 non-suite gates and 87 benchmark cases. No source
changes after final generation/broad verification; final format/diff checks pass. Full-standard feature coverage,
advanced native fidelity/lifecycle/interactions and human review remain open. Private consumer preview unchanged; no
push/release. See [task 050](../todo/050-full-mermaid-standard.md) and
[branch detail](detail/feature--document-renderers.md).

## October 3 2026 — Native CSS/SVG filter graphs

Task 050 now applies portable filters to completed native groups before clipping/opacity/blending. Ten CSS functions and
nine SVG primitives cover emitted shadows, blur, color matrices/transfers, composites/blends/merges and offsets,
including named intermediates and measured regions. Bounded paint planes preserve glyph/link semantics; halos are
unlinked, intermediates release after their last use, and graph/table/kernel/work limits reject excess. Browser
comparisons caught linearRGB precision, dark identity colors and empty filters; regressions retain all three cases.
Twelve DOM fixtures pass with 16,000 independent RGBA comparisons, including 7,680 new filter samples. Thirteen pure
filter tests and all 103 focused tests pass. Both 39-example/all-37-ID catalogues, 156 immediate headless native
snapshots and a fresh 40-row viewer snapshot pass; ten changed files pass targeted lint. Full health exits zero: 3,778
root/41 steps, 558 exomux, 63 web, 54 worker and all 49 non-suite gates. Final format/diff checks pass; production
source is unchanged after generation/broad verification. Advanced primitives, off-frame buffering and the other
full-standard feature/lifecycle/review gates remain open. A sequence note's unresolved bare shadow reference is verified
in upstream SVG, not patched around. Private preview unchanged; no push/release. See
[task 050](../todo/050-full-mermaid-standard.md) and [branch detail](detail/feature--document-renderers.md).

## October 3 2026 — Native gradient and group paint

Task 050 now retains RGBA/fill/stroke opacity, ordered nested group ranges and bounded sparse compositing. Local
linear/radial gradients retain template/units/transforms/spread/stops and modern browser color interpolation; the
existing theme Oklab converters are reused. All 16 CSS Level 1 blend modes have native implementations. Optional host
backdrops match translucent cells to ordinary Markdown windows; the implicit black default is explicitly diagnosed.
Opaque overlays clear covered glyph/link state and repair wide glyphs. Ten DOM fixtures pass, including 8,320
independent Chromium RGBA comparisons and existing clip/stroke checks; stop-budget probes assert cleanup. Tests caught
the SVG/CSS distinction: SVG interpolates stop color and opacity separately, not premultiplied. Ninety focused tests,
both 39-example/all-37-ID catalogues, 156 immediate headless native snapshots and a 40-row viewer snapshot pass. Eleven
changed files pass targeted lint. Full health exits zero: 3,765 root/41 steps, 558 exomux, 63 web, 54 worker and all 49
non-suite gates. Final format/diff checks pass; production code is unchanged after generation/verification. Complex
paint fidelity, masks/filters/patterns, images/animation, full lifecycle/interactions, consumer integration and
exhaustive feature/human review remain open. No preview switch, push or release. See
[task 050](../todo/050-full-mermaid-standard.md) and [branch detail](detail/feature--document-renderers.md).

## October 3 2026 — Measured native SVG clipping

Task 050 now retains local geometric clips, winding holes, child unions/ancestor intersections, object bounds, curved
contours and transformed/percentage nested SVG viewports. Exact linear vertices and normalized matrix composition avoid
lost corners and spurious filled area; computed CSS paths override attributes. Native clipped cells lose paint/link
targets without splitting wide glyphs. Clip trees/work/caches are bounded and temporary DOM probes leave no mutations.
Eight DOM fixtures pass, including 1,581 independent Chromium clip comparisons; all 39 examples/all 37 IDs remain green.
Alpha/blend/animation diagnostics are explicit, not claimed support. Eighty focused tests, the full browser/headless
catalogues (156 immediate native snapshots), and a 40-row native viewer snapshot pass. Full health exits zero: 3,755
root/41 steps, 558 exomux, 63 web, 54 worker, all 49 non-suite gates and 87 benchmarks. Targeted lint and final
format/diff checks pass. Advanced CSS/text/use clips, masks/filters, gradients/alpha/group compositing and the other
full-standard gates remain open. Private preview unchanged; no push or release. See
[task 050](../todo/050-full-mermaid-standard.md) and [branch detail](detail/feature--document-renderers.md).

## October 3 2026 — Distance-faithful native dashes and owned streaming assets

Task 050 now preserves local SVG dash distances/offsets, odd arrays, independent subpaths, transform/pathLength
calibration and solid portions of upstream arrow-gap patterns. Zero-length butt-cap dashes are invisible, while
round/square caps paint dots. A sixth DOM regression passes 217 native/Chromium occupancy comparisons; the 39-example/
37-ID browser and Deno catalogues remain green. Native scene-wide work budgets prevent overlapping paths/long patterns
from evading allocation bounds. Approved image/font downloads have streaming decoded-byte/request/concurrency limits,
creation-time capability snapshots and observable actual-reader abort/timeout/disposal cleanup. Seventy-three focused
tests and a real PTY pan/scroll/quit check pass. Full health exits zero: 3,748 root/41 steps, 558 exomux, 63 web, 54
worker and all 49 non-suite gates (87 benchmarks). Following lint-only annotations/same-version import cleanup, fresh 49
gates, 73 focused tests and the full browser catalogue pass; targeted lint is clean. Full stroke outlines, advanced
paint, asset decoding/readiness/native images, animations, async lifecycle, interactions and exhaustive feature/human
review remain unfinished. Private preview unchanged; no push/release. See
[full-standard task](../todo/050-full-mermaid-standard.md) and [branch detail](detail/feature--document-renderers.md).

## October 2 2026 — Isolated Deno compiler and immediate native viewport fixes

Task 050 now has an optional ./mermaid/headless adapter: a real private Chromium DOM, local browser bundle, no injected
application globals, host-controlled sandbox/resource capabilities, bounded serial queue, cancellation/timeout recovery
and owned disposal. Every HTTP(S) redirect destination requires explicit approval. All 39 real-engine fixtures/all 37
public IDs pass through Deno and 156 immediate native viewport snapshots. A native viewer compiles and releases the
browser before mounting ordinary Markdown cells. Five separate browser-backed transport tests guard lifecycle and
resource policy; they are not grammar coverage.

The headless matrix exposed a microtask race in newly mounted text rows; scoped refresh before subscriptions settle
fixes immediate scrolling without permanent full redraws. The viewer exposed upstream's all-zero SVG dash arrays being
painted dotted; zero-pattern semantics now have native and a fifth real-DOM regression. Exact dash phases and upstream
arrowhead-gap patterns remain unfinished. Actual compiled-host and PTY pan/scroll/quit checks pass. Fifty-four focused
tests, 3,736 root/41 steps, 558 exomux, 63 web, 54 worker and all 49 non-suite health gates pass (87 benchmarks). The
initial health run fails a stale byte budget; after regeneration, the focused contract and complete root suite pass.
Fresh format/package/release/API checks also pass: this is combined final verification, not a zero-exit claim for the
initial command. Native paint/image/animation fidelity, asset budgets, complete async document lifecycle, interactions,
exhaustive feature evidence and review remain open. No preview switch, release or push. See
[full-standard task](../todo/050-full-mermaid-standard.md) and [branch detail](detail/feature--document-renderers.md).

## October 2 2026 — Full Mermaid standard goal started

Task 050 owns the user's expanded goal: every Mermaid family and documented feature, not a flowchart subset. Added an
optional experimental entrypoint with the official pinned 12.1.0 engine, measured scene extraction and native cell
conversion. Thirty-nine release-pinned browser examples cover all 37 upstream registered public IDs. Follow-up geometry
fixes preserve compound winding contours, endpoint markers and wrapped labels; four DOM regressions guard them. Explicit
prepared-frame hooks now render full diagrams through existing native Markdown components, with clipping/pan,
styles/links and mounted scroll checks. This is foundation evidence, not full completion. Advanced paint/image/animation
fidelity, complete feature fixtures, async lifecycle, terminal/headless compilation and review remain open. Existing
preview stays unchanged; no release or push. See [full-standard task](../todo/050-full-mermaid-standard.md) and
[branch detail](detail/feature--document-renderers.md).

Final verification: 41 focused tests, 3,730 root/41 steps, 558 exomux, 63 web, 54 worker, and all 49 non-suite gates
pass (87 benchmarks). The initial full health run fails a stale expected gate list; the corrected contract and fresh
full root run pass. This is combined final verification, not a zero-exit claim for the initial command.

## October 2 2026 — One legible opening banner per document window

Restored the earlier FIGlet Standard title font with readable spacing. New optional title-only rendering suppresses art
in later headings and panels. The banner is first in the document, uses the window width while the PDF-style body stays
120 cells, and falls back to plain text when the complete art cannot fit. No Graffiti font was added.

Eighteen focused tests and 229 browser source/presented-cell checks pass, including exact fit widths, scrolling and all
product routes. Source/artifact, native window/link and Pages-subpath probes pass. All 48 fresh non-suite health gates
pass, as do the broad suites (3,718 root / 558 exomux / 63 web / 54 worker). The initial stale API-reference failure
passes after generation; this is combined verification of the final source. Human review remains open; no push or
publication. See [`feature/document-renderers`](detail/feature--document-renderers.md).

## October 2 2026 — Scrolling row loss reproduced and fixed

The flex-document preview dropped content in 38/43 native scrolling samples. Canvas dirty-region filtering omitted
updated stationary rows after a clipped panel's resize cleared its frame. Fixed that classification while retaining
incremental rendering; core canvas, mounted Markdown and flex cell-by-cell regressions now guard the sequence.

The rebuilt Tailscale consumer passes 181 frame comparisons against source Markdown, checking both mounted snapshots and
actual browser-presented cells through scrolling, chapter boundaries, responsive reflow and all product routes. All 52
health gates pass (3,716 root / 558 exomux / 63 web / 54 worker; 87 benchmark cases). Source/artifact, window/link and
Pages-subpath probes pass. Human visual review/release remain open; no push or publication. See
[`feature/document-renderers`](detail/feature--document-renderers.md).

## October 2 2026 — PDF-style flex documents, awaiting visual review

Added reusable flex Markdown document surfaces using the built-in solver for responsive paired cards, chapter chrome and
continuous scrolling. Compact titles retain word/letter gaps and fall back to plain text on narrow windows.
Circuit-style flowcharts now share the live chip painter, connected pins, centered ranks, side rails and semantic trace
colors. Tech-stack's “Tsotchke Tech Stack” preview preserves the full original desktop and source-authored content.

Seven new tests and the consumer's source/browser/subpath checks pass. The broad suites passed 3,713 root / 558 exomux /
62 web / 54 worker tests. The initial health run caught a public type annotation missing from the release artifact;
after fixing it, focused tests and all 48 non-suite gates pass. Visual review and release remain open; nothing was
pushed or published. See [`feature/document-renderers`](detail/feature--document-renderers.md).

## October 2 2026 — Terminal-native documents, awaiting visual review

The optional beta `./document` surface reuses the Markdown component/controller and adds ASCII headings, bounded Mermaid
flowcharts, wrapped-link activation, and offscreen MarkdownSurface. Flowcharts share the circuit background's router;
GlyphForge shares the promoted fonts. The tech-stack consumer uses the original desktop and Markdown sources.

`env -u NO_COLOR deno task health` passed all gates (3,706 root / 558 exomux / 62 web / 54 worker tests). The five color
assertions failing under the session's NO_COLOR=1 were reproduced unchanged on 3bb38c64 and pass when it is unset.
Package/API/release-dry-run and browser interaction/subpath checks pass. `document-viewer` provides real-terminal
review. No version bump, push, or publication; the authorized library release awaits maintainer visual review. See
[`feature/document-renderers`](detail/feature--document-renderers.md).

## October 27 2026 — Exomux Files and Markdown viewer

Added a read-only local Files window, opened from the start menu or Ctrl-N e, using the same composited Tree widget as
Network. Folders load on expansion; parent navigation, refresh, mouse and touch work at desktop and phone widths.
Selecting a Markdown file opens the existing Markdown widget in a separate scrollable document window; ordinary UTF-8
text stays literal. Previews and listings are bounded, with visible errors and truncation. The windows and their
contents stay local to each client. All health gates pass: 3,699 library tests, 569 Exomux tests, 62 web tests and 54
worker tests. The six focused filesystem and interaction tests also pass on Bun 1.4, and both cross-runtime client/host
checks pass. See [the branch log](detail/feature--bun-support.md).

## October 9 2026 — Bun runtime support

Implemented the full library and Exomux port on `feature/bun-support`, including native PTYs, source and standalone
daemon execution, all 16 packaged entrypoints and optional native WebGPU through bun-webgpu. Bun 1.4+ is required.
Actual GPU compute, turbulence, Three ASCII and Exomux Butterchurn probes pass on the NVIDIA adapter. All four Deno/Bun
client-daemon combinations pass real input, resizing, shell job control and retained replay. Bun suites pass 3,707
library and 563 Exomux tests; all 52 health gates pass, preserving Deno and browser execution. The branch is prepared
locally, without publishing or merging. See [the branch log](detail/feature--bun-support.md) and
[completed task](../todo/done/049-bun-support.md).

## September 24 2026 — Multi-row links and a link pointer

Long links now open from any row. Claude Code hard-wraps URLs with indented continuations (measured from its raw
output), so `terminalLinkAt` joins a URL that runs to the right edge onto the next row; resizes keep soft-wrap joins
instead of discarding them, and a narrowing that cuts text marks the row `clipped` so cut URLs never open. Exomux
children get `FORCE_HYPERLINK=1`, which makes local Claude Code send OSC 8. The host pointer becomes a hand over links
via OSC 22, which needs free-motion reporting on at all times. See
[`bug/terminal-link-wrap-hover`](detail/bug--terminal-link-wrap-hover.md).

## September 23 2026 — Terminal history, selection, and local links

Recovered the previously unmerged selection work and fixed inline history loss: main-screen scroll regions starting at
the top now retain outgoing rows even with a fixed composer below them. Soft-wrap metadata supports continuous copied
text and wrapped URL detection. Alt-drag overrides application mouse tracking; Ctrl-click opens HTTP(S)/mailto links on
the local client, including output from SSH commands. See
[`bug/terminal-pointer-links`](detail/bug--terminal-pointer-links.md).

## September 12 2026 — Reusable terminal mouse selection

Exotui's `TerminalSelectionController` now owns cell, word, and line selection over a frozen terminal viewport,
including reverse drags and intact Unicode glyphs. Exomux uses it for highlighted mouse selection and OSC 52 copying on
release, with Shift-drag overriding child mouse reporting. Escape clears; typing, paste, wheel, and subsequent mouse
gestures resume live display. The selection stays in one visible pane; soft-wrapped rows retain their newlines. See
[`feature/terminal-mouse-selection`](detail/feature--terminal-mouse-selection.md) for evidence and limits.

## September 12 2026 — first npm release checks and macOS fixture correction

Published release binaries for `v0.7.2-npm.1` (exomux 0.3.1); native builds and packed npm/global installation checks
passed on Linux x64, macOS arm64/x64, and Windows x64. Published `@ubernaut/exomux@0.3.1` after npm account 2FA setup
and configured GitHub trusted publishing. Corrected the launcher's macOS `/var` symlink test expectation and documented
bootstrap authentication. See `detail/bug--exomux-npm-macos-test.md` for release IDs and validation.

## September 11 2026 — exomux npm/npx distribution

Added a dependency-free npm launcher for `@ubernaut/exomux`, with verified binary downloads and a cache independent of
npm's temporary installations. Release staging derives the version from exomux and pins the exact exotui release tag and
all four asset checksums. Release CI tests the packed command on every platform before publishing; the READMEs now show
npm/npx alongside Deno. Initial publication still requires npm publisher authentication/setup. Implementation and
verification details are in `detail/feature--exomux-npm.md`.

## September 9 2026 — exomux reconnects after transport loss

The client now retries the same daemon after a lost connection and restores open terminal subscriptions from their last
output sequence. The controller preserves screens, scrollback, and window state, and uses its existing truncated
replay/repaint path after long outages. Input is not resent. Disconnect codes/reasons remain available for diagnostics.
See `detail/bug--exomux-reconnect.md` for evidence and the live-instance diagnosis.

## August 24 2026 — `./shell`: the host-neutral surface gets a door of its own

0.6.0 shipped the seam and kept half of it indoors. Probing the published package rather than the working tree showed
the split was accidental rather than designed: `webPresenter` and `runWebShellApp` were already public through `./web`,
`consolePresenter` and `runConsoleShellApp` through `./runtime`, and the seam types and window host escaped too — but
only through `./web`, because one barrel happened to import another. The painters (`workbench_shell.ts`) and the
seventeen-theme catalog (`shell_theme.ts`) did not escape at all.

`./shell` (0.7.0) is the host-neutral half with a home that says so: the seam and `runShellApp`, the shell painters, the
theme catalog, the window host, and the animated backgrounds. The presenters stay where they are, because they are the
host-specific half and the export map should show that split rather than hide it. Additive; nothing moved.

Adding an entrypoint here is seven files, not one — the export map, the closed unions and manifest in
`api_stability.ts`, the packaging doc, the README table, both fixtures in `api_stability.test.ts`, and the budget
baseline. Three tests failed until they agreed. `mod.shell.ts` also went into `update_entrypoint_budgets.ts`, whose list
is hardcoded: without that a brand-new public surface would have arrived with no budget watching it.

Driven by moonlab's exomoonlab console, which is the first outside consumer of the seam and the reason the gap was
noticed.

## August 22 2026 — release 0.6.0 / exomux 0.3.0: the seam ships

The merge to main became a release. exotui 0.6.0 carries the presenter seam and its two hosts, the shell painters, the
shared theme and background catalogs, the browser shader layer with the degauss simulation and warp-corrected input,
geometric glyph rendering, and hover pointer input; exomux 0.3.0 consumes all of it, maps dracula forward to nosferatu,
cleans up a killed child's kitty graphics, and carries butterchurn's ink across resizes. Same shape as 0.5.0: changelog
section, version bumps with the dependency constraint moved to ^0.6.0, one release commit, the v0.6.0 tag for the binary
build, and CI publishing exotui before exomux so the constraint resolves.

## August 22 2026 — exowebtui: the welcome flows, the lava survives a resize

The welcome page's text was stored pre-wrapped at 56 columns, so every other width re-wrapped the fragments into ragged
orphans. The content is flowing blocks now — paragraphs, bullets with hanging indents, a key/description table that
stacks when narrow — reflowed live to the window's width, and when the figlet art cannot fit whole the window shows a
plain E X O W E B T U I banner instead of a cropped glyph field. Horizontal scrolling went with the pre-wrapping; there
is nothing left to scroll to. And butterchurn stopped dying under a live browser resize: the field's resize zeroed its
ink buffers, and the feedback loop only warps ink that exists, so drag-resizing the viewport left stepped black dead
zones. The picture is carried across resizes nearest-neighbour, like scaled video — pinned by a field test that grows
the grid and asserts the ink survives.

## August 22 2026 — exomux: a killed child takes its pictures with it

The live-terminal pass found one regression: kill the exomux window hosting a kitty-passthrough app (tode) and the
relayed image stays on the host forever. The mechanism was a lifecycle hole, not a paint bug — releaseGraphics needs the
session's runtime, and a kill reaps the runtime before the compositor's next flush notices the window left the
projection, so release-by-id finds nothing. Every runtime removal now stashes the relay's delete emissions in an orphan
list the app drains on every flush, and leaving exomux sweeps every displayed session on teardown — alt-screen restore
does not delete kitty images, so exomux does it itself. Pinned by a controller test: paint through a passthrough relay,
kill the session, assert the deletes surface from the stash. 545 exomux tests green.

## August 22 2026 — exowebtui: readable buttons, an honest name, a fluid lava

Four field reports, four fixes. The control-strip buttons were accent-on-chromeActive — the same teal twice in most
themes, arrows drowned in their own chips — and their half-block caps had just become geometric solids; the strip paints
as accent chips with the theme's computed on-accent ink now, the exact pair the active title bar reads by. The bar
button finally says ⏻ exowebtui instead of ⏻ start. Butterchurn stopped being a slideshow: background entries carry a
preferred fps, the calm catalog keeps its 8, and butterchurn declares 60 — verified at ~53 advances a second in
headless, every frame the compositor gives. And the coil got a face: a ∪ degauss chip floats bottom-right, quiet on a
clean tube, alarmed past 0.55 magnetization, blinking danger-and-accent at 380ms when the picture is annoying to read —
one click thumps the field to 0.02, verified against the layer's newly exposed magnetism(). Butterchurn then took the
throne: it is the default wallpaper for a fresh visitor, lazy bundle and all, with hosts that cannot supply it — the
console, a stale persisted id — falling back to the circuit rather than a blank.

## August 22 2026 — exowebtui: unbroken wires, a drawn pointer, and the tap that opens everything

The box-drawing range joined the geometric renderer: light arms, corners, tees and crosses from a URDL bitmask, heavy
bars, and the double-line set as hand-placed rails with outer corners long and inner corners short — so the circuit's
wires run unbroken and window borders are continuous strokes, ending the same font-shortfall gaps the blocks had. The
desktop draws its own pointer now: the OS cursor is hidden (cursor: none) and the library's softwareCursorRender —
promoted from exomux — paints the block at the tracked cell, turning into ✥ on title bars and ↔ ↕ ⤡ ⤢ on edges; it rides
the shader warp with the picture, which the floating DOM cursor never could. That required the web host to emit hover:
pointermove with no buttons was dropped entirely, which had also quietly kept pointer-following backgrounds drag-only on
the web. Butterchurn's click-to-advance turned out to be unimplemented in the one place it mattered — the lazy wrapper
never forwarded pick() — so clicks now jump to a random preset (verified: 38 → 425 → 208), and on a phone a tap on bare
wallpaper opens the start menu, since a phone has no right-click and its windows fill the screen.

## August 22 2026 — exowebtui: degauss means degauss

Magnetization stopped being an amplifier and became the level itself: every shader distortion — tape tremor, tracking,
chroma bleed, grain, fringe, vignette, glow, scanline depth, the corner stains — now scales with iMagnet (knob values
are the half-magnetized look, double at full), so hitting degauss takes basically everything to zero except the
curvature, which is the glass, not the field. The whole picture then creeps back toward character at the drift rate. The
pointer mapping follows the full display chain now, not just the static curvature: the degauss pass's magnetization
shear and rotation and even the thump's settling wobble are composed before the curvature in warpPoint, evaluated per
event on the shader's own clock. A probe of fixed cell centers matched the mapping cell-for-cell, and the start-button
aim test passes under both crt-only and the full five-pass stack; the boot pair of screenshots — wrecked tube, then
surgically clean but still curved — is the feature explaining itself.

## August 22 2026 — exowebtui: a phone is not a mouse

Two mobile complaints, one evening. A finger-drag inside a window was arming the text selection, so phones could not
scroll: now a touch down in a client arms a scroll gesture instead — one wheel tick per three rows of finger travel,
content pinned under the finger, the host's in-flight gesture cancelled the moment the drag commits — and selection
stays with the mouse and the pen, where a drag has always meant selecting. And the on-screen keyboard popped up on every
tap, because the host's hidden capture textarea takes focus on pointerdown: on coarse-pointer devices it now declares
inputmode=none, and every demo grew a control strip — its keys as tappable buttons along the bottom of the client (◀ ▶ ▲
▼, hue and lightness for the builder, theme for the monitor) — so nothing needs a keyboard at all. The hunt exposed a
real host bug on the way: setPointerCapture throws for a pointer that is already gone, and the throw was swallowing the
pointerdown entirely; the capture is now allowed to fail while the event still flows. Verification moved to a headless
Chrome mid-stream, because the user's Wayland workspace had hidden the visible one and XWayland stops frame callbacks
for windows nobody can see — RAF-dead pages, stale screenshots, an hour of ghosts.

## August 22 2026 — exowebtui: the tube gets a voice, a tape deck, and manners

The whole stack turns on by default for a fresh visitor — vhs, crt, phosphor, scanlines, degauss — with degauss at its
lowest drift rate and magnetization slowed five-fold (full impurity is now a five-minute decay at rate 1, an ambience
rather than a timer). The page boots fully magnetized and, two seconds in, fires its own degauss: the visitor watches
the tube come clean, and the coil has a voice now — a WebAudio thump dropping 130→32Hz under a burst of mains hum and
low-passed crackle, silent only where autoplay policy holds the context until the first gesture. A vhs pass heads the
catalog (per-line tremor, a rolling tracking band, chroma bleed, tape grain, the head-switch stripe at the bottom),
placed before the display shaders so the tape's artifacts get warped like any signal. The welcome page speaks in the
voice of Julius Evola — the desktop of cells upright amid the ruins, tradition by transmission, riding the tiger of the
modern browser — and every vertically overflowing window (welcome, settings, themes) carries a right-edge scrollbar,
track and thumb, painted from the same clamped offsets the demos already scroll by.

## August 22 2026 — exowebtui: live feedback, answered live

The user drove the page while the fixes landed. Selection had been arming through overlapping windows — a titlebar drag
or a corner resize over a lower window's client turned into a text selection — so arming now belongs to the topmost
window under the pointer, only inside its client, and a down the host claims as drag/resize disarms it. The block
elements (U+2580–U+259F) stopped going through the font: halves, eighths, and quadrants are exact rects, shades are
alpha fills, and the grid of seams over every shaded background vanished with them. Shaders became a stack — checkboxes,
not radios — run as a multi-pass ping-pong chain in catalog order, each with its knobs unfolding beneath it (curvature,
vignette, fringe, glow, scanline strength and spacing) as `u_*` uniforms with ◂ value ▸ rows. And degauss joined the
catalog as the Trinitron simulation it deserved: enabled, the tube magnetizes at a drift rate — iMagnet creeps toward 1,
amplifying every other shader's distortion and staining the corners green and purple — until the right-click menu's
degauss button thumps the field back to near zero in a settling wobble of chroma and colour blotch. The stack and every
knob persist; the proof of all of it was the user's own IndexedDB record, mid-session: three shaders enabled, five
values off their defaults. Then the user named the deeper drag problem: the CRT warp displaces the picture while input
stays linear, so you aim at what you see and miss what is there. The curvature was renormalised to be tangent at the
edge midpoints — distortion vanishes where the eye lines rows up, only the corners pull in — and the presenter now maps
every pointer and wheel cell through the same forward warp the shader samples with, magnetism included. Verified by
aiming a synthetic click at the start button's displaced visual position under curvature 0.12: the app received the
button's true cell and the menu opened.

## August 22 2026 — exowebtui: the bug list becomes the feature list

One goal message carried a dozen asks; all of them landed. The renames went across the board — Dracula is Nosferatu (id
and label, with persisted "dracula" workspaces mapped forward), Black Sabbath is Sabbath — and the web defaults are
Section 9 over the circuit board, under a start menu that finally says exowebtui. The theme picker stopped wrapping its
catalog into an illusion of infinity. The welcome window got the graffiti figlet art, the full project story wrapped to
its width, and both axes of scrolling; the settings window scrolls too, because the night kept adding sections to it:
SHADER (a WebGL layer over the cell canvas — Shadertoy-style CRT curvature, phosphor glow, scanlines — the ghostty look
for a host with no ghostty) and WINDOWS (glass: per-cell blending of every window against the live backdrop, exomux's
translucency with the chrome kept at half transparency for legibility).

Input grew up the same night: right-click context menus (window verbs on a window, desktop verbs on the wallpaper),
wheel routing through the seam to whatever window is under the pointer, terminal-style drag selection that lands on the
clipboard through a host service, minimize/restore fly ghosts, and picks reaching interactive backgrounds — the
circuit's nodes light their wires on the web now. Butterchurn arrived as the thirteenth background: the preset catalog
is megabytes, so it lazy-loads like the three renderer, fed by a browser AnalyserNode implementing exomux's pull-based
audio contract (synth until the mic is granted). One performance lesson got a cache: rasterize a background once per
advance, not once per frame — butterchurn's CPU presets froze a tab teaching it.

## August 22 2026 — one application, two presentations: 045 built

The presenter seam landed whole. `ShellPresenter` (src/app/shell_presenter.ts) owns what both hosts already provided
under different names — a live grid size, the key/pointer event stream, one-shot frame scheduling, an `AsyncStore`
factory, a probed capability record — and `runShellApp(presenter, app)` is the entire loop. The browser implementation
(src/web/web_presenter.ts) absorbed the line-signal and cells-to-ANSI machinery every page used to hand-wire; the
console implementation (src/runtime/console_presenter.ts) was assembled from parts that already existed — the diffing
ANSI screen painter, the input reader, the terminal mouse-to-pointer adapter — plus the alternate screen and SIGWINCH.

The desktop became the reference application: `examples/web/desktop_app.ts` is 1,400 lines of desktop that never mention
a host API (a test greps for Deno./document/navigator and the docs build probe-bundles it at zero Deno references), with
the browser-only powers — the mic monitor, the WebGPU three overlay, opening tabs — arriving as optional services that
render honest "unavailable" states when absent. The page shrank from 1,432 lines to 62; the new console entry is 30, and
running it in a scratch PTY painted the same welcome window, bar and borders the browser shows — the
zero-additional-code-paths claim, observed rather than asserted. Theme, wallpaper and bar settings persist through the
presenter's store: IndexedDB in the browser, `~/.exotui/desktop.json` on the console, with the Dracula round-trip pinned
in tests and new health gates (`desktop-check`, `desktop-console`) booting the shared module in CI.

## August 21 2026 — everything the desktop is made of becomes portable

"Port all of the backgrounds… same goes for the themes." The port turned out to be mostly recognition: the
animated-background contract had already been promoted to the library (WS-009) and every field imports exactly three
things — Rectangle, that contract, and the theme spec. So the theme catalog moved first (`ShellThemeSpec`,
`SHELL_THEMES` — one catalog, exomux narrowing by cast), and the eleven pure simulations followed mechanically, each
exomux file left behind as a re-export shim so not one import site or test changed. The WebGPU device acquisition moved
with them behind a pluggable logger; `navigator.gpu` is the same door on Deno and the browser. The one honest adapter
written by hand was the metaball field's — it was raw simulation, and the cast that pretended otherwise blanked the page
until it got the palette-and-levels adapter exomux's compositor had kept to itself.

The result on screen: exomux's metaballs as the web desktop's default wallpaper, window-averse and pointer-attracted;
the full seventeen-theme catalog in the themes window; Dracula applied re-deriving the metaball gradient to red-and-moss
by the same vivid-pair rule; and the theme builder — the goal's named artifact — editing the live spec slot by slot in
OKLCH, with the desktop and the background both following each nudge. Solid fills paint as backgrounds rather than block
glyphs, because a 14px "█" in a 9px cell leaves seams the way the 16px font left trails.

## August 21 2026 — the shell extracted, and the trails were the font

The one-big-go the maintainer asked for, on the `desktop-shell` branch with Pages following it. The extraction line held
exactly as drawn: `src/app/workbench_shell.ts` is the furniture — ground-aware primitives, window chrome, the switcher
panel, menu panels, a tab strip — taking a projection and resolved colours, painting cells, never touching content.
exomux swapped its chrome block, switcher, start-menu panel and ground helpers for shell calls that reproduce its
painting glyph-for-glyph; the proof is the 544-test suite passing without a single expectation changing. The web desktop
swapped the same pieces and gained exomux's bordered windows in the trade. The renderer-neutral claim is now
load-bearing: one painter drives a terminal DesktopPainter and a browser cell grid through the same three-method
surface, with exomux's animated-backdrop blending arriving through the ground function the web hands in as a constant.

The evening's field report — trails in the three demos and the catalog — turned out to be typography, not repainting:
the sink's default 16px font advances 9.63px (braille 11.72px) in 9px cells, so every dense glyph painted into its
neighbour and survived there until the neighbour happened to repaint. The sink now measures each glyph once and clips
the wide ones to their cell; both web pages also pass a font sized to their cells. One process lesson repeated itself
twice tonight: a "missing" border after the swap was the browser caching the old bundle from a header-less local server,
and a plan paragraph a commit message claimed was recorded had silently failed its anchor match — verify the write, not
the intention.

## August 21 2026 — the top bar, and the desktop asking to be a component

The bar moved to the top where exomux keeps its, and grew exomux's furniture: a tab per open window (click to focus,
click the active one to minimize), the clock, and a start menu in exomux's order — apps, then Settings and Help as
ordinary windows (overlays-as-windows applied from birth), then the outward links. Settings carries what a desktop owns:
the theme gallery handoff, four wallpaper styles the painter honors (dots, plain, grid, drift), the hints toggle,
recover-all. Driving it over CDP caught one real router bug: the host answers every client-area down with a focus
command, and the router read any command as "chrome handled it" — so no demo ever received a click. Focus is a side
effect, not a claim; the gallery, neon and catalog click paths all came back with the one-line fix.

The maintainer asked whether the whole desktop should become an exotui component. The repo has already answered: two
applications now hand-paint identical furniture over the same host projection. The direction recorded in the priority
queue: a renderer-neutral shell layer beside the window host — chrome/bar/menu/switcher painters over control tokens,
content staying app-side behind the adapter contract — extracted incrementally, switcher first.

## August 21 2026 — the desktop driven for real: two bugs found by looking, parity by command

The maintainer asked for exomux parity — themes, tiling, menus — plus two field reports: the three renderer broken,
window content not updating cleanly. Then the methodological correction that made the session: "why headless? do it for
real with an interface you can see." A real Chrome on the real display, driven over CDP — clicks, keys, screenshots of
the actual renderer — became the loop, and both bugs fell out of looking at pixels rather than reasoning about them.

The three renderer died loading its glyph atlases: `new URL("./assets/edgesASCII.png", import.meta.url)` resolves
against the bundle, so the atlases must live in `assets/assets/` next to it — the docs build copies them now. The dirty
updates were the viz layer's deliberate groundless cells: a terminal composites behind an unpainted cell, a browser
canvas repaints in place, so a transparent cell preserves the previous frame — the psychograph wore its whole history.
`opaque: true` in the monitor's compose and a `groundCells` pass after every chart blit. A third bug was caught before
anyone reported it: the tiled-split separator painted after every window and cut a full-width line through floating
ones; paint order is now tiled → separators → floating, verified by dumping composed frame rows over CDP when the
screenshots got ambiguous.

Parity landed as commands on the host the desktop already had: `g` toggles a window between floating and the tiled
workspace (separators drag, snap already worked), Tab drives the host's switcher with a painted panel, windows open
sized for the viewport (half the body, cascaded, declared minimums respected) instead of for the screen they were
declared on, and the theme gallery applies its palette to the desktop chrome on click — the desktop palette is derived,
not hand-set. A `__desktop` debug hook stays in the page: driving the real thing over CDP earned its keep.

## August 21 2026 — the desktop learns phones, and grows a start menu

Two asks in one breath — "make it responsive for mobile, add a start menu" — that turn out to be one design. The host's
compact-auto watches the tiled workspace's minimums, which an all-floating desktop never trips, so the phone answer is
exomux's, imported wholesale: below 72×20, presenting a window maximizes it, exactly one full-screen window owns the
body (the host hides the floating peers from the projection on its own), and the start menu is the app switcher. Resizes
refit in both directions — into phone size the active window takes the screen; out of it the maximized window restores
and the host's `recover-all` pulls off-screen floating windows back into reach. Verified headless by driving the real
host at 43×45 and back to 60×24, since a phone cannot be attached to a test.

The launcher grew into the start menu that makes that switching legible: a header, per-demo glyphs, a separator before
the outward links, summaries only when there is room, full-width on phones. One layout function feeds the painter and
the pointer router — the exomux lesson about clicks landing on the pixels they were aimed at, applied on the first day
rather than retrofitted. Mouse hover moves the selection; touch never needs it, because activation only happens on a
down. The landing bundle is 685 KB, still under its 780 KB ceiling.

## August 21 2026 — three more windows: the catalog, the clock, and three ascii

"Add some demos!" Three, each exercising a different seam. The **visualization catalog** walks every renderer in the
registry over four live sample streams (one per data rank, labelled as harmonics, the terminal preview's stance), which
makes it the first consumer to drive `drawStream` across the whole catalog at arbitrary window sizes. The **clock** is
eight lines of honest data — the wall clock through `dial`. And **three ascii** is the one the plan called real work:
the WebGPU pipeline stays out of the landing bundle behind a variable-specifier dynamic import (`desktop-three.js`, 140
KB, `three` external), and the `ThreeAsciiObject` draws on the shared canvas only while its window is topmost, the
launcher closed, and nothing could legitimately cover it — placeholder text otherwise. Scene switching swaps retained
geometry in place, as the standalone page does. The landing bundle grew 3 KB.

## August 21 2026 — the desktop becomes the docs landing page

The maintainer asked for an exomux-like windowing demo as the default docs target, with the demos launchable inside it.
The pieces were already on the shelf, which was the point of the parity work: `WorkbenchWindowHost` is library code and
web-clean, the web host already delivers pointer and keyboard events in cell coordinates, and every demo touched
recently had grown an honest render seam. `examples/web/desktop_page.ts` is the assembly: the host owns focus, dragging,
snapping, minimize/maximize, the shelf and double-click-maximize — `handlePointer` took the browser's pointer events
without adaptation — while the page owns a cell-grid painter (wallpaper, title bars, controls, shelf, launcher) and a
demo adapter contract of one `render(width, height)` plus optional key and pointer handlers.

Four windows: a welcome note, the browser monitor (extracted to `browser_monitor.ts`, shared verbatim with the
standalone page), the neon suite (ANSI lines through a small SGR parser, `ansi_cells.ts`, tested headless), and a
GRWizard theme gallery. The API workbench kept its whole page — embedding it in a window is real work, so the launcher
links out to `docs/workbench.html` instead of pretending. `docs/index.html` is now the desktop; the e2e gate grew
budgets for both artifacts (desktop 680 KB against a 780 KB ceiling) and the probe gate holds the desktop to the same
seventeen guarded references as the web root. The neon suite's `PanelRender.body` and the monitor's `composeScreen` both
blit into a window's client rect unchanged — the "render into a rect" discipline paying out exactly as promised.

## August 21 2026 — web parity: the surface, the ratchet, and a browser monitor

"Work on web parity" turned out to mean three things. First the export gap: `mod.web.ts` lacked twenty-nine modules the
terminal root exports that are pure computation — the theme family, keymaps, i18n, permissions, surface animation, the
perf family, and the last three canvas modules. All are web-clean by evidence, not assertion: an esbuild browser probe
of the grown root produced exactly the same seventeen guarded `Deno.*` references as before the change.

Second, the ratchet. Those seventeen are now a pinned allowlist in `scripts/build_web_docs.ts`, which probe-bundles
`mod.web.ts`, both viz entrypoints and the new browser page on every docs build — the viz surfaces at zero references. A
terminal-bound export reaching the web root now fails the `web-pages-build` gate instead of a user's page. The workbench
bundle grew from 568 KB to 829 KB when the exports landed, because only `unicode/width.ts` was marked side-effect-free;
marking the added pure modules (and the i18n/perf directories) tree-shake-safe brought it to 567 KB — under budget and
smaller than before.

Third, the proof by application: `examples/web/exomonitor_page.ts` runs the terminal monitor's own compose, feeds and
tiles in a browser tab, fed by what a browser can honestly measure — the microphone through an AnalyserNode (behind the
gesture browsers require; the tiles wait until granted, as they do on a machine with no GPU) and the JS heap where the
browser reports one. One import fix fell out: the showcase's `theme.ts` reached through the terminal root `mod.ts` for
one palette table, dragging `node:async_hooks` into every consumer; it imports the module itself now.

## August 21 2026 — release 0.5.0

Everything since 0.4.0 in one cut: the kitty graphics passthrough (relay, string sequences, APC boundary, host probe,
XTWINOPS answers), the Three.js scenes as `@ubernaut/exotui/viz/three`, the lock-up fix with its restored per-entry
cost, the microphone source, two themes, and the kill confirmation as the first overlay-turned-window. Version bumped in
`deno.jsonc`, changelog written, `v0.5.0` tagged — CI publishes to JSR on the version move and builds the exomux
binaries on the tag.

## August 21 2026 — the kill confirmation becomes a window

First step of the agreed overlays-as-windows refactor. The kill confirmation was the simplest overlay — one question,
two buttons — so it went first: `EXOMUX_KILL_WINDOW_ID` is now a registry window born `closed` (a state that never
appears in the shelf), presented by the pending-kill signal and closed by its clearing. A projection watcher covers the
third path: a kill window that vanishes while the question is pending — the chrome [x], anything — is a cancel, because
a confirmation nobody saw must never default to killing. Painting goes through the ordinary window dispatcher
(`paintKillWindow` fills the client area; the host draws the chrome), which means stacking, dragging and kitty-graphics
occlusion all come from the window host with no overlay footprint and no transient surface registration.

Input capture stays modal for this step — `modalOpen()` checks the pending-kill signal explicitly while
`exomuxDesktopOverlayOpen` (the graphics predicate) drops it — and the pointer router now derives the button rects from
the projected `clientRect` through the same `exomuxKillWindowButtons` the painter uses, so a click always lands on the
pixels it was aimed at. The bounds-derived `exomuxKillLayout` is gone. One incidental find: `reflowFloatingWindows`
"rescued" the closed kill window on every resize — it now skips every non-`normal` window, which is what closed always
should have meant. The quit modal is the next candidate; the modal input capture relaxes once a general
focused-modal-window grammar exists.

## August 20 2026 — kitty graphics passthrough, first pass

exomux sits between applications that draw images and a host terminal — Ghostty — that can show them. Swallowing the
sequences was honest; relaying them is better, and the maintainer asked for it directly. The design splits along the
same line as everything else here: a pure relay (`src/runtime/kitty_passthrough.ts`) that rewrites sequences and returns
actions, and a thin flush loop in the exomux client that owns visibility, translation and stdout.

The relay's rules are each a test: ids are remapped through per-session blocks so two children calling their image `i=1`
cannot collide at the host; a display command carries the cursor cell it was issued at, a bare transmit does not;
continuation chunks of a chained transmission are relayed untouched and position-free; responses are quieted (`q=2`)
unless the child asked, so a host OK per frame does not land with nobody waiting; delete-all from a child expands to
per-id deletes of that child's images only; and `release()` produces the deletes for everything live, because an image
the compositor cannot account for must not stay on screen.

Queries round-trip. The child's probe is remapped out; Ghostty's reply arrives on the client's stdin as an APC — which
the input reader used to split at the interior ESC of its own terminator and decode as an alt-chord. APC is now one
input boundary and a `terminalApc` event; the controller routes the reply to the relay that claims it and writes it to
that child's pty with the id translated back. This is what makes an application that _probes_ — terminal-browser does —
conclude honestly that graphics work, while the sanitised environment keeps applications that merely sniff env deciding
text. The input envelope refuses APC by design: a terminal reply is not semantic input, and schema v1 says so now.

Policy, deliberately narrow: only the active terminal window's graphics reach the host; a window that stops being active
or stops existing has everything it displayed deleted; inactive windows' streams are drained and dropped, since a
frame-streaming app repaints and a megabyte backlog helps nobody. The client decides whether any of this is on from its
own environment — it is the process that genuinely sits inside the host — via `detectKittyGraphicsCapability`, which now
recognises Ghostty.

Not yet seen on a real terminal, which is the check that matters and is the maintainer's to make: tode inside exomux
inside Ghostty, images landing where the window says. Known limits, recorded: no clipping (an image can overhang a small
window), z-order is the host's image plane rather than exomux's window order, and only the active window relays.

## August 20 2026 — a wall of base64, and the two lies behind it

The maintainer ran tode — a VS Code fork that draws in the terminal — inside exomux, and got a full screen of base64.
The payload was a kitty graphics transmission: tode checks `GHOSTTY_RESOURCES_DIR` and friends to decide whether its
terminal draws images, exomux's PTY children inherit the daemon's environment, and the daemon runs under Ghostty. So
tode was told, in effect, "you are talking to Ghostty" — and exomux's screen model then failed the other half of the
contract, because `parseTerminalControlSequence` knew OSC, CSI and ESC but not APC, and printed the entire
`ESC _ G …
ESC \` transmission as text.

Two fixes, one per lie. The emulator now parses DCS/APC/PM/SOS as string sequences terminated by ST only — BEL is an
OSC-only concession — pending across arbitrary chunk boundaries, with a discard-until-ST mode when a payload outgrows
the 64 KB pending cap, because a single kitty transmit can run to megabytes and dropping the buffer used to mean
printing whatever half arrived next. And the daemon now materialises a full, sanitised environment for every PTY child:
host-terminal identity variables stripped, `TERM=xterm-256color`, `TERM_PROGRAM=exomux`, `COLORTERM=truecolor`, the
spawn request's own env winning over everything. One of the tests runs tode's actual detection predicate against the
sanitised environment and asserts it concludes text-only.

What remains for real support is recorded in the priority queue: the emulator answers no queries (tode's OSC 10/11/4
colour probes fall back gracefully; DSR and DA are simply unanswered), and nothing yet decodes or passes through the
graphics themselves. Those are design tasks — the reply channel has to live daemon-side, and passthrough has to
translate placements — not patches.

## August 19 2026 — the Three.js visualisations, first pass

`@ubernaut/exotui/viz/three` exists: an optional entrypoint like the layout solvers, because the core has no runtime
dependencies and `./viz` keeps that promise. Its projected charts are arithmetic and draw anywhere; this is the other
path, retained geometry through the ASCII pipeline, which costs `three` and buys shading and depth a wireframe cannot
reach.

A scene is deliberately not a `Visualization`. That contract is `render(data) => frame` — synchronous cells — and a
scene is retained geometry rendered on its own schedule. Pretending otherwise would put a GPU pass inside a call meant
to be pure arithmetic. So the shape is build once, update when the data changes, dispose when the tile goes. Everything
else is the same vocabulary: a `DataScene` declares `minimum`, `perEntry`, `weight` and `suits`, and `fitDataScenes`
ranks through the same `scoreFit`, so the two registries are on one scale and a caller can concatenate them.

Three scenes, and the same finding as the flat ones: the demos are not data-driven. The map slab's height field is
`sin(x) * cos(y)` and the rest turn on a pointer signal. What carried over is the form. `three-surface` is a matrix as a
height field, `three-lattice` a volume as a cloud of points that skips empty cells rather than drawing them faintly,
`three-rings` a matrix as a stack of closed loops. Geometry is rebuilt only when the data changes shape, because a
monitor pushes a new reading of the same size sixty times a second.

Tested without a renderer, which is the part worth testing: a flat field is flat, a peak stands above the plain, an
empty volume draws nothing, and a differently shaped reading rebuilds rather than writing past the end.

First pass, and it looks like one: nothing has been seen through the ASCII renderer at a terminal yet, the hex shell and
capture cage have no data reading yet, and no application uses any of it.

## August 19 2026 — exomonitor becomes the worked example (0.4.0)

It moved into `examples/showcases/exomonitor/` beside Inkstone, Orbital Command and GlyphForge, and its tests joined the
root suite as `tests/exomonitor_*.test.ts`. That is where it belonged from the start: nearly every feature of the
visualisation layer exists because building a system monitor needed it, and a library whose worked example lives in
another repository is a library whose worked example drifts.

The README grew a Visualizations section that explains the layer rather than listing it — the rank-and-history model,
what `fitVisualizations` is for and why crowding is reported apart from score, how to draw a frame, how to tile a
screen, and what each file of exomonitor demonstrates. Its numbers were checked against the running code rather than
written from memory; two of them were wrong and are now what the code prints.

Released as 0.4.0 rather than the unpublished 0.3.1, because eleven visualisations, a drawing toolkit, a tiling layer,
an axis layer and the unification of the two charting stacks are not a patch.

The standalone checkout it came from was retired rather than left to drift. Its working tree held nothing the vendored
copy lacked — the only differences were a modal bug already fixed here and a README describing commands that no longer
exist — but its seven commits had no remote, so the history went to a git bundle, verified by restoring it and diffing
the result before anything was deleted.

## August 19 2026 — one charting stack, and the btop graph

The maintainer's call: `src/visual` stays the measuring layer, `src/viz` is the painting one. `visual` answers where
things go and never learns about colour; `viz` decides what glyph and what colour go there. Every duplicate between them
is gone — ticks were already delegated, and now rasterisation lives in `visual/raster.ts` so a line and a series cannot
land one cell apart, `resampleToWidth` sits beside min-max and LTTB in `visual/downsample.ts`, and `viz`'s quadrant
primitive is replaced by a `DotPainter` over `visual`'s `MarkCanvas`.

That last one is the payoff. The mark canvas already had a logical dot space, braille through full-cell backends, and
capability-checked degradation; what it could not express is that a cell has a colour, which is the one thing `viz`
exists for. Wrapping rather than reimplementing gave braille — eight dots to a cell — for the cost of noticing that a
dot space has to be sized for the _resolved_ backend, since a space scaled for braille rasterises to twice the rows
through quadrants.

With that, the overlay became the btop CPU graph: one braille trace per core over the window, each in its own colour,
sixteen of them crossing without becoming a block. It accepts a history of vectors as well as a matrix, because a
sampler produces "every series at each instant" and a chart wants "one series across all instants". Colours run out
before cores do, so beyond the theme's own the palette spins hues at golden-ratio spacing.

Identity by colour alone is the trade a dot backend makes — a braille cell holds eight dots and one colour, so there is
no glyph left to vary. Where that trade is wrong the psychograph draws the same data with a pip per series at cell
resolution, which survives a monochrome terminal. Both are in the ranking; the overlay leads.

`cpu:cores` in exomonitor states no preference any more. It used to ask for a waterfall on the grounds that history per
core is what one frame cannot show — and the overlay shows the same history, more legibly, so stating a preference would
only have been a way of getting it wrong later.

## August 19 2026 — a psychograph of several lines, and a charting stack nobody had used

The psychograph draws one line or many. Several series overlay on one set of axes — a left and a right channel spectrum
on the same graph, three histories against each other — each with its own pip and its own colour, because colour alone
fails a monochrome terminal and a reader who cannot separate two hues. A single series keeps the value ramp: with
nothing to compare against, height says more than identity. Where two series meet the crossing is drawn rather than one
of them being quietly overwritten, which matters precisely because two audio channels agree most of the time and a chart
that hides one for it is a chart claiming they differ.

That needed a model change worth its own line: `accepts` takes a list. One series over time, several over time, and
several read at one instant are the same picture of differently shaped data, and splitting them into three
visualisations would make a caller choose by name rather than by data. `drawStream` picks the accepted kind that best
matches the stream, preferring an exact match so history is not dropped when both are on offer.

exomonitor grew the stereo capture to go with it: `parec` records two channels, the spectra are computed per channel and
the mono mix kept for the existing feed, and `audio:channels` is a `2dt` matrix of one row per channel. Measured at 61
Hz on the maintainer's machine.

Then the maintainer said there was already a version of this somewhere. There was. `src/visual/` is a complete charting
subsystem — eleven modules, eleven test files, exported from `mod.ts` — and nothing imports it. Multi-series overlay, a
mark canvas with braille through full-cell backends and capability degradation, six kinds of scale, axis tick layout
with collision thinning, LTTB downsampling, heatmaps with colour-target degradation, annotations, crosshair and brush
interactions, linked charts, and SVG export. `src/viz/` was built without knowing, and duplicated some of it.

The tick duplicate is gone: `viz/axes.ts` paints over `visual`'s `buildAxis` now, which brought Intl formatting,
emoji-aware label widths and deterministic thinning for free, and turned up a floating-point bug in the shared tick
generator on the way — three times 0.2 is 0.6000000000000001, and it was reaching the tick list. What remains is
recorded in the priority queue: the two stacks meet at colour, and which way that goes is a design call rather than a
refactor to start blind.

## August 19 2026 — the demos, combed for what was actually a visualisation

Thirty-six visualisations across the neon, monitor and neon3d families, and the finding that mattered came before any of
them moved: they are not data-driven. `app/visualizations.ts` renders from a `VisualizationDrive` — phase, cadence,
volatility — and the three.js scenes from a pointer signal. Their "psychograph" is `sin(x·k + phase)`, not a plot of
anything. So nothing was a move; each one is a form re-driven by data, which is a design decision per renderer.

What did port mechanically is what they are all built on: a drawing toolkit. `plot`, lines, paths, arcs, ellipses,
rectangles, and quadrant sub-cells that light a quarter of a character each. The versions in
`app/visualization_primitives.ts` write characters into a string matrix; a visualisation needs a colour per cell, so
these write `VizCell`s. Until this existed every renderer plotted cell by cell and a dial was not writable.

Eleven renderers came out of it, taking the catalogue from twelve to twenty-three. A dial whose sweep is the value; an
odometer for a number that has to read across a room; a strip chart; a honeycomb; a status grid of labelled pills; an
overlay of several series; a scatter at quadrant resolution; and four projected ones — a surface, a ring stack, a point
cloud and a vector field.

Two model gaps surfaced while fitting them. `perEntry` was one-dimensional, which cannot describe a renderer that lays
entries out in a grid — eighty-eight tiles fit a box that is neither eighty-eight columns nor eighty-eight rows — so it
grew a `cells` term and crowding is now bounded by area as well as by each axis. And rank alone cannot separate a
scatter from a heatmap, since both take a matrix, so a visualisation can declare `suits(shape)` and is left out of the
ranking rather than ranked badly when the answer is no.

The projection is arithmetic rather than three.js, deliberately: the core has no runtime dependencies and a wireframe
chart should not add one. The shaded, post-processed look those scenes have is what a `./viz/three` entrypoint would be
for, and it is not started.

Also `src/viz/axes.ts`, which closes a gap the plan has carried since the visualisations shipped: ticks at round
numbers, a value axis, a time axis that drops labels rather than truncating them, and a legend. A layer rather than
something each renderer grew, because a tile two rows tall cannot afford an axis — and nothing in it shrinks the chart
it labels, which is the one bug it must not have.

## August 19 2026 — what fits depends on the data (0.3.1)

A visualisation used to declare one minimum size, which cannot answer the question a tile actually asks. Eighty-eight
cores drawn as bars want eighty-eight columns; four cores want four. Same renderer, same box, right answer in one case
and unreadable in the other.

Each visualisation now declares what one entry costs it — a column for bars and waterfall, a row for rack, nothing for
the scalar views, which draw history rather than entries — plus a weight ranking it among equals. `scoreFit` combines
the absolute floor with that crowding and returns both a score and a reason in words: "fits comfortably", "88 entries
are tight here". `fitVisualizations` ranks every candidate for a shape at a size. Crowding is reported separately from
the score because it answers a different question: the score ranks candidates against each other, crowding says whether
the winner is worth drawing at all.

An `area` renderer joined them, and immediately became the default for anything `0dt`. The psychograph plots one point
per column, which is honest and reads as scatter; a filled body gives the eye an edge to follow. Seeing the two side by
side is what settled it, which is why exomonitor grew a `scripts/preview.ts` that prints a composed screen at any size
without a terminal to resize.

`VisualizationView`'s run pool now grows on demand instead of being fixed at construction. It still draws only into
slots that predate the frame — dependency tracking is asynchronous, so a slot positioned in the frame it was created in
would not move — which costs one clipped frame after a resize and buys a screen-sized composition that cannot run out.

A trace renderer joined them — the vector as a continuous line rather than bars from a baseline. Bars answer "how much
of each" and a trace answers "what shape is this", which is what an equaliser and an oscilloscope are asking. It
resamples across the box, so it declares no per-entry appetite and takes no crowding penalty for two hundred and fifty
six points in forty columns; what it does declare is a floor on entries, because a line between two of them is not a
trace of anything.

That broke a test worth recording rather than just fixing. "Eighty-eight entries score worse than four in the same tile"
had been asserted on the top-ranked fit, and stopped being true once a renderer existed that resamples — the winner
changes identity, and two renderers' scores are not on the same scale. Compared renderer for renderer the claim holds
exactly as before. The general lesson: a ranking test should name the thing it is ranking.

Two renderer bugs surfaced from looking at real feeds. A bar chart scaled to its own data range puts the smaller of any
pair at zero, so `↓1019K/s ↑698K/s` drew one full bar and one empty one — a ranking drawn as a chart. Bars, racks and
areas now take their floor from zero unless the data goes below it, and a caller's domain still wins. And crowding could
not catch the opposite mistake: two entries in thirty-five columns fit perfectly and a spectrogram of them is two
coloured slabs, so a field renderer declares the entries it wants before it earns its weight.

Audio then had to run at sixty. It had been analysing one non-overlapping window per four buffered — 5.9 spectra a
second, three quarters of the audio discarded — and the screen was reading it once a second on the sample tick. Windows
now overlap with a hop of `sampleRate / 60`, sliced at hop boundaries rather than at whatever boundary the recorder
happens to hand over, which is the difference between 50 Hz and 60.0 Hz measured. A feed can declare itself live: its
tile is drawn by its own listener at its own rate, on a second view above the screen, so sixty frames a second costs one
chart rather than the whole terminal — 8.3 ms of a 16.7 ms budget for a 77x18 spectrogram.

exomonitor was rebuilt on it: sources became feeds (overall CPU and per-core load are different questions, not one
panel), the density table became equal tiles, and the panel-to-visualisation mapping became a ranking against live
cardinality. An 18x4 terminal reads `cpu 42%  mem 70%  gpu 10%  net 20K/s` with no special case for it — that is what
falls out when no candidate clears the crowding floor and the tile keeps its number. The settings modal is Box, Frame,
Tabs and List rather than hand-drawn text, with a Display page that shows the registry's own reason for each choice and
lets one be pinned; a pin that stops fitting is ignored rather than obeyed.

## August 18 2026 — animations confirmed (039)

The maintainer ran exomux and confirmed the window and menu animations on a real terminal — the one check headless
mounts cannot perform, and the only thing 039 had been waiting on since Aug 17. Closed.

## August 18 2026 — focus stops meaning selection (044)

Four slices. The task asked for a focus authority; `src/focus.ts` already had one, so the work was extending it rather
than building the second authority `040` had just finished removing. What it genuinely lacked was `disabled`: a probe
showed a disabled control losing its look on a focus change it was not part of, then taking the keyboard on the next
one.

The sketch's other half could not be built as written. It wanted `selected-unfocused` as a component state, but
`ThemeState` indexes `Theme` directly, so a fifth member would demand a fifth style from every theme. Selection belongs
to a row and focus to a component — one list is a single focusable drawing many rows — so the distinction became its own
`SelectionPaintState`, resolved from the two facts that decide it.

Then the colour (two tokens, because the vocabulary requires every foreground to name its ground), the call sites, and
exomux. `Tree` nearly shipped permanently muted: it draws through a `List` it owns that is never focused, and sharing
the tree's state signal would have handed that list every key press the tree receives. It takes an explicit `focusState`
instead.

exomux turned out to have the opposite bug to the one the task was opened for — its panels drew _no_ highlight when
unfocused, losing the user's place rather than de-emphasising it. They now keep it, muted.

Confirmed at a real terminal by the maintainer the same day. The lesson worth keeping is from the follow-up: the first
version's label was unreadable in all fifteen presets, and no test caught it, because every test asserted the two
selections _differed_ rather than that either could be read. Measuring the vocabulary's own `against` pairs found it.

## August 19 2026 — dimensional visualisations (0.3.0)

`@ubernaut/exotui/viz` is published. Data is described by rank and by time — `0d` a number, `0dt` its history, `1d` an
array read now, `1dt` that array over time, up through `3d` — and a visualisation declares the kind it draws while a
stream declares the kind it carries. Pairing them wrongly throws rather than drawing something quietly false. History
can be dropped but never invented, and rank never converts.

Nine renderers: meter, sparkline and psychograph; bars, rack and waterfall; heatmap, the 2D lattice and a volume
projection. The lattice is the flat half of the wireframe lattice, split from its Three.js twin so a flat chart does not
drag a renderer dependency behind it. Colours come from a `viz:*` token group falling back through the chrome and status
tiers, so every existing theme paints charts without knowing they exist.

exomonitor is the exercise that kept it honest, and it earned its keep three times: per-cell colour cannot go through a
Text at all; a component created after the first frame ignores later rectangle changes, which is why the view fixes its
geometry at construction; and the audio equaliser proved the model generalises, because audio bands are `1dt` — the same
kind as per-core CPU load — and are drawn by the same renderers with no audio-specific code. A spectrogram is a
waterfall whose array happens to be frequencies.

## August 19 2026 — exomux published, and the showcase kernel promoted (0.2.0)

`@ubernaut/exomux@0.1.0` is on JSR, and `@ubernaut/exotui@0.2.0` with it. Publishing exomux so someone can build on it
turned out to require answering a question the repository had avoided: exomux imported the showcase kernel from
`examples/showcases/shared/`, and `examples/` is not published. A module the flagship application imports in three files
is not an example, so it moved to `src/showcase/` and ships as `./showcase`.

The other half was the proving ground itself. exomux develops against the working tree, which is the point of it, but a
published package cannot ship `../../mod.ts`. Deno's `links` field resolves that: the manifest declares
`jsr:@ubernaut/exotui@^0.2.0`, and `links` points local resolution at the tree. Confirmed by the sandbox's own refusal
to fetch anything published today — a resolution that reached the network would have failed, and it did not.

Forty-five publish blockers in exomux, thirty-eight of them the same inferred-Signal shape. The promotion also exposed
two in the showcase kernel, which had never been public API and so had never been checked.

## August 19 2026 — published, as exotui (0.1.0)

`@ubernaut/exotui@0.1.0` is on JSR. Nothing had ever been published, though it was easy to believe otherwise: the
`release-check` gate has reported "ok release dry run" for months, and a dry run proves a package _would_ publish, not
that it has — the same trap as `api-reference`, whose task printed the reference instead of checking it.

The package was renamed before its first publish. It had been `@ubernaut/deno-tui`, after the project it is forked from,
while everything else called it exotui; the published name is permanent, so it was the last cheap moment to fix it. 83
files, and not cosmetic — `src/tooling/init_templates.ts` scaffolds projects that import the specifier, so a mismatch
would have broken every generated project.

Publishing runs from GitHub Actions over OIDC, with no stored secret, and runs `release-check` before `deno publish`
because JSR versions are immutable. The push triggered two runs, since the workflow file arrived in the push that
triggered it; both succeeded, because `deno publish` skips a version that already exists.

The slow-type work done for the `release-check` gate the day before turned out to be the actual precondition: those
thirteen annotations were JSR's requirement, not a local nicety.

## August 18 2026 — seven red health gates, four causes

`deno task health` had been red at `main` for a while. The six the plan listed collapsed into four causes once they were
read properly, and a seventh was never listed.

`release-check` was not its own failure: it shells out to `package_check.ts --quiet`, so it exited with that script's
code and printed nothing. Underneath was a real one — `deno publish --dry-run` rejecting 13 JSR slow-type sites.
`api-inventory` reported a duplicate `createApp` and a module that does not exist, both because its scanner is a regex
over raw source and `src/tooling/init_templates.ts` embeds four scaffolded projects as template literals; it was reading
that embedded source as the module's own API. `package-check` wanted two modules `040` and `042` had promoted to be
declared in the ratchet as well as the baseline. `web-pages-build` failed on a bare specifier esbuild cannot resolve.
`format` and `api-reference` were stale rather than broken.

The masking fix is the one worth remembering. The first version blanked module specifiers too, cutting the inventory
from 4,231 symbols to 1 — caught by diffing the whole symbol list before and after rather than trusting an exit code.
The finished version removes exactly the seven phantom symbols and nothing else.

`e2e` was red at `main` too and appeared in no list. Its bundle budget had been reading a stale artifact, because a
failing `web:pages:build` leaves the last good bundle checked in; the true size is 566,013 against a 500,000 ceiling set
when the bundle was 373,457. Raised to 600,000 deliberately, with the measurements recorded, because the bundle is
already minified and tree-shaken and no single input is above 6.5% of it.

## August 18 2026 — the wrap that got 60x slower

`render/textbox-wrap-250` had been failing its 5 ms budget at 10.9–15.0 ms. Bisected to `795e2d70` (Jul 21), which made
textbox wrapping grapheme-aware — correct for emoji, combining marks and CJK, and 60x slower. Profiling put 77% of the
cost in the grapheme segmenter rather than the wrap loop everyone would have looked at first.

Inside ASCII, every rule that joins two scalars into one cluster needs a code point at or above U+0080; the single
exception is CR × LF. So an ASCII fast path is exact rather than approximate. It took `graphemeBoundaries` from 7.07 ms
to 0.43 ms, and the case from 10.9–15.0 ms to 1.3–2.3 ms. Verified three ways: the official UAX #29 break test still
passes, boundaries agree with `Intl.Segmenter` across every ASCII code point in context, and wrap output is
byte-identical to a fixture captured from the previous implementation.

## August 18 2026 — planning structure

Adopted the [vibe-plan](https://github.com/ubernaut/vibe-plan) layout: `plan/PLAN.md` became the user-owned
`plan/plan.md`, and `arch/`, `test/`, `log/`, `refs/`, `todo/priority.md`, and `todo/hiatus/` were populated from the
repository as it actually is. Two stale claims in the old plan were corrected in the process: kitty graphics is not "not
started" (`src/runtime/kitty_graphics.ts`, 360 lines), and `025` is not on hiatus (reactivated Aug 17).

## August 18 2026 — theme editor (042)

A theme editor as a first-class exotui feature, in five slices: a vocabulary of forty-one control tokens with fallback
chains, pure editing functions over the interchange document, an OKLCH colour picker, the editor controller and theme
library, and the exomux window that hosts it.

It exists because three rounds of picking a palette by hand went wrong. The vocabulary names what is on screen (an
active title bar, a scrollbar thumb) instead of only what it means (an accent), and each foreground declares the
background it is read against, so the editor answers "can this be read" instead of leaving it to taste.

Corrected the same day on user direction: presets are read-only, opening the editor starts a new theme based on the
selected one, and the entry point moved from the start menu to a `[ new ]` button in the settings theme header.

## August 18 2026 — hardening from field reports

- **Sessions.** A terminated exomux session no longer lingers as a "stopped" row holding its number; probing reconciles
  and sweeps, so `-n` takes the lowest free number back.
- **Version skew (041 follow-up).** A newly installed client bricked reattachment to a daemon started before it: the
  shared-state message it sent was unknown to that host, which closed the connection and took every live terminal with
  it. Capabilities are now advertised in the descriptor and gated on; an unknown message from an authenticated client is
  refused, not fatal.
- **Modals.** Responsive sizing that truncated its own contents is not responsive. Prose wraps, the key reference
  reflows from two columns to one to stacked and scrolls, and boxes size around their wrapped bodies.

## August 17–18 2026 — multi-client shared state (041)

Two clients on one daemon now agree on the desktop: session removal reconciles everywhere, appearance and window
lifecycle ride a generic shared-state channel on the host. Geometry deliberately stays local — a phone and a laptop do
not want the same rectangles — and so do maximize and focus, which the mobile layout derives from the viewport.

## August 17 2026 — pointer input architecture (040)

The mouse stack was rebuilt around one authority after chained fixes stopped holding. Ordered pointer targets, a
transform applied once at ingress, a pure gesture reducer, and a golden hit map as the safety net. The slowest pointer
test file went from 11 s to 378 ms. The user's verdict that prompted it — "you're trying to chain hacks instead of
thinking about how the big picture should fit together" — is the reason the plan structure now insists on discrete,
independently testable modules.

## August 2026 — exomux as the proving ground (027–039)

Active backgrounds, output backpressure, butterchurn favourites and GPU fidelity, transparent window stacking, the
network panel with Tailscale and scp, a UX and multi-client hardening pass, a demo QA pass, and window and menu
animations. Field reports from daily use drove nearly all of it.

## July–August 2026 — back-feeding the library (031, 036, 037)

The compositing surface, richer List/Tree/Modal/Input/ContextMenu, a real TerminalScreen, window-host niceties, and the
animated-background and software-cursor helpers were promoted from exomux into exotui, and exomux rewritten to consume
them. Textual and OpenTUI parity was catalogued as a backlog to pull from rather than a checklist to complete.

## Earlier 2026 — library foundations (001–022)

Web console parity and the GitHub Pages build, terminal portability, the windowing and overlay API, widget interaction
contracts, JSDoc coverage, visual regression, the form system, theme standardisation, performance benchmarks, API
stability and packaging, an end-to-end web suite, a top-to-bottom architecture audit and the refactor that followed, a
range-aware render queue, and a repo-shape reduction.
