// Copyright 2026 ubernaut. MIT license.

// Daemon-side terminal snapshot persistence, OS process-tree inspection,
// read-only SQLite session discovery, argv-only resume command construction,
// and layout.json session-ID remapping across cold restarts and reboots.

import { type AsyncStore, type RuntimeFile, type RuntimeFileInfo, runtimeHost } from "@ubernaut/exotui/runtime";
import {
  detectAgentSessionFromProcesses,
  type ExomuxAgentProbeContext,
  type ExomuxAgentProbeDirEntry,
  type ExomuxCustomAgentProvider,
  type ExomuxPersistedAgentSession,
  type ExomuxProcessNode,
} from "./agent_providers.ts";
import type { ExomuxClientPort, ExomuxSpawnOptions } from "./model.ts";

/** Current on-disk schema version for persisted terminal snapshots. */
export const EXOMUX_PERSISTED_TERMINALS_SCHEMA_VERSION = 1 as const;

const MAX_PERSISTED_TERMINALS = 64;
const MAX_PERSISTED_ARGS = 128;
const MAX_SCREEN_SNAPSHOT_BYTES = 32 * 1024;
const MAX_DESCENDANTS_PER_PTY = 64;
const MAX_FDS_PER_PROCESS = 256;
const MAX_SAFE_PATH_BYTES = 4096;

/** Reason a terminal snapshot was captured. */
export type ExomuxSnapshotReason = "periodic" | "lifecycle" | "shutdown";

/** One persisted terminal entry inside `terminals.json`. */
export interface ExomuxPersistedTerminal {
  readonly sessionId: string;
  readonly title: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly initialCwd?: string;
  readonly cwd: string;
  readonly columns: number;
  readonly rows: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly running: boolean;
  /** Original SSH invocation when the terminal was launched as an SSH session. */
  readonly sshCommand?: readonly string[];
  /** Detected interactive agent session, when one was running inside the PTY. */
  readonly agent?: ExomuxPersistedAgentSession;
  /** Bounded ANSI screen snapshot for optional display/context metadata. */
  readonly screenSnapshot?: string;
}

/** Root structure persisted to `<stateDir>/terminals.json`. */
export interface ExomuxPersistedTerminalsSnapshot {
  readonly schemaVersion: typeof EXOMUX_PERSISTED_TERMINALS_SCHEMA_VERSION;
  readonly savedAt: number;
  readonly hostId: string;
  readonly reason: ExomuxSnapshotReason;
  readonly terminals: readonly ExomuxPersistedTerminal[];
}

/** Live session metadata supplied by the daemon to build one persisted snapshot. */
export interface ExomuxInspectableSession {
  readonly sessionId: string;
  readonly title: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly initialCwd?: string;
  readonly screenCwd?: string;
  readonly columns: number;
  readonly rows: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly running: boolean;
  readonly leaderPid?: number;
  readonly screenSnapshot?: string;
}

/** Result of restoring persisted terminals into a freshly launched host. */
export interface ExomuxRestoreResult {
  readonly restoredCount: number;
  readonly skippedCount: number;
  readonly resumedAgents: readonly string[];
  readonly idMap: Readonly<Record<string, string>>;
  readonly statusMessage?: string;
}

const RESUME_WRAPPER_SCRIPT = [
  'printf "\\033[2m[exomux] resuming %s session...\\033[0m\\r\\n" "$EXOMUX_RESTORE_PROVIDER"',
  '"$@"',
  "_exomux_status=$?",
  'if [ "$_exomux_status" -ne 0 ]; then',
  '  printf "\\033[33m[exomux] %s resume exited (%d) — starting shell\\033[0m\\r\\n" "$EXOMUX_RESTORE_PROVIDER" "$_exomux_status"',
  "fi",
  'exec "${EXOMUX_RESTORE_SHELL:-/bin/sh}"',
].join("\n");

const SSH_WRAPPER_SCRIPT = [
  '"$@"',
  "_exomux_status=$?",
  'if [ "$_exomux_status" -ne 0 ]; then',
  '  printf "\\033[33m[exomux] ssh exited (%d) — starting shell\\033[0m\\r\\n" "$_exomux_status"',
  "fi",
  'exec "${EXOMUX_RESTORE_SHELL:-/bin/sh}"',
].join("\n");

/** Resolves the `terminals.json` path sitting beside a session's `host.json` descriptor. */
export function resolveExomuxTerminalsPath(descriptorPath: string): string {
  const index = Math.max(descriptorPath.lastIndexOf("/"), descriptorPath.lastIndexOf("\\"));
  const dir = index <= 0 ? "." : descriptorPath.slice(0, index);
  const separator = runtimeHost.build.os === "windows" ? "\\" : "/";
  return `${dir.replace(/[\\/]+$/g, "")}${separator}terminals.json`;
}

/** Returns true if `command` and `args` represent Exomux's own resume wrapper script. */
export function isExomuxResumeWrapper(command: string, args: readonly string[]): boolean {
  const base = pathBaseName(command).toLowerCase();
  return (base === "sh" || base === "bash" || base === "dash") &&
    args[0] === "-c" &&
    args[2] === "exomux-resume";
}

/** Returns the default interactive shell for this host OS. */
export function defaultExomuxRestoreShell(): string {
  if (runtimeHost.build.os === "windows") {
    return runtimeHost.env.get("COMSPEC") || "cmd.exe";
  }
  const envShell = runtimeHost.env.get("SHELL");
  if (envShell && envShell.startsWith("/") && isExistingExecutableOrFile(envShell)) return envShell;
  return "/bin/sh";
}

/** Reads a persisted `terminals.json` snapshot, falling back to `.bak` when corrupt. */
export async function readExomuxTerminalsSnapshot(
  path: string,
): Promise<ExomuxPersistedTerminalsSnapshot | undefined> {
  for (const candidate of [path, `${path}.bak`]) {
    const text = await runtimeHost.readTextFile(candidate).catch(() => undefined);
    if (!text) continue;
    try {
      const parsed = normalizePersistedTerminalsSnapshot(JSON.parse(text));
      if (parsed) return parsed;
    } catch {
      // Try backup when primary file is corrupt or partially written.
    }
  }
  return undefined;
}

/** Atomically writes a private `0600` snapshot with a `.bak` copy of the prior file. */
export async function writeExomuxTerminalsSnapshot(
  path: string,
  snapshot: ExomuxPersistedTerminalsSnapshot,
): Promise<void> {
  const normalized = normalizePersistedTerminalsSnapshot(snapshot);
  if (!normalized) return;
  const dir = pathDirName(path);
  await runtimeHost.mkdir(dir, { recursive: true, mode: 0o700 });
  const encoded = `${JSON.stringify(normalized, null, 2)}\n`;
  const tempPath = `${path}.tmp-${crypto.randomUUID()}`;
  const backupPath = `${path}.bak`;
  let file: RuntimeFile | undefined;
  try {
    file = await runtimeHost.open(tempPath, { createNew: true, write: true, mode: 0o600 });
    const bytes = new TextEncoder().encode(encoded);
    let offset = 0;
    while (offset < bytes.byteLength) {
      const written = await file.write(bytes.subarray(offset));
      if (written <= 0) throw new Error("Persisted terminals snapshot write stalled.");
      offset += written;
    }
    await file.sync();
    file.close();
    file = undefined;
    if (await regularFileExists(path)) {
      await runtimeHost.copyFile(path, backupPath).catch(() => undefined);
      if (runtimeHost.build.os !== "windows") {
        await runtimeHost.chmod(backupPath, 0o600).catch(() => undefined);
      }
    }
    await runtimeHost.rename(tempPath, path);
    if (runtimeHost.build.os !== "windows") {
      await runtimeHost.chmod(path, 0o600).catch(() => undefined);
    }
  } finally {
    file?.close();
    await runtimeHost.remove(tempPath).catch(() => undefined);
  }
}

/** Removes both `terminals.json` and its `.bak` backup when present. */
export async function removeExomuxTerminalsSnapshot(path: string): Promise<void> {
  await runtimeHost.remove(path).catch(() => undefined);
  await runtimeHost.remove(`${path}.bak`).catch(() => undefined);
}

/** Strictly normalizes any untrusted parsed snapshot JSON. */
export function normalizePersistedTerminalsSnapshot(value: unknown): ExomuxPersistedTerminalsSnapshot | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== EXOMUX_PERSISTED_TERMINALS_SCHEMA_VERSION) return undefined;
  if (typeof record.hostId !== "string" || record.hostId.length === 0 || record.hostId.length > 128) return undefined;
  if (typeof record.savedAt !== "number" || !Number.isFinite(record.savedAt) || record.savedAt < 0) return undefined;
  const reason: ExomuxSnapshotReason =
    record.reason === "periodic" || record.reason === "lifecycle" || record.reason === "shutdown"
      ? record.reason
      : "lifecycle";
  if (!Array.isArray(record.terminals)) return undefined;
  const terminals: ExomuxPersistedTerminal[] = [];
  for (const item of record.terminals) {
    if (terminals.length >= MAX_PERSISTED_TERMINALS) break;
    const terminal = normalizePersistedTerminal(item);
    if (terminal) terminals.push(terminal);
  }
  return Object.freeze({
    schemaVersion: EXOMUX_PERSISTED_TERMINALS_SCHEMA_VERSION,
    savedAt: Math.floor(record.savedAt),
    hostId: record.hostId,
    reason,
    terminals: Object.freeze(terminals),
  });
}

function normalizePersistedTerminal(value: unknown): ExomuxPersistedTerminal | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.sessionId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(record.sessionId)) {
    return undefined;
  }
  if (typeof record.command !== "string" || record.command.length === 0 || record.command.includes("\0")) {
    return undefined;
  }
  if (typeof record.cwd !== "string" || record.cwd.length > MAX_SAFE_PATH_BYTES || record.cwd.includes("\0")) {
    return undefined;
  }
  const args = safeStringArray(record.args, MAX_PERSISTED_ARGS);
  const sshCommand = Array.isArray(record.sshCommand) ? safeStringArray(record.sshCommand, 64) : undefined;
  const columns = positiveInt(record.columns, 80, 512);
  const rows = positiveInt(record.rows, 24, 256);
  const createdAt = typeof record.createdAt === "number" && Number.isFinite(record.createdAt)
    ? Math.max(0, Math.floor(record.createdAt))
    : 0;
  const updatedAt = typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt)
    ? Math.max(0, Math.floor(record.updatedAt))
    : createdAt;
  const title = typeof record.title === "string" && record.title.length > 0
    ? record.title.slice(0, 256)
    : pathBaseName(record.command);
  const initialCwd = typeof record.initialCwd === "string" && record.initialCwd.length > 0 &&
      record.initialCwd.length <= MAX_SAFE_PATH_BYTES && !record.initialCwd.includes("\0")
    ? record.initialCwd
    : undefined;
  const agent = normalizePersistedAgent(record.agent);
  const screenSnapshot = typeof record.screenSnapshot === "string" &&
      new TextEncoder().encode(record.screenSnapshot).byteLength <= MAX_SCREEN_SNAPSHOT_BYTES
    ? record.screenSnapshot
    : undefined;
  return Object.freeze({
    sessionId: record.sessionId,
    title,
    command: record.command.slice(0, 1024),
    args: Object.freeze(args),
    ...(initialCwd ? { initialCwd } : {}),
    cwd: record.cwd,
    columns,
    rows,
    createdAt,
    updatedAt,
    running: record.running !== false,
    ...(sshCommand && sshCommand.length > 0 ? { sshCommand: Object.freeze(sshCommand) } : {}),
    ...(agent ? { agent } : {}),
    ...(screenSnapshot ? { screenSnapshot } : {}),
  });
}

function normalizePersistedAgent(value: unknown): ExomuxPersistedAgentSession | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (
    typeof record.provider !== "string" || !/^[a-z][a-z0-9._-]{0,63}$/.test(record.provider) ||
    typeof record.binary !== "string" || record.binary.length === 0 || record.binary.includes("\0") ||
    typeof record.cwd !== "string" || record.cwd.includes("\0") ||
    !Array.isArray(record.resumeArgs)
  ) return undefined;
  const resumeArgs = safeStringArray(record.resumeArgs, 64);
  const originalArgv = Array.isArray(record.originalArgv) ? safeStringArray(record.originalArgv, 64) : undefined;
  const resolvedBinary = typeof record.resolvedBinary === "string" && record.resolvedBinary.length > 0 &&
      !record.resolvedBinary.includes("\0")
    ? record.resolvedBinary
    : undefined;
  const sessionId = typeof record.sessionId === "string" && record.sessionId.length > 0 &&
      !record.sessionId.includes("\0")
    ? record.sessionId.slice(0, 192)
    : undefined;
  const detectionSource = record.detectionSource === "argv" || record.detectionSource === "fd" ||
      record.detectionSource === "pid-file" || record.detectionSource === "tty-file" ||
      record.detectionSource === "db" || record.detectionSource === "fallback"
    ? record.detectionSource
    : "fallback";
  return Object.freeze({
    provider: record.provider,
    binary: record.binary.slice(0, 256),
    ...(resolvedBinary ? { resolvedBinary: resolvedBinary.slice(0, 1024) } : {}),
    ...(sessionId ? { sessionId } : {}),
    cwd: record.cwd.slice(0, MAX_SAFE_PATH_BYTES),
    resumeArgs: Object.freeze(resumeArgs),
    detectionSource,
    ...(originalArgv && originalArgv.length > 0 ? { originalArgv: Object.freeze(originalArgv) } : {}),
  });
}

/**
 * Computes a deterministic fingerprint over the snapshot's terminal entries
 * (ignoring `savedAt` and `reason`) so periodic ticks skip redundant disk writes.
 */
export function persistedTerminalsFingerprint(terminals: readonly ExomuxPersistedTerminal[]): string {
  return JSON.stringify(
    terminals.map((t) => ({
      sessionId: t.sessionId,
      title: t.title,
      command: t.command,
      args: t.args,
      initialCwd: t.initialCwd,
      cwd: t.cwd,
      columns: t.columns,
      rows: t.rows,
      running: t.running,
      sshCommand: t.sshCommand,
      agent: t.agent,
    })),
  );
}

/**
 * Queries a local SQLite database in strict read-only mode using the runtime's
 * built-in module (`node:sqlite` on Deno, `bun:sqlite` on Bun). Never throws.
 */
export async function queryReadOnlySqlite(
  dbPath: string,
  sql: string,
  params: readonly (string | number | null)[] = [],
): Promise<readonly Record<string, unknown>[]> {
  try {
    if (!await regularFileExists(dbPath)) return [];
    if (runtimeHost.runtime === "bun") {
      // Dynamic variable specifier keeps Deno/browser bundlers from resolving Bun built-ins.
      const moduleName = "bun:sqlite";
      const mod = await import(moduleName) as {
        Database: new (
          path: string,
          options?: { readonly?: boolean },
        ) => {
          query(queryText: string): { all(...args: readonly (string | number | null)[]): Record<string, unknown>[] };
          close(): void;
        };
      };
      const db = new mod.Database(dbPath, { readonly: true });
      try {
        return db.query(sql).all(...params);
      } finally {
        db.close();
      }
    }
    // Dynamic variable specifier keeps Bun/browser bundlers from resolving Deno-only node:sqlite.
    const moduleName = "node:sqlite";
    const mod = await import(moduleName) as {
      DatabaseSync: new (
        path: string,
        options?: { readOnly?: boolean },
      ) => {
        prepare(queryText: string): { all(...args: readonly (string | number | null)[]): Record<string, unknown>[] };
        close(): void;
      };
    };
    const db = new mod.DatabaseSync(dbPath, { readOnly: true });
    try {
      return db.prepare(sql).all(...params);
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

/** Default OS-backed probe context for agent metadata resolution. */
export function createDefaultAgentProbeContext(): ExomuxAgentProbeContext {
  const homeDir = runtimeHost.env.get("HOME") ?? runtimeHost.env.get("USERPROFILE");
  return {
    ...(homeDir ? { homeDir } : {}),
    readTextFile: async (path: string) => {
      try {
        return await runtimeHost.readTextFile(path);
      } catch {
        return undefined;
      }
    },
    readDir: async (path: string): Promise<readonly ExomuxAgentProbeDirEntry[]> => {
      const out: ExomuxAgentProbeDirEntry[] = [];
      try {
        for await (const entry of runtimeHost.readDir(path)) {
          if (!entry.isFile) continue;
          let mtimeMs: number | undefined;
          try {
            mtimeMs = (await runtimeHost.stat(`${path.replace(/\/+$/g, "")}/${entry.name}`)).mtime?.getTime();
          } catch {
            mtimeMs = undefined;
          }
          out.push({ name: entry.name, isFile: true, ...(mtimeMs !== undefined ? { mtimeMs } : {}) });
        }
      } catch {
        return [];
      }
      return out;
    },
    querySqlite: queryReadOnlySqlite,
  };
}

/**
 * Captures the persisted representation of one live daemon terminal session,
 * including its current working directory and any detected foreground agent.
 */
export async function capturePersistedTerminal(
  session: ExomuxInspectableSession,
  options: {
    readonly customProviders?: readonly ExomuxCustomAgentProvider[];
    readonly probeContext?: ExomuxAgentProbeContext;
    readonly readProcessTree?: (
      leaderPid: number,
    ) => Promise<readonly ExomuxProcessNode[]> | readonly ExomuxProcessNode[];
  } = {},
): Promise<ExomuxPersistedTerminal> {
  const readTree = options.readProcessTree ?? readOsProcessTree;
  const processes = session.leaderPid !== undefined ? await readTree(session.leaderPid) : [];
  const leader = session.leaderPid !== undefined ? processes.find((p) => p.pid === session.leaderPid) : processes[0];
  const fgGroup = leader?.foregroundProcessGroupId ?? -1;
  const fgProcess = fgGroup > 0 ? processes.find((p) => p.processGroupId === fgGroup) : undefined;
  const home = runtimeHost.env.get("HOME") ?? runtimeHost.env.get("USERPROFILE") ?? "";
  const cwd = fgProcess?.cwd ?? leader?.cwd ?? session.screenCwd ?? session.initialCwd ?? home;
  const agent = processes.length > 0
    ? await detectAgentSessionFromProcesses(processes, {
      leaderPid: session.leaderPid,
      fallbackCwd: cwd,
      customProviders: options.customProviders,
      context: options.probeContext ?? createDefaultAgentProbeContext(),
    })
    : undefined;

  // Recover the underlying shell when this PTY was originally started by a prior restore wrapper.
  let command = session.command;
  let args = session.args;
  if (isExomuxResumeWrapper(command, args)) {
    const restoredShell = leader?.env?.EXOMUX_RESTORE_SHELL;
    command = restoredShell && restoredShell.length > 0 ? restoredShell : defaultExomuxRestoreShell();
    args = [];
  }

  // Detect SSH sessions (e.g. opened from the Network panel or typed inside the pane).
  let sshCommand: readonly string[] | undefined;
  if (!agent) {
    if (pathBaseName(command).toLowerCase() === "ssh") {
      sshCommand = [command, ...args];
    } else if (fgProcess && pathBaseName(fgProcess.argv[0] ?? fgProcess.comm).toLowerCase() === "ssh") {
      sshCommand = fgProcess.argv;
    }
  }

  const screenSnapshot = session.screenSnapshot &&
      new TextEncoder().encode(session.screenSnapshot).byteLength <= MAX_SCREEN_SNAPSHOT_BYTES
    ? session.screenSnapshot
    : undefined;

  return Object.freeze({
    sessionId: session.sessionId,
    title: session.title.slice(0, 256),
    command,
    args: Object.freeze([...args]),
    ...(session.initialCwd ? { initialCwd: session.initialCwd } : {}),
    cwd,
    columns: session.columns,
    rows: session.rows,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    running: session.running,
    ...(sshCommand && sshCommand.length > 0 ? { sshCommand: Object.freeze([...sshCommand]) } : {}),
    ...(agent ? { agent } : {}),
    ...(screenSnapshot ? { screenSnapshot } : {}),
  });
}

/**
 * Reads the descendant process tree of `leaderPid` using Linux `/proc` (fast,
 * bounded, zero subprocesses) or a bounded `ps` fallback on non-Linux hosts.
 */
export async function readOsProcessTree(leaderPid: number): Promise<readonly ExomuxProcessNode[]> {
  if (!Number.isSafeInteger(leaderPid) || leaderPid <= 0) return [];
  if (runtimeHost.build.os === "linux") return readLinuxProcessTree(leaderPid);
  return await readPosixPsProcessTree(leaderPid);
}

function readLinuxProcessTree(leaderPid: number): readonly ExomuxProcessNode[] {
  const result: ExomuxProcessNode[] = [];
  const queue: number[] = [leaderPid];
  const visited = new Set<number>();
  while (queue.length > 0 && result.length < MAX_DESCENDANTS_PER_PTY) {
    const pid = queue.shift()!;
    if (visited.has(pid)) continue;
    visited.add(pid);
    const node = readLinuxProcessNode(pid);
    if (!node) continue;
    result.push(node);
    const children = readLinuxDirectChildren(pid);
    for (const childPid of children) {
      if (!visited.has(childPid) && queue.length + result.length < MAX_DESCENDANTS_PER_PTY) {
        queue.push(childPid);
      }
    }
  }
  return result;
}

function readLinuxDirectChildren(pid: number): number[] {
  const children = new Set<number>();
  try {
    for (const task of runtimeHost.readDirSync(`/proc/${pid}/task`)) {
      if (!/^\d+$/.test(task.name)) continue;
      try {
        const text = runtimeHost.readTextFileSync(`/proc/${pid}/task/${task.name}/children`).trim();
        if (!text) continue;
        for (const token of text.split(/\s+/)) {
          const child = Number(token);
          if (Number.isSafeInteger(child) && child > 0) children.add(child);
        }
      } catch {
        // Task exited mid-scan.
      }
    }
  } catch {
    // Process exited mid-scan.
  }
  return [...children];
}

function readLinuxProcessNode(pid: number): ExomuxProcessNode | undefined {
  let statText: string;
  try {
    statText = runtimeHost.readTextFileSync(`/proc/${pid}/stat`);
  } catch {
    return undefined;
  }
  const open = statText.indexOf("(");
  const close = statText.lastIndexOf(") ");
  if (open <= 0 || close <= open) return undefined;
  const fields = statText.slice(close + 2).trim().split(/\s+/);
  if (fields.length < 20) return undefined;
  const parentPid = Number(fields[1]);
  const processGroupId = Number(fields[2]);
  const sessionId = Number(fields[3]);
  const foregroundProcessGroupId = Number(fields[5]);

  let comm = statText.slice(open + 1, close);
  try {
    comm = runtimeHost.readTextFileSync(`/proc/${pid}/comm`).trim() || comm;
  } catch {
    // Use stat comm.
  }

  let argv: string[] = [];
  try {
    const raw = runtimeHost.readFileSync(`/proc/${pid}/cmdline`);
    argv = new TextDecoder().decode(raw).split("\0").filter((part) => part.length > 0);
  } catch {
    argv = [];
  }

  let cwd: string | undefined;
  try {
    cwd = runtimeHost.readLinkSync(`/proc/${pid}/cwd`);
  } catch {
    cwd = undefined;
  }

  let exe: string | undefined;
  try {
    const target = runtimeHost.readLinkSync(`/proc/${pid}/exe`);
    exe = target.endsWith(" (deleted)") ? undefined : target;
  } catch {
    exe = undefined;
  }

  const openFiles: string[] = [];
  let ttyPath: string | undefined;
  try {
    let count = 0;
    for (const entry of runtimeHost.readDirSync(`/proc/${pid}/fd`)) {
      if (count++ >= MAX_FDS_PER_PROCESS) break;
      try {
        const target = runtimeHost.readLinkSync(`/proc/${pid}/fd/${entry.name}`);
        if (!ttyPath && /^\/dev\/pts\/\d+$/.test(target)) ttyPath = target;
        if (
          target.includes("/presence/") ||
          target.includes("/conversations/") ||
          target.includes("/rollout-") ||
          target.includes("/thread-writer-locks/") ||
          target.includes("/.claude/projects/") ||
          target.includes("/.grok/sessions/") ||
          target.includes("/.hermes/terminal-sessions/")
        ) {
          openFiles.push(target);
        }
      } catch {
        // FD closed during scan.
      }
    }
  } catch {
    // Unreadable fd dir.
  }

  let env: Record<string, string> | undefined;
  try {
    const rawEnv = runtimeHost.readFileSync(`/proc/${pid}/environ`);
    const decoded = new TextDecoder().decode(rawEnv);
    for (const entry of decoded.split("\0")) {
      if (entry.startsWith("EXOMUX_RESTORE_SHELL=")) {
        env = { EXOMUX_RESTORE_SHELL: entry.slice("EXOMUX_RESTORE_SHELL=".length) };
        break;
      }
    }
  } catch {
    env = undefined;
  }

  return {
    pid,
    parentPid,
    processGroupId,
    sessionId,
    foregroundProcessGroupId,
    comm,
    argv,
    ...(cwd ? { cwd } : {}),
    ...(exe ? { exe } : {}),
    ...(openFiles.length > 0 ? { openFiles } : {}),
    ...(ttyPath ? { ttyPath } : {}),
    ...(env ? { env } : {}),
  };
}

async function readPosixPsProcessTree(leaderPid: number): Promise<readonly ExomuxProcessNode[]> {
  try {
    const out = await new runtimeHost.Command("ps", {
      args: ["-eo", "pid=,ppid=,pgid=,tpgid=,comm=,args="],
      stdin: "null",
      stdout: "piped",
      stderr: "null",
      signal: AbortSignal.timeout(1_500),
    }).output();
    if (!out.success) return [];
    const text = new TextDecoder().decode(out.stdout);
    const parsed: ExomuxProcessNode[] = [];
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s*(.*)$/.exec(line);
      if (!match) continue;
      const pid = Number(match[1]);
      const parentPid = Number(match[2]);
      const processGroupId = Number(match[3]);
      const foregroundProcessGroupId = Number(match[4]);
      const comm = match[5]!;
      const argsLine = match[6]?.trim() ?? "";
      parsed.push({
        pid,
        parentPid,
        processGroupId,
        sessionId: processGroupId,
        foregroundProcessGroupId,
        comm,
        argv: argsLine ? argsLine.split(/\s+/) : [comm],
      });
    }
    const byParent = new Map<number, ExomuxProcessNode[]>();
    for (const node of parsed) {
      const list = byParent.get(node.parentPid) ?? [];
      list.push(node);
      byParent.set(node.parentPid, list);
    }
    const result: ExomuxProcessNode[] = [];
    const queue = parsed.filter((node) => node.pid === leaderPid);
    const visited = new Set<number>();
    while (queue.length > 0 && result.length < MAX_DESCENDANTS_PER_PTY) {
      const node = queue.shift()!;
      if (visited.has(node.pid)) continue;
      visited.add(node.pid);
      result.push(node);
      for (const child of byParent.get(node.pid) ?? []) {
        if (!visited.has(child.pid)) queue.push(child);
      }
    }
    return result;
  } catch {
    return [];
  }
}

/**
 * Builds `ExomuxSpawnOptions` to restore one persisted terminal into a fresh host.
 * Agents and SSH commands run inside an argv-only POSIX wrapper that drops into
 * the user's interactive shell cleanly on exit or failure.
 */
export function buildExomuxRestoreSpawnOptions(
  saved: ExomuxPersistedTerminal,
  options: {
    readonly autoResumeAgents?: boolean;
    readonly defaultShell?: string;
    readonly pathExists?: (path: string) => boolean;
    readonly isDirectory?: (path: string) => boolean;
  } = {},
): ExomuxSpawnOptions {
  const autoResumeAgents = options.autoResumeAgents ?? true;
  const fallbackShell = options.defaultShell ?? defaultExomuxRestoreShell();
  const dirExists = options.isDirectory ?? isExistingDirectory;
  const fileExists = options.pathExists ?? isExistingExecutableOrFile;
  const home = runtimeHost.env.get("HOME") ?? runtimeHost.env.get("USERPROFILE");

  const resolvedCwd = saved.cwd && dirExists(saved.cwd)
    ? saved.cwd
    : saved.initialCwd && dirExists(saved.initialCwd)
    ? saved.initialCwd
    : home && dirExists(home)
    ? home
    : undefined;

  if (saved.agent && autoResumeAgents && runtimeHost.build.os !== "windows") {
    const executable = saved.agent.resolvedBinary && fileExists(saved.agent.resolvedBinary)
      ? saved.agent.resolvedBinary
      : saved.agent.binary;
    return {
      command: "/bin/sh",
      args: ["-c", RESUME_WRAPPER_SCRIPT, "exomux-resume", executable, ...saved.agent.resumeArgs],
      ...(resolvedCwd ? { cwd: resolvedCwd } : {}),
      columns: saved.columns,
      rows: saved.rows,
      title: saved.title,
      env: {
        EXOMUX_RESTORE_SHELL: fallbackShell,
        EXOMUX_RESTORE_PROVIDER: saved.agent.provider,
        EXOMUX_RESTORE_SESSION: saved.agent.sessionId ?? "",
      },
    };
  }

  if (saved.sshCommand && saved.sshCommand.length > 0 && runtimeHost.build.os !== "windows") {
    return {
      command: "/bin/sh",
      args: ["-c", SSH_WRAPPER_SCRIPT, "exomux-resume", ...saved.sshCommand],
      ...(resolvedCwd ? { cwd: resolvedCwd } : {}),
      columns: saved.columns,
      rows: saved.rows,
      title: saved.title,
      env: {
        EXOMUX_RESTORE_SHELL: fallbackShell,
        EXOMUX_RESTORE_PROVIDER: "ssh",
        EXOMUX_RESTORE_SESSION: "",
      },
    };
  }

  const command = isExomuxResumeWrapper(saved.command, saved.args) ? fallbackShell : saved.command;
  const args = isExomuxResumeWrapper(saved.command, saved.args) ? [] : [...saved.args];
  return {
    command,
    ...(args.length > 0 ? { args } : {}),
    ...(resolvedCwd ? { cwd: resolvedCwd } : {}),
    columns: saved.columns,
    rows: saved.rows,
    title: saved.title,
  };
}

/**
 * Rewrites persisted `layout.json` session and terminal window identifiers from
 * old daemon session ids to newly spawned session ids while pruning unmapped
 * terminal leaves from the binary split tree so `ShowcaseKernel` validates cleanly.
 */
export function remapExomuxLayoutSessionIds(
  raw: unknown,
  idMap: Readonly<Record<string, string>>,
): unknown {
  const isString = typeof raw === "string";
  let parsed: unknown;
  try {
    parsed = isString ? JSON.parse(raw) : structuredClone(raw);
  } catch {
    return raw;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return raw;
  const session = parsed as Record<string, unknown>;

  const remapWindowId = (id: string): string | undefined => {
    if (!id.startsWith("terminal-")) return id;
    const oldSessionId = id.slice("terminal-".length);
    const nextSessionId = idMap[oldSessionId];
    return nextSessionId ? `terminal-${nextSessionId}` : undefined;
  };
  const remapPaneId = (id: string): string | undefined => {
    if (!id.startsWith("pane-terminal-")) return id;
    const oldSessionId = id.slice("pane-terminal-".length);
    const nextSessionId = idMap[oldSessionId];
    return nextSessionId ? `pane-terminal-${nextSessionId}` : undefined;
  };

  // 1. Remap and prune workspace.layout binary split tree.
  const workspace = asPlainObject(session.workspace);
  const layout = workspace ? asPlainObject(workspace.layout) : undefined;
  if (layout) {
    if (layout.root !== undefined) {
      const pruned = remapLayoutNode(layout.root, remapWindowId, remapPaneId);
      if (pruned) layout.root = pruned;
      else delete layout.root;
    }
    if (typeof layout.activePaneId === "string") {
      const nextPane = remapPaneId(layout.activePaneId);
      if (nextPane) layout.activePaneId = nextPane;
      else delete layout.activePaneId;
    }
  }

  // 2. Remap windowing IDs, placements, focus order, and maximized/active window.
  const windowing = asPlainObject(session.windowing);
  if (windowing) {
    for (const key of ["windowIds", "minimizedWindowIds", "closedWindowIds", "focusOrderWindowIds"] as const) {
      if (Array.isArray(windowing[key])) {
        const mapped: string[] = [];
        for (const item of windowing[key] as unknown[]) {
          if (typeof item !== "string") continue;
          const next = remapWindowId(item);
          if (next && !mapped.includes(next)) mapped.push(next);
        }
        windowing[key] = mapped;
      }
    }
    if (typeof windowing.activeWindowId === "string") {
      const next = remapWindowId(windowing.activeWindowId);
      if (next) windowing.activeWindowId = next;
      else delete windowing.activeWindowId;
    }
    if (typeof windowing.maximizedWindowId === "string") {
      const next = remapWindowId(windowing.maximizedWindowId);
      if (next) windowing.maximizedWindowId = next;
      else delete windowing.maximizedWindowId;
    }
    if (Array.isArray(windowing.placements)) {
      const nextPlacements: Record<string, unknown>[] = [];
      for (const item of windowing.placements) {
        const placement = asPlainObject(item);
        if (!placement || typeof placement.id !== "string") continue;
        const nextId = remapWindowId(placement.id);
        if (!nextId) continue;
        const snapTarget = asPlainObject(placement.snapTarget);
        const nextPlacement: Record<string, unknown> = { ...placement, id: nextId };
        if (snapTarget && typeof snapTarget.windowId === "string") {
          const nextTarget = remapWindowId(snapTarget.windowId);
          if (nextTarget) nextPlacement.snapTarget = { ...snapTarget, windowId: nextTarget };
          else delete nextPlacement.snapTarget;
        }
        nextPlacements.push(nextPlacement);
      }
      windowing.placements = nextPlacements;
    }
    if (Array.isArray(windowing.modals)) {
      windowing.modals = (windowing.modals as unknown[]).filter((item) => {
        const modal = asPlainObject(item);
        if (!modal || typeof modal.id !== "string") return false;
        return remapWindowId(modal.id) !== undefined;
      });
    }
  }

  // 3. Remap appState activeSessionId, sessionHosts, and windowSettings.
  const appState = asPlainObject(session.appState);
  if (appState) {
    if (typeof appState.activeSessionId === "string") {
      const next = idMap[appState.activeSessionId];
      if (next) appState.activeSessionId = next;
      else delete appState.activeSessionId;
    }
    for (const mapKey of ["sessionHosts", "windowSettings"] as const) {
      const mapObj = asPlainObject(appState[mapKey]);
      if (!mapObj) continue;
      const nextMap: Record<string, unknown> = {};
      for (const [oldId, value] of Object.entries(mapObj)) {
        const nextId = idMap[oldId];
        if (nextId) nextMap[nextId] = value;
      }
      appState[mapKey] = nextMap;
    }
  }

  return isString ? JSON.stringify(session) : session;
}

function remapLayoutNode(
  node: unknown,
  remapWindowId: (id: string) => string | undefined,
  remapPaneId: (id: string) => string | undefined,
): Record<string, unknown> | undefined {
  const obj = asPlainObject(node);
  if (!obj) return undefined;
  if (obj.kind === "pane") {
    if (typeof obj.windowId !== "string" || typeof obj.id !== "string") return undefined;
    const nextWindowId = remapWindowId(obj.windowId);
    if (!nextWindowId) return undefined;
    const nextPaneId = remapPaneId(obj.id) ?? obj.id;
    return { ...obj, id: nextPaneId, windowId: nextWindowId };
  }
  if (obj.kind === "split") {
    const first = remapLayoutNode(obj.first, remapWindowId, remapPaneId);
    const second = remapLayoutNode(obj.second, remapWindowId, remapPaneId);
    if (first && second) return { ...obj, first, second };
    return first ?? second;
  }
  return undefined;
}

/**
 * Restores saved terminals from `terminals.json` into a freshly started host
 * and remaps the stored `layout.json` session IDs before the controller mounts.
 */
export async function restorePersistedExomuxTerminals(options: {
  readonly terminalsPath: string;
  readonly client: Pick<ExomuxClientPort, "spawn">;
  readonly store?: AsyncStore<unknown>;
  readonly storageKey?: string;
  readonly autoResumeAgents?: boolean;
  readonly defaultShell?: string;
  readonly pathExists?: (path: string) => boolean;
  readonly isDirectory?: (path: string) => boolean;
}): Promise<ExomuxRestoreResult> {
  const snapshot = await readExomuxTerminalsSnapshot(options.terminalsPath);
  if (!snapshot || snapshot.terminals.length === 0) {
    return { restoredCount: 0, skippedCount: 0, resumedAgents: [], idMap: {} };
  }
  const idMap: Record<string, string> = {};
  const resumedAgents: string[] = [];
  let restoredCount = 0;
  let skippedCount = 0;

  for (const saved of snapshot.terminals) {
    const spawnOptions = buildExomuxRestoreSpawnOptions(saved, {
      autoResumeAgents: options.autoResumeAgents,
      defaultShell: options.defaultShell,
      pathExists: options.pathExists,
      isDirectory: options.isDirectory,
    });
    try {
      const spawned = await options.client.spawn(spawnOptions);
      idMap[saved.sessionId] = spawned.id;
      restoredCount += 1;
      if (saved.agent && (options.autoResumeAgents ?? true)) {
        resumedAgents.push(saved.agent.provider);
      }
    } catch {
      skippedCount += 1;
    }
  }

  if (restoredCount > 0 && options.store && options.storageKey) {
    try {
      const existing = await options.store.get(options.storageKey);
      if (existing !== undefined) {
        const remapped = remapExomuxLayoutSessionIds(existing, idMap);
        await options.store.set(options.storageKey, remapped);
      }
    } catch {
      // Layout remap failure must not prevent attaching to the restored terminals.
    }
  }

  let statusMessage: string | undefined;
  if (restoredCount > 0) {
    const termWord = restoredCount === 1 ? "terminal" : "terminals";
    if (resumedAgents.length > 0) {
      const unique = [...new Set(resumedAgents)];
      const agentWord = resumedAgents.length === 1 ? "agent" : "agents";
      statusMessage = `Restored ${restoredCount} ${termWord} (${resumedAgents.length} ${agentWord} resumed: ${
        unique.join(", ")
      })`;
    } else {
      statusMessage = `Restored ${restoredCount} ${termWord}`;
    }
    if (skippedCount > 0) statusMessage += ` · ${skippedCount} skipped`;
  }

  return {
    restoredCount,
    skippedCount,
    resumedAgents,
    idMap,
    ...(statusMessage ? { statusMessage } : {}),
  };
}

function asPlainObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function safeStringArray(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.includes("\0") || item.length > MAX_SAFE_PATH_BYTES) continue;
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

function positiveInt(value: unknown, fallback: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(max, Math.floor(value)));
}

function pathDirName(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index <= 0 ? "." : path.slice(0, index);
}

function pathBaseName(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index < 0 ? path : path.slice(index + 1);
}

async function regularFileExists(path: string): Promise<boolean> {
  try {
    const info: RuntimeFileInfo = await runtimeHost.lstat(path);
    return info.isFile && !info.isSymlink;
  } catch {
    return false;
  }
}

function isExistingDirectory(path: string): boolean {
  try {
    return runtimeHost.statSync(path).isDirectory;
  } catch {
    return false;
  }
}

function isExistingExecutableOrFile(path: string): boolean {
  try {
    return runtimeHost.statSync(path).isFile;
  } catch {
    return false;
  }
}
