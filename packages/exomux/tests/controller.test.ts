// Copyright 2023 Im-Beast. MIT license.

import { assert, assertEquals, assertStringIncludes, assertThrows } from "./deps.ts";
import { MemoryStore } from "@ubernaut/exotui";
import { grWizardThemePalettes } from "@ubernaut/exotui";
import { createTestMousePress } from "@ubernaut/exotui/testing";
import { createExomuxController, EXOMUX_WARNING_TTL_MS } from "../controller.ts";
import {
  EXOMUX_T2_SWATCHES,
  EXOMUX_THEMES,
  type ExomuxAttachResult,
  type ExomuxClientPort,
  type ExomuxOutputFrame,
  type ExomuxSessionSummary,
  type ExomuxSpawnOptions,
  exomuxTheme,
  exomuxWindowId,
  normalizeExomuxWorkspaceState,
} from "../model.ts";
import { launchInitialExomuxTerminalIfEmpty, parseExomuxShowcaseArgs } from "../main.ts";
import { exomuxTerminalForegroundRgb, exomuxTerminalRgb } from "../terminal_palette.ts";
import { encodeTerminalIndexedColor, encodeTerminalRgbColor } from "@ubernaut/exotui/terminal";

const BOUNDS = { column: 0, row: 2, width: 120, height: 34 } as const;
const THEME_RGB_FIELDS = [
  "background",
  "surface",
  "surfaceStrong",
  "border",
  "text",
  "muted",
  "accent",
  "success",
  "warning",
  "danger",
] as const;

Deno.test("Exomux includes every Workbench theme and its six-family T2 palette", () => {
  assertEquals(EXOMUX_THEMES.map((theme) => theme.id), [
    "midnight",
    "amber",
    "matrix",
    "paper",
    ...grWizardThemePalettes.map((palette) => palette.name),
    "t2",
    "templeos",
    "miami",
    "nosferatu",
    "sabbath",
  ]);
  assertEquals(new Set(EXOMUX_THEMES.map((theme) => theme.id)).size, EXOMUX_THEMES.length);

  const workbenchMappings = [
    ["background", "bg"],
    ["surface", "surface"],
    ["surfaceStrong", "panelAlt"],
    ["border", "borderStrong"],
    ["text", "text"],
    ["muted", "textMuted"],
    ["accent", "accent"],
    ["success", "success"],
    ["warning", "warning"],
    ["danger", "danger"],
  ] as const;
  for (const palette of grWizardThemePalettes) {
    const theme = exomuxTheme(palette.name);
    assertEquals(theme.label, palette.label);
    for (const [themeField, workbenchField] of workbenchMappings) {
      assertEquals(theme[themeField], testHexRgb(palette[workbenchField]));
    }
  }

  assertEquals(exomuxTheme("t2"), {
    id: "t2",
    label: "T2 Neural Steel",
    background: [3, 4, 8],
    surface: [24, 26, 34],
    surfaceStrong: [30, 58, 112],
    border: [155, 115, 220],
    text: [205, 234, 255],
    muted: [220, 168, 255],
    accent: [255, 105, 180],
    success: [205, 234, 255],
    warning: [155, 115, 220],
    danger: [220, 168, 255],
  });
  const t2 = exomuxTheme("t2");
  const t2Swatches = new Set(Object.values(EXOMUX_T2_SWATCHES).map((rgb) => rgb.join(",")));
  assertEquals(t2Swatches.size, 7);
  const t2RoleSwatches = new Set(THEME_RGB_FIELDS.map((field) => t2[field].join(",")));
  assertEquals(t2RoleSwatches, t2Swatches);
  assert(contrastRatio(t2.text, t2.surface) >= 4.5);
  assert(contrastRatio(t2.muted, t2.surface) >= 4.5);
  assert(contrastRatio(t2.muted, t2.surfaceStrong) >= 4.5);
  assert(contrastRatio(t2.border, t2.surfaceStrong) >= 3);
  assert(contrastRatio(t2.danger, t2.surfaceStrong) >= 4.5);
  for (const theme of EXOMUX_THEMES) {
    assert(theme.label.length > 0 && theme.label.length <= 24);
    for (const field of THEME_RGB_FIELDS) {
      assertEquals(theme[field].length, 3);
      assert(theme[field].every((channel) => Number.isInteger(channel) && channel >= 0 && channel <= 255));
    }
  }
  assertEquals(exomuxTheme("not-a-theme").id, "midnight");
  assertEquals(normalizeExomuxWorkspaceState({ themeId: "not-a-theme" }).themeId, "midnight");
});

Deno.test("Exomux preserves extended colors and remaps basic ANSI text for every theme", () => {
  assertEquals(exomuxTerminalRgb(30, false), [0, 0, 0]);
  assertEquals(exomuxTerminalRgb(encodeTerminalIndexedColor(0), false), [0, 0, 0]);
  assertEquals(exomuxTerminalRgb(encodeTerminalIndexedColor(30), false), [0, 135, 135]);
  assertEquals(exomuxTerminalRgb(encodeTerminalIndexedColor(196), false), [255, 0, 0]);
  assertEquals(exomuxTerminalRgb(encodeTerminalRgbColor(0, 0, 30), false), [0, 0, 30]);
  assertEquals(exomuxTerminalRgb(encodeTerminalRgbColor(12, 34, 56), false), [12, 34, 56]);

  const ansiForegrounds = [
    30,
    31,
    32,
    33,
    34,
    35,
    36,
    37,
    90,
    91,
    92,
    93,
    94,
    95,
    96,
    97,
  ];
  for (const theme of EXOMUX_THEMES) {
    for (const code of ansiForegrounds) {
      const resolved = exomuxTerminalForegroundRgb(code, theme.surface, theme.text);
      assert(resolved);
      assert(
        contrastRatio(resolved, theme.surface) >= 4.5,
        `${theme.id} ANSI ${code} contrast was ${contrastRatio(resolved, theme.surface)}`,
      );
    }
  }
});

Deno.test("Exomux launcher defaults to durable client mode and parses explicit daemon paths", () => {
  assertEquals(parseExomuxShowcaseArgs([]), {
    daemon: false,
    persistLayout: true,
    fresh: false,
    listSessions: false,
    newSession: false,
    showHelp: false,
    resetConfig: false,
  });
  assertEquals(
    parseExomuxShowcaseArgs([
      "--daemon",
      "--state-dir=/private/state",
      "--descriptor=/private/state/host.json",
      "--layout-file=/private/state/layout.json",
    ]),
    {
      daemon: true,
      persistLayout: true,
      fresh: false,
      listSessions: false,
      newSession: false,
      showHelp: false,
      resetConfig: false,
      stateDirectory: "/private/state",
      descriptorPath: "/private/state/host.json",
      layoutPath: "/private/state/layout.json",
    },
  );
  assertEquals(parseExomuxShowcaseArgs(["--memory"]), {
    daemon: false,
    persistLayout: false,
    fresh: false,
    listSessions: false,
    newSession: false,
    showHelp: false,
    resetConfig: false,
  });
  assertThrows(() => parseExomuxShowcaseArgs(["--mystery"]), TypeError, "Unknown Exomux option");
});

Deno.test("Exomux detaches presentation windows without killing and replays on reopen", async () => {
  const host = new FakeExomuxHost();
  const session = host.seed("shell-one", "shell one");
  const client = host.client();
  const controller = await createExomuxController({ client, defaultCommand: "/bin/sh" });
  try {
    assertEquals(controller.inspect().attachedCount, 1);
    host.emit(session.id, "\x1b[31mR\x1b[0m");
    const runtime = controller.runtime(session.id)!;
    assertEquals(runtime.screen.cellRows()[0]![0], { char: "R", foreground: 31 });

    assertEquals(await controller.closeActive(BOUNDS), true);
    assertEquals(runtime.attached.peek(), false);
    assertEquals(client.killCalls, 0);
    assertEquals(host.sessions.has(session.id), true);
    assertEquals(
      controller.windowHost.controller.inspect().windows.find((window) => window.id === exomuxWindowId(session.id))
        ?.state,
      "closed",
    );

    host.emit(session.id, "\r\nhidden-output");
    assertEquals(runtime.screen.textRows().some((row) => row.includes("hidden-output")), false);
    assertEquals(await controller.openSession(session.id, BOUNDS), true);
    assertEquals(runtime.attached.peek(), true);
    assert(runtime.screen.textRows().some((row) => row.includes("hidden-output")));
    assertEquals(client.killCalls, 0);

    assertEquals(await controller.writeActive("echo exact\n"), true);
    assertEquals(client.inputs.at(-1), { sessionId: session.id, data: "echo exact\n" });
  } finally {
    await controller.dispose();
  }
  assertEquals(client.killCalls, 0);
  assertEquals(host.sessions.has(session.id), true);
  assert(client.detachCalls >= 2);
});

Deno.test("Exomux closes a window whose session the daemon has already dropped", async () => {
  const host = new FakeExomuxHost();
  const session = host.seed("already-exited", "ghost shell");
  const client = host.client();
  const controller = await createExomuxController({ client });
  try {
    assert(controller.runtime(session.id) !== undefined);
    // The shell exited while this client was away. The daemon terminated the
    // session and dropped it; no broadcast reached this client, so the runtime
    // and its window are still here with nothing behind them.
    host.sessions.delete(session.id);

    // Before this was fixed the kill came back false, the caller restored the
    // frame, and the window could not be closed without restarting exomux.
    assertEquals(await controller.killSession(session.id), true);
    assertEquals(controller.runtime(session.id), undefined);
    assertStringIncludes(controller.status.peek(), "already exited");
  } finally {
    await controller.dispose();
  }
});

Deno.test("a warning's retirement timer survives its runtime's disposal", async () => {
  // The write-after-dispose crash: Signal.dispose() redefines `value` as a
  // read-only property, so a warning-retirement timer firing after its
  // runtime was killed threw an uncaught TypeError and took the whole client
  // down. In the field: every reattach of a graphics-heavy session warned
  // about replay truncation, and the session going away inside the TTL — an
  // exit sweep, a kill, a refresh — armed the crash.
  const host = new FakeExomuxHost();
  const session = host.seed("warned-then-gone", "doomed shell");
  const client = host.client();
  const controller = await createExomuxController({ client });
  const pendingTimers = new Map<number, { callback: () => void; delay: number }>();
  let nextTimerId = 1_000_000;
  let firedTimers = 0;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = ((callback: (...args: unknown[]) => void, delay = 0, ...args: unknown[]) => {
    const id = nextTimerId++;
    pendingTimers.set(id, { callback: () => callback(...args), delay: Number(delay) || 0 });
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
    if (typeof id === "number" && pendingTimers.delete(id)) return;
    realClearTimeout(id);
  }) as typeof clearTimeout;
  try {
    const runtime = controller.runtime(session.id)!;
    host.emit(session.id, "first");
    // A skipped sequence arms the transient warning and its retirement timer.
    host.sessions.get(session.id)!.sequence += 3;
    host.emit(session.id, "later");
    assertStringIncludes(runtime.warning.peek() ?? "", "sequence gap");

    // The session dies inside the warning TTL; the kill disposes the runtime.
    host.sessions.delete(session.id);
    assertEquals(await controller.killSession(session.id), true);
    assertEquals(controller.runtime(session.id), undefined);

    // The timer fires against the disposed runtime — and must do nothing.
    for (const [id, entry] of [...pendingTimers]) {
      if (entry.delay <= EXOMUX_WARNING_TTL_MS + 1) {
        pendingTimers.delete(id);
        entry.callback();
        firedTimers += 1;
      }
    }
    assert(firedTimers >= 1);
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
    await controller.dispose();
  }
});

Deno.test("Exomux keeps the window when the daemon refuses a session it still lists", async () => {
  const host = new FakeExomuxHost();
  const session = host.seed("refused-kill", "busy shell");
  const client = host.client();
  const controller = await createExomuxController({ client });
  try {
    client.rejectKill = true;
    // The distinction that matters: a refusal for a session the daemon still
    // has is not a session that vanished, and its live PTY keeps its window.
    assertEquals(await controller.killSession(session.id), false);
    assertEquals(controller.runtime(session.id) !== undefined, true);
    assertStringIncludes(controller.status.peek(), "did not terminate");
  } finally {
    await controller.dispose();
  }
});

Deno.test("Exomux rejected kill preserves the live attachment generation and output", async () => {
  const host = new FakeExomuxHost();
  const session = host.seed("rejected-kill", "keep streaming");
  const client = host.client();
  const controller = await createExomuxController({ client });
  try {
    const runtime = controller.runtime(session.id)!;
    const generation = runtime.attachGeneration;
    client.rejectKill = true;
    assertEquals(await controller.killSession(session.id), false);
    assertEquals(client.killCalls, 1);
    assertEquals(runtime.attachGeneration, generation);
    assertEquals(runtime.attached.peek(), true);
    assertEquals(host.sessions.has(session.id), true);

    host.emit(session.id, "still-live");
    assertEquals(runtime.lastSequence, 1);
    assert(runtime.screen.textRows().some((row) => row.includes("still-live")));
  } finally {
    await controller.dispose();
  }
});

Deno.test("Exomux ordinary terminals float by default and explicit splits tile their anchor", async () => {
  const host = new FakeExomuxHost();
  const controller = await createExomuxController({ client: host.client() });
  try {
    assertEquals(await launchInitialExomuxTerminalIfEmpty(controller, "Connected"), true);
    const first = controller.sessions.peek()[0];
    assertStringIncludes(controller.status.peek(), "floating terminal ready");
    assertEquals(await launchInitialExomuxTerminalIfEmpty(controller, "Reattached"), false);
    assertEquals(controller.sessions.peek().length, 1);
    assertEquals(controller.status.peek(), "Reattached");
    const second = await controller.spawn({ bounds: BOUNDS, title: "second" });
    assert(first);
    assert(second);
    let windows = controller.windowHost.controller.inspect().windows;
    assertEquals(windows.find((window) => window.id === exomuxWindowId(first.id))?.placement, "floating");
    assertEquals(windows.find((window) => window.id === exomuxWindowId(second.id))?.placement, "floating");

    controller.beginPrefix();
    assertEquals(await controller.handlePrefixKey("%", BOUNDS), true);
    const split = controller.sessions.peek().find((session) => session.id !== first.id && session.id !== second.id);
    assert(split);
    windows = controller.windowHost.controller.inspect().windows;
    assertEquals(windows.find((window) => window.id === exomuxWindowId(first.id))?.placement, "floating");
    assertEquals(windows.find((window) => window.id === exomuxWindowId(second.id))?.placement, "tiled");
    assertEquals(windows.find((window) => window.id === exomuxWindowId(split.id))?.placement, "tiled");
    assertEquals(controller.kernel.workspace.inspect().layout.root?.kind, "split");
  } finally {
    await controller.dispose();
  }
});

Deno.test("Exomux adopts split OSC application titles in runtime and session inventory", async () => {
  const host = new FakeExomuxHost();
  const session = host.seed("title-session", "shell");
  const controller = await createExomuxController({ client: host.client() });
  try {
    host.emit(session.id, "\x1b]2;ascii");
    assertEquals(controller.runtime(session.id)?.summary.peek().title, "shell");
    host.emit(session.id, "churn\x07");
    assertEquals(controller.runtime(session.id)?.summary.peek().title, "asciichurn");
    assertEquals(controller.sessions.peek().find((item) => item.id === session.id)?.title, "asciichurn");

    host.emit(session.id, "\x1b]2;bad\n\x1b title\x07");
    assertEquals(controller.runtime(session.id)?.summary.peek().title, "bad title");
  } finally {
    await controller.dispose();
  }
});

Deno.test("Exomux prefix commands create dock resize theme and explicitly terminate sessions", async () => {
  const host = new FakeExomuxHost();
  const initial = host.seed("primary", "primary");
  const client = host.client();
  const controller = await createExomuxController({ client, defaultCommand: "/bin/sh" });
  try {
    controller.beginPrefix();
    assertEquals(controller.prefixPending.peek(), true);
    assertEquals(await controller.handlePrefixKey("%", BOUNDS), true);
    assertEquals(controller.prefixPending.peek(), false);
    assertEquals(controller.sessions.peek().length, 2);
    const created = controller.sessions.peek().find((session) => session.id !== initial.id)!;
    assertEquals(controller.windowHost.controller.inspect().activeWindowId, exomuxWindowId(created.id));
    const tiledRoot = controller.kernel.workspace.inspect().layout.root;
    assertEquals(tiledRoot?.kind, "split");
    if (tiledRoot?.kind === "split") assertEquals(tiledRoot.direction, "row");

    const beforeTheme = controller.themeId.peek();
    controller.beginPrefix();
    await controller.handlePrefixKey("t", BOUNDS);
    assert(controller.themeId.peek() !== beforeTheme);

    const projection = controller.windowHost.project(BOUNDS);
    controller.syncTerminalGeometry(projection);
    await Promise.resolve();
    assert(client.resizes.some((resize) => resize.sessionId === created.id));

    assertEquals(await controller.killSession(created.id), true);
    assertEquals(client.killCalls, 1);
    assertEquals(host.sessions.has(created.id), false);
    assertEquals(controller.sessions.peek().length, 1);
    assertEquals(
      controller.windowHost.controller.inspect().windows.some((window) => window.id === exomuxWindowId(created.id)),
      false,
    );
  } finally {
    await controller.dispose();
  }
});

Deno.test("Exomux coalesces a live resize burst to the first and latest PTY geometry", async () => {
  const host = new FakeExomuxHost();
  const session = host.seed("resize-burst", "resize burst");
  const client = host.client();
  const controller = await createExomuxController({ client });
  try {
    await Promise.resolve();
    client.resizes.splice(0);
    client.delayResize = true;
    const projection = controller.windowHost.project(BOUNDS);
    const projectSize = (columns: number, rows: number) => ({
      ...projection,
      windows: projection.windows.map((window) =>
        window.id === exomuxWindowId(session.id)
          ? { ...window, clientRect: { ...window.clientRect, width: columns, height: rows } }
          : window
      ),
    });

    controller.syncTerminalGeometry(projectSize(81, 25));
    controller.syncTerminalGeometry(projectSize(82, 26));
    controller.syncTerminalGeometry(projectSize(83, 27));

    assertEquals(client.resizes, [{ sessionId: session.id, columns: 81, rows: 25 }]);
    assertEquals(client.pendingResizeCount, 1);
    // The screen stays the PTY's size until the daemon says the PTY changed:
    // output still in flight was laid out for the old one.
    assertEquals(controller.runtime(session.id)!.screen.inspect().columns, 80);
    assertEquals(controller.runtime(session.id)!.screen.inspect().rows, 24);

    client.resolveNextResize();
    await Promise.resolve();
    assertEquals(client.resizes, [
      { sessionId: session.id, columns: 81, rows: 25 },
      { sessionId: session.id, columns: 83, rows: 27 },
    ]);
    assertEquals(controller.runtime(session.id)!.screen.inspect().columns, 81);
    assertEquals(client.pendingResizeCount, 1);
    client.resolveNextResize();
    await Promise.resolve();
    assertEquals(client.resizes.length, 2);
    assertEquals(controller.runtime(session.id)!.screen.inspect().columns, 83);
    assertEquals(controller.runtime(session.id)!.screen.inspect().rows, 27);
  } finally {
    client.delayResize = false;
    client.resolveAllResizes();
    await controller.dispose();
  }
});

Deno.test("two clients share one PTY size: the screen follows it and only use claims it", async () => {
  const host = new FakeExomuxHost();
  const session = host.seed("shared-size", "agent");
  const deskClient = host.client();
  const phoneClient = host.client();
  const desk = await createExomuxController({ client: deskClient });
  const phone = await createExomuxController({ client: phoneClient });
  const windowId = exomuxWindowId(session.id);
  const projectAt = (controller: typeof desk, columns: number, rows: number, active: boolean) => {
    const projection = controller.windowHost.project(BOUNDS);
    return {
      ...projection,
      windows: projection.windows.map((window) =>
        window.id === windowId
          ? { ...window, active, clientRect: { ...window.clientRect, width: columns, height: rows } }
          : { ...window, active: false }
      ),
    };
  };
  const size = (controller: typeof desk) => {
    const screen = controller.runtime(session.id)!.screen;
    return `${screen.columns}x${screen.rows}`;
  };
  try {
    await Promise.resolve();
    // The desk is where the user is: its focused window takes the PTY.
    desk.syncTerminalGeometry(projectAt(desk, 94, 22, true), true);
    await Promise.resolve();
    assertEquals(deskClient.resizes.at(-1), { sessionId: session.id, columns: 94, rows: 22 });
    assertEquals([size(desk), size(phone)], ["94x22", "94x22"], "both screens are the PTY's size");

    // A second client lays the same terminal out smaller without anyone using
    // it there. It must not take the size, and its screen stays the PTY's.
    phoneClient.resizes.splice(0);
    phone.syncTerminalGeometry(projectAt(phone, 54, 20, false));
    phone.syncTerminalGeometry(projectAt(phone, 52, 18, false));
    await Promise.resolve();
    assertEquals(phoneClient.resizes, [], "a passive layout change resizes nothing");
    assertEquals([size(desk), size(phone)], ["94x22", "94x22"]);

    // Using it on the phone claims the size, and the desk's screen follows —
    // cropped in its larger window, never laid out for a size the PTY lacks.
    phone.claimTerminalSize(session.id);
    await Promise.resolve();
    assertEquals(phoneClient.resizes, [{ sessionId: session.id, columns: 52, rows: 18 }]);
    assertEquals([size(desk), size(phone)], ["52x18", "52x18"]);

    // The desk's own layout shifting no longer resizes either: it lost the size.
    deskClient.resizes.splice(0);
    desk.syncTerminalGeometry(projectAt(desk, 93, 22, false));
    await Promise.resolve();
    assertEquals(deskClient.resizes, []);
    // Typing at the desk takes it back, at the desk window's current size.
    desk.claimTerminalSize(session.id);
    await Promise.resolve();
    assertEquals(deskClient.resizes, [{ sessionId: session.id, columns: 93, rows: 22 }]);
    assertEquals([size(desk), size(phone)], ["93x22", "93x22"]);
    // And while it holds the size, resizing its window resizes the PTY as before.
    desk.syncTerminalGeometry(projectAt(desk, 100, 30, false));
    await Promise.resolve();
    assertEquals(deskClient.resizes.at(-1), { sessionId: session.id, columns: 100, rows: 30 });
    assertEquals(size(phone), "100x30");
  } finally {
    await desk.dispose();
    await phone.dispose();
  }
});

Deno.test("Exomux answers Codex's cursor query after a resize without replaying old queries", async () => {
  const host = new FakeExomuxHost();
  const session = host.seed("codex-cursor", "codex");
  host.emit(session.id, "\x1b[2;3H\x1b[6n");
  const client = host.client();
  const controller = await createExomuxController({ client });
  try {
    assertEquals(client.inputs, [], "replayed queries must not send input");
    controller.syncTerminalGeometry(controller.windowHost.project(BOUNDS));
    host.emit(session.id, "\x1b[7;12H\x1b[6");
    host.emit(session.id, "n\x1b[13;1H");
    assertEquals(client.inputs, [{ sessionId: session.id, data: "\x1b[7;12R" }]);
    assertEquals(await controller.writeSession(session.id, "a"), true);
    host.emit(session.id, "next output");
    assert(client.inputs.some((input) => input.data === "a"));
    assert(controller.runtime(session.id)!.screen.textRows().some((row) => row.includes("next output")));
  } finally {
    await controller.dispose();
  }
});

Deno.test("Exomux reclaims remote PTY geometry on focus without fighting remote resizes while idle", async () => {
  const host = new FakeExomuxHost();
  const session = host.seed("shared-geometry", "shared geometry");
  const client = host.client();
  const controller = await createExomuxController({ client });
  try {
    const terminalId = exomuxWindowId(session.id);
    controller.presentWindow(terminalId, BOUNDS);
    const project = () => controller.windowHost.project(BOUNDS);
    controller.syncTerminalGeometry(project());
    await new Promise((resolve) => setTimeout(resolve, 0));
    const runtime = controller.runtime(session.id)!;
    const local = { columns: runtime.requestedColumns, rows: runtime.requestedRows };
    controller.openSessionManager(BOUNDS);
    controller.syncTerminalGeometry(project());
    client.resizes.length = 0;
    const remote = host.sessions.get(session.id)!;
    remote.columns = 30;
    remote.rows = 12;
    host.emit(session.id, "remote frame");
    controller.syncTerminalGeometry(project());
    assertEquals(client.resizes, [], "the viewer must not fight the other device in the background");
    controller.presentWindow(terminalId, BOUNDS);
    controller.syncTerminalGeometry(project());
    controller.syncTerminalGeometry(project());
    assertEquals(client.resizes, [{ sessionId: session.id, ...local }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    host.emit(session.id, "local frame");
    controller.syncTerminalGeometry(project(), true);
    assertEquals(client.resizes.length, 1, "focus-in at the right size does not resize");
    remote.columns = 32;
    remote.rows = 14;
    host.emit(session.id, "other device resized again");
    controller.syncTerminalGeometry(project());
    assertEquals(client.resizes.length, 1, "passive updates do not take over an already-focused view");
    controller.syncTerminalGeometry(project(), true);
    assertEquals(client.resizes, [{ sessionId: session.id, ...local }, { sessionId: session.id, ...local }]);
  } finally {
    await controller.dispose();
  }
});

Deno.test("Exomux cycles the complete theme catalog in both directions with exact wraparound", async () => {
  const host = new FakeExomuxHost();
  const session = host.seed("theme-cycle", "theme cycle");
  const controller = await createExomuxController({ client: host.client() });
  try {
    const initialThemeRevision = controller.themeRevision.peek();
    const initialRenderRevision = controller.runtime(session.id)!.renderRevision.peek();
    for (let index = 1; index < EXOMUX_THEMES.length; index += 1) {
      const expected = EXOMUX_THEMES[index]!;
      assertEquals(controller.cycleTheme(), expected);
      assertEquals(controller.themeId.peek(), expected.id);
      assertEquals(controller.theme.peek(), expected);
      assertEquals(controller.status.peek(), `Theme: ${expected.label}`);
    }

    assertEquals(controller.cycleTheme(), EXOMUX_THEMES[0]);
    assertEquals(controller.themeId.peek(), "midnight");
    assertEquals(controller.cycleTheme(-1), EXOMUX_THEMES.at(-1));
    assertEquals(controller.themeId.peek(), EXOMUX_THEMES.at(-1)!.id);
    assertEquals(controller.themeRevision.peek(), initialThemeRevision + EXOMUX_THEMES.length + 1);
    assertEquals(
      controller.runtime(session.id)!.renderRevision.peek(),
      initialRenderRevision + EXOMUX_THEMES.length + 1,
    );
  } finally {
    await controller.dispose();
  }
});

Deno.test("Exomux restores theme and exact dynamic window placement while daemon sessions persist", async () => {
  const host = new FakeExomuxHost();
  const session = host.seed("durable", "durable shell");
  const store = new MemoryStore<unknown>();

  const first = await createExomuxController({ client: host.client(), store, persistenceDebounceMs: 0 });
  try {
    for (let index = 1; index < EXOMUX_THEMES.length; index += 1) first.cycleTheme();
    assertEquals(first.themeId.peek(), EXOMUX_THEMES.at(-1)!.id);
    const result = first.windowHost.execute(
      { kind: "set-placement", id: exomuxWindowId(session.id), placement: "floating" },
      BOUNDS,
    );
    assertEquals(result.handled, true);
    await first.kernel.flush();
  } finally {
    await first.dispose();
  }

  assertEquals(host.sessions.has(session.id), true);
  const second = await createExomuxController({ client: host.client(), store, persistenceDebounceMs: 0 });
  try {
    assertEquals(second.themeId.peek(), EXOMUX_THEMES.at(-1)!.id);
    assertEquals(second.theme.peek(), exomuxTheme(EXOMUX_THEMES.at(-1)!.id));
    const terminalWindow = second.windowHost.controller.inspect().windows.find((window) =>
      window.id === exomuxWindowId(session.id)
    );
    assertEquals(terminalWindow?.placement, "floating");
    assertEquals(second.inspect().sessionCount, 1);
    assertStringIncludes(second.inspect().status, "running");
  } finally {
    await second.dispose();
  }
});

function testHexRgb(hex: string): readonly [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

function contrastRatio(
  left: readonly [number, number, number],
  right: readonly [number, number, number],
): number {
  const leftLuminance = relativeLuminance(left);
  const rightLuminance = relativeLuminance(right);
  return (Math.max(leftLuminance, rightLuminance) + 0.05) /
    (Math.min(leftLuminance, rightLuminance) + 0.05);
}

function relativeLuminance(rgb: readonly [number, number, number]): number {
  const [red, green, blue] = rgb.map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
}

Deno.test("Exomux serializes immediate reopen behind a delayed detach", async () => {
  const host = new FakeExomuxHost();
  const session = host.seed("reopen-race", "reopen race");
  const client = host.client();
  const controller = await createExomuxController({ client });
  try {
    const runtime = controller.runtime(session.id)!;
    client.delayDetach = true;
    const closing = controller.closeActive(BOUNDS);
    await Promise.resolve();
    assertEquals(client.pendingDetachCount, 1);

    const reopening = controller.openSession(session.id, BOUNDS);
    await Promise.resolve();
    assertEquals(client.attachCalls, 1);
    client.resolveNextDetach();

    assertEquals(await closing, true);
    assertEquals(await reopening, true);
    assertEquals(runtime.attached.peek(), true);
    assertEquals(client.attachCalls, 2);
    assertEquals(
      controller.windowHost.controller.inspect().windows.find((window) => window.id === exomuxWindowId(session.id))
        ?.state,
      "normal",
    );
  } finally {
    client.delayDetach = false;
    client.resolveAllDetaches();
    await controller.dispose();
  }
});

Deno.test("Exomux retries transiently blocked dynamic window reconciliation", async () => {
  const host = new FakeExomuxHost();
  host.seed("blocking-primary", "blocking primary");
  const client = host.client();
  const controller = await createExomuxController({ client });
  try {
    const manager = controller.windowHost.project(BOUNDS).floatingWindows.find((window) => window.id === "sessions")!;
    const x = manager.titleBarRect.column + 2;
    const y = manager.titleBarRect.row;
    const started = controller.windowHost.handleMouse(
      "terminal",
      createTestMousePress({ x, y }),
      BOUNDS,
    );
    assertEquals(started.interaction?.status, "started");

    const spawning = controller.spawn({ title: "after gesture", bounds: BOUNDS });
    await Promise.resolve();
    controller.windowHost.handleMouse(
      "terminal",
      createTestMousePress({ x, y, release: true, button: undefined }),
      BOUNDS,
    );
    const created = await spawning;
    assert(created);
    assert(controller.runtime(created.id));
    assertEquals(
      controller.windowHost.controller.inspect().windows.some((window) => window.id === exomuxWindowId(created.id)),
      true,
    );
  } finally {
    await controller.dispose();
  }
});

Deno.test("Exomux rolls back spawn when dynamic window reconciliation fails", async () => {
  const host = new FakeExomuxHost();
  const initial = host.seed("rollback-primary", "rollback primary");
  const client = host.client();
  const controller = await createExomuxController({ client });
  const failPublication = () => {
    throw new Error("exomux-window-publication-failed");
  };
  try {
    controller.kernel.workspace.state.subscribe(failPublication);
    const created = await controller.spawn({ title: "must roll back", bounds: BOUNDS });
    controller.kernel.workspace.state.unsubscribe(failPublication);

    assertEquals(created, undefined);
    assertEquals([...host.sessions.keys()], [initial.id]);
    assertEquals(controller.sessions.peek().map((session) => session.id), [initial.id]);
    assertEquals(
      controller.windowHost.controller.inspect().windows.filter((window) => window.id.startsWith("terminal-"))
        .map((window) => window.id),
      [exomuxWindowId(initial.id)],
    );
  } finally {
    controller.kernel.workspace.state.unsubscribe(failPublication);
    await controller.dispose();
  }
});

Deno.test("Exomux retains a truthful tombstone after failed kill cleanup and refreshes it atomically", async () => {
  const host = new FakeExomuxHost();
  const session = host.seed("kill-cleanup", "kill cleanup");
  const client = host.client();
  const controller = await createExomuxController({ client });
  const failPublication = () => {
    throw new Error("exomux-kill-publication-failed");
  };
  try {
    controller.kernel.workspace.state.subscribe(failPublication);
    assertEquals(await controller.killSession(session.id), true);
    controller.kernel.workspace.state.unsubscribe(failPublication);

    assertEquals(host.sessions.has(session.id), false);
    assertEquals(controller.runtime(session.id)?.attached.peek(), false);
    assertEquals(controller.runtime(session.id)?.summary.peek().running, false);
    assertStringIncludes(controller.runtime(session.id)?.warning.peek() ?? "", "window cleanup is pending");

    await controller.refreshSessions();
    assertEquals(controller.runtime(session.id), undefined);
    assertEquals(
      controller.windowHost.controller.inspect().windows.some((window) => window.id === exomuxWindowId(session.id)),
      false,
    );
  } finally {
    controller.kernel.workspace.state.unsubscribe(failPublication);
    await controller.dispose();
  }
});

Deno.test("Exomux leaves controller and chrome inventory unchanged when refresh reconciliation fails", async () => {
  const host = new FakeExomuxHost();
  const session = host.seed("refresh-atomic", "refresh atomic");
  const client = host.client();
  const controller = await createExomuxController({ client });
  const failPublication = () => {
    throw new Error("exomux-refresh-publication-failed");
  };
  try {
    host.sessions.delete(session.id);
    host.outputs.delete(session.id);
    host.attachments.delete(session.id);
    controller.kernel.workspace.state.subscribe(failPublication);
    await controller.refreshSessions();
    controller.kernel.workspace.state.unsubscribe(failPublication);

    assert(controller.runtime(session.id));
    assertEquals(
      controller.windowHost.controller.inspect().windows.some((window) => window.id === exomuxWindowId(session.id)),
      true,
    );
    assertStringIncludes(controller.status.peek(), "Session refresh deferred");

    await controller.refreshSessions();
    assertEquals(controller.runtime(session.id), undefined);
    assertEquals(
      controller.windowHost.controller.inspect().windows.some((window) => window.id === exomuxWindowId(session.id)),
      false,
    );
  } finally {
    controller.kernel.workspace.state.unsubscribe(failPublication);
    await controller.dispose();
  }
});

class FakeExomuxHost {
  readonly sessions = new Map<string, MutableSession>();
  readonly outputs = new Map<string, ExomuxOutputFrame[]>();
  readonly attachments = new Map<string, Set<FakeExomuxClient>>();
  #ordinal = 0;
  #now = 1_800_000_000_000;

  seed(id = `session-${++this.#ordinal}`, title = id): ExomuxSessionSummary {
    const createdAt = this.#now++;
    const session: MutableSession = {
      id,
      title,
      commandLine: "/bin/sh",
      status: "running",
      running: true,
      columns: 80,
      rows: 24,
      sequence: 0,
      createdAt,
      updatedAt: createdAt,
    };
    this.sessions.set(id, session);
    this.outputs.set(id, []);
    return cloneSession(session);
  }

  client(): FakeExomuxClient {
    return new FakeExomuxClient(this);
  }

  emit(sessionId: string, data: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error("missing fake session");
    session.sequence += 1;
    session.updatedAt = this.#now++;
    const frame = { sessionId, sequence: session.sequence, data };
    this.outputs.get(sessionId)!.push(frame);
    for (const client of this.attachments.get(sessionId) ?? []) client.accept(frame, cloneSession(session));
  }

  nextId(): string {
    return `session-${++this.#ordinal}`;
  }
}

interface MutableSession {
  id: string;
  title: string;
  commandLine: string;
  status: "running" | "exited" | "failed";
  running: boolean;
  columns: number;
  rows: number;
  sequence: number;
  createdAt: number;
  updatedAt: number;
  exitCode?: number;
}

class FakeExomuxClient implements ExomuxClientPort {
  connected = true;
  killCalls = 0;
  rejectKill = false;
  detachCalls = 0;
  attachCalls = 0;
  delayDetach = false;
  delayResize = false;
  readonly inputs: Array<{ sessionId: string; data: string }> = [];
  readonly resizes: Array<{ sessionId: string; columns: number; rows: number }> = [];
  readonly #callbacks = new Map<
    string,
    { onOutput: (frame: ExomuxOutputFrame) => void; onSession?: (session: ExomuxSessionSummary) => void }
  >();
  readonly #pendingDetaches: Array<() => void> = [];
  readonly #pendingResizes: Array<() => void> = [];

  constructor(readonly host: FakeExomuxHost) {}

  list(): Promise<readonly ExomuxSessionSummary[]> {
    return Promise.resolve([...this.host.sessions.values()].map(cloneSession));
  }

  spawn(options: ExomuxSpawnOptions): Promise<ExomuxSessionSummary> {
    const session = this.host.seed(this.host.nextId(), options.title ?? "terminal");
    const mutable = this.host.sessions.get(session.id)!;
    mutable.commandLine = [options.command, ...(options.args ?? [])].join(" ");
    mutable.columns = options.columns ?? 80;
    mutable.rows = options.rows ?? 24;
    return Promise.resolve(cloneSession(mutable));
  }

  attach(
    sessionId: string,
    options: {
      readonly sinceSequence?: number;
      readonly onOutput: (frame: ExomuxOutputFrame) => void;
      readonly onSession?: (session: ExomuxSessionSummary) => void;
    },
  ): Promise<ExomuxAttachResult> {
    this.attachCalls += 1;
    const session = this.host.sessions.get(sessionId);
    if (!session) return Promise.reject(new Error("missing fake session"));
    this.#callbacks.set(sessionId, options);
    const clients = this.host.attachments.get(sessionId) ?? new Set<FakeExomuxClient>();
    clients.add(this);
    this.host.attachments.set(sessionId, clients);
    const since = options.sinceSequence ?? 0;
    return Promise.resolve({
      session: cloneSession(session),
      replay: (this.host.outputs.get(sessionId) ?? []).filter((frame) => frame.sequence > since),
      truncated: false,
    });
  }

  detach(sessionId: string): Promise<boolean> {
    this.detachCalls += 1;
    const finish = () => {
      this.#callbacks.delete(sessionId);
      this.host.attachments.get(sessionId)?.delete(this);
    };
    if (!this.delayDetach) {
      finish();
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      this.#pendingDetaches.push(() => {
        finish();
        resolve(true);
      });
    });
  }

  get pendingDetachCount(): number {
    return this.#pendingDetaches.length;
  }

  resolveNextDetach(): void {
    this.#pendingDetaches.shift()?.();
  }

  resolveAllDetaches(): void {
    for (const resolve of this.#pendingDetaches.splice(0)) resolve();
  }

  get pendingResizeCount(): number {
    return this.#pendingResizes.length;
  }

  resolveNextResize(): void {
    this.#pendingResizes.shift()?.();
  }

  resolveAllResizes(): void {
    for (const resolve of this.#pendingResizes.splice(0)) resolve();
  }

  input(sessionId: string, data: string | Uint8Array): Promise<boolean> {
    this.inputs.push({
      sessionId,
      data: typeof data === "string" ? data : new TextDecoder().decode(data),
    });
    return Promise.resolve(this.host.sessions.has(sessionId));
  }

  resize(sessionId: string, columns: number, rows: number): Promise<boolean> {
    this.resizes.push({ sessionId, columns, rows });
    const session = this.host.sessions.get(sessionId);
    if (!session) return Promise.resolve(false);
    const apply = () => {
      session.columns = columns;
      session.rows = rows;
      // The daemon reports a resize to every attached client, the resizer included.
      for (const client of this.host.attachments.get(sessionId) ?? []) client.acceptSession(cloneSession(session));
    };
    if (!this.delayResize) {
      apply();
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      this.#pendingResizes.push(() => {
        apply();
        resolve(true);
      });
    });
  }

  kill(sessionId: string): Promise<boolean> {
    this.killCalls += 1;
    if (this.rejectKill) return Promise.resolve(false);
    this.#callbacks.delete(sessionId);
    this.host.attachments.delete(sessionId);
    this.host.outputs.delete(sessionId);
    return Promise.resolve(this.host.sessions.delete(sessionId));
  }

  shutdownHost(): Promise<boolean> {
    this.host.sessions.clear();
    this.host.outputs.clear();
    this.host.attachments.clear();
    return Promise.resolve(true);
  }

  dispose(): Promise<void> {
    this.connected = false;
    for (const sessionId of this.#callbacks.keys()) this.host.attachments.get(sessionId)?.delete(this);
    this.#callbacks.clear();
    return Promise.resolve();
  }

  acceptSession(summary: ExomuxSessionSummary): void {
    this.#callbacks.get(summary.id)?.onSession?.(summary);
  }

  accept(frame: ExomuxOutputFrame, summary: ExomuxSessionSummary): void {
    const callback = this.#callbacks.get(frame.sessionId);
    callback?.onOutput(frame);
    callback?.onSession?.(summary);
  }
}

function cloneSession(session: MutableSession): ExomuxSessionSummary {
  return { ...session };
}

Deno.test("Exomux refits floating windows that a smaller desktop would strand offscreen", async () => {
  const host = new FakeExomuxHost();
  const controller = await createExomuxController({ client: host.client() });
  try {
    const big = { column: 0, row: 1, width: 160, height: 48 };
    const session = await controller.spawn({ bounds: big, title: "floater" });
    assert(session);
    const windowId = exomuxWindowId(session.id);

    // Park it near the far corner of the large desktop.
    controller.windowHost.execute(
      {
        kind: "set-placement",
        id: windowId,
        placement: "floating",
        rect: { column: 120, row: 30, width: 34, height: 14 },
      },
      big,
    );
    const floatingRectOf = () =>
      controller.windowHost.controller.inspect().windows.find((window) => window.id === windowId)!.floatingRect!;
    const before = floatingRectOf();
    assertEquals(before, { column: 120, row: 30, width: 34, height: 14 });

    // Shrinking the desktop strands that corner; the reflow pulls it back on.
    const small = { column: 0, row: 1, width: 80, height: 24 };
    assertEquals(controller.reflowFloatingWindows(small), true);
    const after = floatingRectOf();
    assert(after.column >= small.column, "left edge on screen");
    assert(after.row >= small.row, "top edge on screen");
    assert(after.column + after.width <= small.column + small.width, "right edge on screen");
    assert(after.row + after.height <= small.row + small.height, "bottom edge on screen");
    // It shrank only as needed and never grew.
    assert(after.width <= before.width && after.height <= before.height);

    // A window that already fits is left exactly where it is, and a no-op reflow
    // reports no change so it never churns geometry needlessly.
    assertEquals(controller.reflowFloatingWindows(small), false);
    assertEquals(floatingRectOf(), after);

    // Growing the desktop back returns the window to where it was parked: the
    // rescue was a loan, and nothing the user did since made the fitted rect theirs.
    assertEquals(controller.reflowFloatingWindows(big), true);
    assertEquals(floatingRectOf(), before);
    assertEquals(controller.reflowFloatingWindows(big), false);
  } finally {
    await controller.dispose();
  }
});

Deno.test("Exomux reflow re-centers a badly stranded window and cascades several", async () => {
  const host = new FakeExomuxHost();
  const controller = await createExomuxController({ client: host.client() });
  try {
    const big = { column: 0, row: 1, width: 200, height: 60 };
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const session = await controller.spawn({ bounds: big, title: `far-${index}` });
      assert(session);
      const id = exomuxWindowId(session.id);
      // Park each one entirely off a smaller desktop, all in the same spot.
      controller.windowHost.execute(
        { kind: "set-placement", id, placement: "floating", rect: { column: 180, row: 52, width: 30, height: 10 } },
        big,
      );
      ids.push(id);
    }
    const rectOf = (id: string) =>
      controller.windowHost.controller.inspect().windows.find((window) => window.id === id)!.floatingRect!;

    const small = { column: 0, row: 1, width: 80, height: 24 };
    assertEquals(controller.reflowFloatingWindows(small), true);
    const rects = ids.map(rectOf);
    for (const rect of rects) {
      assert(rect.column >= small.column, "left edge on screen");
      assert(rect.row >= small.row, "top edge on screen");
      assert(rect.column + rect.width <= small.column + small.width, "right edge on screen");
      assert(rect.row + rect.height <= small.row + small.height, "bottom edge on screen");
    }
    // The first stranded window is centered horizontally, not clamped to an edge.
    assertEquals(rects[0]!.column, small.column + Math.floor((small.width - 30) / 2));
    // Several rescued at once cascade rather than stacking on one column.
    assert(new Set(rects.map((rect) => rect.column)).size > 1, "cascaded windows must not share one column");
  } finally {
    await controller.dispose();
  }
});

Deno.test("Exomux reflow nudges a slightly-off window instead of re-centering it", async () => {
  const host = new FakeExomuxHost();
  const controller = await createExomuxController({ client: host.client() });
  try {
    const bounds = { column: 0, row: 1, width: 80, height: 24 };
    const session = await controller.spawn({ bounds, title: "edge" });
    assert(session);
    const id = exomuxWindowId(session.id);
    // Mostly on screen, hanging a few columns off the right edge.
    controller.windowHost.execute(
      { kind: "set-placement", id, placement: "floating", rect: { column: 60, row: 6, width: 30, height: 10 } },
      bounds,
    );
    assertEquals(controller.reflowFloatingWindows(bounds), true);
    const rect = controller.windowHost.controller.inspect().windows.find((window) => window.id === id)!.floatingRect!;
    // Nudged just far enough to sit fully on screen — not yanked to the middle.
    assertEquals(rect, { column: 50, row: 6, width: 30, height: 10 });
  } finally {
    await controller.dispose();
  }
});

Deno.test("Exomux reflow leaves tiled and maximized windows to the layout", async () => {
  const host = new FakeExomuxHost();
  const controller = await createExomuxController({ client: host.client() });
  try {
    const big = { column: 0, row: 1, width: 160, height: 48 };
    const session = await controller.spawn({ bounds: big, title: "tiled" });
    assert(session);
    const windowId = exomuxWindowId(session.id);
    controller.windowHost.execute({ kind: "set-placement", id: windowId, placement: "tiled" }, big);

    // A tiled window is the layout's concern; reflow must not touch it.
    assertEquals(controller.reflowFloatingWindows({ column: 0, row: 1, width: 40, height: 12 }), false);
    assertEquals(
      controller.windowHost.controller.inspect().windows.find((window) => window.id === windowId)?.placement,
      "tiled",
    );
  } finally {
    await controller.dispose();
  }
});

Deno.test("a killed session's relayed kitty images are deleted via the orphan stash", async () => {
  const host = new FakeExomuxHost();
  const session = host.seed("tode-like", "kitty painter");
  const client = host.client();
  const controller = await createExomuxController({ client, graphicsPassthrough: true });
  try {
    const runtime = controller.runtime(session.id)!;
    assert(runtime.graphics, "passthrough gives the runtime a relay");
    // The child paints one kitty image; the relay now has a live placement.
    host.emit(session.id, "\x1b_Ga=T,f=24,s=1,v=1,i=7;AAAA\x1b\\");
    assert(controller.takeGraphics(session.id).length > 0, "the paint reached the relay");
    // A kill reaps the runtime before any compositor flush can release by
    // session id — the regression left the image on the host forever.
    assertEquals(await controller.killSession(session.id), true);
    assertEquals(controller.runtime(session.id), undefined);
    assertEquals(controller.releaseGraphics(session.id), []);
    const orphaned = controller.takeOrphanGraphics();
    assert(orphaned.length > 0, "the kill stashed delete emissions");
    assert(
      orphaned.some((emission) => emission.data.includes("a=d")),
      "the emissions delete host placements",
    );
    // Drained means drained.
    assertEquals(controller.takeOrphanGraphics(), []);
  } finally {
    await controller.dispose();
  }
});

Deno.test("Exomux holds a frozen snapshot across split DEC 2026 synchronized output frames", async () => {
  const host = new FakeExomuxHost();
  const session = host.seed("sync-2026", "agy");
  const client = host.client();
  const controller = await createExomuxController({ client });
  try {
    const runtime = controller.runtime(session.id)!;
    host.emit(session.id, "stable line 1\r\nstable prompt>");
    const beforeRev = runtime.renderRevision.peek();

    // Begin a multi-chunk synchronized update that clears the screen mid-frame.
    host.emit(session.id, "\x1b[?2026h\x1b[2J\x1b[Hpartial");
    assert(runtime.syncOutput.snapshot, "syncOutput must hold the pre-update frame while mode 2026 is open");
    assertEquals(runtime.renderRevision.peek(), beforeRev, "mid-sync chunk must not bump renderRevision");
    assertEquals(
      runtime.syncOutput.snapshot.cells[0]!.slice(0, 13).map((cell) => cell.char).join(""),
      "stable line 1",
    );

    // Completing the update releases the hold and publishes the final frame atomically.
    host.emit(session.id, " complete\x1b[?2026l");
    assertEquals(runtime.syncOutput.snapshot, undefined);
    assertEquals(runtime.renderRevision.peek(), beforeRev + 1);
    assertEquals(runtime.screen.textRows()[0], "partial complete");
  } finally {
    await controller.dispose();
  }
});

Deno.test("Exomux suppresses duplicate child query replies from passive mismatched-geometry clients", async () => {
  const host = new FakeExomuxHost();
  const session = host.seed("dual-client", "agy");
  const activeClient = host.client();
  const passiveClient = host.client();
  const active = await createExomuxController({ client: activeClient });
  const passive = await createExomuxController({ client: passiveClient });
  try {
    const activeBounds = { column: 0, row: 1, width: 105, height: 40 };
    const passiveBounds = { column: 0, row: 1, width: 54, height: 24 };
    const windowId = exomuxWindowId(session.id);
    active.presentWindow(windowId, activeBounds);
    active.syncTerminalGeometry(active.windowHost.project(activeBounds));
    await Promise.resolve();
    passive.presentWindow(windowId, passiveBounds);
    passive.openSessionManager(passiveBounds);
    passive.syncTerminalGeometry(passive.windowHost.project(passiveBounds));
    await Promise.resolve();
    activeClient.inputs.length = 0;
    passiveClient.inputs.length = 0;

    // Emit queries the child sends on startup or redraw.
    host.emit(session.id, "\x1b[6n\x1b[?2026$p\x1b[18t");
    assertEquals(activeClient.inputs.length, 3, "active owner answers every query once");
    assertEquals(passiveClient.inputs, [], "passive mismatched viewer must not inject duplicate replies");
  } finally {
    await active.dispose();
    await passive.dispose();
  }
});

Deno.test("Exomux forwards live child OSC 52 writes and suppresses replay and read queries", async () => {
  const host = new FakeExomuxHost();
  const session = host.seed("osc52-copy", "vim");
  // Seed historical OSC 52 output in the replay buffer before any client attaches.
  host.emit(session.id, "\x1b]52;c;c3RhbGU=\x07");
  const client = host.client();
  const controller = await createExomuxController({ client });
  try {
    // Replaying historical output on attach must not overwrite the host clipboard.
    assertEquals(controller.clipboardCopy.peek(), undefined);

    // Live write from an attached child forwards decoded text + selection.
    host.emit(session.id, "\x1b]52;c;aGVsbG8gd29ybGQ=\x1b\\");
    assertEquals(controller.clipboardCopy.peek()?.text, "hello world");
    assertEquals(controller.clipboardCopy.peek()?.selection, "clipboard");

    // Read queries (`?`) never touch clipboardCopy.
    const nonceBefore = controller.clipboardCopy.peek()?.nonce;
    host.emit(session.id, "\x1b]52;c;?\x07");
    assertEquals(controller.clipboardCopy.peek()?.nonce, nonceBefore);

    // Primary selection propagates cleanly too.
    host.emit(session.id, "\x1b]52;p;cHJpbWFyeQ==\x07");
    assertEquals(controller.clipboardCopy.peek()?.text, "primary");
    assertEquals(controller.clipboardCopy.peek()?.selection, "primary");
  } finally {
    await controller.dispose();
  }
});

Deno.test("Exomux skips truncation warning and resize wiggle when daemon restores a rotated attach via snapshot", async () => {
  const summary: ExomuxSessionSummary = {
    id: "snap-1",
    title: "agy",
    commandLine: "agy",
    status: "running",
    running: true,
    columns: 40,
    rows: 6,
    sequence: 10,
    createdAt: 1,
    updatedAt: 1,
  };
  const resizes: { columns: number; rows: number }[] = [];
  const client: ExomuxClientPort = {
    connected: true,
    list: () => Promise.resolve([summary]),
    spawn: () => Promise.resolve(summary),
    attach: () =>
      Promise.resolve({
        session: summary,
        replay: [{ sessionId: summary.id, sequence: 10, data: "\x1b[1;1HSNAPSHOT OK\x1b[6;1H> " }],
        truncated: true,
        snapshot: true,
      }),
    detach: () => Promise.resolve(true),
    input: () => Promise.resolve(true),
    resize: (_id, columns, rows) => {
      resizes.push({ columns, rows });
      return Promise.resolve(true);
    },
    kill: () => Promise.resolve(true),
    shutdownHost: () => Promise.resolve(true),
    dispose: () => Promise.resolve(),
  };
  const controller = await createExomuxController({ client });
  try {
    const runtime = controller.runtime(summary.id)!;
    assertEquals(runtime.warning.peek(), undefined, "snapshot restoration must not display a truncation warning");
    assertEquals(runtime.screen.textRows()[0], "SNAPSHOT OK");
    assertEquals(runtime.screen.textRows()[5], ">");
    assertEquals(resizes, [], "snapshot restoration must not trigger a truncated resize wiggle");
  } finally {
    await controller.dispose();
  }
});

Deno.test("Exomux skips truncated resize wiggle on populated main-screen sessions (e.g. agy) while still wiggling alternate-screen TUIs", async () => {
  const mainSummary: ExomuxSessionSummary = {
    id: "agy-main",
    title: "agy",
    commandLine: "agy",
    status: "running",
    running: true,
    columns: 80,
    rows: 24,
    sequence: 500,
    createdAt: 1,
    updatedAt: 1,
  };
  const altSummary: ExomuxSessionSummary = {
    id: "vim-alt",
    title: "vim",
    commandLine: "vim",
    status: "running",
    running: true,
    columns: 80,
    rows: 24,
    sequence: 500,
    createdAt: 2,
    updatedAt: 2,
  };
  const resizes: { id: string; columns: number; rows: number }[] = [];
  const client: ExomuxClientPort = {
    connected: true,
    list: () => Promise.resolve([mainSummary, altSummary]),
    spawn: () => Promise.resolve(mainSummary),
    attach: (id) => {
      if (id === mainSummary.id) {
        return Promise.resolve({
          session: mainSummary,
          replay: [{ sessionId: id, sequence: 500, data: "recent transcript\r\n? for shortcuts" }],
          truncated: true,
        });
      }
      return Promise.resolve({
        session: altSummary,
        replay: [{ sessionId: id, sequence: 500, data: "\x1b[?1049h\x1b[1;1Hpartial diff" }],
        truncated: true,
      });
    },
    detach: () => Promise.resolve(true),
    input: () => Promise.resolve(true),
    resize: (id, columns, rows) => {
      resizes.push({ id, columns, rows });
      return Promise.resolve(true);
    },
    kill: () => Promise.resolve(true),
    shutdownHost: () => Promise.resolve(true),
    dispose: () => Promise.resolve(),
  };
  const controller = await createExomuxController({ client });
  try {
    await new Promise((resolve) => setTimeout(resolve, 40));
    const mainResizes = resizes.filter((entry) => entry.id === mainSummary.id);
    const altResizes = resizes.filter((entry) => entry.id === altSummary.id);
    assertEquals(mainResizes, [], "populated main-screen truncated attach must not wiggle agy");
    assertEquals(altResizes.length, 2, "alternate-screen truncated attach without snapshot must still wiggle");
    assertEquals(altResizes[0]!.rows, 23);
    assertEquals(altResizes[1]!.rows, 24);
  } finally {
    await controller.dispose();
  }
});

Deno.test("Exomux keeps the middle backscroll line centered on window resize and trailing-debounces rapid resize storms", async () => {
  const host = new FakeExomuxHost();
  const session = host.seed("agy-resize", "agy");
  let now = 1_000;
  const client = host.client();
  const controller = await createExomuxController({ client, now: () => now, resizeDebounceMs: 40 });
  try {
    const runtime = controller.runtime(session.id)!;
    for (let line = 1; line <= 60; line += 1) host.emit(session.id, `${line > 1 ? "\r\n" : ""}line-${line}`);
    const projection = controller.windowHost.project(BOUNDS);
    const projectSize = (columns: number, rows: number) => ({
      ...projection,
      windows: projection.windows.map((window) =>
        window.id === exomuxWindowId(session.id)
          ? { ...window, active: true, clientRect: { ...window.clientRect, width: columns, height: rows } }
          : { ...window, active: false }
      ),
    });

    // Enter copy mode and remember the middle visible line before resize.
    runtime.scrollback.scrollLines(-20);
    assertEquals(runtime.scrollback.mode, "copy");
    const beforeRows = runtime.scrollback.inspect().visibleRows;
    const middleLine = beforeRows[Math.floor(beforeRows.length / 2)]!;
    client.resizes.splice(0);

    // Rapid outer resize events coalesce via pure trailing debounce into ONE final PTY resize
    // while keeping the middle line centered on screen (no forced snap to bottom!).
    controller.syncTerminalGeometry(projectSize(90, 26));
    now += 10;
    controller.syncTerminalGeometry(projectSize(92, 28));
    now += 10;
    controller.syncTerminalGeometry(projectSize(94, 30));
    now += 10;
    controller.syncTerminalGeometry(projectSize(96, 30));
    await Promise.resolve();
    assertEquals(client.resizes.length, 0, "pure trailing debounce waits for rapid outer resizes to settle");
    assertEquals(runtime.scrollback.mode, "copy", "resizing keeps copy mode instead of snapping to bottom");
    const afterRows = runtime.scrollback.inspect().visibleRows;
    assertEquals(
      afterRows[Math.floor(afterRows.length / 2)],
      middleLine,
      "middle backscroll line stays centered across viewport resize",
    );

    now += 60;
    await new Promise((resolve) => setTimeout(resolve, 70));
    assertEquals(client.resizes, [{ sessionId: session.id, columns: 96, rows: 30 }]);
  } finally {
    await controller.dispose();
  }
});
