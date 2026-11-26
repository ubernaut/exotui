// Copyright 2023 Im-Beast. MIT license.
import type { TerminalScreenController } from "./terminal_screen.ts";
import { clamp } from "../utils/numbers.ts";

/** Terminal scrollback interaction mode. */
export type TerminalScrollbackMode = "live" | "copy";

/** How copy-mode scrollback anchors its viewport when the terminal or viewport resizes. */
export type TerminalScrollbackResizeAnchor = "top" | "center" | "live";

/** Line range selected in terminal copy mode. */
export interface TerminalScrollbackSelection {
  anchor: number;
  focus: number;
}

/** Options for constructing a terminal scrollback controller. */
export interface TerminalScrollbackControllerOptions {
  screen: TerminalScreenController;
  viewportRows?: number;
  mode?: TerminalScrollbackMode;
  offset?: number;
  query?: string;
  selection?: TerminalScrollbackSelection;
  /** Snap back to live bottom automatically whenever the screen or viewport resizes. */
  snapToLiveOnResize?: boolean;
  /**
   * Copy-mode resize anchoring policy:
   * - `"top"` preserves the raw top offset (default when `snapToLiveOnResize` is false).
   * - `"center"` keeps the line in the middle of the viewport centered across height changes,
   *   width reflows, and resize-triggered `CSI 3 J` history redraws (e.g. `agy`).
   * - `"live"` snaps copy mode back to the live bottom on resize (same as `snapToLiveOnResize: true`).
   */
  resizeAnchor?: TerminalScrollbackResizeAnchor;
  /**
   * Optional predicate reporting whether output is currently frozen by a
   * synchronized-output or post-clear burst hold; while `true`, pending
   * post-resize `CSI 3 J` re-anchoring waits for the burst to settle.
   */
  isOutputHeld?: () => boolean;
}

/** Serializable terminal scrollback/copy-mode inspection. */
export interface TerminalScrollbackInspection {
  mode: TerminalScrollbackMode;
  offset: number;
  maxOffset: number;
  viewportRows: number;
  totalRows: number;
  scrollbackRows: number;
  liveRows: number;
  visibleRows: string[];
  query?: string;
  matches: number[];
  activeMatch?: number;
  selection?: TerminalScrollbackSelection;
  selectedText?: string;
}

/** Allocation-light viewport state for render and input hot paths. */
export interface TerminalScrollbackViewportInspection {
  mode: TerminalScrollbackMode;
  offset: number;
  maxOffset: number;
  viewportRows: number;
  totalRows: number;
  scrollbackRows: number;
  liveRows: number;
}

interface PendingResizeAnchor {
  readonly text: string;
  readonly prevText?: string;
  readonly nextText?: string;
  readonly deltaFromMid: number;
  readonly ratio: number;
  awaitingReplay: boolean;
  readonly armedAt: number;
}

const RESIZE_REANCHOR_WINDOW_MS = 15_000;

/** Renderer-neutral scrollback and copy-mode controller for terminal screen models. */
export class TerminalScrollbackController {
  readonly screen: TerminalScreenController;
  readonly #resizeAnchor: TerminalScrollbackResizeAnchor;
  readonly #isOutputHeld?: () => boolean;
  #viewportRows: number;
  #mode: TerminalScrollbackMode;
  #offset: number;
  #query?: string;
  #matches: number[] = [];
  #activeMatch = -1;
  #selection?: TerminalScrollbackSelection;
  #lastEvictedRows: number;
  #lastClearedCount: number;
  #lastReflowGeneration: number;
  #lastScreenColumns: number;
  #lastScreenRows: number;
  #pendingResizeAnchor?: PendingResizeAnchor;

  constructor(options: TerminalScrollbackControllerOptions) {
    this.screen = options.screen;
    this.#resizeAnchor = options.resizeAnchor ?? (options.snapToLiveOnResize ? "live" : "top");
    this.#isOutputHeld = options.isOutputHeld;
    this.#viewportRows = normalizePositiveInteger(options.viewportRows, this.screen.rows);
    this.#mode = options.mode ?? "live";
    this.#offset = Math.max(0, Math.floor(options.offset ?? this.#maxOffset()));
    this.#query = normalizeQuery(options.query);
    this.#selection = normalizeSelection(options.selection, this.#rowCount());
    this.#lastEvictedRows = this.screen.scrollbackEvictedRows;
    this.#lastClearedCount = this.screen.scrollbackClearedCount;
    this.#lastReflowGeneration = this.screen.reflowGeneration;
    this.#lastScreenColumns = this.screen.columns;
    this.#lastScreenRows = this.screen.rows;
    this.#refreshSearch();
    this.#clampOffset();
  }

  get mode(): TerminalScrollbackMode {
    this.#syncScreen();
    return this.#mode;
  }

  get offset(): number {
    this.#syncScreen();
    return this.#mode === "live" ? this.#maxOffset() : this.#offset;
  }

  /**
   * Snapshots the middle line currently in view before a resize or resize-induced
   * full-history redraw (`CSI 3 J`) so `"center"` resize anchoring can keep that
   * line centered on screen after the resize settles.
   */
  prepareResize(): void {
    this.#syncScreen();
    if (this.#mode !== "copy" || this.#resizeAnchor !== "center") return;
    if (this.#pendingResizeAnchor?.awaitingReplay) return;
    this.#captureCenterAnchor();
  }

  enterCopyMode(): void {
    // The alternate screen has no scrollback of its own, and the main buffer's
    // history belongs to a different screen. Full-screen apps (tmux, vim, less)
    // own their viewport, so copy mode stays disabled while they are attached.
    if (this.#syncScreen()) return;
    if (this.#mode === "copy") return;
    this.#mode = "copy";
    this.#offset = this.#maxOffset();
  }

  /**
   * Reconciles copy-mode state with screen transitions:
   * - Alternate screen forces live mode so main-buffer history cannot paint
   *   over a full-screen app.
   * - Explicit scrollback clears (`CSI 3 J` / reset) snap back to live bottom
   *   unless `"center"` resize anchoring is armed and waiting for a child
   *   redraw to restore the anchored middle line.
   * - Width reflows (`reflowGeneration`) and front-of-ring evictions remap
   *   `#offset` and `#selection` so viewed lines stay anchored while output
   *   prints or wraps.
   */
  #syncScreen(): boolean {
    const evicted = this.screen.scrollbackEvictedRows;
    const cleared = this.screen.scrollbackClearedCount;
    const reflowGeneration = this.screen.reflowGeneration;
    const screenColumns = this.screen.columns;
    const screenRows = this.screen.rows;
    const evictedDelta = evicted - this.#lastEvictedRows;
    const clearedChanged = cleared !== this.#lastClearedCount;
    const reflowChanged = reflowGeneration !== this.#lastReflowGeneration;
    const screenResized = screenColumns !== this.#lastScreenColumns || screenRows !== this.#lastScreenRows;
    this.#lastEvictedRows = evicted;
    this.#lastClearedCount = cleared;
    this.#lastReflowGeneration = reflowGeneration;
    this.#lastScreenColumns = screenColumns;
    this.#lastScreenRows = screenRows;

    if (this.screen.alternate) {
      if (this.#mode !== "live") {
        this.#mode = "live";
        this.#offset = this.#maxOffset();
      }
      this.#selection = undefined;
      this.#pendingResizeAnchor = undefined;
      return true;
    }

    if (this.#mode === "copy") {
      if (this.#resizeAnchor === "live" && screenResized) {
        this.#mode = "live";
        this.#selection = undefined;
        this.#pendingResizeAnchor = undefined;
        this.#offset = this.#maxOffset();
      } else if (clearedChanged) {
        const anchor = this.#pendingResizeAnchor;
        if (this.#resizeAnchor === "center" && anchor && Date.now() - anchor.armedAt <= RESIZE_REANCHOR_WINDOW_MS) {
          anchor.awaitingReplay = true;
          this.#selection = undefined;
          this.#tryResolvePendingResizeAnchor();
        } else {
          this.#mode = "live";
          this.#selection = undefined;
          this.#pendingResizeAnchor = undefined;
          this.#offset = this.#maxOffset();
        }
      } else if (this.#pendingResizeAnchor?.awaitingReplay) {
        this.#tryResolvePendingResizeAnchor();
      } else if (reflowChanged) {
        if (this.#resizeAnchor === "center") {
          const oldMid = this.#offset + Math.floor(this.#viewportRows / 2);
          const mappedMid = this.screen.mapRowFromLastReflow(oldMid);
          if (mappedMid !== undefined) {
            this.#offset = clamp(mappedMid - Math.floor(this.#viewportRows / 2), 0, this.#maxOffset());
          } else if (evictedDelta > 0) {
            this.#offset = Math.max(0, this.#offset - evictedDelta);
          }
        } else if (evictedDelta > 0) {
          this.#offset = Math.max(0, this.#offset - evictedDelta);
        }
        if (this.#selection) {
          const mappedAnchor = this.screen.mapRowFromLastReflow(this.#selection.anchor);
          const mappedFocus = this.screen.mapRowFromLastReflow(this.#selection.focus);
          this.#selection = {
            anchor: mappedAnchor ?? Math.max(0, this.#selection.anchor - Math.max(0, evictedDelta)),
            focus: mappedFocus ?? Math.max(0, this.#selection.focus - Math.max(0, evictedDelta)),
          };
        }
      } else if (evictedDelta > 0) {
        this.#offset = Math.max(0, this.#offset - evictedDelta);
        if (this.#selection) {
          this.#selection = {
            anchor: Math.max(0, this.#selection.anchor - evictedDelta),
            focus: Math.max(0, this.#selection.focus - evictedDelta),
          };
        }
      }
    }
    return false;
  }

  exitCopyMode(): void {
    this.#syncScreen();
    this.#mode = "live";
    this.#selection = undefined;
    this.#pendingResizeAnchor = undefined;
    this.#clampOffset();
  }

  toggleCopyMode(): TerminalScrollbackMode {
    this.#syncScreen();
    if (this.#mode === "copy") this.exitCopyMode();
    else this.enterCopyMode();
    return this.#mode;
  }

  setViewportRows(rows: number): void {
    const next = normalizePositiveInteger(rows, this.#viewportRows);
    this.#syncScreen();
    const changed = next !== this.#viewportRows;
    if (changed && this.#mode === "copy") {
      if (this.#resizeAnchor === "live") {
        this.#viewportRows = next;
        this.exitCopyMode();
        return;
      }
      if (this.#resizeAnchor === "center") {
        const oldMid = this.#offset + Math.floor(this.#viewportRows / 2);
        if (!this.#pendingResizeAnchor?.awaitingReplay) this.#captureCenterAnchor();
        this.#viewportRows = next;
        this.#offset = clamp(oldMid - Math.floor(this.#viewportRows / 2), 0, this.#maxOffset());
        return;
      }
    }
    this.#viewportRows = next;
    this.#clampOffset();
  }

  scrollLines(delta: number): number {
    if (this.#syncScreen()) return this.offset;
    this.#pendingResizeAnchor = undefined;
    if (this.#mode !== "copy") this.enterCopyMode();
    this.#offset = clamp(this.#offset + Math.trunc(delta), 0, this.#maxOffset());
    return this.#offset;
  }

  page(delta: number): number {
    return this.scrollLines(Math.trunc(delta) * this.#viewportRows);
  }

  toTop(): number {
    if (this.#syncScreen()) return this.offset;
    this.#pendingResizeAnchor = undefined;
    if (this.#mode !== "copy") this.enterCopyMode();
    this.#offset = 0;
    return this.#offset;
  }

  toBottom(): number {
    if (this.#syncScreen()) return this.offset;
    this.#pendingResizeAnchor = undefined;
    if (this.#mode !== "copy") this.enterCopyMode();
    this.#offset = this.#maxOffset();
    return this.#offset;
  }

  search(query: string | undefined): number[] {
    this.#syncScreen();
    this.#pendingResizeAnchor = undefined;
    this.#query = normalizeQuery(query);
    this.#refreshSearch();
    if (this.#matches.length > 0) {
      this.enterCopyMode();
      this.#activeMatch = 0;
      this.#offset = clamp(this.#matches[0]!, 0, this.#maxOffset());
    }
    return Array.from(this.#matches);
  }

  nextMatch(delta = 1): number | undefined {
    this.#syncScreen();
    this.#pendingResizeAnchor = undefined;
    if (this.#matches.length === 0) return undefined;
    this.enterCopyMode();
    this.#activeMatch = (this.#activeMatch + Math.trunc(delta) + this.#matches.length) % this.#matches.length;
    const row = this.#matches[this.#activeMatch]!;
    this.#offset = clamp(row, 0, this.#maxOffset());
    return row;
  }

  setSelection(anchor: number, focus = anchor): TerminalScrollbackSelection | undefined {
    this.#syncScreen();
    this.#pendingResizeAnchor = undefined;
    const rowCount = this.#rowCount();
    this.#selection = normalizeSelection({ anchor, focus }, rowCount);
    if (this.#selection) {
      this.enterCopyMode();
      this.#offset = clamp(Math.min(this.#selection.anchor, this.#selection.focus), 0, this.#maxOffset());
    }
    return this.#selection ? { ...this.#selection } : undefined;
  }

  selectVisibleRow(row: number, extend = false): TerminalScrollbackSelection | undefined {
    this.#syncScreen();
    const rowCount = this.#rowCount();
    if (rowCount === 0) return undefined;
    const focus = clamp(this.offset + Math.trunc(row), 0, rowCount - 1);
    const anchor = extend && this.#selection ? this.#selection.anchor : focus;
    return this.#setSelectionAndReveal(anchor, focus, rowCount);
  }

  moveSelection(delta: number, extend = true): TerminalScrollbackSelection | undefined {
    this.#syncScreen();
    const rowCount = this.#rowCount();
    if (rowCount === 0) return undefined;
    const current = this.#selection?.focus ?? this.offset;
    const focus = clamp(current + Math.trunc(delta), 0, rowCount - 1);
    const anchor = extend ? this.#selection?.anchor ?? current : focus;
    return this.#setSelectionAndReveal(anchor, focus, rowCount);
  }

  clearSelection(): void {
    this.#selection = undefined;
  }

  copySelection(): string {
    this.#syncScreen();
    const rows = this.#rows();
    return selectedRowsText(rows, this.#selection);
  }

  inspect(): TerminalScrollbackInspection {
    this.#syncScreen();
    const rows = this.#rows();
    this.#refreshSearch(rows);
    const viewport = this.#viewportInspection(rows.length);
    const selection = this.#selection ? { ...this.#selection } : undefined;
    const inspection: TerminalScrollbackInspection = {
      ...viewport,
      visibleRows: visibleRows(rows, viewport.offset, viewport.viewportRows),
      matches: Array.from(this.#matches),
    };
    if (this.#query) inspection.query = this.#query;
    if (this.#activeMatch >= 0) inspection.activeMatch = this.#activeMatch;
    if (selection) {
      inspection.selection = selection;
      inspection.selectedText = selectedRowsText(rows, selection);
    }
    return inspection;
  }

  /** Returns viewport metrics without cloning or converting terminal rows. */
  inspectViewport(): TerminalScrollbackViewportInspection {
    this.#syncScreen();
    return this.#viewportInspection(this.#rowCount());
  }

  #viewportInspection(totalRows: number): TerminalScrollbackViewportInspection {
    this.#clampOffset(totalRows);
    const maxOffset = this.#maxOffset(totalRows);
    return {
      mode: this.#mode,
      offset: this.#mode === "live" ? maxOffset : this.#offset,
      maxOffset,
      viewportRows: this.#viewportRows,
      totalRows,
      scrollbackRows: this.screen.scrollbackRows,
      liveRows: this.screen.rows,
    };
  }

  #rows(): string[] {
    // While the alternate screen is active only its live rows exist; the main
    // buffer's scrollback belongs to the screen underneath it.
    if (this.screen.alternate) return this.screen.textRows();
    const scrollbackRows = this.screen.scrollbackTextRows();
    const liveRows = this.screen.textRows();
    const rows = new Array<string>(scrollbackRows.length + liveRows.length);
    let write = 0;
    for (let index = 0; index < scrollbackRows.length; index += 1) rows[write++] = scrollbackRows[index]!;
    for (let index = 0; index < liveRows.length; index += 1) rows[write++] = liveRows[index]!;
    return rows;
  }

  #maxOffset(rowCount = this.#rowCount()): number {
    return Math.max(0, rowCount - this.#viewportRows);
  }

  #rowCount(): number {
    if (this.screen.alternate) return this.screen.rows;
    return this.screen.scrollbackRows + this.screen.rows;
  }

  #clampOffset(rowCount = this.#rowCount()): void {
    const maxOffset = this.#maxOffset(rowCount);
    this.#offset = this.#mode === "live" ? maxOffset : clamp(this.#offset, 0, maxOffset);
  }

  #refreshSearch(rowSnapshot?: readonly string[]): void {
    const query = this.#query;
    if (!query) {
      this.#matches = [];
    } else {
      const rows = rowSnapshot ?? this.#rows();
      const matches: number[] = [];
      for (let index = 0; index < rows.length; index += 1) {
        if (rows[index]!.toLowerCase().includes(query)) matches.push(index);
      }
      this.#matches = matches;
    }
    if (this.#matches.length === 0) this.#activeMatch = -1;
    else this.#activeMatch = clamp(this.#activeMatch, 0, this.#matches.length - 1);
  }

  #setSelectionAndReveal(
    anchor: number,
    focus: number,
    rowCount: number,
  ): TerminalScrollbackSelection | undefined {
    this.#selection = normalizeSelection({ anchor, focus }, rowCount);
    if (!this.#selection) return undefined;
    this.enterCopyMode();
    this.#revealRow(this.#selection.focus);
    return { ...this.#selection };
  }

  #revealRow(row: number): void {
    const target = clamp(Math.trunc(row), 0, Math.max(0, this.#rowCount() - 1));
    if (target < this.#offset) {
      this.#offset = target;
    } else if (target >= this.#offset + this.#viewportRows) {
      this.#offset = clamp(target - this.#viewportRows + 1, 0, this.#maxOffset());
    }
  }

  #captureCenterAnchor(): void {
    const rowCount = this.#rowCount();
    if (rowCount === 0) return;
    const clampedOffset = clamp(this.#offset, 0, this.#maxOffset(rowCount));
    const cellRows = this.screen.cellRowsRange(clampedOffset, this.#viewportRows);
    const lines = cellRows.map(normalizedCellRowText);
    const midVis = Math.floor(lines.length / 2);
    let anchorVis = -1;
    for (let distance = 0; distance < lines.length; distance += 1) {
      if (midVis - distance >= 0 && lines[midVis - distance]!.length > 0) {
        anchorVis = midVis - distance;
        break;
      }
      if (distance > 0 && midVis + distance < lines.length && lines[midVis + distance]!.length > 0) {
        anchorVis = midVis + distance;
        break;
      }
    }
    if (anchorVis < 0) return;
    let prevText: string | undefined;
    for (let row = anchorVis - 1; row >= 0; row -= 1) {
      if (lines[row]!.length > 0) {
        prevText = lines[row]!;
        break;
      }
    }
    let nextText: string | undefined;
    for (let row = anchorVis + 1; row < lines.length; row += 1) {
      if (lines[row]!.length > 0) {
        nextText = lines[row]!;
        break;
      }
    }
    this.#pendingResizeAnchor = {
      text: lines[anchorVis]!,
      ...(prevText ? { prevText } : {}),
      ...(nextText ? { nextText } : {}),
      deltaFromMid: anchorVis - midVis,
      ratio: (clampedOffset + midVis) / Math.max(1, rowCount - 1),
      awaitingReplay: false,
      armedAt: Date.now(),
    };
  }

  #tryResolvePendingResizeAnchor(): void {
    const anchor = this.#pendingResizeAnchor;
    if (!anchor || !anchor.awaitingReplay) return;
    if (this.screen.synchronizedOutput || this.#isOutputHeld?.()) return;
    const hasContent = this.screen.scrollbackRows > 0 ||
      this.screen.textRows().some((line) => line.trim().length > 0);
    if (!hasContent) {
      if (Date.now() - anchor.armedAt > RESIZE_REANCHOR_WINDOW_MS) {
        this.#pendingResizeAnchor = undefined;
        this.#mode = "live";
        this.#offset = this.#maxOffset();
      }
      return;
    }
    const rows = this.#rows();
    const matchedRow = findBestAnchorRow(rows, anchor);
    if (matchedRow !== undefined) {
      this.#pendingResizeAnchor = undefined;
      const targetMid = clamp(matchedRow - anchor.deltaFromMid, 0, rows.length - 1);
      this.#offset = clamp(targetMid - Math.floor(this.#viewportRows / 2), 0, this.#maxOffset(rows.length));
      return;
    }
    // Wait until scrollback actually repopulates (or the re-anchor window expires)
    // before giving up: inline TUIs like agy often paint a small composer frame
    // right after `CSI 3 J` before streaming the full multi-megabyte history dump.
    if (this.screen.scrollbackRows > 0 || Date.now() - anchor.armedAt > RESIZE_REANCHOR_WINDOW_MS) {
      this.#pendingResizeAnchor = undefined;
      this.#mode = "live";
      this.#offset = this.#maxOffset(rows.length);
    }
  }
}

function normalizedCellRowText(
  row: readonly { char?: string; continuation?: boolean; wrapPadding?: boolean }[],
): string {
  let raw = "";
  for (let i = 0; i < row.length; i += 1) {
    const cell = row[i];
    if (!cell || cell.continuation || cell.wrapPadding) continue;
    raw += cell.char ?? " ";
  }
  return normalizeAnchorText(raw);
}

function normalizeAnchorText(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function anchorLineMatches(candidate: string, needle: string): boolean {
  if (!candidate || !needle) return false;
  if (candidate === needle) return true;
  if (needle.length >= 6 && candidate.includes(needle)) return true;
  if (candidate.length >= 12 && needle.startsWith(candidate)) return true;
  const head = needle.slice(0, Math.min(needle.length, 20));
  return head.length >= 8 && candidate.includes(head);
}

function findBestAnchorRow(rows: readonly string[], anchor: PendingResizeAnchor): number | undefined {
  const normalized = rows.map(normalizeAnchorText);
  const needle = anchor.text;
  const head = needle.slice(0, Math.min(needle.length, 12));
  const expectedRow = anchor.ratio * Math.max(0, normalized.length - 1);
  let bestRow: number | undefined;
  let bestScore = -Infinity;
  for (let row = 0; row < normalized.length; row += 1) {
    const current = normalized[row]!;
    if (!current) continue;
    let score = 0;
    if (current === needle) {
      score = 100;
    } else if (needle.length >= 6 && current.includes(needle)) {
      score = 90;
    } else if (
      (head.length >= 6 && current.includes(head)) ||
      (current.length >= 12 && needle.startsWith(current))
    ) {
      const next = row + 1 < normalized.length ? normalized[row + 1]! : "";
      const joinedSpace = next ? `${current} ${next}` : current;
      const joinedTight = next ? `${current}${next}` : current;
      if (joinedSpace.includes(needle) || joinedTight.includes(needle)) score = 85;
      else if (head.length >= 10) score = 70;
      else continue;
    } else {
      continue;
    }
    if (anchor.prevText) {
      for (let prev = Math.max(0, row - 3); prev < row; prev += 1) {
        if (anchorLineMatches(normalized[prev]!, anchor.prevText)) {
          score += 30;
          break;
        }
      }
    }
    if (anchor.nextText) {
      for (let next = row + 1; next <= Math.min(normalized.length - 1, row + 3); next += 1) {
        if (anchorLineMatches(normalized[next]!, anchor.nextText)) {
          score += 30;
          break;
        }
      }
    }
    score -= (Math.abs(row - expectedRow) / Math.max(1, normalized.length)) * 20;
    if (score > bestScore) {
      bestScore = score;
      bestRow = row;
    }
  }
  return bestRow;
}

function normalizePositiveInteger(value: number | undefined, fallback: number): number {
  if (!Number.isFinite(value)) return Math.max(1, Math.floor(fallback));
  return Math.max(1, Math.floor(value!));
}

function normalizeQuery(query: string | undefined): string | undefined {
  const trimmed = query?.trim().toLowerCase();
  return trimmed ? trimmed : undefined;
}

function normalizeSelection(
  selection: TerminalScrollbackSelection | undefined,
  rowCount: number,
): TerminalScrollbackSelection | undefined {
  if (!selection || rowCount <= 0) return undefined;
  return {
    anchor: clamp(Math.trunc(selection.anchor), 0, rowCount - 1),
    focus: clamp(Math.trunc(selection.focus), 0, rowCount - 1),
  };
}

function selectedRowsText(rows: readonly string[], selection: TerminalScrollbackSelection | undefined): string {
  if (!selection) return "";
  const start = Math.min(selection.anchor, selection.focus);
  const end = Math.max(selection.anchor, selection.focus);
  let text = "";
  for (let index = start; index <= end; index += 1) {
    if (index > start) text += "\n";
    text += rows[index] ?? "";
  }
  return text;
}

function visibleRows(rows: readonly string[], offset: number, viewportRows: number): string[] {
  const end = Math.min(rows.length, offset + viewportRows);
  const visible: string[] = [];
  for (let index = offset; index < end; index += 1) visible.push(rows[index]!);
  return visible;
}
