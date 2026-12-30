// Copyright 2026 ubernaut. MIT license.

// Pure, injectable multi-provider agent detector and resume-command builder.
// Inspects a PTY's process tree, open file descriptors, provider metadata
// files, and optional read-only SQLite databases without spawning subagents
// or mutating any provider state.

/** One inspected OS process node from a PTY's descendant tree. */
export interface ExomuxProcessNode {
  readonly pid: number;
  readonly parentPid: number;
  readonly processGroupId: number;
  readonly sessionId: number;
  readonly foregroundProcessGroupId: number;
  readonly comm: string;
  readonly argv: readonly string[];
  readonly cwd?: string;
  readonly exe?: string;
  readonly openFiles?: readonly string[];
  readonly ttyPath?: string;
  /** Optional captured environment entries (used only for non-secret restore metadata like EXOMUX_RESTORE_SHELL). */
  readonly env?: Readonly<Record<string, string>>;
}

/** How the detector determined a provider's session id. */
export type ExomuxAgentDetectionSource = "argv" | "fd" | "pid-file" | "tty-file" | "db" | "fallback";

/** Persisted metadata describing an interactive agent session inside a terminal. */
export interface ExomuxPersistedAgentSession {
  readonly provider: string;
  readonly binary: string;
  readonly resolvedBinary?: string;
  readonly sessionId?: string;
  readonly cwd: string;
  readonly resumeArgs: readonly string[];
  readonly detectionSource: ExomuxAgentDetectionSource;
  readonly originalArgv?: readonly string[];
}

/** Declarative custom agent provider rule loaded from `exomux.json`. */
export interface ExomuxCustomAgentProvider {
  readonly id: string;
  readonly binaries: readonly string[];
  readonly resumeArgs: readonly string[];
  readonly sessionIdFlag?: string;
  readonly preserveFlags?: readonly string[];
}

/** Minimal directory entry returned by {@linkcode ExomuxAgentProbeContext.readDir}. */
export interface ExomuxAgentProbeDirEntry {
  readonly name: string;
  readonly isFile: boolean;
  readonly mtimeMs?: number;
}

/** Injectable read-only filesystem and SQLite hooks for deterministic tests. */
export interface ExomuxAgentProbeContext {
  readonly homeDir?: string;
  readonly readTextFile?: (path: string) => Promise<string | undefined>;
  readonly readDir?: (path: string) => Promise<readonly ExomuxAgentProbeDirEntry[]>;
  readonly querySqlite?: (
    dbPath: string,
    sql: string,
    params: readonly (string | number | null)[],
  ) => Promise<readonly Record<string, unknown>[]>;
}

const MAX_CUSTOM_PROVIDERS = 32;
const MAX_PROVIDER_FLAGS = 32;
const MAX_RESUME_ARGS = 64;
const MAX_SAFE_STRING = 512;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/;
const PROVIDER_ID_PATTERN = /^[a-z][a-z0-9._-]{0,63}$/;

const WRAPPER_BINARIES = new Set([
  "sh",
  "bash",
  "zsh",
  "fish",
  "dash",
  "ash",
  "ksh",
  "tcsh",
  "csh",
  "nu",
  "pwsh",
  "powershell",
  "env",
  "nohup",
  "nice",
  "stdbuf",
  "timeout",
  "sudo",
  "doas",
  "setsid",
  "script",
]);

interface BuiltInProviderSpec {
  readonly id: string;
  readonly binaries: readonly string[];
  /** Path fragments inside a node/python launcher argv[1] that identify this provider. */
  readonly launcherPatterns?: readonly RegExp[];
  /** Leading positional subcommands that represent non-interactive or daemon invocations. */
  readonly ignoredSubcommands: ReadonlySet<string>;
  /** Flags indicating non-interactive print/exec/quiet invocation. */
  readonly ignoredFlags: ReadonlySet<string>;
  /** Flags whose next argument is a value and must NOT be treated as a subcommand or copied blindly. */
  readonly valueFlags: ReadonlySet<string>;
  /** Boolean flags preserved on resume. */
  readonly preserveBoolFlags: ReadonlySet<string>;
  /** Value-taking flags preserved on resume. */
  readonly preserveValueFlags: ReadonlySet<string>;
  /** Flags whose value carries an explicit session id. */
  readonly sessionIdFlags: ReadonlySet<string>;
  /** Subcommand that accepts a positional session id (e.g. `codex resume <id>`). */
  readonly resumeSubcommand?: string;
  /** Resolve exact session id from FDs, metadata files, or read-only SQLite. */
  readonly resolveSession?: (
    proc: ExomuxProcessNode,
    cwd: string,
    context: ExomuxAgentProbeContext,
  ) => Promise<{ readonly sessionId: string; readonly source: ExomuxAgentDetectionSource } | undefined>;
  /** Build argv passed to the agent executable on restore. */
  readonly buildResumeArgs: (
    sessionId: string | undefined,
    preservedFlags: readonly string[],
    cwd: string,
  ) => readonly string[];
}

function baseName(value: string): string {
  const index = Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\"));
  return index < 0 ? value : value.slice(index + 1);
}

function joinPath(parent: string, child: string): string {
  return `${parent.replace(/\/+$/g, "")}/${child.replace(/^\/+/g, "")}`;
}

function sanitizeSessionId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("-") || !SESSION_TOKEN_PATTERN.test(trimmed)) return undefined;
  return trimmed;
}

function normalizeFlagSet(values: readonly string[]): ReadonlySet<string> {
  return new Set(values);
}

function safeParseJson(text: string | undefined): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Unwraps transparent command launchers (`env`, `node /.../claude`, `python3 -m hermes_cli`,
 * `/bin/sh -c ... exomux-resume <agent> ...`) to locate the effective executable and args.
 */
function unwrapInvocation(
  argv: readonly string[],
  customProviders: readonly ExomuxCustomAgentProvider[],
): { readonly binary: string; readonly args: readonly string[]; readonly resolvedBinary?: string } | undefined {
  if (argv.length === 0) return undefined;
  let index = 0;
  // Skip `env` prefix and VAR=val assignments.
  if (baseName(argv[0]!) === "env") {
    index = 1;
    while (index < argv.length) {
      const token = argv[index]!;
      if (token === "--") {
        index += 1;
        break;
      }
      if (token.startsWith("-") || (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token))) {
        index += 1;
        continue;
      }
      break;
    }
  }
  const head = argv[index];
  if (!head) return undefined;
  const headBase = baseName(head).toLowerCase();
  const rest = argv.slice(index + 1);

  // Skip our own wrapper script; the inner child is inspected directly in the process tree.
  if (headBase === "sh" || headBase === "bash" || headBase === "dash") {
    if (rest[0] === "-c" && rest[2] === "exomux-resume" && rest[3]) {
      return undefined;
    }
  }

  // Node/Bun/Deno/Python script launchers: inspect argv[1] when it matches a known provider.
  if (
    headBase === "node" || headBase === "bun" || headBase === "deno" ||
    /^python\d*(?:\.\d+)*$/.test(headBase)
  ) {
    if (headBase.startsWith("python") && rest[0] === "-m" && rest[1]) {
      const moduleName = rest[1].toLowerCase();
      if (moduleName === "hermes" || moduleName.startsWith("hermes_cli")) {
        return { binary: "hermes", args: rest.slice(2) };
      }
      if (moduleName === "aider" || moduleName.startsWith("aider.")) {
        return { binary: "aider", args: rest.slice(2) };
      }
    }
    const script = rest[0];
    if (script && !script.startsWith("-")) {
      const match = matchProviderByLauncher(script, customProviders);
      if (match) return { binary: match, args: rest.slice(1) };
    }
    return undefined;
  }

  const resolvedBinary = head.includes("/") ? head : undefined;
  return { binary: headBase, args: rest, ...(resolvedBinary ? { resolvedBinary } : {}) };
}

function matchProviderByLauncher(
  scriptPath: string,
  customProviders: readonly ExomuxCustomAgentProvider[],
): string | undefined {
  for (const spec of BUILT_IN_PROVIDERS) {
    if (spec.launcherPatterns?.some((pattern) => pattern.test(scriptPath))) {
      return spec.binaries[0];
    }
  }
  const scriptBase = baseName(scriptPath).toLowerCase();
  for (const custom of customProviders) {
    if (custom.binaries.some((binary) => scriptBase === binary.toLowerCase())) {
      return custom.binaries[0];
    }
  }
  return undefined;
}

/**
 * Extracts preserved flags, ignored check, and explicit session id from a provider's argv.
 */
function parseProviderArgv(
  spec: BuiltInProviderSpec,
  args: readonly string[],
): { readonly ignored: boolean; readonly sessionId?: string; readonly preservedFlags: readonly string[] } {
  const preserved: string[] = [];
  let sessionId: string | undefined;
  let seenFirstPositional = false;
  let inResumeSubcommand = false;

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]!;
    if (token === "--") break;

    if (!token.startsWith("-") || token === "-") {
      if (!seenFirstPositional) {
        seenFirstPositional = true;
        if (spec.ignoredSubcommands.has(token)) return { ignored: true, preservedFlags: [] };
        if (spec.resumeSubcommand && token === spec.resumeSubcommand) {
          inResumeSubcommand = true;
          continue;
        }
        // Any other non-resume positional on `amp`/`goose` may be a subcommand.
        if (spec.id === "amp" && token !== "threads") return { ignored: true, preservedFlags: [] };
        if (spec.id === "goose" && token !== "session") return { ignored: true, preservedFlags: [] };
      } else if (inResumeSubcommand && !sessionId) {
        const candidate = sanitizeSessionId(token);
        if (candidate && candidate !== "latest" && candidate !== "last") {
          sessionId = candidate;
        }
        inResumeSubcommand = false;
      } else if (spec.id === "amp" && token === "continue") {
        inResumeSubcommand = true;
      } else if (spec.id === "codex" && token === spec.resumeSubcommand && !inResumeSubcommand) {
        inResumeSubcommand = true;
      }
      continue;
    }

    const eqIndex = token.indexOf("=");
    const flag = eqIndex >= 0 ? token.slice(0, eqIndex) : token;
    const inlineValue = eqIndex >= 0 ? token.slice(eqIndex + 1) : undefined;

    if (spec.ignoredFlags.has(flag)) return { ignored: true, preservedFlags: [] };

    if (spec.sessionIdFlags.has(flag)) {
      const value = inlineValue ?? (i + 1 < args.length && !args[i + 1]!.startsWith("-") ? args[++i] : undefined);
      const candidate = sanitizeSessionId(value);
      if (candidate && candidate !== "latest" && candidate !== "last") {
        sessionId = candidate;
      }
      continue;
    }

    if (spec.preserveBoolFlags.has(flag)) {
      if (preserved.length < MAX_PROVIDER_FLAGS) preserved.push(flag);
      continue;
    }

    if (spec.preserveValueFlags.has(flag)) {
      if (inlineValue !== undefined) {
        if (preserved.length < MAX_PROVIDER_FLAGS) preserved.push(token);
      } else if (i + 1 < args.length) {
        const value = args[++i]!;
        if (preserved.length + 2 <= MAX_PROVIDER_FLAGS) preserved.push(flag, value);
      }
      continue;
    }

    if (spec.valueFlags.has(flag) && inlineValue === undefined && i + 1 < args.length) {
      i += 1;
    }
  }

  return { ignored: false, ...(sessionId ? { sessionId } : {}), preservedFlags: preserved };
}

function matchOpenFile(openFiles: readonly string[] | undefined, pattern: RegExp): string | undefined {
  if (!openFiles) return undefined;
  for (const file of openFiles) {
    const match = pattern.exec(file);
    if (match?.[1]) {
      const candidate = sanitizeSessionId(match[1]);
      if (candidate) return candidate;
    }
  }
  return undefined;
}

function encodeClaudeProjectDir(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9-]/g, "-");
}

function normalizeHermesTtyFilename(ttyPath: string): string {
  return `tty-${ttyPath.replace(/^\/+/, "").replaceAll("/", "-")}`;
}

async function resolveCodexSession(
  proc: ExomuxProcessNode,
  cwd: string,
  context: ExomuxAgentProbeContext,
): Promise<{ readonly sessionId: string; readonly source: ExomuxAgentDetectionSource } | undefined> {
  const fromRollout = matchOpenFile(proc.openFiles, /\/rollout-[^/]*-([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/i);
  if (fromRollout) return { sessionId: fromRollout, source: "fd" };
  const fromLock = matchOpenFile(proc.openFiles, /\/thread-writer-locks\/([0-9a-f]{8}-[0-9a-f-]{27})/i);
  if (fromLock) return { sessionId: fromLock, source: "fd" };

  if (context.homeDir && context.querySqlite) {
    const dbPath = joinPath(context.homeDir, ".codex/state_5.sqlite");
    const rows = await context.querySqlite(
      dbPath,
      `SELECT id FROM threads WHERE cwd = ? AND archived = 0 AND source NOT LIKE '{"subagent"%' ORDER BY updated_at DESC LIMIT 1`,
      [cwd],
    ).catch(() => []);
    const id = sanitizeSessionId(rows[0]?.id);
    if (id) return { sessionId: id, source: "db" };
  }
  return undefined;
}

async function resolveAgySession(
  proc: ExomuxProcessNode,
  cwd: string,
  context: ExomuxAgentProbeContext,
): Promise<{ readonly sessionId: string; readonly source: ExomuxAgentDetectionSource } | undefined> {
  // Presence lock is unique per live agy process, even when several share one cwd.
  const fromPresence = matchOpenFile(proc.openFiles, /\/presence\/([0-9a-f-]{36})\.lock$/i);
  if (fromPresence) return { sessionId: fromPresence, source: "fd" };
  const fromConvDb = matchOpenFile(proc.openFiles, /\/conversations\/([0-9a-f-]{36})\.db$/i);
  if (fromConvDb) return { sessionId: fromConvDb, source: "fd" };

  if (context.homeDir && context.querySqlite) {
    const dbPath = joinPath(context.homeDir, ".gemini/antigravity-cli/conversation_summaries.db");
    const uriNeedle = `%"file://${cwd}"%`;
    const rows = await context.querySqlite(
      dbPath,
      `SELECT conversation_id FROM conversation_summaries WHERE workspace_uris LIKE ? ORDER BY last_modified_time DESC LIMIT 1`,
      [uriNeedle],
    ).catch(() => []);
    const id = sanitizeSessionId(rows[0]?.conversation_id);
    if (id) return { sessionId: id, source: "db" };
  }
  return undefined;
}

async function resolveClaudeSession(
  proc: ExomuxProcessNode,
  cwd: string,
  context: ExomuxAgentProbeContext,
): Promise<{ readonly sessionId: string; readonly source: ExomuxAgentDetectionSource } | undefined> {
  if (context.homeDir && context.readTextFile) {
    const pidFile = joinPath(context.homeDir, `.claude/sessions/${proc.pid}.json`);
    const parsed = safeParseJson(await context.readTextFile(pidFile).catch(() => undefined));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const id = sanitizeSessionId((parsed as Record<string, unknown>).sessionId);
      if (id) return { sessionId: id, source: "pid-file" };
    }
  }
  const fromFd = matchOpenFile(proc.openFiles, /\/\.claude\/projects\/[^/]+\/([0-9a-f-]{36})\.jsonl$/i);
  if (fromFd) return { sessionId: fromFd, source: "fd" };

  if (context.homeDir && context.readDir) {
    const candidates = [encodeClaudeProjectDir(cwd), cwd.replaceAll("/", "-")];
    const seen = new Set<string>();
    for (const dirName of candidates) {
      if (seen.has(dirName)) continue;
      seen.add(dirName);
      const projectDir = joinPath(context.homeDir, `.claude/projects/${dirName}`);
      const entries = await context.readDir(projectDir).catch(() => []);
      let best: { id: string; mtimeMs: number } | undefined;
      for (const entry of entries) {
        if (!entry.isFile || !entry.name.endsWith(".jsonl")) continue;
        const base = entry.name.slice(0, -".jsonl".length);
        if (!UUID_PATTERN.test(base)) continue;
        const mtimeMs = entry.mtimeMs ?? 0;
        if (!best || mtimeMs > best.mtimeMs) best = { id: base, mtimeMs };
      }
      if (best) return { sessionId: best.id, source: "db" };
    }
  }
  return undefined;
}

function matchActiveSessionEntry(
  entries: unknown,
  pid: number,
  cwd: string,
): string | undefined {
  if (!Array.isArray(entries)) return undefined;
  let cwdMatch: string | undefined;
  for (const item of entries) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const id = sanitizeSessionId(record.session_id ?? record.sessionId ?? record.id);
    if (!id) continue;
    if (record.pid === pid) return id;
    if (!cwdMatch && typeof record.cwd === "string" && record.cwd === cwd) cwdMatch = id;
  }
  return cwdMatch;
}

async function resolveGrokSession(
  proc: ExomuxProcessNode,
  cwd: string,
  context: ExomuxAgentProbeContext,
): Promise<{ readonly sessionId: string; readonly source: ExomuxAgentDetectionSource } | undefined> {
  if (context.homeDir && context.readTextFile) {
    const activePath = joinPath(context.homeDir, ".grok/active_sessions.json");
    const parsed = safeParseJson(await context.readTextFile(activePath).catch(() => undefined));
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>).entries ?? (parsed as Record<string, unknown>).sessions
      : undefined;
    const fromActive = matchActiveSessionEntry(list, proc.pid, cwd);
    if (fromActive) return { sessionId: fromActive, source: "pid-file" };
  }
  const fromFd = matchOpenFile(
    proc.openFiles,
    /\/\.grok\/sessions\/[^/]+\/([0-9a-f]{8}-[0-9a-f-]{27}|[A-Za-z0-9._-]+)\.(?:json|jsonl|db)$/i,
  );
  if (fromFd) return { sessionId: fromFd, source: "fd" };

  if (context.homeDir && context.querySqlite) {
    const dbPath = joinPath(context.homeDir, ".grok/grok.db");
    const rows = await context.querySqlite(
      dbPath,
      `SELECT id FROM sessions WHERE cwd_last = ? OR cwd_at_start = ? ORDER BY updated_at DESC LIMIT 1`,
      [cwd, cwd],
    ).catch(() => []);
    const id = sanitizeSessionId(rows[0]?.id);
    if (id) return { sessionId: id, source: "db" };
  }
  return undefined;
}

async function resolveHermesSession(
  proc: ExomuxProcessNode,
  cwd: string,
  context: ExomuxAgentProbeContext,
): Promise<{ readonly sessionId: string; readonly source: ExomuxAgentDetectionSource } | undefined> {
  if (context.homeDir && context.readTextFile && proc.ttyPath) {
    const ttyFile = joinPath(context.homeDir, `.hermes/terminal-sessions/${normalizeHermesTtyFilename(proc.ttyPath)}`);
    const parsed = safeParseJson(await context.readTextFile(ttyFile).catch(() => undefined));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const id = sanitizeSessionId((parsed as Record<string, unknown>).session_id);
      if (id) return { sessionId: id, source: "tty-file" };
    }
  }
  if (context.homeDir && context.readTextFile) {
    const activePath = joinPath(context.homeDir, ".hermes/runtime/active_sessions.json");
    const parsed = safeParseJson(await context.readTextFile(activePath).catch(() => undefined));
    const entries = parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>).entries
      : undefined;
    const fromActive = matchActiveSessionEntry(entries, proc.pid, cwd);
    if (fromActive) return { sessionId: fromActive, source: "pid-file" };
  }
  if (context.homeDir && context.querySqlite) {
    const dbPath = joinPath(context.homeDir, ".hermes/state.db");
    const rows = await context.querySqlite(
      dbPath,
      `SELECT id FROM sessions WHERE cwd = ? AND source = 'cli' AND archived = 0 ORDER BY COALESCE(last_activity_at, started_at) DESC LIMIT 1`,
      [cwd],
    ).catch(() => []);
    const id = sanitizeSessionId(rows[0]?.id);
    if (id) return { sessionId: id, source: "db" };
  }
  return undefined;
}

const BUILT_IN_PROVIDERS: readonly BuiltInProviderSpec[] = Object.freeze([
  {
    id: "codex",
    binaries: ["codex"],
    launcherPatterns: [/\/codex(?:\.js|\.mjs|\.cjs)?$/i, /@openai\/codex/i],
    ignoredSubcommands: normalizeFlagSet([
      "app-server",
      "daemon",
      "exec",
      "e",
      "review",
      "mcp",
      "plugin",
      "login",
      "logout",
      "doctor",
      "sandbox",
      "update",
      "completion",
      "debug",
      "archive",
      "unarchive",
      "delete",
      "queue",
      "features",
      "help",
      "migrate-rollouts",
      "migrate-nfs-db",
      "exec-server",
      "remote-control",
    ]),
    ignoredFlags: normalizeFlagSet(["-h", "--help", "-V", "--version", "--strict-config"]),
    valueFlags: normalizeFlagSet(["-C", "--cd", "-i", "--image"]),
    preserveBoolFlags: normalizeFlagSet([
      "--dangerously-bypass-approvals-and-sandbox",
      "--dangerously-bypass-hook-trust",
      "--full-auto",
      "--yolo",
      "--approve-for-me",
      "--search",
      "--no-alt-screen",
      "--cloud",
      "--no-daemon",
    ]),
    preserveValueFlags: normalizeFlagSet([
      "-m",
      "--model",
      "-c",
      "--config",
      "-s",
      "--sandbox",
      "-a",
      "--ask-for-approval",
      "--add-dir",
      "--enable",
      "--disable",
      "-p",
      "--profile",
      "--remote",
      "--remote-auth-token-env",
      "--env",
    ]),
    sessionIdFlags: normalizeFlagSet([]),
    resumeSubcommand: "resume",
    resolveSession: resolveCodexSession,
    buildResumeArgs: (sessionId, preservedFlags) =>
      sessionId ? ["resume", ...preservedFlags, sessionId] : ["resume", ...preservedFlags, "--last"],
  },
  {
    id: "agy",
    binaries: ["agy"],
    launcherPatterns: [/\/agy$/i],
    ignoredSubcommands: normalizeFlagSet([
      "server",
      "acp",
      "mcp",
      "plugin",
      "plugins",
      "login",
      "logout",
      "install",
      "update",
      "usage",
      "conversations",
      "changelog",
      "help",
      "mic-serve",
      "remote-control",
      "agent",
      "agents",
      "models",
    ]),
    ignoredFlags: normalizeFlagSet([
      "-h",
      "--help",
      "-p",
      "--print",
      "--prompt",
      "--hub",
      "--output-format",
      "--input-format",
    ]),
    valueFlags: normalizeFlagSet(["--log-file", "--print-timeout", "--json-schema", "--hub-port"]),
    preserveBoolFlags: normalizeFlagSet([
      "--dangerously-skip-permissions",
      "--sandbox",
      "--no-server",
      "--server",
      "--remote-agent",
      "--remote-control",
    ]),
    preserveValueFlags: normalizeFlagSet([
      "--model",
      "--effort",
      "--mode",
      "--agent",
      "--project",
      "--add-dir",
      "--settings",
    ]),
    sessionIdFlags: normalizeFlagSet(["--conversation", "--resume", "-r"]),
    resolveSession: resolveAgySession,
    buildResumeArgs: (sessionId, preservedFlags) =>
      sessionId ? [...preservedFlags, "--conversation", sessionId] : [...preservedFlags, "--continue"],
  },
  {
    id: "claude",
    binaries: ["claude"],
    launcherPatterns: [/\/claude(?:\.js|\.mjs|\.cjs)?$/i, /@anthropic-ai\/claude-code/i],
    ignoredSubcommands: normalizeFlagSet([
      "mcp",
      "plugin",
      "plugins",
      "auth",
      "doctor",
      "install",
      "update",
      "upgrade",
      "logs",
      "stop",
      "kill",
      "rm",
      "purge",
      "agents",
      "setup-token",
      "gateway",
      "import",
      "auto-mode",
      "accept-program",
      "ultrareview",
      "respawn",
    ]),
    ignoredFlags: normalizeFlagSet(["-h", "--help", "-v", "--version", "-p", "--print", "--bg", "--background"]),
    valueFlags: normalizeFlagSet(["--debug-file", "--output-format", "--input-format"]),
    preserveBoolFlags: normalizeFlagSet([
      "--dangerously-skip-permissions",
      "--allow-dangerously-skip-permissions",
      "--chrome",
      "--safe-mode",
      "--bare",
      "--verbose",
      "--brief",
      "--ax-screen-reader",
    ]),
    preserveValueFlags: normalizeFlagSet([
      "--permission-mode",
      "--model",
      "--agent",
      "--add-dir",
      "--effort",
      "--worktree",
      "-w",
      "--allowedTools",
      "--allowed-tools",
      "--disallowedTools",
      "--disallowed-tools",
      "--tools",
      "--mcp-config",
      "--settings",
      "--setting-sources",
      "--append-system-prompt",
      "--system-prompt",
      "--betas",
    ]),
    sessionIdFlags: normalizeFlagSet(["--resume", "-r", "--session-id"]),
    resolveSession: resolveClaudeSession,
    buildResumeArgs: (sessionId, preservedFlags) =>
      sessionId ? ["--resume", sessionId, ...preservedFlags] : ["--continue", ...preservedFlags],
  },
  {
    id: "grok",
    binaries: ["grok"],
    launcherPatterns: [/\/grok$/i],
    ignoredSubcommands: normalizeFlagSet([
      "agent",
      "clone",
      "completions",
      "doctor",
      "du",
      "export",
      "help",
      "inspect",
      "leader",
      "login",
      "logout",
      "mcp",
      "memory",
      "models",
      "plugin",
      "sessions",
      "setup",
      "trace",
      "update",
      "usage",
      "version",
      "v",
      "worker",
      "worktree",
      "wrap",
    ]),
    ignoredFlags: normalizeFlagSet([
      "-h",
      "--help",
      "-v",
      "--version",
      "-p",
      "--single",
      "--prompt-file",
      "--prompt-json",
    ]),
    valueFlags: normalizeFlagSet(["--cwd", "--debug-file", "--output-format", "--json-schema", "--max-turns"]),
    preserveBoolFlags: normalizeFlagSet([
      "--always-approve",
      "--fullscreen",
      "--no-alt-screen",
      "--minimal",
      "--disable-web-search",
      "--no-plan",
      "--no-subagents",
    ]),
    preserveValueFlags: normalizeFlagSet([
      "--permission-mode",
      "-m",
      "--model",
      "--agent",
      "--add-dir",
      "--sandbox",
      "--reasoning-effort",
      "--effort",
      "--allow",
      "--deny",
      "--tools",
      "--disallowed-tools",
      "--rules",
      "--leader-socket",
    ]),
    sessionIdFlags: normalizeFlagSet(["--resume", "-r", "--session-id", "-s"]),
    resolveSession: resolveGrokSession,
    buildResumeArgs: (sessionId, preservedFlags) =>
      sessionId ? ["--resume", sessionId, ...preservedFlags] : ["--continue", ...preservedFlags],
  },
  {
    id: "hermes",
    binaries: ["hermes"],
    launcherPatterns: [/\/hermes$/i, /hermes_cli/i],
    ignoredSubcommands: normalizeFlagSet([
      "sessions",
      "model",
      "moa",
      "fallback",
      "worktree",
      "browser",
      "secrets",
      "egress",
      "migrate",
      "codex-runtime",
      "gateway",
      "proxy",
      "lsp",
      "setup",
      "whatsapp",
      "whatsapp-cloud",
      "slack",
      "send",
      "logout",
      "auth",
      "status",
      "pause",
      "resume",
      "cron",
      "webhook",
      "peer",
      "portal",
      "kanban",
      "project",
      "hooks",
      "doctor",
      "verify",
      "security",
      "approvals",
      "dump",
      "debug",
      "backup",
      "checkpoints",
      "import",
      "config",
      "skin",
      "console",
      "pairing",
      "skills",
      "bundles",
      "plugins",
      "curator",
      "pets",
      "clipboard",
      "journey",
      "learning",
      "memory-graph",
      "memory",
    ]),
    ignoredFlags: normalizeFlagSet([
      "-h",
      "--help",
      "--version",
      "-Q",
      "--quiet",
      "--oneshot",
      "-q",
      "--query",
      "--query-file",
      "-z",
    ]),
    valueFlags: normalizeFlagSet(["--usage-file", "--cpu-profile", "--in", "--format"]),
    preserveBoolFlags: normalizeFlagSet([
      "--yolo",
      "--checkpoints",
      "--safe-mode",
      "--tui",
      "--native",
      "--cli",
      "--dev",
      "--accept-hooks",
      "--ignore-user-config",
      "--ignore-rules",
      "--pass-session-id",
    ]),
    preserveValueFlags: normalizeFlagSet([
      "-m",
      "--model",
      "--provider",
      "--reasoning",
      "-t",
      "--toolsets",
      "-s",
      "--skills",
      "--base-url",
    ]),
    sessionIdFlags: normalizeFlagSet(["--resume", "-r"]),
    resolveSession: resolveHermesSession,
    buildResumeArgs: (sessionId, preservedFlags, cwd) =>
      sessionId ? ["--resume", sessionId, ...preservedFlags] : ["--resume", "latest", "--in", cwd, ...preservedFlags],
  },
  {
    id: "gemini",
    binaries: ["gemini"],
    launcherPatterns: [/\/gemini(?:\.js|\.mjs)?$/i, /@google\/gemini-cli/i],
    ignoredSubcommands: normalizeFlagSet(["mcp", "extensions", "help"]),
    ignoredFlags: normalizeFlagSet(["-h", "--help", "-v", "--version", "-p", "--prompt"]),
    valueFlags: normalizeFlagSet(["--output-format"]),
    preserveBoolFlags: normalizeFlagSet(["--yolo", "--sandbox"]),
    preserveValueFlags: normalizeFlagSet(["-m", "--model", "--approval-mode"]),
    sessionIdFlags: normalizeFlagSet(["--resume", "-r"]),
    buildResumeArgs: (sessionId, preservedFlags) =>
      sessionId ? [...preservedFlags, "--resume", sessionId] : [...preservedFlags, "--resume", "latest"],
  },
  {
    id: "opencode",
    binaries: ["opencode"],
    ignoredSubcommands: normalizeFlagSet(["serve", "web", "mcp", "auth", "models", "export", "import", "help", "run"]),
    ignoredFlags: normalizeFlagSet(["-h", "--help", "-v", "--version"]),
    valueFlags: normalizeFlagSet(["--prompt"]),
    preserveBoolFlags: normalizeFlagSet([]),
    preserveValueFlags: normalizeFlagSet(["-m", "--model", "--agent"]),
    sessionIdFlags: normalizeFlagSet(["--session", "-s"]),
    buildResumeArgs: (sessionId, preservedFlags) =>
      sessionId ? [...preservedFlags, "--session", sessionId] : [...preservedFlags, "--continue"],
  },
  {
    id: "aider",
    binaries: ["aider"],
    ignoredSubcommands: normalizeFlagSet([]),
    ignoredFlags: normalizeFlagSet(["-h", "--help", "--version", "-m", "--message", "--message-file"]),
    valueFlags: normalizeFlagSet([]),
    preserveBoolFlags: normalizeFlagSet(["--yes", "--yes-always", "--architect"]),
    preserveValueFlags: normalizeFlagSet(["--model", "--editor-model", "--weak-model"]),
    sessionIdFlags: normalizeFlagSet([]),
    buildResumeArgs: (_sessionId, preservedFlags) => [...preservedFlags, "--restore-chat-history"],
  },
  {
    id: "amp",
    binaries: ["amp"],
    ignoredSubcommands: normalizeFlagSet(["login", "logout", "mcp", "tools", "help", "execute", "-x"]),
    ignoredFlags: normalizeFlagSet(["-h", "--help", "-v", "--version", "-x", "--execute"]),
    valueFlags: normalizeFlagSet([]),
    preserveBoolFlags: normalizeFlagSet([]),
    preserveValueFlags: normalizeFlagSet(["--mode", "--model"]),
    sessionIdFlags: normalizeFlagSet([]),
    resumeSubcommand: "continue",
    buildResumeArgs: (sessionId, preservedFlags) =>
      sessionId
        ? ["threads", "continue", sessionId, ...preservedFlags]
        : ["threads", "continue", "--last", ...preservedFlags],
  },
  {
    id: "qwen",
    binaries: ["qwen"],
    launcherPatterns: [/\/qwen(?:\.js|\.mjs)?$/i],
    ignoredSubcommands: normalizeFlagSet(["mcp", "help"]),
    ignoredFlags: normalizeFlagSet(["-h", "--help", "-v", "--version", "-p", "--prompt"]),
    valueFlags: normalizeFlagSet([]),
    preserveBoolFlags: normalizeFlagSet(["--yolo", "--sandbox"]),
    preserveValueFlags: normalizeFlagSet(["-m", "--model"]),
    sessionIdFlags: normalizeFlagSet(["--resume", "-r"]),
    buildResumeArgs: (sessionId, preservedFlags) =>
      sessionId ? [...preservedFlags, "--resume", sessionId] : [...preservedFlags, "--continue"],
  },
  {
    id: "goose",
    binaries: ["goose"],
    ignoredSubcommands: normalizeFlagSet(["configure", "info", "mcp", "run", "help", "schedule"]),
    ignoredFlags: normalizeFlagSet(["-h", "--help", "-V", "--version"]),
    valueFlags: normalizeFlagSet([]),
    preserveBoolFlags: normalizeFlagSet([]),
    preserveValueFlags: normalizeFlagSet([]),
    sessionIdFlags: normalizeFlagSet([]),
    buildResumeArgs: () => ["session", "--resume"],
  },
  {
    id: "pi",
    binaries: ["pi"],
    ignoredSubcommands: normalizeFlagSet(["help", "install", "update", "list"]),
    ignoredFlags: normalizeFlagSet(["-h", "--help", "-v", "--version", "-p", "--print"]),
    valueFlags: normalizeFlagSet([]),
    preserveBoolFlags: normalizeFlagSet([]),
    preserveValueFlags: normalizeFlagSet(["--model", "--provider"]),
    sessionIdFlags: normalizeFlagSet([]),
    buildResumeArgs: (_sessionId, preservedFlags) => [...preservedFlags, "--continue"],
  },
]);

/** Validates and bounds custom agent provider rules from configuration. */
export function normalizeCustomAgentProviders(value: unknown): readonly ExomuxCustomAgentProvider[] {
  if (!Array.isArray(value)) return Object.freeze([]);
  const out: ExomuxCustomAgentProvider[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim().toLowerCase() : "";
    if (!PROVIDER_ID_PATTERN.test(id) || seen.has(id)) continue;
    const binaries = stringList(record.binaries, 16);
    const resumeArgs = stringList(record.resumeArgs, MAX_RESUME_ARGS);
    if (binaries.length === 0 || resumeArgs.length === 0) continue;
    const sessionIdFlag = typeof record.sessionIdFlag === "string" && record.sessionIdFlag.startsWith("-") &&
        record.sessionIdFlag.length <= 64
      ? record.sessionIdFlag
      : undefined;
    const preserveFlags = stringList(record.preserveFlags, MAX_PROVIDER_FLAGS);
    seen.add(id);
    out.push(Object.freeze({
      id,
      binaries: Object.freeze(binaries),
      resumeArgs: Object.freeze(resumeArgs),
      ...(sessionIdFlag ? { sessionIdFlag } : {}),
      ...(preserveFlags.length > 0 ? { preserveFlags: Object.freeze(preserveFlags) } : {}),
    }));
    if (out.length >= MAX_CUSTOM_PROVIDERS) break;
  }
  return Object.freeze(out);
}

function stringList(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length === 0 || item.length > MAX_SAFE_STRING || item.includes("\0")) continue;
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Selects the best interactive agent process candidate in a PTY's process tree,
 * preferring processes in the active foreground process group and skipping shells.
 */
export function selectAgentProcessCandidates(
  processes: readonly ExomuxProcessNode[],
  leaderPid?: number,
): readonly ExomuxProcessNode[] {
  if (processes.length === 0) return [];
  const leader = leaderPid !== undefined ? processes.find((p) => p.pid === leaderPid) : processes[0];
  const fgGroup = leader?.foregroundProcessGroupId ?? -1;

  const filtered = processes.filter((proc) => {
    const bin = baseName(proc.argv[0] ?? proc.comm).toLowerCase();
    if (!bin) return false;
    // Allow node/python/env launchers to be inspected by unwrapInvocation().
    if (bin === "env" || bin === "node" || bin === "bun" || bin === "deno" || /^python\d*(?:\.\d+)*$/.test(bin)) {
      return true;
    }
    return !WRAPPER_BINARIES.has(bin);
  });

  // Prefer foreground process group, then deeper descendants (so wrappers lose to inner agents).
  const depth = new Map<number, number>();
  const byPid = new Map(processes.map((p) => [p.pid, p]));
  const depthOf = (pid: number): number => {
    const cached = depth.get(pid);
    if (cached !== undefined) return cached;
    let d = 0;
    let current = byPid.get(pid);
    const visited = new Set<number>();
    while (current && !visited.has(current.pid) && byPid.has(current.parentPid)) {
      visited.add(current.pid);
      d += 1;
      current = byPid.get(current.parentPid);
    }
    depth.set(pid, d);
    return d;
  };

  return [...filtered].sort((left, right) => {
    const leftFg = fgGroup > 0 && left.processGroupId === fgGroup ? 1 : 0;
    const rightFg = fgGroup > 0 && right.processGroupId === fgGroup ? 1 : 0;
    if (leftFg !== rightFg) return rightFg - leftFg;
    return depthOf(right.pid) - depthOf(left.pid) || right.pid - left.pid;
  });
}

/**
 * Detects an active interactive agent session from a PTY's descendant process list.
 * Returns the first matching built-in or custom provider, with its resolved session id
 * and argv-only resume command.
 */
export async function detectAgentSessionFromProcesses(
  processes: readonly ExomuxProcessNode[],
  options: {
    readonly leaderPid?: number;
    readonly fallbackCwd: string;
    readonly customProviders?: readonly ExomuxCustomAgentProvider[];
    readonly context?: ExomuxAgentProbeContext;
  },
): Promise<ExomuxPersistedAgentSession | undefined> {
  const customProviders = options.customProviders ?? [];
  const context = options.context ?? {};
  const candidates = selectAgentProcessCandidates(processes, options.leaderPid);

  for (const proc of candidates) {
    const invocation = unwrapInvocation(proc.argv.length > 0 ? proc.argv : [proc.comm], customProviders);
    if (!invocation) continue;
    const cwd = proc.cwd || options.fallbackCwd;

    const builtIn = BUILT_IN_PROVIDERS.find((spec) =>
      spec.binaries.some((binary) => invocation.binary === binary.toLowerCase())
    );
    if (builtIn) {
      const parsed = parseProviderArgv(builtIn, invocation.args);
      if (parsed.ignored) continue;
      let sessionId = parsed.sessionId;
      let source: ExomuxAgentDetectionSource = sessionId ? "argv" : "fallback";
      if (!sessionId && builtIn.resolveSession) {
        const resolved = await builtIn.resolveSession(proc, cwd, context);
        if (resolved) {
          sessionId = resolved.sessionId;
          source = resolved.source;
        }
      }
      const resumeArgs = builtIn.buildResumeArgs(sessionId, parsed.preservedFlags, cwd);
      const resolvedBinary = invocation.resolvedBinary ?? proc.exe;
      return Object.freeze({
        provider: builtIn.id,
        binary: builtIn.binaries[0]!,
        ...(resolvedBinary ? { resolvedBinary } : {}),
        ...(sessionId ? { sessionId } : {}),
        cwd,
        resumeArgs: Object.freeze([...resumeArgs]),
        detectionSource: source,
        ...(proc.argv.length > 0 ? { originalArgv: Object.freeze([...proc.argv]) } : {}),
      });
    }

    const custom = customProviders.find((spec) =>
      spec.binaries.some((binary) => invocation.binary === binary.toLowerCase())
    );
    if (custom) {
      let sessionId: string | undefined;
      const preserved: string[] = [];
      const preserveSet = new Set(custom.preserveFlags ?? []);
      for (let i = 0; i < invocation.args.length; i += 1) {
        const token = invocation.args[i]!;
        const eq = token.indexOf("=");
        const flag = eq >= 0 ? token.slice(0, eq) : token;
        const inline = eq >= 0 ? token.slice(eq + 1) : undefined;
        if (custom.sessionIdFlag && flag === custom.sessionIdFlag) {
          sessionId = sanitizeSessionId(inline ?? invocation.args[++i]);
          continue;
        }
        if (preserveSet.has(flag) && preserved.length < MAX_PROVIDER_FLAGS) {
          if (inline !== undefined) preserved.push(token);
          else preserved.push(flag);
        }
      }
      const resumeArgs = [
        ...preserved,
        ...custom.resumeArgs,
        ...(sessionId && custom.sessionIdFlag ? [custom.sessionIdFlag, sessionId] : []),
      ];
      const resolvedBinary = invocation.resolvedBinary ?? proc.exe;
      return Object.freeze({
        provider: custom.id,
        binary: invocation.binary,
        ...(resolvedBinary ? { resolvedBinary } : {}),
        ...(sessionId ? { sessionId } : {}),
        cwd,
        resumeArgs: Object.freeze(resumeArgs),
        detectionSource: sessionId ? "argv" : "fallback",
        ...(proc.argv.length > 0 ? { originalArgv: Object.freeze([...proc.argv]) } : {}),
      });
    }
  }
  return undefined;
}
