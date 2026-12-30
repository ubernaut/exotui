// Copyright 2023 Im-Beast. MIT license.

import { runtimeHost } from "@ubernaut/exotui/runtime";
import { EXOMUX_DOCUMENT_WINDOW_ID, EXOMUX_FILES_WINDOW_ID, ExomuxFileExplorer } from "./file_explorer.ts";

import {
  type AsyncStore,
  Computed,
  createRuntimePermissionActivationReport,
  createRuntimePermissionManifest,
  type DiagnosticsCollector,
  KittyPassthroughRelay,
  type KittyRelayEmission,
  type KittyRelayRect,
  normalizeTerminalLink,
  type Rectangle,
  type RuntimePermissionActivationReport,
  type RuntimePermissionManifest,
  Signal,
  type TerminalClipboardWrite,
  type TerminalScreenColorReport,
  TerminalScreenController,
  TerminalScrollbackController,
  TerminalSelectionController,
  TerminalSynchronizedOutputController,
  TreeController,
  type TreeNode,
  type WorkbenchWindowHostDescriptor,
  type WorkbenchWindowHostProjection,
  type WorkbenchWindowHostResult,
} from "@ubernaut/exotui";
import { themeDocumentId, ThemeEditorController, type ThemeLibrary } from "@ubernaut/exotui";
import { renameThemeDocument } from "@ubernaut/exotui/theme";
import { openExomuxLocalLink } from "./open_link.ts";
import {
  isExomuxRemoteTerminalSession,
  readExomuxLocalClipboard,
  sanitizeExomuxClipboard,
  writeExomuxLocalClipboard,
} from "./clipboard.ts";
import type { ThemeDocument } from "@ubernaut/exotui/theme";
import { exomuxThemeDocument, exomuxThemeSpecFromDocument } from "./theme_documents.ts";
import {
  ShowcaseKernel,
  type ShowcaseProvider,
  type ShowcaseProviderActivationContext,
  type ShowcaseProviderActivationResult,
  type ShowcaseProviderCapability,
} from "@ubernaut/exotui/showcase";
import {
  createTailscaleStatusSource,
  runBoundedTailnetCommand,
  type TailnetCommandRunner,
  type TailnetDevice,
  TailnetPoller,
  type TailnetStatusResult,
  type TailnetStatusSource,
} from "./tailnet.ts";
import {
  clampExomuxShaderParam,
  defaultExomuxShaderConfig,
  EXOMUX_SHADER_EFFECTS,
  EXOMUX_SHADER_PARAMS,
  type ExomuxCustomShaderEntry,
  exomuxEnabledShaderEffects,
  exomuxFormatShaderValue,
  type ExomuxShaderConfig,
  type ExomuxShaderEffect,
  type ExomuxShaderEffectConfig,
  exomuxShaderEffectLabel,
  exomuxShaderParamValue,
} from "./ghostty.ts";
import {
  cycleExomuxBackgroundSetting,
  cycleExomuxGlobalSetting,
  cycleExomuxWindowSetting,
  defaultExomuxGlobalSettings,
  defaultExomuxWindowSettings,
  EXOMUX_BACKGROUND_IDS,
  EXOMUX_BACKGROUND_SETTING_SPECS,
  EXOMUX_GLOBAL_SETTING_SPECS,
  EXOMUX_MANIFEST,
  EXOMUX_MAX_COLUMNS,
  EXOMUX_MAX_ROWS,
  EXOMUX_MAX_SESSIONS,
  EXOMUX_RAW_TERMINAL_BACKGROUND,
  EXOMUX_RAW_TERMINAL_FOREGROUND,
  EXOMUX_THEME_EDITOR_PREVIEW_ID,
  EXOMUX_THEMES,
  EXOMUX_WINDOW_SETTING_SPECS,
  type ExomuxBackgroundId,
  exomuxBackgroundId,
  exomuxBackgroundSettingsFor,
  type ExomuxBackgroundSettingsMap,
  type ExomuxClientPort,
  type ExomuxConnectionState,
  type ExomuxControllerInspection,
  type ExomuxGlobalSettingId,
  type ExomuxGlobalSettings,
  exomuxMobileLayoutActive,
  type ExomuxOutputFrame,
  exomuxSessionIdFromWindow,
  type ExomuxSessionSummary,
  type ExomuxSpawnOptions,
  exomuxTheme,
  exomuxThemeCatalog,
  type ExomuxThemeId,
  type ExomuxThemeSpec,
  exomuxWindowId,
  type ExomuxWindowSettingId,
  type ExomuxWindowSettings,
  type ExomuxWorkspaceState,
  initialExomuxWorkspaceState,
  isExomuxSessionId,
  isExomuxSshTarget,
  isExomuxUserTheme,
  normalizeExomuxBackgroundSettings,
  normalizeExomuxGlobalSettings,
  normalizeExomuxWorkspaceState,
  registerExomuxTheme,
  unregisterExomuxTheme,
  withExomuxBackgroundString,
} from "./model.ts";

/** Shared-state key for desktop appearance (plan 041). */
export const EXOMUX_PREFERENCES_KEY = "preferences";
/** Shared-state key carrying which windows are closed or put away. */
export const EXOMUX_WINDOWS_KEY = "windows";

/** Stable host-manager window shown alongside terminal windows. */
export const EXOMUX_SESSIONS_WINDOW_ID = "sessions" as const;

/**
 * How long a transient per-terminal warning stays on screen. The notice is
 * painted over the bottom row of the window's content, so it has to retire on
 * its own rather than blocking that row for the life of the session.
 */
export const EXOMUX_WARNING_TTL_MS = 6_000;

/** Focusable panes inside the global config modal, in Tab order. */
export const EXOMUX_GLOBAL_CONFIG_PANES: readonly ["theme", "background", "options"] = Object.freeze(
  ["theme", "background", "options"] as const,
);

/** The user's home directory, or the filesystem root when it is unreadable. */
function homeDirectory(): string {
  try {
    return runtimeHost.env.get("HOME") || "/";
  } catch {
    return "/";
  }
}

/** One focusable pane inside the global config modal. */
export type ExomuxGlobalConfigPane = (typeof EXOMUX_GLOBAL_CONFIG_PANES)[number];

/** Network tree node id for one saved SSH host entry. */
export function exomuxNetworkHostNodeId(target: string): string {
  return `host:${target}`;
}

/** Extracts the saved SSH target from a `host:` parent node id. */
export function exomuxNetworkNodeHostTarget(nodeId: string): string | undefined {
  return nodeId.startsWith("host:") ? nodeId.slice(5) : undefined;
}

/** Extracts the SSH target from an `act:host-shell:` action leaf id. */
export function exomuxNetworkNodeHostShellTarget(nodeId: string): string | undefined {
  return nodeId.startsWith("act:host-shell:") ? nodeId.slice(15) : undefined;
}

/** Extracts the daemon session id from a `ses:` open-shell leaf id. */
export function exomuxNetworkNodeSessionId(nodeId: string): string | undefined {
  return nodeId.startsWith("ses:") ? nodeId.slice(4) : undefined;
}

/** One parsed per-machine action row of the network tree (TSM-010). */
export type ExomuxNetworkAction =
  | { readonly kind: "monitor" | "ping" | "copy4" | "copydns"; readonly deviceId: string }
  | { readonly kind: "host-monitor" | "host-ping" | "host-copy"; readonly target: string };

/** Parses a per-machine action leaf id; undefined for every other node. */
export function exomuxNetworkNodeAction(nodeId: string): ExomuxNetworkAction | undefined {
  for (const [prefix, kind] of EXOMUX_NETWORK_ACTION_PREFIXES) {
    if (!nodeId.startsWith(prefix)) continue;
    const rest = nodeId.slice(prefix.length);
    if (!rest) return undefined;
    return kind.startsWith("host-")
      ? { kind, target: rest } as ExomuxNetworkAction
      : { kind, deviceId: rest } as ExomuxNetworkAction;
  }
  return undefined;
}

const EXOMUX_NETWORK_ACTION_PREFIXES: readonly (readonly [string, ExomuxNetworkAction["kind"]])[] = [
  ["act:mon:", "monitor"],
  ["act:ping:", "ping"],
  ["act:copy4:", "copy4"],
  ["act:copydns:", "copydns"],
  ["act:host-mon:", "host-monitor"],
  ["act:host-ping:", "host-ping"],
  ["act:host-copy:", "host-copy"],
];

/**
 * The system-monitor argv the remote host resolves for itself: btop, then
 * htop, then plain top — one command string executed by the remote login
 * shell over `ssh -t`, never by a local shell.
 */
export const EXOMUX_REMOTE_MONITOR_COMMAND =
  "command -v btop >/dev/null 2>&1 && exec btop; command -v htop >/dev/null 2>&1 && exec htop; exec top";

/** One remote multiplexer session discovered by the SSH probe (TSM-012). */
export interface ExomuxRemoteSession {
  readonly kind: "tmux" | "exomux";
  readonly name: string;
  readonly windows?: number;
  readonly attached?: boolean;
}

/** Per-target cache entry for remote-session discovery. */
export interface ExomuxRemoteSessionProbe {
  readonly state: "loading" | "ready" | "error";
  readonly rows: readonly ExomuxRemoteSession[];
  readonly fetchedAt: number;
}

/** Ready probe results stay fresh this long; expand or `r` within it reuses them. */
export const EXOMUX_REMOTE_SESSIONS_TTL_MS = 30_000;

/**
 * The one batched probe the remote host runs: tmux sessions as tab-separated
 * rows, a marker line, then exomux's own session table. Every branch is
 * guarded so a machine without tmux or exomux still exits 0 with the marker.
 */
export const EXOMUX_REMOTE_SESSIONS_PROBE =
  "tmux list-sessions -F '#{session_name}\t#{session_windows}\t#{session_attached}' 2>/dev/null; " +
  "echo --exomux--; exomux --list-sessions 2>/dev/null || true";

/** Conservative charset for remote session names entering ssh argv. */
export function isExomuxRemoteSessionName(name: string): boolean {
  return /^[A-Za-z0-9._@-]{1,64}$/.test(name);
}

/** Parses the batched probe output; hostile or unparseable lines are dropped. */
export function parseExomuxRemoteSessions(output: string): ExomuxRemoteSession[] {
  const rows: ExomuxRemoteSession[] = [];
  const markerAt = output.indexOf("--exomux--");
  const tmuxPart = markerAt >= 0 ? output.slice(0, markerAt) : output;
  const exomuxPart = markerAt >= 0 ? output.slice(markerAt + "--exomux--".length) : "";
  for (const rawLine of tmuxPart.split(/[\r\n]+/)) {
    if (rows.length >= 64) break;
    const parts = rawLine.split("\t");
    if (parts.length !== 3) continue;
    const [name, windowsText, attachedText] = parts as [string, string, string];
    if (!isExomuxRemoteSessionName(name)) continue;
    if (!/^\d{1,4}$/.test(windowsText.trim()) || !/^[01]$/.test(attachedText.trim())) continue;
    rows.push({ kind: "tmux", name, windows: Number(windowsText.trim()), attached: attachedText.trim() === "1" });
  }
  for (const rawLine of exomuxPart.split(/[\r\n]+/)) {
    if (rows.length >= 64) break;
    const line = rawLine.trimEnd();
    // The exomux table: NAME  STATE  UP  TERMINALS  RUNNING, two-plus spaces
    // between columns; only attachable sessions are worth a row.
    const columns = line.split(/\s{2,}/);
    if (columns.length < 4 || columns[0] === "NAME") continue;
    const [name, state, _up, terminals] = columns as [string, string, string, string];
    if (state !== "attachable" || !isExomuxRemoteSessionName(name)) continue;
    const windows = /^\d{1,4}$/.test(terminals) ? Number(terminals) : undefined;
    rows.push({ kind: "exomux", name, ...(windows !== undefined ? { windows } : {}) });
  }
  return rows;
}

/** Case-insensitive subsequence match: every query char appears in order. */
export function exomuxFuzzyMatch(query: string, text: string): boolean {
  const lowerQuery = query.toLowerCase();
  const lowerText = text.toLowerCase();
  let at = 0;
  for (const char of lowerQuery) {
    at = lowerText.indexOf(char, at);
    if (at < 0) return false;
    at += 1;
  }
  return true;
}

/** Extracts the SSH target from a `grp:ses:` sessions-group node id. */
export function exomuxNetworkSessionsGroupTarget(nodeId: string): string | undefined {
  if (!nodeId.startsWith("grp:ses:")) return undefined;
  try {
    return decodeURIComponent(nodeId.slice(8));
  } catch {
    return undefined;
  }
}

/** Parses a `rses:` remote-session leaf id into its target/kind/name. */
export function exomuxNetworkNodeRemoteSession(
  nodeId: string,
): { kind: "tmux" | "exomux"; target: string; name: string } | undefined {
  if (!nodeId.startsWith("rses:")) return undefined;
  const parts = nodeId.slice(5).split(":");
  if (parts.length !== 3) return undefined;
  const kind = parts[0] === "tmux" ? "tmux" : parts[0] === "exomux" ? "exomux" : undefined;
  if (!kind) return undefined;
  try {
    return { kind, target: decodeURIComponent(parts[1]!), name: decodeURIComponent(parts[2]!) };
  } catch {
    return undefined;
  }
}

/**
 * Every subprocess and network class Exomux may use, declared up front so
 * activation reports stay honest (SEC-001 / 035 TSM-011). Targets are
 * descriptive host-policy inputs, not authority; argv-only execution and the
 * conservative charset gates are enforced at each call site.
 */
export const EXOMUX_PERMISSION_MANIFESTS: readonly RuntimePermissionManifest[] = Object.freeze([
  createRuntimePermissionManifest({
    adapterId: "exomux-host",
    required: [
      { kind: "subprocess", operation: "spawn", target: "exomux host daemon (detached, loopback-only)" },
      { kind: "subprocess", operation: "spawn", target: "terminal shells (pty or pipe backend)" },
      { kind: "network", operation: "connect", target: "loopback websocket to the exomux host" },
    ],
  }),
  createRuntimePermissionManifest({
    adapterId: "exomux-tailnet-discovery",
    optional: [
      { kind: "subprocess", operation: "spawn", target: "tailscale status --json / tailscale version" },
      { kind: "read", operation: "content", target: "tailscaled LocalAPI unix socket" },
    ],
  }),
  createRuntimePermissionManifest({
    adapterId: "exomux-network-panel",
    optional: [
      { kind: "subprocess", operation: "spawn", target: "ssh (remote shells, monitors, session probes, attaches)" },
      { kind: "subprocess", operation: "spawn", target: "ping -c 1 (reachability probe)" },
    ],
  }),
  createRuntimePermissionManifest({
    adapterId: "exomux-file-transfer",
    optional: [
      { kind: "subprocess", operation: "spawn", target: "scp (paste-to-scp, argv-only)" },
    ],
  }),
]);

/** Aggregated provenance report over every Exomux permission manifest. */
export function exomuxPermissionReport(): RuntimePermissionActivationReport {
  return createRuntimePermissionActivationReport(EXOMUX_PERMISSION_MANIFESTS);
}

/** One human line from ping output: the reply line or the loss/rtt summary, bounded. */
export function exomuxPingSummary(output: string): string | undefined {
  const lines = output.split(/[\r\n]+/).map((line) => line.trim());
  const reply = lines.find((line) => line.includes("bytes from") || /\btime[=<]/.test(line));
  if (reply) return reply.slice(0, 120);
  const stats = lines.find((line) => line.startsWith("rtt ") || line.includes("packet loss"));
  return stats?.slice(0, 120);
}

/** Extracts the tailnet device id from a `dev:` machine or `act:shell:` action node id. */
export function exomuxNetworkNodeDeviceId(nodeId: string): string | undefined {
  if (nodeId.startsWith("dev:")) return nodeId.slice(4);
  if (nodeId.startsWith("act:shell:")) return nodeId.slice(10);
  return undefined;
}

/** Compact single-line label for one tailnet device row. */
export function exomuxNetworkDeviceLabel(device: TailnetDevice): string {
  const glyph = device.online ? "●" : "○";
  const relay = device.relayed && device.online ? " · relay" : "";
  const suffix = device.self ? " · this device" : device.online ? "" : " · offline";
  return `${glyph} ${device.shortName} · ${device.os}${relay}${suffix}`;
}

/**
 * Extracts one plausible local file path from pasted text: single line, an
 * absolute or `~/` path, optionally quoted or a `file://` URI. Anything else —
 * including multi-line pastes and control characters — is left untouched.
 */
export function exomuxScpCandidatePath(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 1024) return undefined;
  // deno-lint-ignore no-control-regex
  if (/[\r\n\x00-\x1f]/.test(trimmed)) return undefined;
  let path = trimmed;
  if (path.startsWith("file://")) {
    try {
      path = decodeURIComponent(new URL(path).pathname);
    } catch {
      return undefined;
    }
  }
  if ((path.startsWith("'") && path.endsWith("'")) || (path.startsWith('"') && path.endsWith('"'))) {
    path = path.slice(1, -1);
  }
  path = path.replace(/\\ /g, " ");
  if (path.startsWith("~/")) {
    try {
      const home = runtimeHost.env.get("HOME");
      if (!home) return undefined;
      path = `${home}${path.slice(1)}`;
    } catch {
      return undefined;
    }
  }
  return path.startsWith("/") ? path : undefined;
}

async function defaultExomuxStatFile(path: string): Promise<boolean> {
  try {
    return (await runtimeHost.stat(path)).isFile;
  } catch {
    return false;
  }
}

/**
 * Finds the path printed by a `pwd` probe in raw shell output: a line that is
 * exactly one conservatively-charactered absolute path, ANSI sequences
 * stripped, ignoring the probe's own echo and prompt lines.
 */
export function exomuxCapturedPwdPath(output: string): string | undefined {
  // deno-lint-ignore no-control-regex
  const plain = output.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  for (const rawLine of plain.split(/[\r\n]+/)) {
    const line = rawLine.trim();
    if (!line.startsWith("/") || line.length > 510) continue;
    if (!/^\/[A-Za-z0-9._/@+-]*$/.test(line)) continue;
    return line;
  }
  return undefined;
}

/** Builds the Hosts/Tailscale hierarchy consumed by the shared workbench tree widget. */
export function buildExomuxNetworkNodes(
  savedHosts: readonly string[],
  status: TailnetStatusResult | undefined,
  expansion: ReadonlySet<string>,
  sessions: readonly ExomuxSessionSummary[] = [],
  sessionHosts: Readonly<Record<string, string>> = {},
  remoteSessions: Readonly<Record<string, ExomuxRemoteSessionProbe>> = {},
  filter = "",
): TreeNode[] {
  // The fuzzy filter (TSM-006): a machine survives when its own name — or any
  // of its discovered remote sessions — matches; survivors auto-expand so the
  // matches are visible without extra keystrokes.
  const filtering = filter.length > 0;
  const machineMatches = (text: string, target: string | undefined): boolean => {
    if (!filtering) return true;
    if (exomuxFuzzyMatch(filter, text)) return true;
    const probe = target ? remoteSessions[target] : undefined;
    return probe?.rows.some((row) => exomuxFuzzyMatch(filter, row.name)) ?? false;
  };
  // The Sessions subtree per machine (TSM-012): lazily probed on expand, so an
  // unexpanded node costs zero SSH connections.
  const sessionsGroup = (target: string): TreeNode => {
    const id = `grp:ses:${encodeURIComponent(target)}`;
    const probe = remoteSessions[target];
    const children: TreeNode[] = [];
    if (!probe) {
      children.push({ id: `note:rses:${target}`, label: "Expand probes tmux/exomux over SSH", note: true });
    } else if (probe.state === "loading" && probe.rows.length === 0) {
      children.push({ id: `note:rses:${target}`, label: "Probing sessions…", note: true });
    } else if (probe.state === "error") {
      children.push({ id: `note:rses:${target}`, label: "Probe failed · r retries", note: true });
    } else if (probe.rows.length === 0) {
      children.push({ id: `note:rses:${target}`, label: "No tmux or exomux sessions", note: true });
    } else {
      for (const row of probe.rows) {
        const windows = row.windows !== undefined ? ` (${row.windows})` : "";
        const attached = row.attached ? " · attached" : "";
        children.push({
          id: `rses:${row.kind}:${encodeURIComponent(target)}:${encodeURIComponent(row.name)}`,
          label: `${row.kind}: ${row.name}${windows}${attached}`,
        });
      }
    }
    return { id, label: "Sessions", children, expanded: expansion.has(id) };
  };
  const shellsForTargets = (targets: readonly (string | undefined)[]): TreeNode[] => {
    const nodes: TreeNode[] = [];
    for (const session of sessions) {
      const target = sessionHosts[session.id];
      if (!target || !targets.includes(target)) continue;
      nodes.push({
        id: `ses:${session.id}`,
        label: `⌨ ${session.title}${session.running ? "" : " · exited"}`,
      });
    }
    return nodes;
  };
  const filteredHosts = savedHosts.filter((target) => machineMatches(target, target));
  const hostChildren: TreeNode[] = filteredHosts.length > 0
    ? filteredHosts.map((target) => {
      const id = exomuxNetworkHostNodeId(target);
      const actionsId = `grp:act-host:${target}`;
      return {
        id,
        label: `@ ${target}`,
        children: [
          { id: `act:host-shell:${target}`, label: "Open shell" },
          {
            id: actionsId,
            label: "Actions",
            children: [
              { id: `act:host-mon:${target}`, label: "System monitor" },
              { id: `act:host-ping:${target}`, label: "Ping" },
              { id: `act:host-copy:${target}`, label: "Copy address" },
            ],
            expanded: expansion.has(actionsId),
          },
          sessionsGroup(target),
          ...shellsForTargets([target]),
        ],
        expanded: filtering || expansion.has(id),
      };
    })
    : [{
      id: "note:hosts-empty",
      label: filtering ? "No matching hosts" : "No saved hosts · SSH once to remember",
      note: true,
    }];
  const tailscaleChildren: TreeNode[] = [];
  if (!status) {
    tailscaleChildren.push({ id: "note:ts-loading", label: "Checking tailscaled…", note: true });
  } else if (!status.snapshot || status.availability === "unavailable") {
    tailscaleChildren.push({ id: "note:ts-detail", label: status.detail, note: true });
  } else {
    if (status.availability === "degraded") {
      tailscaleChildren.push({ id: "note:ts-detail", label: status.detail, note: true });
    }
    const devices = status.snapshot.devices.filter((device) =>
      machineMatches(`${device.shortName} ${device.dnsName} ${device.os}`, device.dnsName || device.ipv4)
    );
    if (devices.length === 0) {
      tailscaleChildren.push({
        id: "note:ts-empty",
        label: filtering ? "No matching devices" : "No devices in this tailnet.",
        note: true,
      });
    }
    for (const device of devices) {
      const id = `dev:${device.id}`;
      const actionsId = `grp:act:${device.id}`;
      tailscaleChildren.push({
        id,
        label: exomuxNetworkDeviceLabel(device),
        status: device.online ? "online" : "offline",
        children: [
          { id: `act:shell:${device.id}`, label: "Open shell" },
          {
            id: actionsId,
            label: "Actions",
            children: [
              { id: `act:mon:${device.id}`, label: "System monitor" },
              { id: `act:ping:${device.id}`, label: "Ping" },
              ...(device.ipv4 ? [{ id: `act:copy4:${device.id}`, label: `Copy IPv4 ${device.ipv4}` }] : []),
              ...(device.dnsName ? [{ id: `act:copydns:${device.id}`, label: "Copy MagicDNS name" }] : []),
            ],
            expanded: expansion.has(actionsId),
          },
          ...(device.dnsName || device.ipv4 ? [sessionsGroup(device.dnsName || device.ipv4!)] : []),
          ...shellsForTargets([device.dnsName || undefined, device.ipv4]),
        ],
        expanded: filtering || expansion.has(id),
      });
    }
  }
  return [
    { id: "hosts", label: "HOSTS", children: hostChildren, expanded: filtering || expansion.has("hosts") },
    {
      id: "tailscale",
      label: "TAILSCALE",
      children: tailscaleChildren,
      expanded: filtering || expansion.has("tailscale"),
    },
  ];
}
/** Stable left-docked network panel window listing saved hosts and tailnet devices. */
export const EXOMUX_NETWORK_WINDOW_ID = "network" as const;
/** Stable floating window carrying the desktop-wide settings. */
export const EXOMUX_SETTINGS_WINDOW_ID = "settings" as const;
/** The theme editor's window (042 E). */
export const EXOMUX_THEME_EDITOR_WINDOW_ID = "theme-editor" as const;

/**
 * The kill confirmation, as a window.
 *
 * The first overlay refolded into the window host (the agreed direction:
 * modals are special-case windows, not a parallel system). Born closed rather
 * than minimized so it never sits in the shelf as a restorable ghost; the
 * pending-kill signal presents it and closes it, and the host gives it
 * stacking, occlusion, dragging and the graphics relay's respect for free.
 */
export const EXOMUX_KILL_WINDOW_ID = "kill-confirm" as const;
/**
 * The id an unsaved edit paints under. It is a real catalog entry so every
 * painter finds it the ordinary way, and it is replaced by the saved id the
 * moment the theme is written, so an unsaved experiment never becomes the
 * durable choice.
 */
export { EXOMUX_THEME_EDITOR_PREVIEW_ID } from "./model.ts";
/** Bounds used for settings-window commands when the caller has no live desktop rect. */
const SETTINGS_FALLBACK_BOUNDS: Rectangle = Object.freeze({ column: 0, row: 0, width: 120, height: 36 });
const WINDOW_RECONCILE_ATTEMPTS = 8;

/** Live client-side projection of one daemon-owned terminal. */
export interface ExomuxTerminalRuntime {
  readonly sessionId: string;
  readonly screen: TerminalScreenController;
  readonly scrollback: TerminalScrollbackController;
  readonly selection: TerminalSelectionController;
  readonly summary: Signal<ExomuxSessionSummary>;
  readonly attached: Signal<boolean>;
  readonly renderRevision: Signal<number>;
  readonly warning: Signal<string | undefined>;
  /** Transient observers of decoded output text (e.g. remote cwd capture). */
  readonly outputTaps: Set<(chunk: string) => void>;
  /** Kitty graphics relay toward the host terminal, when passthrough is on. */
  readonly graphics: KittyPassthroughRelay | undefined;
  /** Emissions captured from the child and not yet flushed to the host. */
  readonly pendingGraphics: KittyRelayEmission[];
  hostTitle: string;
  screenTitle?: string;
  lastSequence: number;
  attachGeneration: number;
  requestedColumns: number;
  requestedRows: number;
  /** True once this client has asked the PTY to take this window's size; a fresh view has not. */
  sizeClaimed: boolean;
  /** Holds the last complete screen frame while DEC synchronized output (mode 2026) is open. */
  readonly syncOutput: TerminalSynchronizedOutputController;
}

/** Outcome of a session rename attempt. */
export interface ExomuxRenameResult {
  readonly ok: boolean;
  /** The accepted session name on success. */
  readonly name?: string;
  /** A human-readable reason on failure. */
  readonly error?: string;
}

/** How one shader settings row renders as a real exotui control. */
export type ExomuxShaderRowControl =
  | { readonly kind: "checkbox"; readonly checked: boolean }
  | { readonly kind: "cycler"; readonly options: readonly string[]; readonly activeIndex: number };

/** One shader settings row: its id, label, formatted value, and its control. */
export interface ExomuxShaderOptionRow {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly control: ExomuxShaderRowControl;
}

/** One row of the shader manager window (UX-009). */
export type ExomuxShaderManagerRow =
  & ExomuxShaderOptionRow
  & (
    | { readonly kind: "builtin" }
    | { readonly kind: "note" }
    | { readonly kind: "custom"; readonly customIndex: number }
  );

/** The durable preference subset shared across sessions via the config file. */
export interface ExomuxPreferences {
  readonly themeId: ExomuxThemeId;
  readonly backgroundId: ExomuxBackgroundId;
  readonly globalSettings: ExomuxGlobalSettings;
  readonly backgroundSettings: ExomuxBackgroundSettingsMap;
  /** Preset names favorited for the butterchurn "Favorites only" cycle. */
  readonly butterchurnFavorites: readonly string[];
}

/** Construction options after the detached client has connected. */
/** One probed exomux session as the sessions panel lists it (UX-006). */
export interface ExomuxHostSessionProbe {
  readonly name: string;
  readonly state: "attachable" | "unresponsive" | "saved" | "stopped";
  readonly upMs?: number;
  readonly terminals: readonly { readonly title: string; readonly running: boolean }[];
}

/** One host-session row derived for the panel. */
export interface ExomuxHostSessionRow {
  readonly name: string;
  readonly state: "attachable" | "unresponsive" | "saved" | "stopped";
  readonly upMs?: number;
  readonly terminalCount: number;
  readonly current: boolean;
}

export interface ExomuxControllerOptions {
  readonly client: ExomuxClientPort;
  /** Opens a terminal URL on this client machine; defaults to the local OS browser launcher. */
  readonly openLink?: (url: string) => Promise<void>;
  /** Reads the viewer's clipboard for an explicit Paste command. */
  readonly readClipboard?: () => Promise<string | undefined>;
  /** Writes copied text to the viewer's local OS clipboard (best-effort alongside OSC 52). */
  readonly writeClipboard?: (text: string) => Promise<boolean>;
  readonly initialSessions?: readonly ExomuxSessionSummary[];
  readonly store?: AsyncStore<unknown>;
  readonly storageKey?: string;
  readonly diagnostics?: DiagnosticsCollector;
  readonly defaultCommand?: string;
  /**
   * Relay kitty graphics from children to the host terminal. On only when the
   * host actually draws them — the launcher decides from its own environment,
   * because the client is the process that genuinely sits inside the host.
   */
  readonly graphicsPassthrough?: boolean;
  /**
   * The host terminal's cell size in pixels, measured by the launcher.
   *
   * What lets a child's `CSI 14/16 t` size queries be answered truthfully: a
   * pixel-rendering child sizes its frames from these, and a terminal that
   * stays silent leaves it guessing at a geometry it will get wrong.
   */
  readonly hostCellPixels?: { readonly width: number; readonly height: number };
  readonly defaultArgs?: readonly string[];
  readonly defaultCwd?: string;
  readonly now?: () => number;
  readonly persistenceDebounceMs?: number;
  /** Trailing coalesce delay (ms) for rapid follow-up PTY resizes after the first fires. Defaults to `0`. */
  readonly resizeDebounceMs?: number;
  /** Durable preferences to seed theme, background, and settings from the config file. */
  readonly initialPreferences?: ExomuxPreferences;
  /** Called whenever a durable preference changes, for config-file persistence. */
  readonly onPreferencesChanged?: (preferences: ExomuxPreferences) => void;
  /** The tmux-style name of the session this client attached to. */
  readonly initialSessionName?: string;
  /** True when running inside Ghostty; unlocks the GLSL shader settings. */
  readonly ghosttyDetected?: boolean;
  /** Initial shader configuration from the config file. */
  readonly initialShaders?: ExomuxShaderConfig;
  /** Called when the shader configuration changes, to apply it to disk. */
  readonly onShadersChanged?: (config: ExomuxShaderConfig) => void;
  /** Performs a live session rename; returns the accepted name or an error. */
  readonly onRenameSession?: (newName: string) => Promise<ExomuxRenameResult>;
  /**
   * Lists the exomux sessions on this host for the sessions panel (UX-006).
   * The launcher injects the real filesystem/WebSocket prober; tests inject
   * fixtures. Absent, the panel shows only this session's terminals.
   */
  readonly hostSessionsSource?: { probe(): Promise<readonly ExomuxHostSessionProbe[]> };
  /** Where saved themes live; absent means the editor can edit but not save. */
  readonly themeLibrary?: ThemeLibrary;
  /** Switches this client to another exomux session; wired by the launcher. */
  readonly onSwitchSession?: (name: string) => void;
  readonly tailnetSource?: Pick<TailnetStatusSource, "fetchStatus">;
  /** Injectable argv-only runner for local network probes (ping); tests fake it. */
  readonly networkProbeRunner?: TailnetCommandRunner;
  readonly tailnetPollIntervalMs?: number;
  /** Injectable local-file existence probe for paste-to-scp interception. */
  readonly statFile?: (path: string) => Promise<boolean>;
  /** How long the remote `pwd` capture may wait before falling back to the remote home. */
  readonly scpCwdTimeoutMs?: number;
}

/** One intercepted paste awaiting a Send / Paste path / Cancel decision. */
export interface ExomuxScpRequest {
  readonly sessionId: string;
  readonly target: string;
  readonly localPath: string;
  /** Remote directory captured from the shell, or undefined for the remote home. */
  readonly remoteDir?: string;
  /** Original pasted text, forwarded verbatim when the user picks "Paste path". */
  readonly pasteText: string;
  /** Optional password typed into the modal; empty means key/agent auth. */
  readonly password: string;
}

/** Human-readable destination for one pending transfer. */
export function exomuxScpDestinationLabel(request: Pick<ExomuxScpRequest, "target" | "remoteDir">): string {
  return `${request.target}:${request.remoteDir ?? "~"}`;
}

/** Options for launching and positioning one terminal window. */
export interface ExomuxControllerSpawnOptions {
  readonly command?: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly title?: string;
  readonly columns?: number;
  readonly rows?: number;
  readonly dock?: "right" | "bottom";
  readonly bounds?: Rectangle;
}

/** Creates, restores, and attaches a complete renderer-neutral multiplexer controller. */
export async function createExomuxController(options: ExomuxControllerOptions): Promise<ExomuxController> {
  const initialSessions = options.initialSessions ?? await options.client.list();
  const controller = new ExomuxController({ ...options, initialSessions });
  await controller.ready;
  return controller;
}

/** Renderer-neutral controller for detached terminals and advanced window state. */
export class ExomuxController {
  readonly files: ExomuxFileExplorer;
  readonly client: ExomuxClientPort;
  readonly kernel: ShowcaseKernel<ExomuxWorkspaceState, ExomuxClientProvider>;
  readonly windowHost: NonNullable<ShowcaseKernel<ExomuxWorkspaceState>["windowHost"]>;
  readonly ready: Promise<void>;

  readonly sessions: Signal<readonly ExomuxSessionSummary[]>;
  readonly themeId: Signal<ExomuxWorkspaceState["themeId"]> = new Signal<ExomuxWorkspaceState["themeId"]>("midnight");
  readonly theme: Computed<ExomuxThemeSpec>;
  readonly themeRevision: Signal<number> = new Signal(0);
  readonly prefixPending: Signal<boolean> = new Signal(false);
  readonly helpVisible: Signal<boolean> = new Signal(false);
  /** True while the theme editor window is open. */
  readonly themeEditorVisible: Signal<boolean> = new Signal(false);
  /** The live editor, created when the window opens and disposed when it closes. */
  readonly themeEditor: Signal<ThemeEditorController | undefined> = new Signal<ThemeEditorController | undefined>(
    undefined,
  );
  /** First visible row of the editor's token list. */
  readonly themeEditorScroll: Signal<number> = new Signal(0);
  /**
   * The name being typed, or undefined when not renaming. Without this every
   * theme would be called "Midnight Ops custom", then "Midnight Ops custom
   * copy", which is a naming scheme nobody chose.
   */
  readonly themeNameDraft: Signal<string | undefined> = new Signal<string | undefined>(undefined);
  /**
   * First visible line of the key reference. The reference does not fit on a
   * phone at any font size, so on a narrow screen it reflows to one column and
   * scrolls rather than silently hiding half of itself.
   */
  readonly helpScroll: Signal<number> = new Signal(0);
  readonly pendingKillSessionId: Signal<string | undefined> = new Signal<string | undefined>(undefined);
  readonly quitModalVisible: Signal<boolean> = new Signal(false);
  /** Whether the top-left start menu dropdown is open. */
  readonly startMenuVisible: Signal<boolean> = new Signal(false);
  /** Where the menu is anchored; undefined docks it under the start button. */
  readonly startMenuAnchor: Signal<{ readonly column: number; readonly row: number } | undefined> = new Signal<
    { readonly column: number; readonly row: number } | undefined
  >(undefined);
  /**
   * The butterchurn preset showing when the menu opened, or undefined when the
   * active background is not a butterchurn one. Drives the menu's context items
   * (background settings / favorite this preset); captured at open time since
   * the menu is a momentary popup.
   */
  readonly startMenuPreset: Signal<string | undefined> = new Signal<string | undefined>(undefined);
  readonly folderMenuPath: Signal<string | undefined> = new Signal<string | undefined>(undefined);
  readonly terminalMenuSessionId: Signal<string | undefined> = new Signal<string | undefined>(undefined);
  /** The tmux-style name of the attached session, editable from settings. */
  readonly sessionName: Signal<string> = new Signal<string>("main");
  /** True while a rename is in flight, to gate concurrent attempts. */
  readonly sessionRenaming: Signal<boolean> = new Signal(false);
  /** The in-progress rename draft, or undefined when not editing the name. */
  readonly sessionNameDraft: Signal<string | undefined> = new Signal<string | undefined>(undefined);
  /** True when running inside Ghostty, where GLSL interface shaders are offered. */
  readonly ghosttyDetected: Signal<boolean> = new Signal(false);
  /** The current GLSL shader configuration, applied when inside Ghostty. */
  readonly shaderConfig: Signal<ExomuxShaderConfig> = new Signal<ExomuxShaderConfig>(defaultExomuxShaderConfig());
  /** The shader manager window (UX-009): visibility, selection, add-input. */
  readonly shaderManagerVisible: Signal<boolean> = new Signal(false);
  readonly shaderManagerIndex: Signal<number> = new Signal(0);
  /** The path being typed for a new custom shader; undefined = not adding. */
  readonly shaderPathDraft: Signal<string | undefined> = new Signal<string | undefined>(undefined);
  readonly status: Signal<string> = new Signal("Connecting to local Exomux host…");
  readonly networkStatus: Signal<TailnetStatusResult | undefined> = new Signal<TailnetStatusResult | undefined>(
    undefined,
  );
  readonly savedHosts: Signal<readonly string[]> = new Signal<readonly string[]>([]);
  readonly sessionHosts: Signal<Readonly<Record<string, string>>> = new Signal<Readonly<Record<string, string>>>({});
  /** One-shot clipboard payload the app emits as OSC 52; the nonce retriggers repeats. */
  readonly clipboardCopy: Signal<
    | { readonly text: string; readonly selection?: TerminalClipboardWrite["selection"]; readonly nonce: number }
    | undefined
  > = new Signal<
    | { readonly text: string; readonly selection?: TerminalClipboardWrite["selection"]; readonly nonce: number }
    | undefined
  >(undefined);
  #clipboardNonce = 0;
  #lastCopiedText?: string;
  readonly #terminalClipboard = (sessionId: string, write: TerminalClipboardWrite): void => {
    if (this.#disposed) return;
    const runtime = this.#runtimes.get(sessionId);
    // Only forward live OSC 52 writes from an attached session; historical writes
    // replayed from the daemon ring must never overwrite the user's clipboard.
    if (!runtime || !runtime.attached.peek()) return;
    this.#recordCopiedText(write.text);
    this.clipboardCopy.value = { text: write.text, selection: write.selection, nonce: ++this.#clipboardNonce };
  };
  readonly #networkProbeRunner: TailnetCommandRunner;
  #provider!: ExomuxClientProvider;
  /** Remote-session discovery cache, keyed by SSH target (TSM-012). */
  readonly remoteSessions: Signal<Readonly<Record<string, ExomuxRemoteSessionProbe>>> = new Signal<
    Readonly<Record<string, ExomuxRemoteSessionProbe>>
  >({});
  /** Live network-panel fuzzy filter; undefined = off, "" = editing and empty. */
  readonly networkFilter: Signal<string | undefined> = new Signal<string | undefined>(undefined);
  readonly #remoteSessionFlights = new Set<string>();
  /** `kind\u0000target\u0000name` → local session id, powering focus-if-open (TSM-013). */
  readonly #remoteAttachMap = new Map<string, string>();
  readonly backgroundId: Signal<ExomuxBackgroundId> = new Signal<ExomuxBackgroundId>("metaballs");
  /** Running total of preset steps requested; the desktop applies the delta. */
  readonly backgroundPresetStep: Signal<number> = new Signal(0);
  /** Session id → per-window shell settings edited from the titlebar config button. */
  readonly windowSettings: Signal<Readonly<Record<string, ExomuxWindowSettings>>> = new Signal<
    Readonly<Record<string, ExomuxWindowSettings>>
  >({});
  /** Session whose per-window config modal is open, when any. */
  readonly configSessionId: Signal<string | undefined> = new Signal<string | undefined>(undefined);
  /** Highlighted row inside the per-window config modal. */
  readonly configRowIndex: Signal<number> = new Signal(0);
  /** Desktop-wide settings edited from the global config modal. */
  readonly globalSettings: Signal<ExomuxGlobalSettings> = new Signal<ExomuxGlobalSettings>(
    defaultExomuxGlobalSettings(),
  );
  /** Whether the global config modal is open. */
  readonly globalConfigVisible: Signal<boolean> = new Signal(false);
  /** Focused pane inside the global config modal. */
  readonly globalConfigPane: Signal<ExomuxGlobalConfigPane> = new Signal<ExomuxGlobalConfigPane>("theme");
  /** Per-background settings, persisted with the workspace. */
  readonly backgroundSettings: Signal<ExomuxBackgroundSettingsMap> = new Signal<ExomuxBackgroundSettingsMap>(
    Object.freeze({}),
  );
  /**
   * Preset names favorited for the butterchurn "Favorites only" cycle, shared
   * across both butterchurn renderers. A durable preference persisted to the
   * config file; the field filters it to its own catalog at cycle time.
   */
  readonly butterchurnFavorites: Signal<readonly string[]> = new Signal<readonly string[]>(Object.freeze([]));
  /** Whether the background config modal is open. */
  readonly backgroundConfigVisible: Signal<boolean> = new Signal(false);
  /** Selected option row in the background config modal. */
  readonly backgroundConfigOptionIndex: Signal<number> = new Signal(0);
  /** Which pane of the background config modal has focus. */
  readonly backgroundConfigPane: Signal<"list" | "options"> = new Signal<"list" | "options">("options");
  /** Selection inside the modal's list pane (preset index, or browser row). */
  readonly backgroundConfigListIndex: Signal<number> = new Signal(0);
  /**
   * Explicit viewport top for the modal's list pane, for wheel scrolling; `-1`
   * (the default) makes the viewport follow the selection. The wheel sets it so
   * scrolling moves the viewport without moving the selection; moving the
   * selection (keys, click) resets it to `-1`.
   */
  readonly backgroundConfigScrollTop: Signal<number> = new Signal(-1);
  /** Directory the image background's file browser is showing. */
  readonly backgroundBrowsePath: Signal<string> = new Signal<string>("");
  /** Bumped whenever a background's settings change, so the field rebuilds. */
  readonly backgroundSettingsRevision: Signal<number> = new Signal(0);
  /** Highlighted option row inside the global config modal. */
  readonly globalConfigOptionIndex: Signal<number> = new Signal(0);
  /** Pending paste-to-scp confirmation; non-undefined opens the transfer modal. */
  readonly pendingScp: Signal<ExomuxScpRequest | undefined> = new Signal<ExomuxScpRequest | undefined>(undefined);
  /** Hierarchical Hosts/Tailscale browser state, driven by the shared workbench tree widget. */
  readonly networkTree: TreeController;

  readonly #runtimes = new Map<string, ExomuxTerminalRuntime>();
  readonly #lifecycleTails = new Map<string, Promise<void>>();
  readonly #warningTimers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #pendingResizes = new Map<string, { columns: number; rows: number; repaint?: boolean }>();
  readonly #resizeFlights = new Map<string, Promise<void>>();
  readonly #resizeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #now: () => number;
  readonly #resizeDebounceMs: number;
  #syncingTerminalGeometry = false;
  #focusedGeometryWindow: string | undefined;
  readonly #killFlights = new Map<string, Promise<boolean>>();
  readonly #defaultCommand: string;
  readonly #openLink: (url: string) => Promise<void>;
  readonly #readClipboard: () => Promise<string | undefined>;
  readonly #writeClipboard?: (text: string) => Promise<boolean>;
  /** Whether kitty graphics from children are relayed to the host terminal. */
  readonly #graphicsPassthrough: boolean;
  /**
   * Delete emissions for relayed images whose sessions are already gone. A
   * kill can reap the runtime before the compositor notices the window left,
   * and release-by-session then finds nothing — the images would stay on the
   * host forever. Removal stashes them here; the app drains every flush.
   */
  readonly #orphanGraphics: KittyRelayEmission[] = [];
  readonly #hostCellPixels?: { readonly width: number; readonly height: number };
  /**
   * Footprints of the overlays painted this frame — start menu, modals, the
   * switcher — keyed by overlay name. A frame-scratch registry, not reactive
   * state: the painters are the only honest source for where an overlay is,
   * and the graphics relay reads it to occlude relayed images by exactly the
   * cells an overlay covers instead of blanking every image on the desktop.
   */
  readonly overlayFootprints: Map<string, Rectangle> = new Map();

  /** Bound once so every runtime shares one identity for the size answerer. */
  readonly #sizeQuery = (sessionId: string, kind: 14 | 16 | 18): void => this.answerWindowSizeQuery(sessionId, kind);
  readonly #cursorQuery = (sessionId: string, row: number, column: number): void => {
    this.#writeTerminalReply(sessionId, `\x1b[${row};${column}R`);
  };
  /**
   * Answers the screen composes itself — device attributes, status, mode and
   * colour reports, the kitty keyboard flags. Like the cursor report, each goes
   * to the child's input, and only once the runtime is attached, so replaying
   * an old query on reattach answers nothing.
   */
  readonly #terminalReply = (sessionId: string, data: string): void => {
    this.#writeTerminalReply(sessionId, data);
  };
  /** The default colours an OSC 10/11 query reports: what this window actually paints unset cells with. */
  readonly #terminalColors = (sessionId: string): TerminalScreenColorReport => {
    if (!this.windowSettingsFor(sessionId).themed) {
      return { foreground: EXOMUX_RAW_TERMINAL_FOREGROUND, background: EXOMUX_RAW_TERMINAL_BACKGROUND };
    }
    const theme = this.theme.peek();
    return { foreground: theme.text, background: theme.surface };
  };
  readonly #defaultArgs?: readonly string[];
  readonly #defaultCwd?: string;
  #terminalOrdinal = 1;
  #disposed = false;
  #disposePromise?: Promise<void>;
  /** Serializes adopted-session window reconciliation (UX-007). */
  #closedSweep?: Promise<void>;
  #unsubscribeWorkspace?: () => void;
  /**
   * Revisions must increase across clients on one host, so they start from the
   * wall clock rather than from zero; two clients that both started at 1 would
   * have their first publishes silently dropped as stale.
   */
  #workspaceRevision = Date.now();
  #publishedPreferences?: string;
  /** Set once this client has taken appearance from the live desktop. */
  #adoptedPreferences = false;
  #publishedWindows?: string;
  #adoptingWindows = false;
  #adoptionQueue: Promise<void> = Promise.resolve();
  /** The in-flight local spawn, so adoption never races its reconciliation. */
  #spawnFlight?: Promise<void>;
  #unsubscribeSessions?: () => void;
  #unsubscribeConnection?: () => void;
  #connectionGeneration = 0;
  #connectionStatus?: string;
  #recoveryTimer?: ReturnType<typeof setTimeout>;
  #lastBounds: Rectangle = { column: 0, row: 0, width: 120, height: 36 };
  /** The window this controller handed the mobile layout's full-screen slot. */
  #mobileMaximizedId?: string;
  /** Floating rects the reflow pass shrank or moved, with the rect each window had before. */
  readonly #reflowRescues = new Map<string, { original: Rectangle; fitted: Rectangle }>();
  readonly #networkExpansion = new Set<string>(["hosts", "tailscale"]);
  #tailnetPoller?: TailnetPoller;
  readonly #tailnetSource: Pick<TailnetStatusSource, "fetchStatus">;
  readonly #tailnetPollIntervalMs?: number;
  readonly #statFile: (path: string) => Promise<boolean>;
  readonly #scpCwdTimeoutMs: number;
  readonly #initialPreferences?: ExomuxPreferences;
  readonly #onPreferencesChanged?: (preferences: ExomuxPreferences) => void;
  readonly #onRenameSession?: (newName: string) => Promise<ExomuxRenameResult>;
  readonly #onShadersChanged?: (config: ExomuxShaderConfig) => void;
  readonly #hostSessionsSource?: { probe(): Promise<readonly ExomuxHostSessionProbe[]> };
  readonly #themeLibrary?: ThemeLibrary;
  readonly #onSwitchSession?: (name: string) => void;
  /** Exomux sessions on this host, for the sessions panel (UX-006). */
  readonly hostSessions: Signal<readonly ExomuxHostSessionRow[]> = new Signal<readonly ExomuxHostSessionRow[]>([]);
  #hostSessionsRefresh?: Promise<void>;
  #scpCwdCapture?: Promise<string | undefined>;

  constructor(options: ExomuxControllerOptions) {
    this.client = options.client;
    this.#now = options.now ?? (() => Date.now());
    this.#resizeDebounceMs = Math.max(
      0,
      Math.floor(Number.isFinite(options.resizeDebounceMs) ? options.resizeDebounceMs! : 0),
    );
    this.#initialPreferences = options.initialPreferences;
    this.#onPreferencesChanged = options.onPreferencesChanged;
    this.#onRenameSession = options.onRenameSession;
    this.#hostSessionsSource = options.hostSessionsSource;
    this.#themeLibrary = options.themeLibrary;
    this.#onSwitchSession = options.onSwitchSession;
    this.#onShadersChanged = options.onShadersChanged;
    if (options.initialSessionName) this.sessionName.value = options.initialSessionName;
    if (options.ghosttyDetected) this.ghosttyDetected.value = true;
    if (options.initialShaders) this.shaderConfig.value = options.initialShaders;
    this.#defaultCommand = options.defaultCommand ?? defaultExomuxShell();
    this.#openLink = options.openLink ?? openExomuxLocalLink;
    this.#readClipboard = options.readClipboard ?? readExomuxLocalClipboard;
    this.#writeClipboard = options.writeClipboard ??
      (!isExomuxRemoteTerminalSession() && runtimeHost.stdout.isTerminal() ? writeExomuxLocalClipboard : undefined);
    this.#graphicsPassthrough = options.graphicsPassthrough ?? false;
    this.#hostCellPixels = options.hostCellPixels;
    this.#defaultArgs = options.defaultArgs ? [...options.defaultArgs] : undefined;
    this.#defaultCwd = options.defaultCwd;
    this.files = new ExomuxFileExplorer(options.defaultCwd);
    const initialSessions = normalizeSessionList(options.initialSessions ?? []);
    this.sessions = new Signal<readonly ExomuxSessionSummary[]>(initialSessions);
    for (const session of initialSessions) {
      this.#runtimes.set(
        session.id,
        createTerminalRuntime(
          session,
          this.#graphicsPassthrough,
          this.#sizeQuery,
          this.#cursorQuery,
          this.#terminalReply,
          this.#terminalColors,
          this.#terminalClipboard,
        ),
      );
    }

    const provider = new ExomuxClientProvider(this.client);
    this.#provider = provider;
    this.kernel = new ShowcaseKernel({
      manifest: EXOMUX_MANIFEST,
      provider,
      initialState: initialExomuxWorkspaceState(),
      normalizeState: normalizeExomuxWorkspaceState,
      store: options.store,
      storageKey: options.storageKey ?? "showcase:exomux:workspace",
      diagnostics: options.diagnostics,
      now: options.now,
      persistenceDebounceMs: options.persistenceDebounceMs,
      workspace: { gap: 1 },
      advancedWindows: {
        windows: this.#windowDescriptors(),
        compactMode: "auto",
        historyCapacity: 160,
        ownerId: "exomux-window-host",
        snapDistance: 2,
        snapOnRelease: true,
        // Terminal windows own per-window shell settings; the manager and
        // network panels have nothing to configure.
        windowConfigButton: (id: string) => exomuxSessionIdFromWindow(id) !== undefined,
        windowConfigLabel: "cfg",
      },
    });
    const windowHost = this.kernel.windowHost;
    if (!windowHost) throw new Error("Exomux requires the advanced window host.");
    this.windowHost = windowHost;
    this.theme = new Computed(() => {
      // themeRevision is a real dependency, not decoration: a theme being
      // edited keeps the same id while its colours change underneath, so a
      // Computed keyed only on the id hands back the spec from before the
      // edit and the desktop repaints itself exactly as it was.
      this.themeRevision.value;
      return exomuxTheme(this.themeId.value);
    });
    this.#tailnetSource = options.tailnetSource ?? createTailscaleStatusSource();
    this.#networkProbeRunner = options.networkProbeRunner ?? runBoundedTailnetCommand;
    this.#tailnetPollIntervalMs = options.tailnetPollIntervalMs;
    this.#statFile = options.statFile ?? defaultExomuxStatFile;
    this.#scpCwdTimeoutMs = Math.min(10_000, Math.max(50, options.scpCwdTimeoutMs ?? 1_500));
    this.networkTree = new TreeController({
      nodes: buildExomuxNetworkNodes([], undefined, this.#networkExpansion),
      onToggle: (row, expanded) => {
        if (expanded) this.#networkExpansion.add(row.id);
        else this.#networkExpansion.delete(row.id);
        // Expanding a Sessions node is the lazy trigger for its SSH probe.
        const probeTarget = expanded ? exomuxNetworkSessionsGroupTarget(row.id) : undefined;
        if (probeTarget) void this.probeRemoteSessions(probeTarget);
      },
    });
    this.remoteSessions.subscribe(() => this.#rebuildNetworkTree());
    this.networkFilter.subscribe(() => this.#rebuildNetworkTree());
    this.savedHosts.subscribe(() => this.#rebuildNetworkTree());
    this.networkStatus.subscribe(() => this.#rebuildNetworkTree());
    this.sessionHosts.subscribe(() => this.#rebuildNetworkTree());
    this.sessions.subscribe(() => this.#rebuildNetworkTree());
    // Adopt terminals other clients of this host open or close (UX-007).
    this.#unsubscribeSessions = this.client.subscribeSessions?.((session) => {
      this.#acceptBroadcastSession(session);
    });
    this.#unsubscribeConnection = this.client.subscribeConnection?.((state) => this.#acceptConnection(state));
    // Appearance is a property of the desktop, not of one client's screen, so
    // it rides the host's shared-state channel (plan 041).
    this.#unsubscribeWorkspace = this.client.subscribeWorkspace?.((state) => {
      if (state.key === EXOMUX_PREFERENCES_KEY) this.#adoptSharedPreferences(state.revision, state.payload);
      else if (state.key === EXOMUX_WINDOWS_KEY) this.#adoptSharedWindows(state.revision, state.payload);
    });
    // Every durable window change bumps this, which is exactly when the closed
    // and minimized sets are worth re-checking against what the desktop shows.
    this.windowHost.commitRevision.subscribe(() => this.#publishSharedWindows());
    this.ready = this.#initialize();
  }

  #rebuildNetworkTree(): void {
    if (this.#disposed) return;
    this.networkTree.nodes.value = buildExomuxNetworkNodes(
      this.savedHosts.peek(),
      this.networkStatus.peek(),
      this.#networkExpansion,
      this.sessions.peek(),
      this.sessionHosts.peek(),
      this.remoteSessions.peek(),
      this.networkFilter.peek() ?? "",
    );
  }

  /** The live `network.tailscale` capability the provider reports (TSM-011). */
  networkCapability(): ShowcaseProviderCapability {
    return this.#provider.capabilities.find((capability) => capability.id === "network.tailscale")!;
  }

  /** Resolves a tailnet device referenced by a network tree node id. */
  networkDevice(nodeId: string): TailnetDevice | undefined {
    const deviceId = exomuxNetworkNodeDeviceId(nodeId);
    if (!deviceId) return undefined;
    return this.networkStatus.peek()?.snapshot?.devices.find((device) => device.id === deviceId);
  }

  /** Returns the live screen/runtime for one stable daemon session. */
  runtime(sessionId: string): ExomuxTerminalRuntime | undefined {
    return this.#runtimes.get(sessionId);
  }

  /** Returns the terminal selected by the advanced window host. */
  activeRuntime(): ExomuxTerminalRuntime | undefined {
    const sessionId = exomuxSessionIdFromWindow(this.windowHost.controller.inspect().activeWindowId);
    return sessionId ? this.#runtimes.get(sessionId) : undefined;
  }

  /** Persists the window host's current terminal focus without waiting on PTY work. */
  syncActiveSession(): void {
    if (!this.#disposed) this.#persistActiveSession();
  }

  /**
   * Opens the menu, docked under the start button or anchored at a cursor.
   *
   * `presetName` is the butterchurn preset showing when the menu opened, or
   * undefined when the active background is not a butterchurn one; it drives the
   * menu's context items (background settings / favorite this preset).
   */
  openStartMenu(
    anchor?: { readonly column: number; readonly row: number },
    presetName?: string,
    folderPath?: string,
    terminalSessionId?: string,
  ): void {
    this.#assertActive();
    this.prefixPending.value = false;
    this.startMenuAnchor.value = anchor;
    this.startMenuPreset.value = presetName;
    this.folderMenuPath.value = folderPath;
    this.terminalMenuSessionId.value = terminalSessionId;
    this.startMenuVisible.value = true;
  }

  /** Closes the start menu dropdown. */
  closeStartMenu(): void {
    if (this.#disposed) return;
    this.startMenuVisible.value = false;
    this.startMenuAnchor.value = undefined;
    this.startMenuPreset.value = undefined;
    this.folderMenuPath.value = undefined;
    this.terminalMenuSessionId.value = undefined;
  }

  /** True when the session can be renamed (discovered through the state root). */
  get canRenameSession(): boolean {
    return this.#onRenameSession !== undefined;
  }

  /** The shader settings rows shown in the settings window under Ghostty. */
  shaderOptionRows(): readonly ExomuxShaderOptionRow[] {
    if (!this.ghosttyDetected.peek()) return [];
    const config = this.shaderConfig.peek();
    const rows: ExomuxShaderOptionRow[] = [];
    // Each effect has its own on/off row, so more than one can run at once;
    // an enabled effect's parameters follow it, indented. Each row also carries
    // how it renders as a real control — a CheckBox toggle or a `< value >`
    // Cycler over the parameter's steps.
    for (const effect of EXOMUX_SHADER_EFFECTS) {
      const effectConfig = config.effects[effect];
      const enabled = effectConfig?.enabled ?? false;
      rows.push({
        id: `shader-toggle:${effect}`,
        label: exomuxShaderEffectLabel(effect),
        value: enabled ? "On" : "Off",
        control: { kind: "checkbox", checked: enabled },
      });
      if (!enabled) continue;
      for (const param of EXOMUX_SHADER_PARAMS[effect]) {
        const value = exomuxShaderParamValue(config, effect, param);
        const options: string[] = [];
        let activeIndex = 0;
        const steps = Math.max(1, Math.round((param.max - param.min) / param.step));
        for (let step = 0; step <= steps; step += 1) {
          const stepped = clampExomuxShaderParam(param, param.min + step * param.step);
          options.push(exomuxFormatShaderValue(stepped));
          if (Math.abs(stepped - value) < param.step / 2) activeIndex = step;
        }
        rows.push({
          id: `shader-param:${effect}:${param.id}`,
          label: `  ${param.label}`,
          value: exomuxFormatShaderValue(value),
          control: { kind: "cycler", options, activeIndex },
        });
      }
    }
    return rows;
  }

  /** Rows the shader manager window shows: built-ins, then custom entries. */
  shaderManagerRows(): readonly ExomuxShaderManagerRow[] {
    const rows: ExomuxShaderManagerRow[] = this.shaderOptionRows().map((row) => ({ ...row, kind: "builtin" }));
    const customs = this.shaderConfig.peek().customShaders;
    rows.push({
      kind: "note",
      id: "custom-heading",
      label: customs.length > 0 ? "Custom shaders (in order)" : "Custom shaders — a to add",
      value: "",
      control: { kind: "checkbox", checked: false },
    });
    customs.forEach((entry, index) => {
      rows.push({
        kind: "custom",
        id: `custom:${index}`,
        label: `  ${entry.path}`,
        value: entry.enabled ? "On" : "Off",
        control: { kind: "checkbox", checked: entry.enabled },
        customIndex: index,
      });
    });
    return rows;
  }

  openShaderManager(): boolean {
    if (this.#disposed || !this.ghosttyDetected.peek()) return false;
    this.shaderManagerIndex.value = 0;
    this.shaderPathDraft.value = undefined;
    this.shaderManagerVisible.value = true;
    this.status.value = "Shaders · ↑↓ choose · ←→/Enter change · a add · Del remove · [ ] reorder · Esc close";
    return true;
  }

  closeShaderManager(): void {
    this.shaderManagerVisible.value = false;
    this.shaderPathDraft.value = undefined;
  }

  /** Moves the manager selection, skipping heading rows. */
  moveShaderManagerSelection(delta: number): void {
    const rows = this.shaderManagerRows();
    if (rows.length === 0) return;
    let index = Math.min(Math.max(0, this.shaderManagerIndex.peek()), rows.length - 1);
    const step = delta < 0 ? -1 : 1;
    for (let hop = 0; hop < rows.length; hop += 1) {
      index = (index + step + rows.length) % rows.length;
      if (rows[index]!.kind !== "note") break;
    }
    this.shaderManagerIndex.value = index;
  }

  /** Starts (or keeps) the add-a-shader path input. */
  beginAddCustomShader(): void {
    if (!this.shaderManagerVisible.peek()) return;
    this.shaderPathDraft.value = this.shaderPathDraft.peek() ?? "";
  }

  /** Mirrors typing from the composited path input; inert unless adding. */
  setShaderPathDraft(text: string): void {
    if (this.shaderPathDraft.peek() !== undefined) this.shaderPathDraft.value = text;
  }

  /** Enter on the path input: adds the entry and leaves input mode on success. */
  commitShaderPathDraft(): boolean {
    const draft = this.shaderPathDraft.peek();
    if (draft === undefined || !this.addCustomShader(draft)) return false;
    this.shaderPathDraft.value = undefined;
    const rows = this.shaderManagerRows();
    this.shaderManagerIndex.value = Math.max(0, rows.length - 1);
    return true;
  }

  cancelShaderPathDraft(): void {
    this.shaderPathDraft.value = undefined;
  }

  /** Applies the selected manager row's action (toggle/cycle). */
  cycleShaderManagerRow(index: number, direction: number): void {
    const row = this.shaderManagerRows()[index];
    if (!row || row.kind === "note") return;
    if (row.kind === "custom") {
      this.toggleCustomShader(row.customIndex);
      return;
    }
    this.cycleShaderRow(row.id, direction);
  }

  toggleCustomShader(index: number): void {
    const config = this.shaderConfig.peek();
    const entry = config.customShaders[index];
    if (!entry) return;
    const customShaders = config.customShaders.map((candidate, at) =>
      at === index ? { ...candidate, enabled: !candidate.enabled } : candidate
    );
    this.#setShaderConfig({ ...config, customShaders });
  }

  removeCustomShader(index: number): void {
    const config = this.shaderConfig.peek();
    if (!config.customShaders[index]) return;
    const customShaders = config.customShaders.filter((_entry, at) => at !== index);
    this.#setShaderConfig({ ...config, customShaders });
    const rows = this.shaderManagerRows();
    this.shaderManagerIndex.value = Math.min(this.shaderManagerIndex.peek(), Math.max(0, rows.length - 1));
  }

  /** Moves one custom entry within the chain; Ghostty applies them in order. */
  moveCustomShader(index: number, delta: number): void {
    const config = this.shaderConfig.peek();
    const target = index + Math.sign(delta);
    if (!config.customShaders[index] || !config.customShaders[target]) return;
    const customShaders = [...config.customShaders];
    [customShaders[index], customShaders[target]] = [customShaders[target]!, customShaders[index]!];
    this.#setShaderConfig({ ...config, customShaders });
  }

  /** Adds a custom shader path (enabled), returning false on junk or dupes. */
  addCustomShader(pathValue: string): boolean {
    if (this.#disposed || !this.ghosttyDetected.peek()) return false;
    const path = pathValue.trim();
    if (path.length === 0 || path.length > 1024) {
      this.status.value = "A shader entry needs a path to a GLSL file.";
      return false;
    }
    const config = this.shaderConfig.peek();
    if (config.customShaders.some((entry) => entry.path === path)) {
      this.status.value = "That shader is already in the chain.";
      return false;
    }
    const entry: ExomuxCustomShaderEntry = Object.freeze({ path, enabled: true });
    this.#setShaderConfig({ ...config, customShaders: [...config.customShaders, entry] });
    this.status.value = `Added ${path} · Ghostty reloads automatically.`;
    return true;
  }

  /** Applies one settings-row action: toggle an effect, or nudge a parameter. */
  cycleShaderRow(id: string, direction: number): void {
    if (this.#disposed || !this.ghosttyDetected.peek()) return;
    const config = this.shaderConfig.peek();
    if (id.startsWith("shader-toggle:")) {
      const effect = id.slice("shader-toggle:".length) as ExomuxShaderEffect;
      const current = config.effects[effect];
      if (!current) return;
      this.#setShaderConfig(this.#withEffect(config, effect, { ...current, enabled: !current.enabled }));
      return;
    }
    if (id.startsWith("shader-param:")) {
      const rest = id.slice("shader-param:".length);
      const separator = rest.indexOf(":");
      if (separator < 0) return;
      const effect = rest.slice(0, separator) as ExomuxShaderEffect;
      const paramId = rest.slice(separator + 1);
      const current = config.effects[effect];
      const param = current && EXOMUX_SHADER_PARAMS[effect]?.find((entry) => entry.id === paramId);
      if (!current || !param) return;
      const nextValue = clampExomuxShaderParam(
        param,
        exomuxShaderParamValue(config, effect, param) + direction * param.step,
      );
      this.#setShaderConfig(
        this.#withEffect(config, effect, { ...current, params: { ...current.params, [paramId]: nextValue } }),
      );
    }
  }

  #withEffect(
    config: ExomuxShaderConfig,
    effect: ExomuxShaderEffect,
    next: ExomuxShaderEffectConfig,
  ): ExomuxShaderConfig {
    return { ...config, effects: { ...config.effects, [effect]: next } };
  }

  #setShaderConfig(config: ExomuxShaderConfig): void {
    this.shaderConfig.value = config;
    this.#onShadersChanged?.(config);
    const enabled = exomuxEnabledShaderEffects(config);
    this.status.value = enabled.length > 0
      ? `CRT shaders: ${enabled.join(", ")}. Reload Ghostty's config to apply (or restart Ghostty).`
      : "CRT shaders off. Reload Ghostty's config to apply.";
  }

  /** Begins editing the session name, seeding the draft with the current name. */
  beginSessionRename(): void {
    if (this.#disposed || !this.#onRenameSession || this.sessionRenaming.peek()) return;
    this.sessionNameDraft.value = this.sessionName.peek();
  }

  /** Appends printable characters to the rename draft, within the name limit. */
  appendSessionRenameChar(text: string): void {
    const draft = this.sessionNameDraft.peek();
    if (draft === undefined) return;
    const filtered = text.replace(/[^A-Za-z0-9._-]/g, "");
    if (!filtered) return;
    this.sessionNameDraft.value = (draft + filtered).slice(0, 64);
  }

  /** Sets the rename draft to `text`, applying the same filtering and limit. */
  setSessionRenameDraft(text: string): void {
    if (this.sessionNameDraft.peek() === undefined) return;
    this.sessionNameDraft.value = text.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 64);
  }

  /** Removes the last character of the rename draft. */
  backspaceSessionRename(): void {
    const draft = this.sessionNameDraft.peek();
    if (draft === undefined) return;
    this.sessionNameDraft.value = draft.slice(0, -1);
  }

  /** Abandons the rename draft without applying it. */
  cancelSessionRename(): void {
    this.sessionNameDraft.value = undefined;
  }

  /** Applies the rename draft, then clears it whatever the outcome. */
  async commitSessionRename(): Promise<ExomuxRenameResult> {
    const draft = this.sessionNameDraft.peek();
    if (draft === undefined) return { ok: false, error: "No rename in progress." };
    this.sessionNameDraft.value = undefined;
    return await this.renameSession(draft);
  }

  /**
   * Renames the attached session — its attach key and on-disk state — through
   * the injected rename hook. Serialized against itself, a no-op when the name
   * is unchanged, and reports the outcome on the status line.
   */
  async renameSession(newName: string): Promise<ExomuxRenameResult> {
    this.#assertActive();
    const trimmed = newName.trim();
    if (trimmed === this.sessionName.peek()) return { ok: true, name: trimmed };
    if (!this.#onRenameSession) {
      const error = "Renaming is unavailable for this session.";
      this.status.value = error;
      return { ok: false, error };
    }
    if (this.sessionRenaming.peek()) return { ok: false, error: "A rename is already in progress." };
    this.sessionRenaming.value = true;
    this.status.value = `Renaming session to "${trimmed}"…`;
    try {
      const result = await this.#onRenameSession(trimmed);
      if (result.ok && result.name) {
        this.sessionName.value = result.name;
        this.status.value = `Session renamed to "${result.name}". Attach with: exomux -a ${result.name}`;
      } else {
        this.status.value = `Rename failed: ${result.error ?? "unknown error"}`;
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.status.value = `Rename failed: ${message}`;
      return { ok: false, error: message };
    } finally {
      this.sessionRenaming.value = false;
    }
  }

  /** Toggles the start menu dropdown, returning its new visibility. */
  toggleStartMenu(presetName?: string): boolean {
    if (this.startMenuVisible.peek()) {
      this.closeStartMenu();
      return false;
    }
    this.openStartMenu(undefined, presetName);
    return true;
  }

  /** Opens the end-session choice modal and clears conflicting transient UI. */
  openQuitModal(): void {
    this.#assertActive();
    this.prefixPending.value = false;
    this.helpVisible.value = false;
    this.pendingKillSessionId.value = undefined;
    this.startMenuVisible.value = false;
    this.quitModalVisible.value = true;
    this.status.value = "End session? d detaches, t terminates the host, Escape cancels.";
  }

  /** Closes the end-session modal without detaching or terminating anything. */
  cancelQuitModal(): void {
    if (this.#disposed) return;
    this.quitModalVisible.value = false;
    this.status.value = this.#statusSummary();
  }

  /** Returns the effective per-window settings for one session. */
  windowSettingsFor(sessionId: string): ExomuxWindowSettings {
    return this.windowSettings.peek()[sessionId] ?? defaultExomuxWindowSettings();
  }

  /** Opens the per-window config modal for one terminal session. */
  openWindowConfig(sessionId: string): boolean {
    if (this.#disposed || !this.#runtimes.has(sessionId)) return false;
    this.prefixPending.value = false;
    this.helpVisible.value = false;
    this.pendingKillSessionId.value = undefined;
    this.configRowIndex.value = 0;
    this.configSessionId.value = sessionId;
    this.status.value = "Window config · ↑↓ choose · ←→/Enter change · r reset · Escape close";
    return true;
  }

  /** Closes the per-window config modal. */
  closeWindowConfig(): void {
    if (this.#disposed) return;
    this.configSessionId.value = undefined;
    this.status.value = this.#statusSummary();
  }

  /** Moves the highlighted row inside the config modal. */
  moveWindowConfigRow(delta: number): void {
    if (this.#disposed || !this.configSessionId.peek()) return;
    const count = EXOMUX_WINDOW_SETTING_SPECS.length;
    const next = (this.configRowIndex.peek() + Math.trunc(delta) + count) % count;
    this.configRowIndex.value = next;
  }

  /** Cycles one setting for a session and applies it to the live runtime. */
  cycleWindowSetting(sessionId: string, id: ExomuxWindowSettingId, direction = 1): ExomuxWindowSettings {
    const current = this.windowSettingsFor(sessionId);
    if (this.#disposed) return current;
    const next = cycleExomuxWindowSetting(current, id, direction);
    this.#commitWindowSettings(sessionId, next);
    const spec = EXOMUX_WINDOW_SETTING_SPECS.find((candidate) => candidate.id === id);
    if (spec) this.status.value = `${spec.label}: ${spec.format(next[id])}`;
    return next;
  }

  /** Restores factory defaults for one window. */
  resetWindowSettings(sessionId: string): ExomuxWindowSettings {
    const defaults = defaultExomuxWindowSettings();
    if (this.#disposed) return defaults;
    this.#commitWindowSettings(sessionId, defaults);
    this.status.value = "Window settings reset to defaults.";
    return defaults;
  }

  #commitWindowSettings(sessionId: string, settings: ExomuxWindowSettings): void {
    this.windowSettings.value = Object.freeze({ ...this.windowSettings.peek(), [sessionId]: settings });
    this.#applyWindowSettings(sessionId, settings);
    const runtime = this.#runtimes.get(sessionId);
    if (runtime) runtime.renderRevision.value += 1;
    this.#persistMetadata();
  }

  /** Pushes settings that own live runtime state into the session's screen model. */
  #applyWindowSettings(sessionId: string, settings: ExomuxWindowSettings): void {
    const runtime = this.#runtimes.get(sessionId);
    if (!runtime) return;
    runtime.screen.setScrollbackLimit(settings.scrollbackLimit);
  }

  /** Selects one theme by id and persists it. */
  setTheme(id: ExomuxThemeId): ExomuxThemeSpec {
    this.#assertActive();
    const theme = exomuxTheme(id);
    if (theme.id !== this.themeId.peek()) {
      this.themeId.value = theme.id;
      this.themeRevision.value += 1;
      for (const runtime of this.#runtimes.values()) runtime.renderRevision.value += 1;
      this.#persistMetadata();
    }
    this.status.value = `Theme: ${theme.label}`;
    return theme;
  }

  /** Selects one animated desktop background by id and persists it. */
  setBackground(id: ExomuxBackgroundId): ExomuxBackgroundId {
    this.#assertActive();
    const next = exomuxBackgroundId(id);
    if (next !== this.backgroundId.peek()) {
      this.backgroundId.value = next;
      this.themeRevision.value += 1;
      this.#persistMetadata();
    }
    this.status.value = `Background: ${next}`;
    return next;
  }

  /** Opens the desktop-wide settings window and focuses it. */
  openGlobalConfig(bounds: Rectangle = SETTINGS_FALLBACK_BOUNDS): void {
    this.#assertActive();
    this.prefixPending.value = false;
    this.helpVisible.value = false;
    this.pendingKillSessionId.value = undefined;
    this.configSessionId.value = undefined;
    this.globalConfigPane.value = "theme";
    this.globalConfigOptionIndex.value = 0;
    this.globalConfigVisible.value = true;
    this.presentWindow(EXOMUX_SETTINGS_WINDOW_ID, bounds);
    this.status.value = "Settings · Tab pane · ↑↓ choose · ←→ change · Escape close";
  }

  /**
   * Opens the theme editor on the theme currently showing. Editing writes
   * straight through to the desktop — the preview IS the desktop, because a
   * preview pane in a terminal is a lie you have to maintain.
   */
  openThemeEditor(
    bounds: Rectangle = SETTINGS_FALLBACK_BOUNDS,
    options: { readonly edit?: boolean } = {},
  ): Promise<void> {
    this.#assertActive();
    this.prefixPending.value = false;
    this.helpVisible.value = false;
    this.themeEditorVisible.value = true;
    this.presentWindow(EXOMUX_THEME_EDITOR_WINDOW_ID, bounds);
    this.status.value = "Theme editor · ↑↓ token · ←→ adjust · Tab axis · s save · Escape close";
    // Opening reads the saved themes, to name the new one something free.
    // Returned rather than fired and forgotten so a caller — a test, or a
    // command that wants to act on the editor — can wait for it.
    return this.themeEditor.peek() ? Promise.resolve() : this.#createThemeEditor(options.edit === true);
  }

  /** Whether the theme showing is one the user saved, so it can be edited or deleted. */
  get activeThemeIsEditable(): boolean {
    const id = this.themeId.peek();
    // The live preview registers itself in the catalog so every painter finds
    // it the ordinary way, which also makes it look like a saved theme. It is
    // not one: there is nothing on disk to edit or delete until it is saved.
    if (id === EXOMUX_THEME_EDITOR_PREVIEW_ID) return false;
    return isExomuxUserTheme(id) && !(this.#themeLibrary?.isBuiltIn(id) ?? false);
  }

  /** Deletes a saved theme by id and falls back to a preset. */
  async deleteTheme(id: string): Promise<boolean> {
    if (!this.#themeLibrary || this.#disposed) return false;
    if (this.#themeLibrary.isBuiltIn(id) || !await this.#themeLibrary.remove(id)) {
      this.status.value = "Only a theme you saved can be deleted.";
      return false;
    }
    unregisterExomuxTheme(id);
    if (this.themeId.peek() === id) this.setTheme(EXOMUX_THEMES[0]!.id);
    const editor = this.themeEditor.peek();
    if (editor && themeDocumentId(editor.document.peek().name) === id) {
      this.closeThemeEditor(this.#lastBounds);
      editor.dispose();
      this.themeEditor.value = undefined;
    }
    this.status.value = "Theme deleted.";
    return true;
  }

  /**
   * Starts a new theme from the one on screen. A preset is never edited in
   * place: the shipped themes are the floor everyone can get back to, so
   * opening the editor on one gives you a copy of it, named so it does not
   * collide, and leaves the original exactly where it was. Opening it on a
   * theme you already saved edits that one.
   */
  async #createThemeEditor(editInPlace = false): Promise<void> {
    const active = exomuxTheme(this.themeId.peek());
    let document = exomuxThemeDocument(active);
    // Editing in place is only offered for a theme the user saved; a preset
    // still yields a copy, because the alternative is a button that silently
    // does something other than what it says.
    const saved = editInPlace && this.#themeLibrary
      ? await this.#themeLibrary.load(themeDocumentId(document.name))
      : undefined;
    if (saved) document = saved;
    else if (this.#themeLibrary && this.#themeLibrary.isBuiltIn(themeDocumentId(document.name))) {
      document = renameThemeDocument(document, await this.#themeLibrary.uniqueName(`${document.name} custom`));
    }
    if (this.#disposed || this.themeEditor.peek()) return;
    const editor = new ThemeEditorController({
      document,
      ...(this.#themeLibrary ? { library: this.#themeLibrary } : {}),
      onApply: (next) => this.#applyThemeDocument(next),
    });
    this.themeEditor.value = editor;
    // A copy differs from what is saved the moment it exists, so it opens
    // dirty: there is something to save, and the button says so.
    editor.dirty.value = document.name !== active.label;
    this.#applyThemeDocument(editor.document.peek());
  }

  /** Starts renaming the edited theme, seeded with its current name. */
  beginThemeRename(): boolean {
    const editor = this.themeEditor.peek();
    if (!editor || this.#disposed) return false;
    this.themeNameDraft.value = editor.document.peek().name;
    this.status.value = "Rename this theme · Enter saves the name · Escape cancels";
    return true;
  }

  /** Appends to the name being typed; names are bounded like session names. */
  appendThemeName(text: string): void {
    const draft = this.themeNameDraft.peek();
    if (draft === undefined || this.#disposed) return;
    this.themeNameDraft.value = `${draft}${text}`.slice(0, 48);
  }

  /** Removes the last character of the name being typed. */
  backspaceThemeName(): void {
    const draft = this.themeNameDraft.peek();
    if (draft === undefined || this.#disposed) return;
    this.themeNameDraft.value = draft.slice(0, -1);
  }

  /** Takes the typed name. Refuses one that collides with a preset. */
  commitThemeRename(): boolean {
    const editor = this.themeEditor.peek();
    const draft = this.themeNameDraft.peek();
    if (!editor || draft === undefined) return false;
    const name = draft.trim();
    if (name.length === 0) {
      this.cancelThemeRename();
      return false;
    }
    if (this.#themeLibrary?.isBuiltIn(themeDocumentId(name))) {
      this.status.value = `"${name}" is a preset · choose another name.`;
      return false;
    }
    editor.setName(name);
    this.themeNameDraft.value = undefined;
    this.status.value = `Renamed to "${name}".`;
    return true;
  }

  /** Abandons the typed name. */
  cancelThemeRename(): void {
    if (this.#disposed) return;
    this.themeNameDraft.value = undefined;
    this.status.value = this.#statusSummary();
  }

  /** Starts a fresh copy of whatever is being edited, under a free name. */
  async duplicateEditedTheme(): Promise<boolean> {
    const editor = this.themeEditor.peek();
    if (!editor || !this.#themeLibrary) return false;
    const name = await this.#themeLibrary.uniqueName(`${editor.document.peek().name} copy`);
    editor.duplicate(name);
    this.status.value = `Editing a copy: "${name}".`;
    return true;
  }

  /** Deletes the saved theme being edited and falls back to a preset. */
  async deleteEditedTheme(): Promise<boolean> {
    const editor = this.themeEditor.peek();
    if (!editor) return false;
    return await this.deleteTheme(themeDocumentId(editor.document.peek().name));
  }

  /** Closes the theme editor, keeping whatever was applied to the desktop. */
  closeThemeEditor(bounds: Rectangle = SETTINGS_FALLBACK_BOUNDS): void {
    if (this.#disposed) return;
    this.themeEditorVisible.value = false;
    this.windowHost.execute({ kind: "minimize", id: EXOMUX_THEME_EDITOR_WINDOW_ID }, bounds);
    this.refillMobileLayout(bounds);
    this.status.value = this.#statusSummary();
  }

  /**
   * Saves the edited theme and makes it the active one. A theme saved under
   * the name it was opened with replaces that built-in in the catalog, which
   * is how a shipped theme gets fixed rather than cloned.
   */
  async saveThemeEditor(): Promise<boolean> {
    const editor = this.themeEditor.peek();
    if (!editor || this.#disposed) return false;
    const id = await editor.save();
    if (!id) {
      this.status.value = editor.editingPreset()
        ? `"${editor.document.peek().name}" is a preset · rename it to save your changes.`
        : "Theme not saved: it is missing one of the core colours.";
      return false;
    }
    const document = editor.document.peek();
    const spec = exomuxThemeSpecFromDocument(id, document, exomuxTheme(this.themeId.peek()));
    registerExomuxTheme(spec);
    this.themeId.value = id;
    this.themeRevision.value += 1;
    for (const runtime of this.#runtimes.values()) runtime.renderRevision.value += 1;
    this.#persistMetadata();
    this.status.value = `Saved theme "${document.name}".`;
    return true;
  }

  /** Applies an edited document to the live desktop without saving it. */
  #applyThemeDocument(document: ThemeDocument): void {
    if (this.#disposed) return;
    const active = exomuxTheme(this.themeId.peek());
    const spec = exomuxThemeSpecFromDocument(EXOMUX_THEME_EDITOR_PREVIEW_ID, document, active);
    registerExomuxTheme(spec);
    this.themeId.value = EXOMUX_THEME_EDITOR_PREVIEW_ID;
    this.themeRevision.value += 1;
    for (const runtime of this.#runtimes.values()) runtime.renderRevision.value += 1;
  }

  /** Closes the desktop-wide settings window. */
  closeGlobalConfig(bounds: Rectangle = SETTINGS_FALLBACK_BOUNDS): void {
    if (this.#disposed) return;
    this.globalConfigVisible.value = false;
    this.windowHost.execute({ kind: "minimize", id: EXOMUX_SETTINGS_WINDOW_ID }, bounds);
    // On the mobile layout the screen just emptied: give it to the next window.
    this.refillMobileLayout(bounds);
    this.status.value = this.#statusSummary();
  }

  /** Moves focus between the theme, background and options panes. */
  moveGlobalConfigPane(delta: number): ExomuxGlobalConfigPane {
    if (this.#disposed) return this.globalConfigPane.peek();
    const panes = EXOMUX_GLOBAL_CONFIG_PANES;
    const current = panes.indexOf(this.globalConfigPane.peek());
    const next = panes[(Math.max(0, current) + Math.trunc(delta) + panes.length) % panes.length]!;
    this.globalConfigPane.value = next;
    return next;
  }

  /** Moves the selection inside the focused pane, applying list picks live. */
  moveGlobalConfigSelection(delta: number): void {
    if (this.#disposed) return;
    const step = Math.trunc(delta);
    if (step === 0) return;
    switch (this.globalConfigPane.peek()) {
      case "theme":
        this.cycleTheme(step > 0 ? 1 : -1);
        return;
      case "background":
        this.cycleBackground(step > 0 ? 1 : -1);
        return;
      case "options": {
        const count = this.settingsOptionCount();
        this.globalConfigOptionIndex.value = (this.globalConfigOptionIndex.peek() + step + count) % count;
        return;
      }
    }
  }

  /**
   * Total settings-pane option rows. Shader rows moved to their own manager
   * window (UX-009), so this is the global specs alone.
   */
  settingsOptionCount(): number {
    return EXOMUX_GLOBAL_SETTING_SPECS.length;
  }

  /** Cycles the option at a settings-pane index. */
  cycleSettingsOption(index: number, direction: number): void {
    const spec = EXOMUX_GLOBAL_SETTING_SPECS[index];
    if (spec) this.cycleGlobalSetting(spec.id, direction);
  }

  /** Cycles one desktop-wide setting and persists it. */
  cycleGlobalSetting(id: ExomuxGlobalSettingId, direction = 1): ExomuxGlobalSettings {
    const current = this.globalSettings.peek();
    if (this.#disposed) return current;
    const next = cycleExomuxGlobalSetting(current, id, direction);
    this.globalSettings.value = next;
    this.themeRevision.value += 1;
    this.#persistMetadata();
    const spec = EXOMUX_GLOBAL_SETTING_SPECS.find((candidate) => candidate.id === id);
    if (spec) this.status.value = `${spec.label}: ${spec.format(next[id])}`;
    return next;
  }

  /** Opens the background config modal for the active background. */
  openBackgroundConfig(): void {
    this.#assertActive();
    this.prefixPending.value = false;
    this.helpVisible.value = false;
    if (this.globalConfigVisible.peek()) {
      this.globalConfigVisible.value = false;
      this.windowHost.execute({ kind: "minimize", id: EXOMUX_SETTINGS_WINDOW_ID }, SETTINGS_FALLBACK_BOUNDS);
    }
    this.configSessionId.value = undefined;
    const id = this.backgroundId.peek();
    const specs = EXOMUX_BACKGROUND_SETTING_SPECS[id] ?? [];
    this.backgroundConfigOptionIndex.value = 0;
    this.backgroundConfigListIndex.value = 0;
    this.backgroundConfigScrollTop.value = -1;
    this.backgroundConfigPane.value = id === "butterchurn" || id === "butterchurn cpu" || id === "image"
      ? "list"
      : "options";
    if (id === "image" && !this.backgroundBrowsePath.peek()) {
      this.backgroundBrowsePath.value = homeDirectory();
    }
    this.backgroundConfigVisible.value = true;
    this.status.value = specs.length > 0 || id === "butterchurn" || id === "butterchurn cpu" || id === "image"
      ? "Background settings · Tab pane · ↑↓ choose · ←→/Enter change · Escape close"
      : "This background has nothing to configure.";
  }

  /** Closes the background config modal. */
  closeBackgroundConfig(): void {
    if (this.#disposed) return;
    this.backgroundConfigVisible.value = false;
    this.status.value = this.#statusSummary();
  }

  /** Cycles one setting of the active background and persists it. */
  cycleBackgroundSetting(settingId: string, direction = 1): void {
    if (this.#disposed) return;
    const id = this.backgroundId.peek();
    const next = cycleExomuxBackgroundSetting(this.backgroundSettings.peek(), id, settingId, direction);
    if (next === this.backgroundSettings.peek()) return;
    this.backgroundSettings.value = next;
    this.backgroundSettingsRevision.value += 1;
    this.#persistMetadata();
    const spec = (EXOMUX_BACKGROUND_SETTING_SPECS[id] ?? []).find((candidate) => candidate.id === settingId);
    if (spec) this.status.value = `${spec.label}: ${spec.format(exomuxBackgroundSettingsFor(next, id)[settingId]!)}`;
  }

  /** Stores the image background's picture path and persists it. */
  setBackgroundImagePath(path: string): void {
    if (this.#disposed) return;
    const next = withExomuxBackgroundString(this.backgroundSettings.peek(), "image", "path", path);
    if (next === this.backgroundSettings.peek()) return;
    this.backgroundSettings.value = next;
    this.backgroundSettingsRevision.value += 1;
    this.#persistMetadata();
    this.status.value = `Background image: ${path}`;
  }

  /** Whether a butterchurn preset (by name) is in the favorites list. */
  isButterchurnFavorite(name: string): boolean {
    return this.butterchurnFavorites.peek().includes(name);
  }

  /**
   * Adds or removes a butterchurn preset from the favorites list and persists
   * it, returning the new membership. Shared across both butterchurn renderers;
   * the field filters the list to its own catalog when cycling favorites only.
   */
  toggleButterchurnFavorite(name: string): boolean {
    if (this.#disposed || name.length === 0) return this.isButterchurnFavorite(name);
    const current = this.butterchurnFavorites.peek();
    const favorited = current.includes(name);
    const next = favorited ? current.filter((entry) => entry !== name) : [...current, name];
    this.butterchurnFavorites.value = Object.freeze(next);
    this.#persistMetadata();
    this.status.value = favorited ? `Unfavorited ${name}` : `Favorited ${name}`;
    return !favorited;
  }

  /**
   * Shows a transient warning on one terminal and schedules its retirement, so
   * a one-off notice cannot occupy a content row forever.
   */
  #warn(runtime: ExomuxTerminalRuntime, message: string): void {
    runtime.warning.value = message;
    const existing = this.#warningTimers.get(runtime.sessionId);
    if (existing !== undefined) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.#warningTimers.delete(runtime.sessionId);
      // The runtime may be gone by now — killed, swept on an exit broadcast,
      // or dropped by a session refresh — and a disposed signal rejects
      // writes. A dead runtime's warning needs no retiring; writing anyway
      // was an uncaught TypeError that took the whole client down.
      if (this.#disposed || runtime.warning.disposed || runtime.warning.peek() !== message) return;
      runtime.warning.value = undefined;
      runtime.renderRevision.value += 1;
    }, EXOMUX_WARNING_TTL_MS);
    // Never let a pending notice hold the process (or a test) open.
    if (typeof runtimeHost !== "undefined" && typeof runtimeHost.unrefTimer === "function") {
      runtimeHost.unrefTimer(timer);
    }
    this.#warningTimers.set(runtime.sessionId, timer);
  }

  /** Retires a terminal's warning immediately, e.g. once its view is usable. */
  clearWarning(sessionId: string): void {
    const runtime = this.#runtimes.get(sessionId);
    if (!runtime) return;
    const timer = this.#warningTimers.get(sessionId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.#warningTimers.delete(sessionId);
    }
    if (runtime.warning.peek() === undefined) return;
    runtime.warning.value = undefined;
    runtime.renderRevision.value += 1;
  }

  /** Arms the tmux-style Ctrl-N prefix without forwarding it to a child. */
  beginPrefix(): void {
    this.#assertActive();
    this.prefixPending.value = true;
    this.status.value = 'PREFIX · c new · % right · " below · d detach · & kill · t theme';
  }

  /** Cancels a pending prefix sequence. */
  cancelPrefix(): void {
    if (this.#disposed) return;
    this.prefixPending.value = false;
    this.status.value = this.#statusSummary();
  }

  /** Executes one awaited Ctrl-N command. Unknown keys are consumed and explained. */
  async handlePrefixKey(key: string, bounds: Rectangle): Promise<boolean> {
    this.#assertActive();
    this.prefixPending.value = false;
    const normalized = key.toLowerCase();
    switch (normalized) {
      case "c":
        await this.spawn({ bounds });
        return true;
      case "%":
        await this.spawn({ bounds, dock: "right" });
        return true;
      case '"':
        await this.spawn({ bounds, dock: "bottom" });
        return true;
      case "d":
      case "x":
        await this.closeActive(bounds);
        return true;
      case "&": {
        const active = this.activeRuntime();
        if (active) this.requestKillSession(active.sessionId);
        return true;
      }
      case "?":
        this.openHelp();
        return true;
      case "t":
        this.cycleTheme();
        return true;
      case "b":
        this.cycleBackground();
        return true;
      case "]":
        this.stepBackgroundPreset(1);
        return true;
      case "[":
        this.stepBackgroundPreset(-1);
        return true;
      case "f":
      case "space":
        this.windowHost.execute({ kind: "toggle-placement" }, bounds);
        return true;
      case "z":
        this.windowHost.execute({ kind: "toggle-maximize" }, bounds);
        return true;
      case "m":
        this.windowHost.execute({ kind: "minimize" }, bounds);
        return true;
      case "n":
        this.windowHost.execute({ kind: "focus-next", direction: 1 }, bounds);
        this.#persistActiveSession();
        return true;
      case "p":
        this.windowHost.execute({ kind: "focus-next", direction: -1 }, bounds);
        this.#persistActiveSession();
        return true;
      case "w":
        this.windowHost.execute({ kind: "switcher-open", direction: 1 }, bounds);
        return true;
      case "s":
        this.presentWindow(EXOMUX_SESSIONS_WINDOW_ID, bounds);
        return true;
      case "e":
        await this.openFiles(bounds);
        return true;
      case "r":
        await this.refreshSessions();
        this.windowHost.execute({ kind: "recover-all" }, bounds);
        return true;
      case "left":
      case "right":
      case "up":
      case "down":
        this.windowHost.execute({
          kind: "snap",
          target: {
            kind: "workspace",
            edge: normalized === "up" ? "top" : normalized === "down" ? "bottom" : normalized,
          },
        }, bounds);
        return true;
      case "escape":
        this.cancelPrefix();
        return true;
      default:
        this.status.value = `Unknown prefix command: ${key} · Ctrl-N ? for help`;
        return true;
    }
  }

  /** Opens the destructive-session confirmation without touching the host. */
  requestKillSession(sessionId: string): boolean {
    this.#assertActive();
    const runtime = this.#runtimes.get(sessionId);
    if (!runtime) return false;
    this.prefixPending.value = false;
    this.helpVisible.value = false;
    // Windows configured without a close prompt terminate straight away.
    if (!this.windowSettingsFor(sessionId).confirmClose) {
      this.pendingKillSessionId.value = undefined;
      void this.killSession(sessionId);
      return true;
    }
    this.pendingKillSessionId.value = sessionId;
    this.status.value = `Kill ${runtime.summary.peek().title}? Press y/Enter to confirm or Escape to cancel.`;
    return true;
  }

  /** Confirms the currently requested destructive session termination. */
  async confirmKillSession(): Promise<boolean> {
    this.#assertActive();
    const sessionId = this.pendingKillSessionId.peek();
    if (!sessionId) return false;
    this.pendingKillSessionId.value = undefined;
    if (!this.#runtimes.has(sessionId)) return false;
    return await this.killSession(sessionId);
  }

  /** Cancels the pending destructive action while leaving its PTY untouched. */
  cancelKillSession(): void {
    if (this.#disposed) return;
    this.pendingKillSessionId.value = undefined;
    this.status.value = this.#statusSummary();
  }

  /** Opens the modal key reference and clears conflicting destructive UI. */
  openHelp(): void {
    this.#assertActive();
    this.prefixPending.value = false;
    this.pendingKillSessionId.value = undefined;
    this.helpVisible.value = true;
    this.helpScroll.value = 0;
    this.status.value = "Exomux key reference open · Escape, tap, or click closes help.";
  }

  /** Closes the modal key reference. */
  closeHelp(): void {
    if (this.#disposed) return;
    this.helpVisible.value = false;
    this.helpScroll.value = 0;
    this.status.value = this.#statusSummary();
  }

  /** Opens the local filesystem tree without creating a terminal process. */
  async openFiles(bounds: Rectangle): Promise<void> {
    this.presentWindow(EXOMUX_FILES_WINDOW_ID, bounds);
    await this.files.ensureLoaded();
  }

  /** Opens a selected file in the formatted document window, or toggles a folder. */
  async openSelectedFile(bounds: Rectangle): Promise<void> {
    if (await this.files.activate()) this.presentWindow(EXOMUX_DOCUMENT_WINDOW_ID, bounds);
  }

  /** Toggles the left-docked network panel; opening starts tailnet polling, closing stops it. */
  toggleNetworkPanel(bounds: Rectangle): void {
    this.#assertActive();
    const active = this.windowHost.controller.inspect().activeWindowId === EXOMUX_NETWORK_WINDOW_ID;
    if (active) {
      this.windowHost.execute({ kind: "minimize", id: EXOMUX_NETWORK_WINDOW_ID }, bounds);
      this.refillMobileLayout(bounds);
      this.#tailnetPoller?.setVisible(false);
      this.status.value = this.#statusSummary();
      return;
    }
    this.presentWindow(EXOMUX_NETWORK_WINDOW_ID, bounds);
    this.#ensureTailnetPoller().setVisible(true);
    this.status.value = "Network panel · Enter opens SSH · Del forgets a saved host · r refreshes.";
  }

  /** Forces one immediate tailnet status fetch, plus expanded session probes. */
  async refreshNetwork(): Promise<void> {
    this.#assertActive();
    for (const id of this.#networkExpansion) {
      const target = exomuxNetworkSessionsGroupTarget(id);
      if (target) void this.probeRemoteSessions(target, { force: true });
    }
    await this.#ensureTailnetPoller().refresh();
  }

  /** Opens an SSH terminal to a validated target through the detached host and remembers it. */
  async spawnNetworkShell(
    target: string,
    title: string,
    bounds: Rectangle,
  ): Promise<ExomuxSessionSummary | undefined> {
    this.#assertActive();
    if (!isExomuxSshTarget(target)) {
      this.status.value = `Refusing SSH target with unsupported characters: ${target.slice(0, 40)}`;
      return undefined;
    }
    const session = await this.spawn({ bounds, command: "ssh", args: [target], title: title || target });
    if (session) {
      this.rememberHost(target);
      this.sessionHosts.value = Object.freeze({ ...this.sessionHosts.peek(), [session.id]: target });
      this.#persistMetadata();
    }
    return session;
  }

  /** Opens a remote system monitor (btop/htop/top, resolved remotely) over `ssh -t`. */
  async spawnNetworkMonitor(
    target: string,
    title: string,
    bounds: Rectangle,
  ): Promise<ExomuxSessionSummary | undefined> {
    this.#assertActive();
    if (!isExomuxSshTarget(target)) {
      this.status.value = `Refusing SSH target with unsupported characters: ${target.slice(0, 40)}`;
      return undefined;
    }
    const session = await this.spawn({
      bounds,
      command: "ssh",
      args: ["-t", target, EXOMUX_REMOTE_MONITOR_COMMAND],
      title: `${title || target} · monitor`,
    });
    if (session) {
      this.rememberHost(target);
      this.sessionHosts.value = Object.freeze({ ...this.sessionHosts.peek(), [session.id]: target });
      this.#persistMetadata();
    }
    return session;
  }

  /** Pings one target with a bounded local subprocess; the result lands in the status line. */
  async pingNetworkTarget(target: string): Promise<void> {
    this.#assertActive();
    if (!isExomuxSshTarget(target)) {
      this.status.value = `Refusing ping target with unsupported characters: ${target.slice(0, 40)}`;
      return;
    }
    this.status.value = `Pinging ${target}…`;
    try {
      const result = await this.#networkProbeRunner("ping", ["-c", "1", "-W", "3", target], 5_000, 16_384);
      if (this.#disposed) return;
      const summary = exomuxPingSummary(new TextDecoder().decode(result.stdout));
      this.status.value = result.code === 0
        ? `Ping ${target}: ${summary ?? "reply received"}`
        : `Ping ${target} failed${summary ? `: ${summary}` : " · no reply within 3s"}`;
    } catch {
      if (this.#disposed) return;
      this.status.value = `Ping unavailable: could not run the local ping command.`;
    }
  }

  /** Hands text to the app's OSC 52 clipboard emitter and says so in the status line. */
  copyNetworkText(text: string, label: string): void {
    if (this.#disposed) return;
    const bounded = text.slice(0, 1024);
    if (!bounded) return;
    this.#recordCopiedText(bounded);
    this.clipboardCopy.value = { text: bounded, nonce: ++this.#clipboardNonce };
    this.status.value = `Copied ${label}: ${bounded}`;
  }

  /** Opens a validated terminal URL locally, including links printed by SSH children. */
  async openTerminalLink(value: string): Promise<boolean> {
    const url = normalizeTerminalLink(value);
    if (this.#disposed || !url) return false;
    try {
      await this.#openLink(url);
      if (!this.#disposed) this.status.value = "Opened terminal link on this computer";
      return true;
    } catch {
      if (!this.#disposed) this.status.value = "Could not open terminal link · check your local browser configuration";
      return false;
    }
  }

  /** Copies a terminal selection without truncating it or echoing its contents. */
  copyTerminalText(text: string): void {
    if (this.#disposed || !text) return;
    if (new TextEncoder().encode(text).byteLength > 100_000) {
      this.status.value = "Selection exceeds the 100 KB clipboard limit; select a smaller region.";
      return;
    }
    this.#recordCopiedText(text);
    this.clipboardCopy.value = { text, nonce: ++this.#clipboardNonce };
    this.status.value = "Selection sent to terminal clipboard · Escape clears selection";
  }

  /** Writes copied text to the local OS clipboard adapter when configured. */
  async writeLocalClipboard(text: string): Promise<boolean> {
    if (this.#disposed || !text || !this.#writeClipboard) return false;
    try {
      return await this.#writeClipboard(text);
    } catch {
      return false;
    }
  }

  /** Reads bounded plain text from the OS clipboard, falling back to Exomux's internal copy register. */
  async readClipboardWithSource(): Promise<{ readonly text: string; readonly source: "os" | "internal" } | undefined> {
    try {
      const text = await this.#readClipboard();
      if (text !== undefined) {
        const sanitized = sanitizeExomuxClipboard(text);
        return sanitized === undefined ? undefined : { text: sanitized, source: "os" };
      }
    } catch {
      // Fall through to internal register when OS clipboard helper fails.
    }
    if (this.#lastCopiedText !== undefined) {
      const sanitized = sanitizeExomuxClipboard(this.#lastCopiedText);
      if (sanitized !== undefined) return { text: sanitized, source: "internal" };
    }
    return undefined;
  }

  /** Reads bounded plain text after a user requests Paste. */
  async readClipboard(): Promise<string | undefined> {
    return (await this.readClipboardWithSource())?.text;
  }

  #recordCopiedText(text: string): void {
    if (!text) return;
    const sanitized = sanitizeExomuxClipboard(text);
    if (sanitized !== undefined) this.#lastCopiedText = sanitized;
  }

  /** Starts (or restarts) the network panel's fuzzy filter. */
  beginNetworkFilter(): void {
    this.#assertActive();
    this.networkFilter.value = "";
    this.#announceNetworkFilter();
  }

  appendNetworkFilter(char: string): void {
    const current = this.networkFilter.peek();
    if (this.#disposed || current === undefined || char.length !== 1) return;
    if (current.length >= 64) return;
    this.networkFilter.value = current + char;
    this.#announceNetworkFilter();
  }

  /** Deletes the last filter char; a backspace on an empty filter turns it off. */
  backspaceNetworkFilter(): void {
    const current = this.networkFilter.peek();
    if (this.#disposed || current === undefined) return;
    if (current.length === 0) {
      this.clearNetworkFilter();
      return;
    }
    this.networkFilter.value = current.slice(0, -1);
    this.#announceNetworkFilter();
  }

  clearNetworkFilter(): void {
    if (this.#disposed || this.networkFilter.peek() === undefined) return;
    this.networkFilter.value = undefined;
    this.status.value = this.#statusSummary();
  }

  #announceNetworkFilter(): void {
    this.status.value = `Filter: ${this.networkFilter.peek() ?? ""}▏ · type to narrow · Enter opens · Esc clears`;
  }

  /** Probes tmux/exomux sessions on one target over SSH; TTL-cached per target. */
  async probeRemoteSessions(target: string, options: { force?: boolean } = {}): Promise<void> {
    if (this.#disposed || !isExomuxSshTarget(target)) return;
    const cached = this.remoteSessions.peek()[target];
    const now = Date.now();
    if (
      !options.force && cached && cached.state === "ready" &&
      now - cached.fetchedAt < EXOMUX_REMOTE_SESSIONS_TTL_MS
    ) return;
    if (this.#remoteSessionFlights.has(target)) return;
    this.#remoteSessionFlights.add(target);
    this.#setRemoteProbe(target, { state: "loading", rows: cached?.rows ?? [], fetchedAt: now });
    try {
      // BatchMode fails fast instead of hanging on a password prompt; the
      // deadline reaps a dead network either way.
      const result = await this.#networkProbeRunner(
        "ssh",
        ["-o", "BatchMode=yes", target, EXOMUX_REMOTE_SESSIONS_PROBE],
        8_000,
        65_536,
      );
      if (this.#disposed) return;
      const output = new TextDecoder().decode(result.stdout);
      if (result.code !== 0 && !output.includes("--exomux--")) {
        this.#setRemoteProbe(target, { state: "error", rows: [], fetchedAt: Date.now() });
        return;
      }
      this.#setRemoteProbe(target, { state: "ready", rows: parseExomuxRemoteSessions(output), fetchedAt: Date.now() });
    } catch {
      if (!this.#disposed) this.#setRemoteProbe(target, { state: "error", rows: [], fetchedAt: Date.now() });
    } finally {
      this.#remoteSessionFlights.delete(target);
    }
  }

  #setRemoteProbe(target: string, probe: ExomuxRemoteSessionProbe): void {
    this.remoteSessions.value = Object.freeze({ ...this.remoteSessions.peek(), [target]: probe });
  }

  /**
   * Attaches a discovered remote session in a new window — or focuses the
   * window already attached to it (TSM-013). `forceNew` (Shift-Enter) always
   * opens a second attachment.
   */
  async openRemoteSession(
    target: string,
    kind: "tmux" | "exomux",
    name: string,
    bounds: Rectangle,
    options: { forceNew?: boolean } = {},
  ): Promise<void> {
    this.#assertActive();
    if (!isExomuxSshTarget(target) || !isExomuxRemoteSessionName(name)) {
      this.status.value = "Refusing a remote session with unsupported characters.";
      return;
    }
    const key = `${kind}\u0000${target}\u0000${name}`;
    if (!options.forceNew) {
      const existing = this.#remoteAttachMap.get(key);
      const runtime = existing ? this.#runtimes.get(existing) : undefined;
      if (runtime && runtime.summary.peek().running) {
        this.presentWindow(exomuxWindowId(existing!), bounds);
        this.status.value = `Focused ${kind} ${name} on ${target} · Shift-Enter attaches again.`;
        return;
      }
      if (existing) this.#remoteAttachMap.delete(key);
    }
    const remoteCommand = kind === "tmux" ? `tmux attach -t ${name}` : `exomux -a ${name}`;
    const shortHost = target.split("@").pop()!.split(".")[0] || target;
    const session = await this.spawn({
      bounds,
      command: "ssh",
      args: ["-t", target, remoteCommand],
      title: `${shortHost} · ${kind}:${name}`,
    });
    if (session) {
      this.#remoteAttachMap.set(key, session.id);
      this.rememberHost(target);
      this.sessionHosts.value = Object.freeze({ ...this.sessionHosts.peek(), [session.id]: target });
      this.#persistMetadata();
    }
  }

  /** Preferred SSH target for one tailnet device (MagicDNS name over raw IP). */
  static tailnetSshTarget(device: TailnetDevice): string | undefined {
    const target = device.dnsName || device.ipv4;
    return target && isExomuxSshTarget(target) ? target : undefined;
  }

  /** Persists one SSH target in the saved-hosts list. */
  rememberHost(target: string): void {
    if (this.#disposed || !isExomuxSshTarget(target)) return;
    const current = this.savedHosts.peek();
    if (current.includes(target)) return;
    this.savedHosts.value = Object.freeze([target, ...current].slice(0, 64));
    this.#persistMetadata();
  }

  /** Removes one SSH target from the saved-hosts list. */
  forgetHost(target: string): boolean {
    this.#assertActive();
    const current = this.savedHosts.peek();
    if (!current.includes(target)) return false;
    this.savedHosts.value = Object.freeze(current.filter((host) => host !== target));
    this.#persistMetadata();
    this.status.value = `Forgot saved host ${target}.`;
    return true;
  }

  /** Centered default rect for a freshly spawned floating terminal, cascading slightly per launch. */
  /**
   * Refits floating windows after the desktop changes shape. A window whose
   * durable rect now falls partly or wholly outside the viewport is shrunk to
   * fit and nudged back on screen, so a smaller parent never strands a window
   * where it cannot be reached. Windows that still fit are left untouched, and
   * tiled/maximized/minimized windows are the layout's concern, not this pass.
   * Returns true when any window moved.
   */
  reflowFloatingWindows(bounds: Rectangle): boolean {
    if (this.#disposed) return false;
    const viewport = normalizeReflowBounds(bounds);
    if (!viewport) return false;
    let changed = false;
    // Cascade successive rescued windows so several never land on one another.
    let cascadeIndex = 0;
    const seen = new Set<string>();
    for (const window of this.windowHost.controller.inspect().windows) {
      seen.add(window.id);
      if (window.placement !== "floating" || window.state !== "normal") continue;
      const rect = window.floatingRect;
      if (!rect) continue;
      // A rescue is a loan against the rect the window had before the desktop
      // shrank. It is repaid when the desktop grows back — unless the user has
      // moved or resized the window since, which makes the fitted rect theirs.
      let rescue = this.#reflowRescues.get(window.id);
      if (rescue && !sameRectangle(rect, rescue.fitted)) {
        this.#reflowRescues.delete(window.id);
        rescue = undefined;
      }
      const wanted = rescue?.original ?? rect;
      let fitted: Rectangle;
      if (floatingRectFitsIn(wanted, viewport)) {
        if (!rescue) continue;
        fitted = wanted;
      } else {
        // A window too big for the view, or with most of its body off it, is
        // re-centered (and cascaded); one that is only slightly off is nudged
        // back on so a small resize does not yank it to the middle.
        const tooBig = wanted.width > viewport.width || wanted.height > viewport.height;
        fitted = tooBig || floatingVisibleFraction(wanted, viewport) < EXOMUX_REFLOW_CENTER_THRESHOLD
          ? centerFloatingRect(wanted, viewport, cascadeIndex++)
          : nudgeFloatingRectIntoView(wanted, viewport);
      }
      if (sameRectangle(fitted, rect)) continue;
      this.windowHost.execute({ kind: "set-placement", id: window.id, placement: "floating", rect: fitted }, viewport);
      changed = true;
      if (fitted === wanted) {
        this.#reflowRescues.delete(window.id);
        continue;
      }
      // Remember what the host actually stored, so "unchanged since" is exact.
      const stored = this.windowHost.controller.inspect().windows.find((entry) => entry.id === window.id)
        ?.floatingRect;
      this.#reflowRescues.set(window.id, { original: { ...wanted }, fitted: { ...(stored ?? fitted) } });
    }
    for (const id of this.#reflowRescues.keys()) if (!seen.has(id)) this.#reflowRescues.delete(id);
    if (changed) this.#lastBounds = { ...viewport };
    return changed;
  }

  /**
   * True when the desktop is running the phone layout: one window owns the
   * whole body area and the rest wait behind it, because a viewport this
   * small cannot carry floating windows without pushing them off screen.
   */
  mobileLayout(bounds: Rectangle = this.#lastBounds): boolean {
    return exomuxMobileLayoutActive(this.globalSettings.peek().mobileLayout, bounds);
  }

  /**
   * Records the live body area and applies the layout it implies. Called at
   * launch and on every resize: a session resumed on a phone hands its whole
   * body to one window, and growing the terminal back hands the desktop its
   * floating windows again, rescuing any that no longer fit.
   */
  applyViewportLayout(bounds: Rectangle): boolean {
    if (this.#disposed) return false;
    const viewport = normalizeReflowBounds(bounds);
    if (!viewport) return false;
    // Recording the viewport on every observation (not only when a rescue
    // moved something) keeps new-window placement honest: windows created
    // later — restored sessions arrive well after launch — are sized against
    // the real screen instead of the 120x36 assumption this class starts on.
    this.#lastBounds = { ...viewport };
    if (this.mobileLayout(viewport)) return this.#fillMobileSlot(viewport);
    const released = this.#releaseMobileLayout(viewport);
    const reflowed = this.reflowFloatingWindows(viewport);
    return released || reflowed;
  }

  /**
   * Brings one window to the front the way the current layout wants it: full
   * screen under the mobile layout, restored and focused in place on the
   * desktop. Focus alone cannot do this — the host blocks focusing a window
   * that another maximized window is hiding.
   */
  presentWindow(id: string, bounds: Rectangle = this.#lastBounds): boolean {
    if (this.#disposed) return false;
    const inspection = this.windowHost.controller.inspect();
    const state = inspection.windows.find((window) => window.id === id)?.state;
    if (this.mobileLayout(bounds)) {
      // Only an eligible window can take the screen, so lift it out of the
      // taskbar first; maximize then reassigns the single full-screen slot.
      if (state === "minimized" || state === "closed") {
        this.windowHost.execute({ kind: "restore", id }, bounds);
      }
      const result = this.windowHost.execute({ kind: "maximize", id }, bounds);
      // Track what actually owns the screen rather than trusting the command.
      if (this.windowHost.controller.inspect().maximizedWindowId === id) this.#mobileMaximizedId = id;
      return result.handled;
    }
    const maximizedId = inspection.maximizedWindowId;
    if (maximizedId && maximizedId !== id) {
      this.windowHost.execute({ kind: "restore", id: maximizedId }, bounds);
      if (this.#mobileMaximizedId === maximizedId) this.#mobileMaximizedId = undefined;
    }
    const restored = this.windowHost.execute({ kind: "restore", id }, bounds);
    const focused = this.windowHost.execute({ kind: "focus", id }, bounds);
    return restored.handled || focused.handled;
  }

  /** Gives the full-screen slot to the front-most window that can take it. */
  #fillMobileSlot(bounds: Rectangle): boolean {
    const inspection = this.windowHost.controller.inspect();
    if (inspection.maximizedWindowId) {
      this.#mobileMaximizedId = inspection.maximizedWindowId;
      return false;
    }
    // Placement does not matter: a resumed terminal is usually tiled, and on a
    // phone it deserves the screen exactly as much as a floating panel does.
    const eligible = inspection.windows.filter((window) => window.state === "normal");
    if (eligible.length === 0) return false;
    const target = eligible.find((window) => window.id === inspection.activeWindowId) ?? eligible.at(-1)!;
    const result = this.windowHost.execute({ kind: "maximize", id: target.id }, bounds);
    if (result.handled) this.#mobileMaximizedId = target.id;
    return result.handled;
  }

  /**
   * Promotes the next window after the full-screen one is minimized or
   * closed. A window the user restored deliberately is left alone: only a
   * vacated slot is refilled, so the maximize control still works by hand.
   */
  refillMobileLayout(bounds: Rectangle = this.#lastBounds): boolean {
    if (this.#disposed) return false;
    const previous = this.#mobileMaximizedId;
    if (!previous || !this.mobileLayout(bounds)) return false;
    const inspection = this.windowHost.controller.inspect();
    if (inspection.maximizedWindowId) return false;
    const state = inspection.windows.find((window) => window.id === previous)?.state;
    if (state === "normal") return false;
    this.#mobileMaximizedId = undefined;
    return this.#fillMobileSlot(bounds);
  }

  /** Hands a screen that grew back to the floating desktop. */
  #releaseMobileLayout(bounds: Rectangle): boolean {
    const id = this.#mobileMaximizedId;
    if (!id) return false;
    this.#mobileMaximizedId = undefined;
    if (this.windowHost.controller.inspect().maximizedWindowId !== id) return false;
    return this.windowHost.execute({ kind: "restore", id }, bounds).handled;
  }

  #centeredFloatingRect(): Rectangle {
    const bounds = this.#lastBounds;
    const width = Math.max(24, Math.min(86, bounds.width - 6));
    const height = Math.max(8, Math.min(28, bounds.height - 4));
    const cascade = ((this.#terminalOrdinal % 5) - 2) * 2;
    return {
      column: Math.max(bounds.column, bounds.column + Math.floor((bounds.width - width) / 2) + cascade),
      row: Math.max(bounds.row, bounds.row + Math.floor((bounds.height - height) / 2) + Math.trunc(cascade / 2)),
      width,
      height,
    };
  }

  /**
   * SSH target of one session, from the network-panel mapping or, for shells
   * launched any other way, parsed from the session's `ssh …` command line.
   */
  scpEligibleTarget(sessionId: string): string | undefined {
    const mapped = this.sessionHosts.peek()[sessionId];
    if (mapped) return mapped;
    const summary = this.#runtimes.get(sessionId)?.summary.peek();
    if (!summary) return undefined;
    const tokens = summary.commandLine.trim().split(/\s+/);
    const command = tokens[0] ?? "";
    if (command !== "ssh" && !command.endsWith("/ssh")) return undefined;
    for (let index = tokens.length - 1; index >= 1; index -= 1) {
      const token = tokens[index]!;
      if (token.startsWith("-")) continue;
      return isExomuxSshTarget(token) ? token : undefined;
    }
    return undefined;
  }

  /**
   * Intercepts a paste that names one existing local file while an SSH shell
   * is focused. The modal opens as soon as the fast local stat confirms the
   * file; the remote cwd resolves in the background and never blocks input.
   * Returns true when the modal was opened; false means the caller must
   * forward the paste verbatim.
   */
  async maybeInterceptScpPaste(text: string): Promise<boolean> {
    if (this.#disposed || this.pendingScp.peek()) return false;
    const runtime = this.activeRuntime();
    if (!runtime) return false;
    const target = this.scpEligibleTarget(runtime.sessionId);
    if (!target) return false;
    const localPath = exomuxScpCandidatePath(text);
    if (!localPath) return false;
    const exists = await this.#statFile(localPath).catch(() => false);
    if (!exists || this.#disposed) return false;
    this.prefixPending.value = false;
    const request: ExomuxScpRequest = {
      sessionId: runtime.sessionId,
      target,
      localPath,
      pasteText: text,
      password: "",
    };
    this.pendingScp.value = request;
    this.status.value = `Send ${localPath} → ${
      exomuxScpDestinationLabel(request)
    } ? Type a password if needed · Enter sends · Escape cancels.`;
    this.#scpCwdCapture = this.captureRemoteCwd(runtime.sessionId).then((remoteDir) => {
      if (remoteDir && !this.#disposed && this.pendingScp.peek() === request) {
        this.pendingScp.value = { ...request, remoteDir };
      }
      return remoteDir;
    }).catch(() => undefined);
    return true;
  }

  /**
   * Runs a hidden-history `pwd` in the shell and captures the printed path, so
   * transfers land in the directory the user is actually in. Skipped for
   * alternate-screen apps and whenever the shell is not sitting at an empty
   * prompt (the probe would otherwise type into a half-written command);
   * undefined falls back to the remote home directory.
   */
  async captureRemoteCwd(sessionId: string, timeoutMs: number = this.#scpCwdTimeoutMs): Promise<string | undefined> {
    const runtime = this.#runtimes.get(sessionId);
    if (!runtime || !runtime.attached.peek() || !runtime.summary.peek().running) return undefined;
    const inspection = runtime.screen.inspect();
    // A shell that reports OSC 7 (035 D4) hands over its cwd with no probe at
    // all — and keeps working even mid-command or under a full-screen app.
    const reported = inspection.workingDirectory;
    if (reported && reported.length <= 510 && /^\/[A-Za-z0-9._/@+-]*$/.test(reported)) return reported;
    if (inspection.alternate) return undefined;
    const cursorLine = runtime.screen.textRows()[inspection.cursor.row] ?? "";
    const beforeCursor = cursorLine.slice(0, inspection.cursor.column).trimEnd();
    if (!/[$#%>❯]$/.test(beforeCursor)) return undefined;
    let settle: (value: string | undefined) => void;
    const captured = new Promise<string | undefined>((resolve) => settle = resolve);
    let buffer = "";
    const tap = (chunk: string) => {
      buffer = (buffer + chunk).slice(-8_192);
      const path = exomuxCapturedPwdPath(buffer);
      if (path) settle(path);
    };
    runtime.outputTaps.add(tap);
    const timer = setTimeout(() => settle(undefined), Math.max(50, timeoutMs));
    try {
      // The leading space keeps the probe out of history in most shells.
      await this.writeSession(sessionId, " pwd\r");
      return await captured;
    } finally {
      clearTimeout(timer);
      runtime.outputTaps.delete(tap);
    }
  }

  /** Sets the pending transfer's password field outright (from the composited Input's value). */
  setScpPassword(password: string): void {
    const request = this.pendingScp.peek();
    if (this.#disposed || !request) return;
    const capped = password.length > 256 ? password.slice(0, 256) : password;
    if (capped === request.password) return;
    this.pendingScp.value = { ...request, password: capped };
  }

  /** Appends one typed character to the pending transfer's password field. */
  appendScpPassword(char: string): void {
    const request = this.pendingScp.peek();
    if (this.#disposed || !request || char.length === 0 || request.password.length >= 256) return;
    this.pendingScp.value = { ...request, password: request.password + char };
  }

  /** Removes the last character from the pending transfer's password field. */
  backspaceScpPassword(): void {
    const request = this.pendingScp.peek();
    if (this.#disposed || !request || request.password.length === 0) return;
    this.pendingScp.value = { ...request, password: request.password.slice(0, -1) };
  }

  /**
   * Opens a dedicated terminal window running scp so its native progress meter
   * is visible. When a password was typed, it is injected once at the first
   * password prompt; otherwise scp uses key/agent auth or prompts in-window.
   */
  async confirmScpTransfer(bounds: Rectangle): Promise<boolean> {
    this.#assertActive();
    const request = this.pendingScp.peek();
    if (!request) return false;
    this.pendingScp.value = undefined;
    // A still-running cwd probe may finish after confirmation; honor it.
    const capturedDir = request.remoteDir ?? await (this.#scpCwdCapture ?? Promise.resolve(undefined));
    this.#scpCwdCapture = undefined;
    if (this.#disposed) return false;
    const remoteDir = capturedDir ?? request.remoteDir;
    const remoteSpec = `${request.target}:${remoteDir ? `${remoteDir}/` : ""}`;
    const fileName = request.localPath.split("/").pop() || request.localPath;
    const session = await this.spawn({
      bounds,
      command: "scp",
      // No -q: scp draws its progress meter when stdout is a PTY.
      args: ["-o", "StrictHostKeyChecking=accept-new", "--", request.localPath, remoteSpec],
      title: `scp ${fileName}`,
    });
    if (!session) return false;
    if (request.password) this.#injectScpPassword(session.id, request.password);
    this.status.value = `Transferring ${fileName} → ${exomuxScpDestinationLabel(request)} in a new window…`;
    return true;
  }

  /** Watches one scp session for its password prompt and answers it exactly once. */
  #injectScpPassword(sessionId: string, password: string, timeoutMs = 30_000): void {
    const runtime = this.#runtimes.get(sessionId);
    if (!runtime) return;
    let buffer = "";
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      runtime.outputTaps.delete(tap);
    };
    const tap = (chunk: string) => {
      if (done) return;
      buffer = (buffer + chunk).slice(-256);
      if (/[Pp]assword:\s*$|[Pp]assphrase[^:]*:\s*$/.test(buffer)) {
        finish();
        void this.writeSession(sessionId, `${password}\r`).catch(() => false);
      }
    };
    const timer = setTimeout(finish, Math.max(1_000, timeoutMs));
    runtime.outputTaps.add(tap);
  }

  /** Dismisses the modal; returns the original paste text when it should be forwarded. */
  cancelScpTransfer(pastePathInstead: boolean): string | undefined {
    if (this.#disposed) return undefined;
    const request = this.pendingScp.peek();
    this.pendingScp.value = undefined;
    this.#scpCwdCapture = undefined;
    this.status.value = this.#statusSummary();
    return pastePathInstead ? request?.pasteText : undefined;
  }

  #ensureTailnetPoller(): TailnetPoller {
    this.#tailnetPoller ??= new TailnetPoller({
      source: this.#tailnetSource,
      onResult: (result) => {
        this.#provider.setNetworkCapability(result.availability, result.detail);
        if (this.#disposed) return;
        this.networkStatus.value = result;
      },
      ...(this.#tailnetPollIntervalMs !== undefined ? { intervalMs: this.#tailnetPollIntervalMs } : {}),
    });
    return this.#tailnetPoller;
  }

  /** Launches a daemon-owned shell, floating by default or tiled when explicitly docked. */
  async spawn(options: ExomuxControllerSpawnOptions = {}): Promise<ExomuxSessionSummary | undefined> {
    this.#assertActive();
    if (options.bounds) this.#lastBounds = { ...options.bounds };
    if (this.#runtimes.size >= EXOMUX_MAX_SESSIONS) {
      this.status.value = `Session limit reached (${EXOMUX_MAX_SESSIONS}).`;
      return undefined;
    }
    const activeWindowId = this.windowHost.controller.inspect().activeWindowId;
    const targetId = exomuxSessionIdFromWindow(activeWindowId);
    const minimizeSessionManager = this.#runtimes.size === 0 || activeWindowId === EXOMUX_SESSIONS_WINDOW_ID;
    this.#terminalOrdinal += 1;
    this.#persistMetadata();
    const spawnOptions: ExomuxSpawnOptions = {
      command: options.command ?? this.#defaultCommand,
      args: options.args ? [...options.args] : this.#defaultArgs,
      cwd: options.cwd ?? this.#defaultCwd,
      env: options.env ? { ...options.env } : undefined,
      ...(options.title !== undefined ? { title: options.title } : {}),
      columns: clampDimension(options.columns, 80, EXOMUX_MAX_COLUMNS),
      rows: clampDimension(options.rows, 24, EXOMUX_MAX_ROWS),
    };
    this.status.value = `Launching ${options.title ?? applicationCommandName(spawnOptions.command)}…`;
    let resolveFlight: (() => void) | undefined;
    this.#spawnFlight = new Promise<void>((resolve) => {
      resolveFlight = resolve;
    });
    try {
      const session = normalizeSession(await this.client.spawn(spawnOptions));
      const runtime = createTerminalRuntime(
        session,
        this.#graphicsPassthrough,
        this.#sizeQuery,
        this.#cursorQuery,
        this.#terminalReply,
        this.#terminalColors,
        this.#terminalClipboard,
      );
      const candidateRuntimes = new Map(this.#runtimes);
      candidateRuntimes.set(session.id, runtime);
      const reconciliation = await this.#reconcileWindows(
        this.#windowDescriptors(candidateRuntimes, new Map(), options.dock ? undefined : session.id),
      );
      if (!windowReconciliationApplied(reconciliation)) {
        const rolledBack = await this.client.kill(session.id).catch(() => false);
        disposeTerminalRuntime(runtime);
        this.status.value = rolledBack
          ? `Launch rolled back because window creation failed: ${reconciliation.reason ?? reconciliation.status}.`
          : `Window creation failed; detached host session ${session.id} may require recovery.`;
        return undefined;
      }
      this.#runtimes.set(session.id, runtime);
      this.#publishSessions();
      const bounds = options.bounds ?? { column: 0, row: 0, width: 120, height: 36 };
      if (options.dock && targetId && this.#runtimes.has(targetId)) {
        const targetWindowId = exomuxWindowId(targetId);
        const targetWindow = this.windowHost.controller.inspect().windows.find((window) =>
          window.id === targetWindowId
        );
        // A default-floating terminal can still become the anchor for an
        // explicit tmux-style split. Docking requires both peers in the tiled
        // workspace, so promote the focused target before placing its child.
        if (targetWindow?.placement === "floating") {
          this.windowHost.execute({ kind: "set-placement", id: targetWindowId, placement: "tiled" }, bounds);
        }
        this.windowHost.execute({
          kind: "dock",
          id: exomuxWindowId(session.id),
          targetId: targetWindowId,
          edge: options.dock,
          ratio: 0.5,
        }, bounds);
      }
      this.presentWindow(exomuxWindowId(session.id), bounds);
      // Leaving the manager over the first focused shell hides the prompt and
      // early echo, which looks like severe input latency even though the PTY
      // is current. Keep it one Ctrl-N s away on the shelf when it launched
      // the terminal.
      if (minimizeSessionManager) {
        this.windowHost.execute({ kind: "minimize", id: EXOMUX_SESSIONS_WINDOW_ID }, bounds);
      }
      await this.#attachRuntime(runtime);
      this.#persistActiveSession();
      this.status.value = this.#statusSummary();
      return session;
    } catch {
      this.status.value = "The local host rejected the terminal launch.";
      return undefined;
    } finally {
      this.#spawnFlight = undefined;
      resolveFlight?.();
    }
  }

  /** Closes the active presentation window and detaches without terminating its PTY. */
  async closeActive(bounds: Rectangle): Promise<boolean> {
    this.#assertActive();
    const runtime = this.activeRuntime();
    if (!runtime) return false;
    const result = this.windowHost.execute({ kind: "close", id: exomuxWindowId(runtime.sessionId) }, bounds);
    this.refillMobileLayout(bounds);
    await this.#detachRuntime(runtime);
    this.#persistActiveSession();
    this.status.value = `Detached ${runtime.summary.peek().title}; its PTY is still running.`;
    return result.handled;
  }

  /** Restores and reattaches one hidden terminal by stable host session id. */
  async openSession(sessionId: string, bounds: Rectangle): Promise<boolean> {
    this.#assertActive();
    const runtime = this.#runtimeRequired(sessionId);
    const targetId = exomuxWindowId(sessionId);
    const maximizedId = this.windowHost.controller.inspect().maximizedWindowId;
    this.presentWindow(targetId, bounds);
    // A terminal opened from a full-screen peer inherits the full screen.
    if (maximizedId && maximizedId !== targetId && !this.mobileLayout(bounds)) {
      this.windowHost.execute({ kind: "maximize", id: targetId }, bounds);
    }
    const attached = await this.#attachRuntime(runtime);
    this.#persistActiveSession();
    this.status.value = attached ? `Attached ${runtime.summary.peek().title}.` : "Attach failed.";
    return attached;
  }

  /** Opens the persistent session selector, clearing any terminal fullscreen lock. */
  openSessionManager(bounds: Rectangle): boolean {
    this.#assertActive();
    return this.presentWindow(EXOMUX_SESSIONS_WINDOW_ID, bounds);
  }

  /** Explicitly destroys one host-owned process and removes its window. */
  /**
   * Refreshes the host-session listing for the sessions panel. Coalesced: a
   * refresh already in flight is shared. Errors leave the last listing.
   */
  refreshHostSessions(): Promise<void> {
    if (this.#disposed || !this.#hostSessionsSource) return Promise.resolve();
    if (this.#hostSessionsRefresh) return this.#hostSessionsRefresh;
    const flight = (async () => {
      try {
        const probes = await this.#hostSessionsSource!.probe();
        if (this.#disposed) return;
        const current = this.sessionName.peek();
        this.hostSessions.value = probes.map((probe) =>
          Object.freeze({
            name: probe.name,
            state: probe.state,
            ...(probe.upMs !== undefined ? { upMs: probe.upMs } : {}),
            terminalCount: probe.terminals.length,
            current: probe.name === current,
          })
        );
      } catch {
        // A failed probe keeps the previous listing; the next refresh retries.
      } finally {
        this.#hostSessionsRefresh = undefined;
      }
    })();
    this.#hostSessionsRefresh = flight;
    return flight;
  }

  /** True when the panel can offer switching at all. */
  get canSwitchSessions(): boolean {
    return this.#onSwitchSession !== undefined;
  }

  /**
   * Switches this client to another exomux session on the host. The launcher
   * owns the actual teardown/reconnect; this validates and hands the name over.
   */
  switchToSession(name: string): boolean {
    if (this.#disposed || !this.#onSwitchSession) return false;
    if (name === this.sessionName.peek()) {
      this.status.value = `Already attached to "${name}".`;
      return false;
    }
    const row = this.hostSessions.peek().find((candidate) => candidate.name === name);
    if (row && row.state !== "attachable" && row.state !== "saved") {
      this.status.value = `Session "${name}" is ${row.state}; it cannot be attached.`;
      return false;
    }
    this.status.value = `Switching to session "${name}"…`;
    this.#onSwitchSession(name);
    return true;
  }

  /**
   * A session-state broadcast from the host, possibly for a terminal this
   * client never opened. Known ids ride the per-attachment update path;
   * unknown running ids are adopted so a window another client opened appears
   * here live instead of on the next reconnect (UX-007).
   */
  #acceptBroadcastSession(value: ExomuxSessionSummary): void {
    if (this.#disposed) return;
    const summary = normalizeSession(value);
    const runtime = this.#runtimes.get(summary.id);
    if (runtime) {
      // Attached runtimes get the same update through their attachment; an
      // unattached one still wants the freshest summary (e.g. exit state).
      if (!runtime.attached.peek() && summary.updatedAt >= runtime.summary.peek().updatedAt) {
        runtime.summary.value = summary;
        this.#publishSessions();
      }
      // A terminal that stopped running may have been closed by another client
      // attached to this host, in which case the daemon has already dropped
      // it. The broadcast cannot tell that apart from a shell that merely
      // exited, so ask: the daemon's list is the authority, and anything it no
      // longer has is closed everywhere rather than left as a dead frame.
      if (!summary.running) this.#scheduleClosedSessionSweep();
      return;
    }
    if (!summary.running) return;
    this.#adoptionQueue = this.#adoptionQueue
      .then(() => this.#adoptBroadcastSession(summary))
      .catch(() => {
        // A failed adoption must not wedge the queue; the next broadcast for
        // the same session retries.
      });
  }

  /**
   * Removes terminals the daemon no longer has. Coalesced: a burst of exit
   * broadcasts sweeps once. Unlike `refreshSessions` this keeps every runtime
   * the host still lists, so live scrollback and screen state survive.
   */
  /** The appearance every client attached to this host should be showing. */
  #sharedPreferencesPayload(): Record<string, unknown> {
    return {
      themeId: this.themeId.peek(),
      backgroundId: this.backgroundId.peek(),
      globalSettings: this.globalSettings.peek(),
      backgroundSettings: this.backgroundSettings.peek(),
    };
  }

  /** Publishes appearance when it actually changed, never on every persist. */
  #publishSharedPreferences(): void {
    const publish = this.client.publishWorkspace;
    if (!publish) return;
    const payload = this.#sharedPreferencesPayload();
    const signature = JSON.stringify(payload);
    if (signature === this.#publishedPreferences) return;
    this.#publishedPreferences = signature;
    this.#workspaceRevision += 1;
    void publish.call(this.client, EXOMUX_PREFERENCES_KEY, this.#workspaceRevision, payload).catch(() => {
      // The desktop keeps working unshared if the host refuses the update.
    });
  }

  /**
   * Adopts appearance another client set. Assigning the signals directly is
   * deliberate: the setters publish, and echoing a change back to the client
   * that made it would ping-pong revisions between the two.
   */
  #adoptSharedPreferences(revision: number, payload: unknown): void {
    if (this.#disposed) return;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
    if (revision > this.#workspaceRevision) this.#workspaceRevision = revision;
    this.#adoptedPreferences = true;
    const record = payload as Record<string, unknown>;
    this.themeId.value = exomuxTheme(record.themeId).id;
    this.backgroundId.value = exomuxBackgroundId(record.backgroundId);
    this.globalSettings.value = normalizeExomuxGlobalSettings(record.globalSettings);
    this.backgroundSettings.value = normalizeExomuxBackgroundSettings(record.backgroundSettings);
    this.#publishedPreferences = JSON.stringify(this.#sharedPreferencesPayload());
    this.themeRevision.value += 1;
    for (const runtime of this.#runtimes.values()) runtime.renderRevision.value += 1;
    // The durable config file follows, so a restart keeps what was adopted.
    this.#onPreferencesChanged?.({
      themeId: this.themeId.peek(),
      backgroundId: this.backgroundId.peek(),
      globalSettings: this.globalSettings.peek(),
      backgroundSettings: this.backgroundSettings.peek(),
      butterchurnFavorites: this.butterchurnFavorites.peek(),
    });
    this.status.value = this.#statusSummary();
  }

  /**
   * The window state that belongs to the desktop rather than to one screen.
   *
   * Closing is always a deliberate "I am done with this" and travels from any
   * client. Minimizing is deliberate on a roomy screen but AUTOMATIC on a
   * phone, where `presentWindow` puts everything else away to give one window
   * the display — so a mobile client publishes `minimized: null`, meaning "no
   * opinion", and leaves the desktop's own arrangement alone. Maximize, focus
   * and geometry stay local for the same reason: they describe a viewport.
   */
  #sharedWindowsPayload(): { closed: string[]; minimized: string[] | null } {
    const windows = this.windowHost.controller.inspect().windows;
    const closed: string[] = [];
    const minimized: string[] = [];
    for (const window of windows) {
      if (window.id === EXOMUX_FILES_WINDOW_ID || window.id === EXOMUX_DOCUMENT_WINDOW_ID) continue;
      if (window.state === "closed") closed.push(window.id);
      else if (window.state === "minimized") minimized.push(window.id);
    }
    closed.sort();
    minimized.sort();
    return { closed, minimized: this.mobileLayout() ? null : minimized };
  }

  #publishSharedWindows(): void {
    const publish = this.client.publishWorkspace;
    if (!publish || this.#disposed || this.#adoptingWindows) return;
    const payload = this.#sharedWindowsPayload();
    const signature = JSON.stringify(payload);
    if (signature === this.#publishedWindows) return;
    this.#publishedWindows = signature;
    this.#workspaceRevision += 1;
    void publish.call(this.client, EXOMUX_WINDOWS_KEY, this.#workspaceRevision, payload).catch(() => {
      // Unshared windows are still perfectly usable on this client.
    });
  }

  /** Applies another client's closed and put-away sets to this desktop. */
  #adoptSharedWindows(revision: number, payload: unknown): void {
    if (this.#disposed) return;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
    const record = payload as Record<string, unknown>;
    const closed = new Set(sharedWindowIds(record.closed));
    const minimizedList = Array.isArray(record.minimized) ? new Set(sharedWindowIds(record.minimized)) : undefined;
    if (revision > this.#workspaceRevision) this.#workspaceRevision = revision;
    // A phone maximizes whatever it is showing, so adopting someone else's
    // put-away set would fight its own layout; it takes closes only.
    const minimized = this.mobileLayout() ? undefined : minimizedList;
    const bounds = this.#lastBounds;
    this.#adoptingWindows = true;
    try {
      for (const window of this.windowHost.controller.inspect().windows) {
        // Files and document contents belong to this client, not the daemon.
        if (window.id === EXOMUX_FILES_WINDOW_ID || window.id === EXOMUX_DOCUMENT_WINDOW_ID) continue;
        const wantsClosed = closed.has(window.id);
        if (wantsClosed) {
          if (window.state !== "closed") this.windowHost.execute({ kind: "close", id: window.id }, bounds);
          continue;
        }
        const wantsMinimized = minimized?.has(window.id) ?? window.state === "minimized";
        if (window.state === "closed" || (window.state === "minimized" && !wantsMinimized)) {
          this.windowHost.execute({ kind: "restore", id: window.id }, bounds);
        } else if (wantsMinimized && window.state !== "minimized") {
          this.windowHost.execute({ kind: "minimize", id: window.id }, bounds);
        }
      }
    } finally {
      this.#adoptingWindows = false;
    }
    // Adopting is not a new opinion, so record it as already published.
    this.#publishedWindows = JSON.stringify(this.#sharedWindowsPayload());
    if (this.mobileLayout(bounds)) this.refillMobileLayout(bounds);
    this.status.value = this.#statusSummary();
  }

  #scheduleClosedSessionSweep(): void {
    if (this.#disposed || this.#closedSweep) return;
    this.#closedSweep = (async () => {
      try {
        await this.#sweepClosedSessions();
      } catch {
        // A failed sweep is retried by the next exit broadcast.
      } finally {
        this.#closedSweep = undefined;
      }
    })();
    void this.#closedSweep;
  }

  async #sweepClosedSessions(): Promise<void> {
    if (this.#disposed) return;
    const listed = normalizeSessionList(await this.client.list());
    if (this.#disposed) return;
    const listedIds = new Set(listed.map((session) => session.id));
    const stale = [...this.#runtimes.keys()].filter((sessionId) =>
      !listedIds.has(sessionId) &&
      // A local kill owns its own teardown; do not race it.
      !this.#killFlights.has(sessionId)
    );
    if (stale.length === 0) return;
    const staleIds = new Set(stale);
    const survivors = new Map(
      [...this.#runtimes].filter(([sessionId]) => !staleIds.has(sessionId)),
    );
    const reconciliation = await this.#reconcileWindows(this.#windowDescriptors(survivors));
    if (!windowReconciliationApplied(reconciliation)) return;
    for (const sessionId of stale) {
      const runtime = this.#runtimes.get(sessionId);
      if (!runtime) continue;
      runtime.attachGeneration += 1;
      this.#stashOrphanGraphics(runtime);
      this.#runtimes.delete(sessionId);
      this.#lifecycleTails.delete(sessionId);
      disposeTerminalRuntime(runtime);
    }
    this.#publishSessions();
    this.#persistActiveSession();
    this.status.value = this.#statusSummary();
  }

  async #adoptBroadcastSession(summary: ExomuxSessionSummary): Promise<void> {
    // A local spawn's own session-state echo must never race the spawn's
    // window reconciliation.
    while (this.#spawnFlight) await this.#spawnFlight;
    if (this.#disposed || this.#runtimes.has(summary.id)) return;
    if (this.#runtimes.size >= EXOMUX_MAX_SESSIONS) return;
    const runtime = createTerminalRuntime(
      summary,
      this.#graphicsPassthrough,
      this.#sizeQuery,
      this.#cursorQuery,
      this.#terminalReply,
      this.#terminalColors,
      this.#terminalClipboard,
    );
    const candidates = new Map(this.#runtimes);
    candidates.set(summary.id, runtime);
    const reconciliation = await this.#reconcileWindows(this.#windowDescriptors(candidates));
    if (!windowReconciliationApplied(reconciliation)) {
      disposeTerminalRuntime(runtime);
      return;
    }
    this.#runtimes.set(summary.id, runtime);
    this.#publishSessions();
    // Visible but never focus-stealing: someone else opened this window.
    this.windowHost.execute({ kind: "restore", id: exomuxWindowId(summary.id) }, this.#lastBounds);
    await this.#attachRuntime(runtime);
    this.status.value = this.#statusSummary();
  }

  async killSession(sessionId: string): Promise<boolean> {
    this.#assertActive();
    const pending = this.#killFlights.get(sessionId);
    if (pending) return await pending;
    const flight = this.#killSessionOnce(sessionId);
    this.#killFlights.set(sessionId, flight);
    try {
      return await flight;
    } finally {
      if (this.#killFlights.get(sessionId) === flight) this.#killFlights.delete(sessionId);
    }
  }

  async #killSessionOnce(sessionId: string): Promise<boolean> {
    const runtime = this.#runtimeRequired(sessionId);
    if (this.pendingKillSessionId.peek() === sessionId) this.pendingKillSessionId.value = undefined;
    const title = runtime.summary.peek().title;
    let vanished = false;
    const killed = await this.client.kill(sessionId).catch(() => false);
    if (!killed) {
      // The daemon's list is the authority — the same rule the exit sweep
      // follows. A kill fails for two unlike reasons and they must not share an
      // outcome: the daemon still has a live session and refused to end it, or
      // the session is already gone (the real client throws `session-not-found`
      // for one it dropped) and there is nothing left to kill.
      //
      // Only the first is a refusal. Treating the second as one is what made a
      // window unclosable: the caller restores the frame whenever this returns
      // false, so a terminal whose shell had exited while this client was away
      // survived every close attempt, and restarting exomux was the only way to
      // be rid of it. A failed list keeps the window, because an unreachable
      // daemon is not evidence that the session ended.
      if (await this.#sessionStillListed(sessionId)) {
        this.status.value = "The host did not terminate that session.";
        return false;
      }
      vanished = true;
    }
    runtime.attachGeneration += 1;
    runtime.attached.value = false;
    runtime.renderRevision.value += 1;
    const survivors = new Map(this.#runtimes);
    survivors.delete(sessionId);
    const reconciliation = await this.#reconcileWindows(this.#windowDescriptors(survivors));
    if (!windowReconciliationApplied(reconciliation)) {
      const summary = runtime.summary.peek();
      runtime.summary.value = normalizeSession({
        ...summary,
        status: "exited",
        running: false,
        updatedAt: Math.max(summary.updatedAt, Date.now()),
      });
      this.#warn(
        runtime,
        `Terminated; window cleanup is pending (${reconciliation.reason ?? reconciliation.status}).`,
      );
      runtime.renderRevision.value += 1;
      this.#publishSessions();
      this.windowHost.execute({ kind: "close", id: exomuxWindowId(sessionId) }, {
        column: 0,
        row: 0,
        width: 120,
        height: 36,
      });
      this.status.value = `Terminated ${title}; window cleanup will retry on refresh.`;
      return true;
    }
    this.#stashOrphanGraphics(runtime);
    this.#runtimes.delete(sessionId);
    this.#lifecycleTails.delete(sessionId);
    disposeTerminalRuntime(runtime);
    this.#publishSessions();
    this.#persistActiveSession();
    this.status.value = vanished ? `Closed ${title}; it had already exited.` : `Terminated ${title}.`;
    return true;
  }

  /**
   * Whether the daemon still has this session.
   *
   * Conservative on failure: an unreachable or unhappy daemon reports "still
   * there", so a terminal with a live process behind it is never closed on the
   * strength of a list that did not arrive.
   */
  async #sessionStillListed(sessionId: string): Promise<boolean> {
    try {
      const listed = normalizeSessionList(await this.client.list());
      return listed.some((session) => session.id === sessionId);
    } catch {
      return true;
    }
  }

  /** Explicitly shuts down the retaining host; unlike UI disposal, this is destructive. */
  async shutdownHost(): Promise<boolean> {
    this.#assertActive();
    const stopped = await this.client.shutdownHost();
    this.status.value = stopped
      ? "Detached host stopped; all of its terminal processes were terminated."
      : "The detached host did not acknowledge shutdown.";
    return stopped;
  }

  /** Cycles all Exomux chrome/default colors while preserving child ANSI colors. */
  cycleTheme(direction: -1 | 1 = 1): ExomuxThemeSpec {
    this.#assertActive();
    // The catalog, not the shipped list: a theme the user saved is a theme,
    // and cycling past it would make it unreachable from the keyboard.
    const catalog = exomuxThemeCatalog();
    const current = catalog.findIndex((candidate) => candidate.id === this.themeId.peek());
    const next = (Math.max(0, current) + direction + catalog.length) % catalog.length;
    const theme = catalog[next]!;
    this.themeId.value = theme.id;
    this.themeRevision.value += 1;
    for (const runtime of this.#runtimes.values()) runtime.renderRevision.value += 1;
    this.#persistMetadata();
    this.status.value = `Theme: ${theme.label}`;
    return theme;
  }

  /** Cycles the animated desktop background and persists the selection. */
  /**
   * Asks the active background to move to another preset.
   *
   * The preset catalogs live with the fields, which the controller does not
   * own, so this records the request and the desktop applies it to whichever
   * field is on screen — the same shape as the other background signals.
   */
  stepBackgroundPreset(direction: -1 | 1 = 1): void {
    if (this.#disposed) return;
    this.backgroundPresetStep.value += direction;
  }

  cycleBackground(direction: -1 | 1 = 1): ExomuxBackgroundId {
    this.#assertActive();
    const current = EXOMUX_BACKGROUND_IDS.indexOf(this.backgroundId.peek());
    const next = (Math.max(0, current) + direction + EXOMUX_BACKGROUND_IDS.length) % EXOMUX_BACKGROUND_IDS.length;
    this.backgroundId.value = EXOMUX_BACKGROUND_IDS[next]!;
    this.themeRevision.value += 1;
    this.#persistMetadata();
    this.status.value = `Background: ${EXOMUX_BACKGROUND_IDS[next]!}`;
    return EXOMUX_BACKGROUND_IDS[next]!;
  }

  /** Writes exact bytes to the selected attached terminal. */
  async writeActive(data: string | Uint8Array): Promise<boolean> {
    this.#assertActive();
    const runtime = this.activeRuntime();
    return runtime ? await this.writeSession(runtime.sessionId, data) : false;
  }

  /**
   * Drains the graphics emissions a session's child has produced.
   *
   * The caller — the painter, which knows where the window's content sits and
   * whether it is visible — translates each emission's cell and writes the
   * sequences to the host. Draining transfers responsibility: whatever is
   * taken must be either written or dropped knowingly.
   */
  takeGraphics(sessionId: string): KittyRelayEmission[] {
    const runtime = this.#runtimes.get(sessionId);
    if (!runtime || runtime.pendingGraphics.length === 0) return [];
    return runtime.pendingGraphics.splice(0, runtime.pendingGraphics.length);
  }

  /**
   * Sets a session's visible regions (child cells) and returns the placement
   * delta to write to the host. The compositor calls this whenever a window's
   * geometry or stacking changes; the relay turns it into source-rect crops of
   * retained data, so occlusion and movement cost placements, not frames.
   */
  setGraphicsClip(sessionId: string, regions: readonly KittyRelayRect[] | null): KittyRelayEmission[] {
    const runtime = this.#runtimes.get(sessionId);
    if (!runtime?.graphics) return [];
    return runtime.graphics.setClip(regions, this.#hostCellPixels);
  }

  /**
   * Everything needed to clean a session's relayed images off the host —
   * emitted by the caller on window close, hide, or move, because an image the
   * compositor no longer accounts for must not stay on screen.
   */
  releaseGraphics(sessionId: string): KittyRelayEmission[] {
    const runtime = this.#runtimes.get(sessionId);
    if (!runtime?.graphics) return [];
    runtime.pendingGraphics.length = 0;
    return runtime.graphics.release();
  }

  #stashOrphanGraphics(runtime: ExomuxTerminalRuntime): void {
    if (!runtime.graphics) return;
    runtime.pendingGraphics.length = 0;
    this.#orphanGraphics.push(...runtime.graphics.release());
  }

  /**
   * Drains delete emissions for images whose sessions are already gone —
   * a killed child must take its relayed pictures with it.
   */
  takeOrphanGraphics(): KittyRelayEmission[] {
    return this.#orphanGraphics.splice(0, this.#orphanGraphics.length);
  }

  /**
   * Routes a host APC reply to the session whose query it answers.
   *
   * Host ids are disjoint per relay, so at most one session claims a reply;
   * an unclaimed one is dropped, which is also what happened before anything
   * listened. Returns whether a session claimed it.
   */
  async routeGraphicsReply(data: string): Promise<boolean> {
    for (const runtime of this.#runtimes.values()) {
      const forChild = runtime.graphics?.routeReply(data);
      if (forChild == null) continue;
      await this.writeSession(runtime.sessionId, `\x1b_${forChild}\x1b\\`).catch(() => false);
      return true;
    }
    return false;
  }

  /**
   * Answers a child's XTWINOPS size query.
   *
   * Cells are always known; pixels only when the launcher measured the host —
   * an unmeasured host answers nothing rather than something invented, because
   * a wrong pixel geometry is exactly the bug this exists to fix.
   */
  answerWindowSizeQuery(sessionId: string, kind: 14 | 16 | 18): void {
    const runtime = this.#runtimes.get(sessionId);
    if (!runtime) return;
    const columns = runtime.screen.columns;
    const rows = runtime.screen.rows;
    let reply: string | undefined;
    if (kind === 18) reply = `\x1b[8;${rows};${columns}t`;
    else if (this.#hostCellPixels) {
      const { width, height } = this.#hostCellPixels;
      reply = kind === 16 ? `\x1b[6;${height};${width}t` : `\x1b[4;${rows * height};${columns * width}t`;
    }
    if (reply !== undefined) this.#writeTerminalReply(sessionId, reply);
  }

  /**
   * Routes terminal-emulator query replies through daemon-side arbitration when
   * available so co-attached clients never inject duplicates; falls back to
   * suppressing passive mismatched-geometry viewers against older daemons.
   */
  #writeTerminalReply(sessionId: string, data: string): void {
    if (this.#disposed) return;
    const runtime = this.#runtimes.get(sessionId);
    if (!runtime || !runtime.attached.peek() || !runtime.summary.peek().running) return;
    if (this.client.queryArbitration && this.client.reply) {
      void this.client.reply(sessionId, data).catch(() => false);
      return;
    }
    if (!this.#shouldAnswerQueries(sessionId)) return;
    void this.writeSession(sessionId, data).catch(() => false);
  }

  /**
   * Fallback for older daemons without query arbitration: passive observers
   * showing a mismatched `[WxH]` window while another client owns the PTY stay
   * silent on child queries.
   */
  #shouldAnswerQueries(sessionId: string): boolean {
    const runtime = this.#runtimes.get(sessionId);
    if (!runtime || !runtime.attached.peek() || !runtime.summary.peek().running) return false;
    if (runtime.sizeClaimed) return true;
    const host = runtime.summary.peek();
    return host.columns === runtime.requestedColumns && host.rows === runtime.requestedRows;
  }

  /** Writes exact bytes to one ingress-captured daemon session. */
  async writeSession(sessionId: string, data: string | Uint8Array): Promise<boolean> {
    this.#assertActive();
    const runtime = this.#runtimes.get(sessionId);
    if (!runtime || !runtime.attached.peek() || !runtime.summary.peek().running) return false;
    return await this.client.input(sessionId, data);
  }

  /** Reconciles non-destructive visibility changes with daemon attachments. */
  async syncWindowVisibility(bounds: Rectangle): Promise<void> {
    this.#assertActive();
    // Every window mutation lands here, so this is where a full-screen slot
    // emptied by a minimize or close gets its next occupant.
    this.refillMobileLayout(bounds);
    const windows = this.windowHost.controller.inspect().windows;
    const operations: Promise<unknown>[] = [];
    for (const runtime of this.#runtimes.values()) {
      const state = windows.find((window) => window.id === exomuxWindowId(runtime.sessionId))?.state;
      if (state === "closed" && runtime.attached.peek() && !this.#killFlights.has(runtime.sessionId)) {
        operations.push(this.#detachRuntime(runtime));
      } else if (state && state !== "closed" && !runtime.attached.peek()) operations.push(this.#attachRuntime(runtime));
    }
    await Promise.allSettled(operations);
    this.#persistActiveSession();
  }

  /** Reconcile local layout changes and reclaim the focused PTY after another viewer resized it. */
  syncTerminalGeometry(
    projection: WorkbenchWindowHostProjection,
    focusIn = false,
    deferPtyResize = false,
  ): void {
    if (this.#disposed || this.#syncingTerminalGeometry) return;
    this.#syncingTerminalGeometry = true;
    try {
      const focused = projection.windows.find((window) => window.active)?.id;
      const focusChanged = focused !== this.#focusedGeometryWindow;
      if (!deferPtyResize) this.#focusedGeometryWindow = focused;
      for (const window of projection.windows) {
        const sessionId = exomuxSessionIdFromWindow(window.id);
        const runtime = sessionId ? this.#runtimes.get(sessionId) : undefined;
        if (!runtime || window.clientRect.width <= 0 || window.clientRect.height <= 0) continue;
        const columns = clampDimension(window.clientRect.width, runtime.requestedColumns, EXOMUX_MAX_COLUMNS);
        const rows = clampDimension(window.clientRect.height, runtime.requestedRows, EXOMUX_MAX_ROWS);
        const sizeChanged = columns !== runtime.requestedColumns || rows !== runtime.requestedRows;
        if (sizeChanged) runtime.scrollback.prepareResize();
        runtime.scrollback.setViewportRows(rows);
        if (!sizeChanged) {
          if (!deferPtyResize && window.id === focused && (focusIn || focusChanged)) this.#claimTerminalSize(runtime);
          continue;
        }
        if (deferPtyResize) {
          // Hold PTY resize until the pointer releases a border or separator drag
          // so inline TUIs (like agy) do not clear and re-dump scrollback on every cell.
          // Never bump renderRevision unconditionally here: windowProjection depends
          // on renderRevision and subscribes back to syncTerminalGeometry, so mutating
          // it while sizeChanged stays true triggers SignalRecursiveUpdateError.
          continue;
        }
        // The PTY has one size and every attached client shares it. This window
        // changing shape may only resize the PTY when this client already held
        // it — the PTY was the size this window last asked for — or is the one
        // the user is working in. A passive client whose layout shifts must not
        // take the size from whoever is typing: that left the typing client
        // drawing a program laid out for one size into a screen of another.
        const host = runtime.summary.peek();
        const held = runtime.sizeClaimed && host.columns === runtime.requestedColumns &&
          host.rows === runtime.requestedRows;
        runtime.requestedColumns = columns;
        runtime.requestedRows = rows;
        runtime.renderRevision.value += 1;
        if (held || window.id === focused) this.#claimTerminalSize(runtime);
      }
    } finally {
      this.#syncingTerminalGeometry = false;
    }
  }

  /**
   * Takes the shared PTY's size for this client's window. Called when the user
   * works in a terminal here — types, pastes, focuses it — so the size follows
   * whoever is using it, the way tmux's `window-size latest` does.
   */
  claimTerminalSize(sessionId: string): void {
    if (this.#disposed) return;
    const runtime = this.#runtimes.get(sessionId);
    if (runtime) this.#claimTerminalSize(runtime);
  }

  #claimTerminalSize(runtime: ExomuxTerminalRuntime): void {
    const host = runtime.summary.peek();
    if (!runtime.attached.peek() || !host.running) return;
    runtime.sizeClaimed = true;
    if (host.columns === runtime.requestedColumns && host.rows === runtime.requestedRows) return;
    if (this.#resizeFlights.has(runtime.sessionId)) {
      // A flight is already carrying an older size; make it finish on this one.
      this.#pendingResizes.set(runtime.sessionId, {
        columns: runtime.requestedColumns,
        rows: runtime.requestedRows,
        repaint: this.#pendingResizes.get(runtime.sessionId)?.repaint ?? false,
      });
      return;
    }
    this.#scheduleTerminalResize(runtime, runtime.requestedColumns, runtime.requestedRows);
  }

  /** Reconciles the local navigator with the authoritative host inventory. */
  async refreshSessions(): Promise<void> {
    this.#assertActive();
    const generation = this.#connectionGeneration;
    const listed = normalizeSessionList(await this.client.list());
    if (this.#disposed || generation !== this.#connectionGeneration) return;
    const listedIds = new Set(listed.map((session) => session.id));
    const listedSummaries = new Map(listed.map((session) => [session.id, session]));
    const candidateRuntimes = new Map<string, ExomuxTerminalRuntime>();
    const createdRuntimes: ExomuxTerminalRuntime[] = [];
    for (const summary of listed) {
      const runtime = this.#runtimes.get(summary.id);
      if (runtime) candidateRuntimes.set(summary.id, runtime);
      else {
        const created = createTerminalRuntime(
          summary,
          this.#graphicsPassthrough,
          this.#sizeQuery,
          this.#cursorQuery,
          this.#terminalReply,
          this.#terminalColors,
          this.#terminalClipboard,
        );
        createdRuntimes.push(created);
        candidateRuntimes.set(summary.id, created);
      }
    }
    const reconciliation = await this.#reconcileWindows(
      this.#windowDescriptors(candidateRuntimes, listedSummaries),
    );
    if (this.#disposed || generation !== this.#connectionGeneration) {
      for (const runtime of createdRuntimes) disposeTerminalRuntime(runtime);
      return;
    }
    if (!windowReconciliationApplied(reconciliation)) {
      for (const runtime of createdRuntimes) disposeTerminalRuntime(runtime);
      this.status.value = `Session refresh deferred: ${reconciliation.reason ?? reconciliation.status}.`;
      return;
    }
    for (const [sessionId, runtime] of this.#runtimes) {
      if (listedIds.has(sessionId)) continue;
      runtime.attachGeneration += 1;
      this.#lifecycleTails.delete(sessionId);
      this.#clearResizeTimer(sessionId);
      disposeTerminalRuntime(runtime);
    }
    this.#runtimes.clear();
    for (const [sessionId, runtime] of candidateRuntimes) {
      this.#setHostSummary(runtime, listedSummaries.get(sessionId)!);
      this.#runtimes.set(sessionId, runtime);
    }
    this.#publishSessions();
    this.status.value = this.#statusSummary();
  }

  /** Content-minimized lifecycle and multiplexer inspection. */
  inspect(): ExomuxControllerInspection {
    const sessions = this.sessions.peek();
    return {
      disposed: this.#disposed,
      connected: this.client.connected,
      themeId: this.themeId.peek(),
      activeSessionId: exomuxSessionIdFromWindow(this.windowHost.controller.inspect().activeWindowId),
      prefixPending: this.prefixPending.peek(),
      status: this.status.peek(),
      sessionCount: sessions.length,
      attachedCount: [...this.#runtimes.values()].filter((runtime) => runtime.attached.peek()).length,
      runningCount: sessions.filter((session) => session.running).length,
      persistenceStatus: this.kernel.persistenceStatus.peek(),
      sessions: sessions.map((session) => ({ ...session })),
    };
  }

  /** Detaches every client view, persists layout, and leaves daemon PTYs alive. */
  dispose(): Promise<void> {
    this.#unsubscribeConnection?.();
    this.#unsubscribeConnection = undefined;
    this.#connectionGeneration += 1;
    clearTimeout(this.#recoveryTimer);
    this.#unsubscribeSessions?.();
    this.#unsubscribeWorkspace?.();
    this.#unsubscribeSessions = undefined;
    this.#disposePromise ??= this.#dispose();
    return this.#disposePromise;
  }

  #acceptConnection(state: ExomuxConnectionState): void {
    if (this.#disposed) return;
    const generation = ++this.#connectionGeneration;
    clearTimeout(this.#recoveryTimer);
    if (!state.connected) {
      this.#connectionStatus = state.reconnecting ? "Reconnecting to terminals…" : "Terminal connection lost.";
      for (const runtime of this.#runtimes.values()) {
        runtime.syncOutput.reset();
        runtime.attachGeneration += 1;
        runtime.attached.value = false;
        runtime.renderRevision.value += 1;
      }
      this.status.value = this.#statusSummary();
      return;
    }
    this.#connectionStatus = "Restoring terminal connections…";
    this.status.value = this.#statusSummary();
    void this.#recoverConnection(generation);
  }

  async #recoverConnection(generation: number): Promise<void> {
    const current = () => !this.#disposed && generation === this.#connectionGeneration && this.client.connected;
    try {
      // Preserve screens, scrollback, and lastSequence. The normal attach path
      // handles replay truncation and requests a full-screen child repaint.
      await this.ready;
      if (!current()) return;
      await this.refreshSessions();
      if (!current()) return;
      await this.syncWindowVisibility(this.#lastBounds);
      if (!current()) return;
      const windows = this.windowHost.controller.inspect().windows;
      const missing = [...this.#runtimes.values()].some((runtime) =>
        !runtime.attached.peek() &&
        windows.some((window) => window.id === exomuxWindowId(runtime.sessionId) && window.state !== "closed")
      );
      if (missing) throw new Error("Terminal attachment is still pending.");
      this.#connectionStatus = undefined;
      this.status.value = this.#statusSummary();
      return;
    } catch { /* Retry inventory/attachment failures while this transport survives. */ }
    if (current()) this.#recoveryTimer = setTimeout(() => void this.#recoverConnection(generation), 1_000);
  }

  async #initialize(): Promise<void> {
    await this.kernel.ready;
    const restored = normalizeExomuxWorkspaceState(this.kernel.appState.peek());
    this.#terminalOrdinal = restored.terminalOrdinal;
    this.savedHosts.value = restored.savedHosts;
    this.sessionHosts.value = restored.sessionHosts;
    this.windowSettings.value = restored.windowSettings;
    // The durable config file is the source of truth for preferences shared
    // across sessions, so it overrides the per-session layout snapshot. Both
    // are startup DEFAULTS: a desktop that is already up has an appearance,
    // and a client joining it adopts what is on screen rather than imposing
    // whatever this machine happened to save last.
    const preferences = this.#initialPreferences;
    if (!this.#adoptedPreferences) {
      this.themeId.value = preferences?.themeId ?? restored.themeId;
      this.backgroundId.value = preferences?.backgroundId ?? restored.backgroundId;
      this.globalSettings.value = preferences?.globalSettings ?? restored.globalSettings;
      this.backgroundSettings.value = preferences?.backgroundSettings ?? restored.backgroundSettings;
    }
    if (preferences) this.butterchurnFavorites.value = preferences.butterchurnFavorites;
    for (const [sessionId, settings] of Object.entries(restored.windowSettings)) {
      this.#applyWindowSettings(sessionId, settings);
    }
    this.themeRevision.value += 1;
    // The network panel and settings window open on demand from the menu; a
    // restored session starts with both tucked away regardless of how the
    // last run ended.
    for (const id of [EXOMUX_FILES_WINDOW_ID, EXOMUX_DOCUMENT_WINDOW_ID]) {
      this.windowHost.execute({ kind: "close", id }, SETTINGS_FALLBACK_BOUNDS);
    }
    this.windowHost.execute(
      { kind: "minimize", id: EXOMUX_NETWORK_WINDOW_ID },
      { column: 0, row: 0, width: 120, height: 36 },
    );
    this.windowHost.execute(
      { kind: "minimize", id: EXOMUX_SETTINGS_WINDOW_ID },
      { column: 0, row: 0, width: 120, height: 36 },
    );
    const windows = this.windowHost.controller.inspect().windows;
    const activeId = restored.activeSessionId && this.#runtimes.has(restored.activeSessionId)
      ? restored.activeSessionId
      : this.sessions.peek()[0]?.id;
    if (activeId) {
      this.presentWindow(exomuxWindowId(activeId));
    }
    const attaches: Promise<unknown>[] = [];
    for (const runtime of this.#runtimes.values()) {
      const state = windows.find((window) => window.id === exomuxWindowId(runtime.sessionId))?.state;
      if (state !== "closed") attaches.push(this.#attachRuntime(runtime));
    }
    await Promise.allSettled(attaches);
    this.#persistActiveSession();
    this.status.value = this.#statusSummary();
  }

  #attachRuntime(runtime: ExomuxTerminalRuntime): Promise<boolean> {
    let result = false;
    const tail = (this.#lifecycleTails.get(runtime.sessionId) ?? Promise.resolve()).then(async () => {
      if (
        this.#disposed || !this.client.connected || runtime.attached.peek() || !this.#runtimes.has(runtime.sessionId)
      ) {
        result = runtime.attached.peek();
        return;
      }
      const generation = ++runtime.attachGeneration;
      try {
        const handlers = {
          onOutput: (frame: ExomuxOutputFrame) => this.#acceptOutput(runtime, frame, generation),
          onSession: (summary: ExomuxSessionSummary) => this.#acceptSession(runtime, summary, generation),
        };
        let attachment: Awaited<ReturnType<ExomuxClientPort["attach"]>>;
        let skippedReplay = false;
        try {
          attachment = await this.client.attach(runtime.sessionId, {
            sinceSequence: runtime.lastSequence,
            ...handlers,
          });
        } catch (error) {
          if (!isOversizedReplayRefusal(error)) throw error;
          attachment = await this.#attachPastOversizedReplay(runtime.sessionId, handlers);
          skippedReplay = true;
        }
        if (generation !== runtime.attachGeneration || this.#disposed) return;
        const truncated = attachment.truncated || skippedReplay;
        const snapshotRestored = attachment.snapshot === true && !skippedReplay;
        if (truncated || snapshotRestored) {
          runtime.syncOutput.reset();
          runtime.screen.clear();
          if (!snapshotRestored) {
            this.#warn(runtime, "Replay buffer was truncated; this view resumed at the retained boundary.");
          }
          runtime.lastSequence = 0;
        }
        this.#setHostSummary(runtime, attachment.session);
        for (const frame of attachment.replay) this.#acceptOutput(runtime, frame, generation);
        runtime.syncOutput.recordStableFrame(runtime.screen.cellRows(), runtime.screen.inspect());
        runtime.attached.value = true;
        // A truncated ring without a daemon snapshot cannot reconstruct a
        // full-screen alternate-screen child (a nested exomux, vim, htop) or a
        // blank screen whose replay was empty/skipped: ask it to repaint via a
        // one-row resize wiggle. Inline main-screen apps (agy, shells, build
        // logs) already have their visible viewport restored from the 2 MiB
        // retained tail — wiggling them forces a destructive CSI 3 J clear and
        // multi-megabyte history re-dump on every window on resume.
        const needsWiggle = truncated && !snapshotRestored && (
          runtime.screen.alternate ||
          skippedReplay ||
          attachment.replay.length === 0 ||
          isScreenBlank(runtime.screen)
        );
        const host = runtime.summary.peek();
        const sizeDiffers = runtime.requestedColumns !== host.columns || runtime.requestedRows !== host.rows;
        const focusedHere = exomuxWindowId(runtime.sessionId) === this.#focusedGeometryWindow;
        if (focusedHere) {
          runtime.sizeClaimed = true;
          if (needsWiggle || sizeDiffers) {
            this.#scheduleTerminalResize(runtime, runtime.requestedColumns, runtime.requestedRows, needsWiggle);
          }
        } else if (needsWiggle) {
          this.#scheduleTerminalResize(runtime, host.columns, host.rows, true);
        }
        runtime.renderRevision.value += 1;
        this.#publishSessions();
        result = true;
      } catch {
        if (generation !== runtime.attachGeneration || this.#disposed) return;
        this.#warn(runtime, "The detached terminal could not be attached.");
        runtime.renderRevision.value += 1;
      }
    });
    this.#lifecycleTails.set(runtime.sessionId, tail);
    return tail.then(() => result);
  }

  /**
   * A daemon built before the fix refuses an attach whose first retained frame
   * is already at the protocol's size limit, and daemons outlive the clients
   * that are upgraded around them. Resuming from the session's newest sequence
   * leaves nothing to replay, so there is no frame to trip on; the view is then
   * treated as truncated, which asks the child to repaint. Retried because the
   * child may write another full frame between the listing and the attach.
   */
  async #attachPastOversizedReplay(
    sessionId: string,
    handlers: {
      onOutput: (frame: ExomuxOutputFrame) => void;
      onSession: (summary: ExomuxSessionSummary) => void;
    },
  ): Promise<Awaited<ReturnType<ExomuxClientPort["attach"]>>> {
    let refusal: unknown;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const latest = (await this.client.list()).find((session) => session.id === sessionId)?.sequence;
      if (latest === undefined) break;
      try {
        return await this.client.attach(sessionId, { sinceSequence: latest, ...handlers });
      } catch (error) {
        if (!isOversizedReplayRefusal(error)) throw error;
        refusal = error;
      }
    }
    throw refusal ?? new Error("Exomux session is no longer listed.");
  }

  #detachRuntime(runtime: ExomuxTerminalRuntime): Promise<boolean> {
    let result = false;
    const tail = (this.#lifecycleTails.get(runtime.sessionId) ?? Promise.resolve()).then(async () => {
      if (!runtime.attached.peek()) {
        result = true;
        return;
      }
      runtime.attachGeneration += 1;
      runtime.syncOutput.reset();
      this.#pendingResizes.delete(runtime.sessionId);
      this.#clearResizeTimer(runtime.sessionId);
      try {
        result = await this.client.detach(runtime.sessionId);
      } catch {
        result = false;
      }
      runtime.attached.value = false;
      runtime.renderRevision.value += 1;
    });
    this.#lifecycleTails.set(runtime.sessionId, tail);
    return tail.then(() => result);
  }

  #acceptOutput(runtime: ExomuxTerminalRuntime, frameValue: ExomuxOutputFrame, generation: number): void {
    if (generation !== runtime.attachGeneration || frameValue.sessionId !== runtime.sessionId) return;
    const sequence = Number.isSafeInteger(frameValue.sequence) ? frameValue.sequence : -1;
    if (sequence <= runtime.lastSequence) return;
    if (runtime.lastSequence > 0 && sequence !== runtime.lastSequence + 1) {
      this.#warn(runtime, `Output sequence gap (${runtime.lastSequence} → ${sequence}).`);
    }
    runtime.lastSequence = sequence;
    const liveAttached = runtime.attached.peek();
    runtime.syncOutput.beforeWrite(frameValue.data, liveAttached);
    const graphicsBefore = runtime.screen.kittyGraphicsConsumed;
    runtime.screen.write(frameValue.data);
    if (graphicsBefore === 0 && runtime.screen.kittyGraphicsConsumed > 0 && !runtime.graphics) {
      // The application inside believes this terminal draws images — usually
      // because a daemon older than the env sanitiser handed it the host
      // terminal's identity. The screen stays honest (blank where the image
      // would be), so the user gets told why it is blank.
      //
      // Only when there is no relay. With passthrough on the images do reach
      // the host terminal, and telling the user otherwise on the first frame of
      // a working image is a lie the status line then keeps.
      this.#warn(runtime, "App is sending images (kitty graphics) — exomux cannot show them yet.");
    }
    if (runtime.outputTaps.size > 0) {
      const text = typeof frameValue.data === "string" ? frameValue.data : new TextDecoder().decode(frameValue.data);
      for (const tap of runtime.outputTaps) tap(text);
    }
    const inspection = runtime.screen.inspect();
    const observedTitle = inspection.title;
    if (observedTitle !== undefined) {
      const screenTitle = normalizeRuntimeTitle(observedTitle);
      if (screenTitle !== runtime.screenTitle) {
        runtime.screenTitle = screenTitle;
        const summary = runtime.summary.peek();
        const title = screenTitle ?? runtime.hostTitle;
        if (title !== summary.title) {
          runtime.summary.value = normalizeSession({ ...summary, title });
          this.#publishSessions();
        }
      }
    }
    if (runtime.syncOutput.afterWrite(inspection, liveAttached)) {
      runtime.renderRevision.value += 1;
    }
  }

  #acceptSession(runtime: ExomuxTerminalRuntime, summary: ExomuxSessionSummary, generation: number): void {
    if (generation !== runtime.attachGeneration || summary.id !== runtime.sessionId) return;
    this.#setHostSummary(runtime, summary);
    this.#publishSessions();
  }

  #setHostSummary(runtime: ExomuxTerminalRuntime, summary: ExomuxSessionSummary): void {
    const normalized = normalizeSession(summary);
    runtime.hostTitle = normalized.title;
    runtime.summary.value = runtime.screenTitle === undefined
      ? normalized
      : normalizeSession({ ...normalized, title: runtime.screenTitle });
    if (!normalized.running && runtime.syncOutput.snapshot) {
      runtime.syncOutput.reset();
      runtime.renderRevision.value += 1;
    }
    // The screen model is always the PTY's size, never this window's: the
    // child lays its output out for the PTY, and a model of any other size
    // wraps and scrolls differently from what the child counted on. A window
    // of another size shows the model cropped or padded, which is coherent;
    // a mis-sized model is not. The host reports a resize in order with the
    // output around it, so the model changes exactly where the child's does.
    if (normalized.columns !== runtime.screen.columns || normalized.rows !== runtime.screen.rows) {
      const wasSyncing = runtime.syncOutput.snapshot !== undefined || runtime.screen.synchronizedOutput;
      runtime.scrollback.prepareResize();
      runtime.syncOutput.reset();
      runtime.selection.clear();
      runtime.screen.resize(normalized.columns, normalized.rows);
      const resizedInspection = runtime.screen.inspect();
      const vp = runtime.scrollback.inspectViewport();
      const resizedCells = vp.mode === "copy"
        ? runtime.screen.cellRowsRange(vp.offset, vp.viewportRows)
        : runtime.screen.cellRows();
      if (wasSyncing && resizedInspection.privateModes.includes(2026)) {
        runtime.syncOutput.holdFrame(resizedCells, resizedInspection);
      } else {
        runtime.syncOutput.recordStableFrame(resizedCells, resizedInspection);
      }
      runtime.renderRevision.value += 1;
    }
  }

  #clearResizeTimer(sessionId: string): void {
    const timer = this.#resizeTimers.get(sessionId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.#resizeTimers.delete(sessionId);
    }
  }

  #scheduleTerminalResize(runtime: ExomuxTerminalRuntime, columns: number, rows: number, repaint = false): void {
    if (this.#disposed) return;
    // Coalescing keeps only the newest geometry, but a pending repaint request
    // must survive being overwritten by a later plain resize.
    const previous = this.#pendingResizes.get(runtime.sessionId);
    const nextRepaint = repaint || (previous?.repaint ?? false);
    this.#pendingResizes.set(runtime.sessionId, { columns, rows, repaint: nextRepaint });
    if (this.#resizeFlights.has(runtime.sessionId)) return;
    if (this.#resizeDebounceMs > 0 && !nextRepaint) {
      // Pure trailing debounce: outer terminal drags, split moves, and rapid
      // keyboard resize steps settle into one final SIGWINCH instead of firing
      // an immediate resize that triggers a full-history redraw mid-drag.
      this.#clearResizeTimer(runtime.sessionId);
      const timer = setTimeout(() => {
        if (this.#resizeTimers.get(runtime.sessionId) === timer) {
          this.#resizeTimers.delete(runtime.sessionId);
        }
        if (this.#disposed || this.#resizeFlights.has(runtime.sessionId)) return;
        if (this.#pendingResizes.has(runtime.sessionId)) this.#startTerminalResizeFlight(runtime);
      }, this.#resizeDebounceMs);
      this.#resizeTimers.set(runtime.sessionId, timer);
      return;
    }
    this.#clearResizeTimer(runtime.sessionId);
    this.#startTerminalResizeFlight(runtime);
  }

  #startTerminalResizeFlight(runtime: ExomuxTerminalRuntime): void {
    const flight = this.#drainTerminalResize(runtime);
    this.#resizeFlights.set(runtime.sessionId, flight);
    const settle = () => {
      if (this.#resizeFlights.get(runtime.sessionId) !== flight) return;
      this.#resizeFlights.delete(runtime.sessionId);
      const pending = this.#pendingResizes.get(runtime.sessionId);
      if (pending) this.#scheduleTerminalResize(runtime, pending.columns, pending.rows, pending.repaint);
    };
    void flight.then(settle, settle);
  }

  async #drainTerminalResize(runtime: ExomuxTerminalRuntime): Promise<void> {
    while (!this.#disposed) {
      const next = this.#pendingResizes.get(runtime.sessionId);
      this.#pendingResizes.delete(runtime.sessionId);
      if (!next) return;
      if (
        this.#runtimes.get(runtime.sessionId) !== runtime || !runtime.attached.peek() ||
        !runtime.summary.peek().running
      ) return;
      try {
        if (next.repaint) {
          // The wiggle size must actually differ or the pty raises no SIGWINCH.
          const wiggleRows = next.rows > 2 ? next.rows - 1 : next.rows + 1;
          await this.client.resize(runtime.sessionId, next.columns, wiggleRows);
        }
        await this.client.resize(runtime.sessionId, next.columns, next.rows);
      } catch {
        // A later geometry observation may enqueue a fresh, recoverable resize.
      }
      if (this.#resizeDebounceMs > 0) return;
    }
  }

  #publishSessions(): void {
    this.sessions.value = [...this.#runtimes.values()]
      .map((runtime) => runtime.summary.peek())
      .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id));
  }

  async #reconcileWindows(
    descriptors: readonly WorkbenchWindowHostDescriptor<string>[],
  ): Promise<WorkbenchWindowHostResult> {
    let result = this.windowHost.reconcileWindows(descriptors);
    for (let attempt = 1; result.status === "blocked" && attempt < WINDOW_RECONCILE_ATTEMPTS; attempt += 1) {
      await yieldWindowMutationBoundary();
      if (this.#disposed) return result;
      result = this.windowHost.reconcileWindows(descriptors);
    }
    return result;
  }

  #windowDescriptors(
    runtimes: ReadonlyMap<string, ExomuxTerminalRuntime> = this.#runtimes,
    summaries: ReadonlyMap<string, ExomuxSessionSummary> = new Map(),
    floatingSessionId?: string,
  ): WorkbenchWindowHostDescriptor<string>[] {
    return [
      {
        id: EXOMUX_SESSIONS_WINDOW_ID,
        title: "Sessions / Host",
        minWidth: 26,
        minHeight: 9,
        maxWidth: 72,
        maxHeight: 30,
        placement: "floating",
        floatingRect: { column: 2, row: 2, width: 38, height: 16 },
      },
      // The network panel stacks in the normal tier so freshly spawned
      // terminals (which take focus) always land above it.
      {
        id: EXOMUX_NETWORK_WINDOW_ID,
        title: "Network",
        minWidth: 24,
        minHeight: 8,
        maxWidth: 46,
        maxHeight: 42,
        placement: "floating",
        floatingRect: { column: 0, row: 0, width: 32, height: 22 },
      },
      {
        id: EXOMUX_FILES_WINDOW_ID,
        title: "Files",
        minWidth: 24,
        minHeight: 8,
        state: "closed",
        placement: "floating",
        floatingRect: { column: 2, row: 1, width: 42, height: 24 },
      },
      {
        id: EXOMUX_DOCUMENT_WINDOW_ID,
        title: "Document viewer",
        minWidth: 24,
        minHeight: 8,
        state: "closed",
        placement: "floating",
        floatingRect: { column: 12, row: 2, width: 80, height: 28 },
      },
      // Settings ride an ordinary floating window — movable, resizable, and
      // stacked like any other window (UX-003): raised on focus, never
      // pinned on top. Born minimized: the menu restores it on demand.
      // The theme editor is a window like any other, born minimized: the
      // settings window and the start menu open it on demand.
      {
        id: EXOMUX_KILL_WINDOW_ID,
        title: "End session?",
        minWidth: 26,
        minHeight: 8,
        maxWidth: 62,
        maxHeight: 12,
        state: "closed" as const,
        placement: "floating" as const,
        floatingRect: { column: 16, row: 7, width: 46, height: 9 },
      },
      {
        id: EXOMUX_THEME_EDITOR_WINDOW_ID,
        title: "Theme editor",
        minWidth: 34,
        minHeight: 16,
        maxWidth: 96,
        maxHeight: 48,
        state: "minimized" as const,
        placement: "floating" as const,
        floatingRect: { column: 8, row: 3, width: 72, height: 32 },
      },
      {
        id: EXOMUX_SETTINGS_WINDOW_ID,
        title: "Exomux settings",
        minWidth: 48,
        // The option list grew with the animation settings (039); the floor
        // keeps at least one picker row visible above it.
        minHeight: 20,
        maxWidth: 90,
        maxHeight: 44,
        state: "minimized",
        placement: "floating",
        floatingRect: { column: 5, row: 2, width: 64, height: 30 },
      },
      ...[...runtimes.values()].map((runtime) => ({
        id: exomuxWindowId(runtime.sessionId),
        title: (summaries.get(runtime.sessionId) ?? runtime.summary.peek()).title,
        minWidth: 20,
        minHeight: 6,
        maxWidth: EXOMUX_MAX_COLUMNS + 2,
        maxHeight: EXOMUX_MAX_ROWS + 2,
        ...(runtime.sessionId === floatingSessionId
          ? { placement: "floating" as const, floatingRect: this.#centeredFloatingRect() }
          : {}),
      })),
    ];
  }

  #persistActiveSession(): void {
    this.#persistMetadata(exomuxSessionIdFromWindow(this.windowHost.controller.inspect().activeWindowId));
  }

  #persistMetadata(activeSessionId?: string): void {
    if (this.#disposed) return;
    const current = normalizeExomuxWorkspaceState(this.kernel.appState.peek());
    const selected = activeSessionId === undefined ? current.activeSessionId : activeSessionId;
    const sessionHosts: Record<string, string> = {};
    for (const [sessionId, target] of Object.entries(this.sessionHosts.peek())) {
      if (this.#runtimes.has(sessionId)) sessionHosts[sessionId] = target;
    }
    const windowSettings: Record<string, ExomuxWindowSettings> = {};
    for (const [sessionId, settings] of Object.entries(this.windowSettings.peek())) {
      if (this.#runtimes.has(sessionId)) windowSettings[sessionId] = settings;
    }
    this.kernel.setState({
      schemaVersion: 1,
      themeId: this.themeId.peek(),
      terminalOrdinal: this.#terminalOrdinal,
      ...(selected && this.#runtimes.has(selected) ? { activeSessionId: selected } : {}),
      savedHosts: this.savedHosts.peek(),
      backgroundId: this.backgroundId.peek(),
      sessionHosts,
      windowSettings,
      globalSettings: this.globalSettings.peek(),
      backgroundSettings: this.backgroundSettings.peek(),
    });
    this.#onPreferencesChanged?.({
      themeId: this.themeId.peek(),
      backgroundId: this.backgroundId.peek(),
      globalSettings: this.globalSettings.peek(),
      backgroundSettings: this.backgroundSettings.peek(),
      butterchurnFavorites: this.butterchurnFavorites.peek(),
    });
    this.#publishSharedPreferences();
  }

  #statusSummary(): string {
    if (this.#connectionStatus) return this.#connectionStatus;
    const sessions = this.sessions.peek();
    const running = sessions.filter((session) => session.running).length;
    const hidden = [...this.#runtimes.values()].filter((runtime) => !runtime.attached.peek()).length;
    return `${running}/${sessions.length} running · ${hidden} detached · Ctrl-N ? commands`;
  }

  #runtimeRequired(sessionId: string): ExomuxTerminalRuntime {
    if (!isExomuxSessionId(sessionId)) throw new TypeError("Invalid Exomux session id.");
    const runtime = this.#runtimes.get(sessionId);
    if (!runtime) throw new RangeError("Exomux session was not found.");
    return runtime;
  }

  #assertActive(): void {
    if (this.#disposed) throw new Error("Exomux controller is disposed.");
  }

  async #dispose(): Promise<void> {
    if (this.#disposed) return;
    this.prefixPending.value = false;
    this.helpVisible.value = false;
    this.pendingKillSessionId.value = undefined;
    this.#pendingResizes.clear();
    for (const timer of this.#resizeTimers.values()) clearTimeout(timer);
    this.#resizeTimers.clear();
    for (const timer of this.#warningTimers.values()) clearTimeout(timer);
    this.#warningTimers.clear();
    const detachments = [...this.#runtimes.values()].map((runtime) => this.#detachRuntime(runtime));
    await Promise.allSettled(detachments);
    await this.kernel.dispose();
    this.#disposed = true;
    for (const runtime of this.#runtimes.values()) disposeTerminalRuntime(runtime);
    this.#runtimes.clear();
    this.#lifecycleTails.clear();
    this.#resizeFlights.clear();
    this.theme.dispose();
    this.sessions.dispose();
    this.themeId.dispose();
    this.themeRevision.dispose();
    this.prefixPending.dispose();
    this.helpVisible.dispose();
    this.helpScroll.dispose();
    this.themeEditor.peek()?.dispose();
    this.themeEditor.dispose();
    this.themeEditorScroll.dispose();
    this.themeNameDraft.dispose();
    this.themeEditorVisible.dispose();
    this.pendingKillSessionId.dispose();
    this.quitModalVisible.dispose();
    this.hostSessions.dispose();
    this.clipboardCopy.dispose();
    this.remoteSessions.dispose();
    this.networkFilter.dispose();
    this.shaderManagerVisible.dispose();
    this.shaderManagerIndex.dispose();
    this.shaderPathDraft.dispose();
    this.startMenuVisible.dispose();
    this.startMenuPreset.dispose();
    this.folderMenuPath.dispose();
    this.terminalMenuSessionId.dispose();
    await this.#tailnetPoller?.dispose();
    this.networkTree.dispose();
    this.files.dispose();
    this.networkStatus.dispose();
    this.savedHosts.dispose();
    this.sessionHosts.dispose();
    this.backgroundId.dispose();
    this.backgroundPresetStep.dispose();
    this.butterchurnFavorites.dispose();
    this.pendingScp.dispose();
    this.status.value = "disposed";
    this.status.dispose();
  }
}

const EXOMUX_STATIC_CAPABILITIES: readonly ShowcaseProviderCapability[] = Object.freeze([
  Object.freeze({ id: "terminal.multiplex", status: "available" as const }),
  Object.freeze({ id: "window.advanced", status: "available" as const }),
  Object.freeze({ id: "terminal.pty", status: "available" as const }),
  Object.freeze({ id: "terminal.replay", status: "available" as const }),
]);

class ExomuxClientProvider implements ShowcaseProvider {
  readonly id = "exomux-local-host";
  readonly label = "Exomux local detached terminal host";
  // Tailnet reachability is a live fact (TSM-011): the poller's results keep
  // this capability current, so a stopped tailscaled reads as degraded and a
  // missing binary as unavailable — recovery needs no restart.
  #networkTailscale: ShowcaseProviderCapability = Object.freeze({
    id: "network.tailscale",
    status: "unavailable" as const,
    reason: "The tailnet has not been probed yet.",
  });
  #disposed = false;

  constructor(readonly client: ExomuxClientPort) {}

  get capabilities(): readonly ShowcaseProviderCapability[] {
    return Object.freeze([...EXOMUX_STATIC_CAPABILITIES, this.#networkTailscale]);
  }

  setNetworkCapability(status: ShowcaseProviderCapability["status"], reason: string): void {
    this.#networkTailscale = Object.freeze({ id: "network.tailscale", status, reason });
  }

  activate(_context: ShowcaseProviderActivationContext): ShowcaseProviderActivationResult {
    if (this.#disposed || !this.client.connected) return { status: "degraded", message: "Client is disconnected." };
    return { status: "ready" };
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    await this.client.dispose();
  }
}

let nextGraphicsRelayIndex = 0;

function createTerminalRuntime(
  summary: ExomuxSessionSummary,
  graphicsPassthrough: boolean,
  onSizeQuery?: (sessionId: string, kind: 14 | 16 | 18) => void,
  onCursorQuery?: (sessionId: string, row: number, column: number) => void,
  onReply?: (sessionId: string, data: string) => void,
  queryColors?: (sessionId: string) => TerminalScreenColorReport | undefined,
  onClipboardWrite?: (sessionId: string, write: TerminalClipboardWrite) => void,
): ExomuxTerminalRuntime {
  // A disjoint host-id block per relay, so two sessions both calling their
  // image `i=1` cannot collide at the host. The base skips low ids that the
  // host application itself might use.
  const relay = graphicsPassthrough
    ? new KittyPassthroughRelay({ imageIdBase: 0x0100_0000 + (nextGraphicsRelayIndex++ % 512) * 65_536 })
    : undefined;
  const pendingGraphics: KittyRelayEmission[] = [];
  const screen = new TerminalScreenController({
    columns: summary.columns,
    rows: summary.rows,
    scrollbackLimit: 2_000,
    ...(onSizeQuery ? { onWindowSizeQuery: (kind) => onSizeQuery(summary.id, kind) } : {}),
    ...(onCursorQuery ? { onCursorPositionQuery: (row, column) => onCursorQuery(summary.id, row, column) } : {}),
    ...(onReply ? { onReply: (data) => onReply(summary.id, data) } : {}),
    ...(queryColors ? { queryColors: () => queryColors(summary.id) } : {}),
    ...(onClipboardWrite ? { onClipboardWrite: (write) => onClipboardWrite(summary.id, write) } : {}),
    identity: { name: "exomux" },
    ...(relay
      ? {
        onKittyGraphics: (data, cursor) => {
          // Bounded: a stalled flush must not hold every frame an app ever
          // streamed. Only between chains — the host is mid-reassembly of an
          // open chain's chunks, and a gap desyncs everything after it — and
          // old emissions are droppable because the app repaints.
          if (pendingGraphics.length > 512 && !relay.chainOpen) pendingGraphics.length = 0;
          pendingGraphics.push(...relay.ingest(data, cursor));
        },
      }
      : {}),
  });
  const renderRevision = new Signal(0);
  const syncOutputRef: { current?: TerminalSynchronizedOutputController } = {};
  const scrollback = new TerminalScrollbackController({
    screen,
    viewportRows: summary.rows,
    resizeAnchor: "center",
    isOutputHeld: () => syncOutputRef.current?.snapshot !== undefined,
  });
  const syncOutput = new TerminalSynchronizedOutputController({
    screen,
    timeoutMs: 3_000,
    maxHoldMs: 15_000,
    clearBurstQuietMs: 800,
    captureRows: () => {
      const vp = scrollback.inspectViewport();
      return vp.mode === "copy" ? screen.cellRowsRange(vp.offset, vp.viewportRows) : screen.cellRows();
    },
    onTimeout: () => {
      renderRevision.value += 1;
    },
  });
  syncOutputRef.current = syncOutput;
  return {
    sessionId: summary.id,
    screen,
    graphics: relay,
    pendingGraphics,
    scrollback,
    selection: new TerminalSelectionController(),
    summary: new Signal(summary),
    attached: new Signal(false),
    renderRevision,
    warning: new Signal<string | undefined>(undefined),
    outputTaps: new Set(),
    hostTitle: summary.title,
    lastSequence: 0,
    attachGeneration: 0,
    requestedColumns: summary.columns,
    requestedRows: summary.rows,
    sizeClaimed: false,
    syncOutput,
  };
}

function disposeTerminalRuntime(runtime: ExomuxTerminalRuntime): void {
  runtime.syncOutput.dispose();
  runtime.summary.dispose();
  runtime.attached.dispose();
  runtime.renderRevision.dispose();
  runtime.warning.dispose();
}

function isScreenBlank(screen: TerminalScreenController): boolean {
  for (const row of screen.textRows()) {
    if (row.trim().length > 0) return false;
  }
  return true;
}

function normalizeSessionList(input: readonly ExomuxSessionSummary[]): readonly ExomuxSessionSummary[] {
  if (!Array.isArray(input) || input.length > EXOMUX_MAX_SESSIONS) {
    throw new TypeError("Invalid Exomux session inventory.");
  }
  const seen = new Set<string>();
  return input.map((session) => {
    const normalized = normalizeSession(session);
    if (seen.has(normalized.id)) throw new TypeError("Duplicate Exomux session id.");
    seen.add(normalized.id);
    return normalized;
  });
}

function normalizeSession(session: ExomuxSessionSummary): ExomuxSessionSummary {
  if (!session || typeof session !== "object" || !isExomuxSessionId(session.id)) {
    throw new TypeError("Invalid Exomux session.");
  }
  const status = session.status === "running" || session.status === "exited" || session.status === "failed"
    ? session.status
    : session.running
    ? "running"
    : "failed";
  const title = boundedText(session.title, "terminal", 160);
  const commandLine = boundedText(session.commandLine, "shell", 8_192);
  const sequence = Number.isSafeInteger(session.sequence) && session.sequence >= 0 ? session.sequence : 0;
  const createdAt = finiteTime(session.createdAt);
  const updatedAt = Math.max(createdAt, finiteTime(session.updatedAt));
  return Object.freeze({
    id: session.id,
    title,
    commandLine,
    status,
    running: status === "running" && session.running !== false,
    columns: clampDimension(session.columns, 80, EXOMUX_MAX_COLUMNS),
    rows: clampDimension(session.rows, 24, EXOMUX_MAX_ROWS),
    sequence,
    createdAt,
    updatedAt,
    ...(Number.isSafeInteger(session.exitCode) ? { exitCode: session.exitCode } : {}),
  });
}

function boundedText(value: unknown, fallback: string, maximum: number): string {
  return typeof value === "string" && value.length > 0 && value.length <= maximum && !value.includes("\0")
    ? value
    : fallback;
}

function normalizeRuntimeTitle(value: string): string | undefined {
  let result = "";
  let pendingSpace = false;
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || /\s/u.test(char)) {
      pendingSpace = result.length > 0;
      continue;
    }
    if (pendingSpace && result.length < 160) result += " ";
    pendingSpace = false;
    if (result.length + char.length > 160) break;
    result += char;
  }
  const normalized = result.trim();
  return normalized || undefined;
}

function applicationCommandName(command: string): string {
  const title = normalizeRuntimeTitle(command);
  if (!title) return "terminal";
  return title.includes(" ") ? title : title.split(/[\\/]/).at(-1) ?? title;
}

function finiteTime(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/** Below this visible fraction a stranded floating window is re-centered rather than nudged. */
const EXOMUX_REFLOW_CENTER_THRESHOLD = 0.6;
/** Cell offset between successive re-centered windows, and how many before the cascade wraps. */
const EXOMUX_REFLOW_CASCADE_STEP = 2;
const EXOMUX_REFLOW_CASCADE_SPAN = 6;

/** Fraction of one floating window's area that is presently inside the viewport. */
function floatingVisibleFraction(rect: Rectangle, bounds: Rectangle): number {
  const area = Math.max(1, rect.width * rect.height);
  const overlapWidth = Math.max(
    0,
    Math.min(rect.column + rect.width, bounds.column + bounds.width) - Math.max(rect.column, bounds.column),
  );
  const overlapHeight = Math.max(
    0,
    Math.min(rect.row + rect.height, bounds.row + bounds.height) - Math.max(rect.row, bounds.row),
  );
  return (overlapWidth * overlapHeight) / area;
}

/** True when a floating rect already sits wholly inside the viewport at its current size. */
/** The host's "Terminal data exceeds the protocol quota" refusal, raised while it builds an attach replay. */
function isOversizedReplayRefusal(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "data-too-large";
}

function sameRectangle(left: Rectangle, right: Rectangle): boolean {
  return left.column === right.column && left.row === right.row && left.width === right.width &&
    left.height === right.height;
}

function floatingRectFitsIn(rect: Rectangle, bounds: Rectangle): boolean {
  return (
    rect.width <= bounds.width && rect.height <= bounds.height &&
    rect.column >= bounds.column && rect.row >= bounds.row &&
    rect.column + rect.width <= bounds.column + bounds.width &&
    rect.row + rect.height <= bounds.row + bounds.height
  );
}

/** Shrinks a floating rect to fit and nudges it fully on-screen, keeping its position otherwise. */
function nudgeFloatingRectIntoView(rect: Rectangle, bounds: Rectangle): Rectangle {
  const width = Math.max(1, Math.min(rect.width, bounds.width));
  const height = Math.max(1, Math.min(rect.height, bounds.height));
  return {
    column: clampValue(rect.column, bounds.column, bounds.column + bounds.width - width),
    row: clampValue(rect.row, bounds.row, bounds.row + bounds.height - height),
    width,
    height,
  };
}

/** Shrinks a floating rect to fit and centers it in the viewport, offset by a cascade index. */
function centerFloatingRect(rect: Rectangle, bounds: Rectangle, cascadeIndex: number): Rectangle {
  const width = Math.max(1, Math.min(rect.width, bounds.width));
  const height = Math.max(1, Math.min(rect.height, bounds.height));
  const cascade = (cascadeIndex % EXOMUX_REFLOW_CASCADE_SPAN) * EXOMUX_REFLOW_CASCADE_STEP;
  return {
    column: clampValue(
      bounds.column + Math.floor((bounds.width - width) / 2) + cascade,
      bounds.column,
      bounds.column + bounds.width - width,
    ),
    row: clampValue(
      bounds.row + Math.floor((bounds.height - height) / 2) + Math.trunc(cascade / 2),
      bounds.row,
      bounds.row + bounds.height - height,
    ),
    width,
    height,
  };
}

/** Clamps a value into an inclusive range, tolerating an inverted range. */
function clampValue(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(Math.max(low, high), value));
}

/** Integer-normalizes viewport bounds for reflow; undefined when unusable. */
function normalizeReflowBounds(bounds: Rectangle): Rectangle | undefined {
  const width = Math.floor(bounds.width);
  const height = Math.floor(bounds.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return undefined;
  return { column: Math.floor(bounds.column), row: Math.floor(bounds.row), width, height };
}

function clampDimension(value: unknown, fallback: number, maximum: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(1, Math.min(maximum, Math.floor(value)))
    : fallback;
}

function windowReconciliationApplied(result: WorkbenchWindowHostResult): boolean {
  return result.status === "applied" || result.status === "unchanged";
}

function yieldWindowMutationBoundary(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function defaultExomuxShell(): string {
  if (runtimeHost.build.os === "windows") return "powershell.exe";
  try {
    return runtimeHost.env.get("SHELL") || "/bin/sh";
  } catch {
    return "/bin/sh";
  }
}

/** Window ids from an untrusted shared-state payload. */
function sharedWindowIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
}
