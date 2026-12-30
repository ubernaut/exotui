// Copyright 2026 ubernaut. MIT license.

import { assert, assertEquals } from "./deps.ts";
import { runtimeHost } from "@ubernaut/exotui/runtime";
import {
  detectAgentSessionFromProcesses,
  type ExomuxAgentProbeContext,
  type ExomuxProcessNode,
  normalizeCustomAgentProviders,
} from "../agent_providers.ts";
import { queryReadOnlySqlite } from "../session_persistence.ts";
import { encodeExomuxPasteForChild, extractExomuxPastePayload } from "../clipboard.ts";

function proc(
  overrides: Partial<ExomuxProcessNode> & Pick<ExomuxProcessNode, "pid" | "comm" | "argv">,
): ExomuxProcessNode {
  return {
    parentPid: 100,
    processGroupId: overrides.pid,
    sessionId: 100,
    foregroundProcessGroupId: overrides.pid,
    cwd: "/work/repo",
    ...overrides,
  };
}

function shellLeader(pid: number, fgPgid: number, cwd = "/work/repo"): ExomuxProcessNode {
  return {
    pid,
    parentPid: 1,
    processGroupId: pid,
    sessionId: pid,
    foregroundProcessGroupId: fgPgid,
    comm: "bash",
    argv: ["/bin/bash"],
    cwd,
  };
}

async function createSqliteDb(
  dbPath: string,
  statements: readonly string[],
): Promise<void> {
  if (runtimeHost.runtime === "bun") {
    const modName = "bun:sqlite";
    const mod = await import(modName) as {
      Database: new (path: string) => { exec(sql: string): void; close(): void };
    };
    const db = new mod.Database(dbPath);
    try {
      for (const stmt of statements) db.exec(stmt);
    } finally {
      db.close();
    }
    return;
  }
  const modName = "node:sqlite";
  const mod = await import(modName) as {
    DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void };
  };
  const db = new mod.DatabaseSync(dbPath);
  try {
    for (const stmt of statements) db.exec(stmt);
  } finally {
    db.close();
  }
}

Deno.test("detects codex via argv, rollout fd, read-only sqlite, and fallback while ignoring subcommands", async () => {
  // 1. Explicit argv resume id + preserved flags
  const fromArgv = await detectAgentSessionFromProcesses(
    [
      shellLeader(100, 200),
      proc({
        pid: 200,
        comm: "codex",
        argv: [
          "codex",
          "resume",
          "--dangerously-bypass-approvals-and-sandbox",
          "-m",
          "gpt-5",
          "019a0000-0000-7000-8000-000000000001",
        ],
      }),
    ],
    { leaderPid: 100, fallbackCwd: "/work/repo" },
  );
  assertEquals(fromArgv?.provider, "codex");
  assertEquals(fromArgv?.sessionId, "019a0000-0000-7000-8000-000000000001");
  assertEquals(fromArgv?.detectionSource, "argv");
  assertEquals(fromArgv?.resumeArgs, [
    "resume",
    "--dangerously-bypass-approvals-and-sandbox",
    "-m",
    "gpt-5",
    "019a0000-0000-7000-8000-000000000001",
  ]);

  // 2. Open rollout FD
  const fromFd = await detectAgentSessionFromProcesses(
    [
      shellLeader(100, 201),
      proc({
        pid: 201,
        comm: "codex",
        argv: ["codex", "--full-auto"],
        openFiles: ["/home/u/.codex/sessions/2026/12/30/rollout-2026-12-30-019a0000-0000-7000-8000-000000000002.jsonl"],
      }),
    ],
    { leaderPid: 100, fallbackCwd: "/work/repo" },
  );
  assertEquals(fromFd?.sessionId, "019a0000-0000-7000-8000-000000000002");
  assertEquals(fromFd?.detectionSource, "fd");
  assertEquals(fromFd?.resumeArgs, ["resume", "--full-auto", "019a0000-0000-7000-8000-000000000002"]);

  // 3. Real read-only SQLite DB
  const home = await Deno.makeTempDir({ prefix: "exomux-codex-home-" });
  try {
    await Deno.mkdir(`${home}/.codex`, { recursive: true });
    await createSqliteDb(`${home}/.codex/state_5.sqlite`, [
      `CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT, archived INTEGER, source TEXT, updated_at INTEGER);`,
      `INSERT INTO threads VALUES ('019a0000-0000-7000-8000-000000000099', '/work/repo', 0, '{"subagent":{}}', 999);`,
      `INSERT INTO threads VALUES ('019a0000-0000-7000-8000-000000000003', '/work/repo', 0, 'cli', 500);`,
    ]);
    const fromDb = await detectAgentSessionFromProcesses(
      [shellLeader(100, 202), proc({ pid: 202, comm: "codex", argv: ["codex"] })],
      { leaderPid: 100, fallbackCwd: "/work/repo", context: { homeDir: home, querySqlite: queryReadOnlySqlite } },
    );
    assertEquals(fromDb?.sessionId, "019a0000-0000-7000-8000-000000000003");
    assertEquals(fromDb?.detectionSource, "db");
  } finally {
    await Deno.remove(home, { recursive: true }).catch(() => undefined);
  }

  // 4. Fallback --last
  const fallback = await detectAgentSessionFromProcesses(
    [shellLeader(100, 203), proc({ pid: 203, comm: "codex", argv: ["codex", "-s", "workspace-write"] })],
    { leaderPid: 100, fallbackCwd: "/work/repo" },
  );
  assertEquals(fallback?.detectionSource, "fallback");
  assertEquals(fallback?.resumeArgs, ["resume", "-s", "workspace-write", "--last"]);

  // 5. Ignored daemon/non-interactive subcommands
  assertEquals(
    await detectAgentSessionFromProcesses(
      [shellLeader(100, 204), proc({ pid: 204, comm: "codex", argv: ["codex", "app-server", "--listen", "unix://"] })],
      { leaderPid: 100, fallbackCwd: "/work/repo" },
    ),
    undefined,
  );
  assertEquals(
    await detectAgentSessionFromProcesses(
      [shellLeader(100, 205), proc({ pid: 205, comm: "codex", argv: ["codex", "exec", "hi"] })],
      { leaderPid: 100, fallbackCwd: "/work/repo" },
    ),
    undefined,
  );
});

Deno.test("detects two concurrent agy instances in the same cwd via distinct presence lock FDs", async () => {
  const one = await detectAgentSessionFromProcesses(
    [
      shellLeader(100, 200),
      proc({
        pid: 200,
        comm: "agy",
        argv: ["agy", "--dangerously-skip-permissions", "--model", "neon"],
        openFiles: ["/home/u/.gemini/antigravity-cli/presence/11111111-1111-4111-8111-111111111111.lock"],
      }),
    ],
    { leaderPid: 100, fallbackCwd: "/work/repo" },
  );
  const two = await detectAgentSessionFromProcesses(
    [
      shellLeader(101, 201),
      proc({
        pid: 201,
        comm: "agy",
        argv: ["agy", "--dangerously-skip-permissions"],
        openFiles: ["/home/u/.gemini/antigravity-cli/presence/22222222-2222-4222-8222-222222222222.lock"],
      }),
    ],
    { leaderPid: 101, fallbackCwd: "/work/repo" },
  );
  assertEquals(one?.sessionId, "11111111-1111-4111-8111-111111111111");
  assertEquals(one?.detectionSource, "fd");
  assertEquals(one?.resumeArgs, [
    "--dangerously-skip-permissions",
    "--model",
    "neon",
    "--conversation",
    "11111111-1111-4111-8111-111111111111",
  ]);
  assertEquals(two?.sessionId, "22222222-2222-4222-8222-222222222222");
  assertEquals(two?.resumeArgs, [
    "--dangerously-skip-permissions",
    "--conversation",
    "22222222-2222-4222-8222-222222222222",
  ]);

  // Ignored server subcommand
  assertEquals(
    await detectAgentSessionFromProcesses(
      [shellLeader(100, 202), proc({ pid: 202, comm: "agy", argv: ["agy", "server", "run"] })],
      { leaderPid: 100, fallbackCwd: "/work/repo" },
    ),
    undefined,
  );

  // SQLite fallback on conversation_summaries.db
  const home = await Deno.makeTempDir({ prefix: "exomux-agy-home-" });
  try {
    await Deno.mkdir(`${home}/.gemini/antigravity-cli`, { recursive: true });
    await createSqliteDb(`${home}/.gemini/antigravity-cli/conversation_summaries.db`, [
      `CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, workspace_uris TEXT, last_modified_time TEXT);`,
      `INSERT INTO conversation_summaries VALUES ('33333333-3333-4333-8333-333333333333', '["file:///work/repo"]', '2026-12-30 12:00:00+00:00');`,
    ]);
    const fromDb = await detectAgentSessionFromProcesses(
      [shellLeader(100, 203), proc({ pid: 203, comm: "agy", argv: ["agy"] })],
      { leaderPid: 100, fallbackCwd: "/work/repo", context: { homeDir: home, querySqlite: queryReadOnlySqlite } },
    );
    assertEquals(fromDb?.sessionId, "33333333-3333-4333-8333-333333333333");
    assertEquals(fromDb?.detectionSource, "db");
  } finally {
    await Deno.remove(home, { recursive: true }).catch(() => undefined);
  }
});

Deno.test("detects claude, grok, hermes across pid-file, tty-file, fd, sqlite, and ignores print/gateway", async () => {
  // Claude PID session file + ignored --print
  const claudeCtx: ExomuxAgentProbeContext = {
    homeDir: "/home/u",
    readTextFile: (path) =>
      Promise.resolve(
        path === "/home/u/.claude/sessions/300.json"
          ? JSON.stringify({ sessionId: "44444444-4444-4444-8444-444444444444" })
          : undefined,
      ),
  };
  const claude = await detectAgentSessionFromProcesses(
    [
      shellLeader(100, 300),
      proc({ pid: 300, comm: "claude", argv: ["claude", "--dangerously-skip-permissions", "--effort", "high"] }),
    ],
    { leaderPid: 100, fallbackCwd: "/work/repo", context: claudeCtx },
  );
  assertEquals(claude?.provider, "claude");
  assertEquals(claude?.sessionId, "44444444-4444-4444-8444-444444444444");
  assertEquals(claude?.detectionSource, "pid-file");
  assertEquals(claude?.resumeArgs, [
    "--resume",
    "44444444-4444-4444-8444-444444444444",
    "--dangerously-skip-permissions",
    "--effort",
    "high",
  ]);
  assertEquals(
    await detectAgentSessionFromProcesses(
      [shellLeader(100, 301), proc({ pid: 301, comm: "claude", argv: ["claude", "--print", "hello"] })],
      { leaderPid: 100, fallbackCwd: "/work/repo" },
    ),
    undefined,
  );

  // Grok real SQLite fallback
  const grokHome = await Deno.makeTempDir({ prefix: "exomux-grok-home-" });
  try {
    await Deno.mkdir(`${grokHome}/.grok`, { recursive: true });
    await createSqliteDb(`${grokHome}/.grok/grok.db`, [
      `CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd_at_start TEXT, cwd_last TEXT, updated_at TEXT);`,
      `INSERT INTO sessions VALUES ('grok-sess-42', '/work/repo', '/work/repo', '2026-12-30T10:00:00Z');`,
    ]);
    const grok = await detectAgentSessionFromProcesses(
      [shellLeader(100, 400), proc({ pid: 400, comm: "grok", argv: ["grok", "--always-approve", "-m", "grok-4"] })],
      { leaderPid: 100, fallbackCwd: "/work/repo", context: { homeDir: grokHome, querySqlite: queryReadOnlySqlite } },
    );
    assertEquals(grok?.provider, "grok");
    assertEquals(grok?.sessionId, "grok-sess-42");
    assertEquals(grok?.detectionSource, "db");
    assertEquals(grok?.resumeArgs, ["--resume", "grok-sess-42", "--always-approve", "-m", "grok-4"]);
  } finally {
    await Deno.remove(grokHome, { recursive: true }).catch(() => undefined);
  }

  // Hermes TTY session file + SQLite fallback + ignored gateway
  const hermesCtx: ExomuxAgentProbeContext = {
    homeDir: "/home/u",
    readTextFile: (path) =>
      Promise.resolve(
        path === "/home/u/.hermes/terminal-sessions/tty-dev-pts-5"
          ? JSON.stringify({ session_id: "local-hermes-abc", cwd: "/work/repo", ts: 123 })
          : undefined,
      ),
  };
  const hermes = await detectAgentSessionFromProcesses(
    [
      shellLeader(100, 500),
      proc({ pid: 500, comm: "hermes", argv: ["hermes", "--yolo", "--tui"], ttyPath: "/dev/pts/5" }),
    ],
    { leaderPid: 100, fallbackCwd: "/work/repo", context: hermesCtx },
  );
  assertEquals(hermes?.provider, "hermes");
  assertEquals(hermes?.sessionId, "local-hermes-abc");
  assertEquals(hermes?.detectionSource, "tty-file");
  assertEquals(hermes?.resumeArgs, ["--resume", "local-hermes-abc", "--yolo", "--tui"]);

  const hermesFallback = await detectAgentSessionFromProcesses(
    [shellLeader(100, 501), proc({ pid: 501, comm: "hermes", argv: ["hermes"] })],
    { leaderPid: 100, fallbackCwd: "/work/repo" },
  );
  assertEquals(hermesFallback?.resumeArgs, ["--resume", "latest", "--in", "/work/repo"]);

  assertEquals(
    await detectAgentSessionFromProcesses(
      [shellLeader(100, 502), proc({ pid: 502, comm: "hermes", argv: ["hermes", "gateway", "run"] })],
      { leaderPid: 100, fallbackCwd: "/work/repo" },
    ),
    undefined,
  );
});

Deno.test("detects additional built-in agents, custom providers, and skips exomux-resume wrapper", async () => {
  const cases: Array<{ argv: readonly string[]; provider: string; expectedArgs: readonly string[] }> = [
    {
      argv: ["gemini", "--yolo", "--resume", "gem-1"],
      provider: "gemini",
      expectedArgs: ["--yolo", "--resume", "gem-1"],
    },
    { argv: ["opencode", "-m", "sonnet"], provider: "opencode", expectedArgs: ["-m", "sonnet", "--continue"] },
    { argv: ["aider", "--yes-always"], provider: "aider", expectedArgs: ["--yes-always", "--restore-chat-history"] },
    { argv: ["amp"], provider: "amp", expectedArgs: ["threads", "continue", "--last"] },
    { argv: ["qwen", "--yolo"], provider: "qwen", expectedArgs: ["--yolo", "--continue"] },
    { argv: ["goose"], provider: "goose", expectedArgs: ["session", "--resume"] },
    { argv: ["pi", "--model", "fast"], provider: "pi", expectedArgs: ["--model", "fast", "--continue"] },
  ];
  for (const item of cases) {
    const detected = await detectAgentSessionFromProcesses(
      [shellLeader(100, 600), proc({ pid: 600, comm: item.argv[0]!, argv: item.argv })],
      { leaderPid: 100, fallbackCwd: "/work/repo" },
    );
    assert(detected, `expected ${item.provider} to be detected`);
    assertEquals(detected.provider, item.provider);
    assertEquals(detected.resumeArgs, item.expectedArgs);
  }

  const custom = normalizeCustomAgentProviders([
    {
      id: "my-agent",
      binaries: ["myagent"],
      resumeArgs: ["--resume-last"],
      sessionIdFlag: "--session",
      preserveFlags: ["--fast"],
    },
  ]);
  const detectedCustom = await detectAgentSessionFromProcesses(
    [
      shellLeader(100, 700),
      proc({ pid: 700, comm: "sh", argv: ["/bin/sh", "-c", 'exec "$@"', "exomux-resume", "myagent"] }),
      proc({ pid: 701, parentPid: 700, comm: "myagent", argv: ["myagent", "--fast", "--session", "sess-77"] }),
    ],
    { leaderPid: 100, fallbackCwd: "/work/repo", customProviders: custom },
  );
  assertEquals(detectedCustom?.provider, "my-agent");
  assertEquals(detectedCustom?.sessionId, "sess-77");
  assertEquals(detectedCustom?.resumeArgs, ["--fast", "--resume-last", "--session", "sess-77"]);
});

Deno.test("clipboard helpers unwrap outer bracketed paste and re-frame safely for DECSET 2004", () => {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const framed = enc.encode("\x1b[200~hello world\x1b[201~");
  assertEquals(dec.decode(extractExomuxPastePayload({ text: "hello world", buffer: framed })), "hello world");
  assertEquals(dec.decode(encodeExomuxPasteForChild({ text: "hello world", buffer: framed }, false)), "hello world");
  assertEquals(
    dec.decode(encodeExomuxPasteForChild({ text: "hello world", buffer: framed }, true)),
    "\x1b[200~hello world\x1b[201~",
  );
  const breakout = enc.encode("\x1b[200~a\x1b[201~evil\x1b[200~b\x1b[201~");
  assertEquals(
    dec.decode(encodeExomuxPasteForChild({ text: "", buffer: breakout }, true)),
    "\x1b[200~aevilb\x1b[201~",
  );
});
