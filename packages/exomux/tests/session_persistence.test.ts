// Copyright 2026 ubernaut. MIT license.

import { assert, assertEquals, assertStringIncludes } from "./deps.ts";
import { createExomuxAuthToken, readExomuxHostDescriptor, writeExomuxHostDescriptor } from "../mod.ts";
import { ExomuxHostController, serveExomuxHost } from "../host.ts";
import { exomuxDaemonLaunchArgs } from "../client.ts";
import {
  buildExomuxRestoreSpawnOptions,
  capturePersistedTerminal,
  createDefaultAgentProbeContext,
  readExomuxTerminalsSnapshot,
  remapExomuxLayoutSessionIds,
  restorePersistedExomuxTerminals,
  writeExomuxTerminalsSnapshot,
} from "../session_persistence.ts";
import {
  ensureExomuxSessionDirectories,
  formatExomuxSessionList,
  probeExomuxSessions,
  resolveExomuxSessionPaths,
} from "../sessions.ts";
import { describeExomuxStaleDaemonWarning, parseExomuxShowcaseArgs } from "../main.ts";
import { decodeExomuxServerMessage, encodeExomuxMessage } from "../protocol.ts";
import { FakeExomuxClient } from "./fakes.ts";
import {
  createBunPtyTerminalBackend,
  createProcessTerminalBackend,
  type ProcessSessionInspection,
  type TerminalBackend,
  type TerminalBackendSpawnOptions,
  type TerminalSessionHandle,
} from "@ubernaut/exotui/terminal";
import { runtimeHost } from "@ubernaut/exotui/runtime";

Deno.test("Exomux launcher parses --fresh, --no-restore, and --delete-session", () => {
  assertEquals(parseExomuxShowcaseArgs(["--fresh"]).fresh, true);
  assertEquals(parseExomuxShowcaseArgs(["--no-restore"]).fresh, true);
  assertEquals(parseExomuxShowcaseArgs(["--delete-session", "work"]).deleteSession, "work");
  assertEquals(parseExomuxShowcaseArgs(["--delete-session=work"]).deleteSession, "work");
  assertEquals(
    exomuxDaemonLaunchArgs({
      descriptorPath: "/state/host.json",
      mainModuleUrl: new URL("file:///repo/main.ts"),
      persistSessions: false,
      standalone: true,
    }),
    ["--daemon", "--descriptor=/state/host.json", "--memory"],
  );
});

Deno.test("Exomux host shutdown captures running terminal and keeps protocol descriptor unchanged", async () => {
  const dir = await Deno.makeTempDir({ prefix: "exomux-persist-shutdown-" });
  const terminalsPath = `${dir}/terminals.json`;
  const authToken = createExomuxAuthToken();
  const host = new ExomuxHostController({
    authToken,
    backend: createProcessTerminalBackend(),
    persistence: {
      snapshotPath: () => terminalsPath,
      intervalMs: 60_000,
      lifecycleDebounceMs: 60_000,
      captureSession: (inspectable) =>
        Promise.resolve({
          sessionId: inspectable.sessionId,
          title: "my-agent",
          command: inspectable.command,
          args: inspectable.args,
          cwd: dir,
          columns: inspectable.columns,
          rows: inspectable.rows,
          createdAt: inspectable.createdAt,
          updatedAt: inspectable.updatedAt,
          running: true,
          agent: {
            provider: "codex",
            binary: "codex",
            sessionId: "019a0000-0000-7000-8000-000000000010",
            cwd: dir,
            resumeArgs: ["resume", "019a0000-0000-7000-8000-000000000010"],
            detectionSource: "fd",
          },
        }),
    },
  });
  const serverMessages: string[] = [];
  const conn = host.connect({
    send: (msg) => {
      serverMessages.push(msg);
    },
    close: () => {},
  });
  try {
    await conn.receive(encodeExomuxMessage({ version: 1, type: "auth", token: authToken }));
    await conn.receive(encodeExomuxMessage({
      version: 1,
      type: "spawn",
      requestId: 1,
      command: "/bin/sh",
      args: ["-c", "sleep 30"],
      cwd: dir,
      columns: 90,
      rows: 28,
    }));
    // Verify wire compatibility: strict decoder accepts the spawned descriptor with zero extra fields.
    const spawnedMsg = serverMessages
      .map((m) => decodeExomuxServerMessage(m))
      .find((m) => m.type === "spawned");
    assert(spawnedMsg && spawnedMsg.type === "spawned");

    await host.shutdown();

    const snapshot = await readExomuxTerminalsSnapshot(terminalsPath);
    assert(snapshot, "shutdown must flush terminals.json before killing PTYs");
    assertEquals(snapshot.reason, "shutdown");
    assertEquals(snapshot.terminals.length, 1);
    assertEquals(snapshot.terminals[0]!.sessionId, spawnedMsg.session.id);
    assertEquals(snapshot.terminals[0]!.agent?.provider, "codex");
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => undefined);
  }
});

Deno.test("remapExomuxLayoutSessionIds rewrites IDs and prunes missing panes cleanly", () => {
  const layout = {
    schema: "deno-tui.showcase-session",
    schemaVersion: 2,
    workspace: {
      version: 1,
      gap: 1,
      layout: {
        activePaneId: "pane-terminal-old-1",
        root: {
          kind: "split",
          id: "split-1",
          direction: "row",
          ratio: 0.5,
          first: { kind: "pane", id: "pane-terminal-old-1", windowId: "terminal-old-1" },
          second: { kind: "pane", id: "pane-terminal-old-2", windowId: "terminal-old-2" },
        },
      },
    },
    windowing: {
      version: 1,
      compactMode: "auto",
      windowIds: ["sessions", "terminal-old-1", "terminal-old-2"],
      minimizedWindowIds: ["terminal-old-1"],
      closedWindowIds: ["terminal-old-2"],
      activeWindowId: "terminal-old-1",
      maximizedWindowId: "terminal-old-1",
      focusOrderWindowIds: ["terminal-old-1", "sessions", "terminal-old-2"],
      placements: [
        { id: "sessions", placement: "floating", alwaysOnTop: false },
        { id: "terminal-old-1", placement: "floating", alwaysOnTop: false },
        { id: "terminal-old-2", placement: "tiled", alwaysOnTop: false },
      ],
      modals: [],
    },
    appState: {
      activeSessionId: "old-1",
      sessionHosts: { "old-1": "user@host", "old-2": "user@other" },
      windowSettings: { "old-1": { themed: false }, "old-2": { themed: true } },
    },
  };
  const remapped = remapExomuxLayoutSessionIds(layout, { "old-1": "new-1" }) as {
    workspace: { layout: { activePaneId: string; root: unknown } };
    windowing: {
      windowIds: string[];
      minimizedWindowIds: string[];
      closedWindowIds: string[];
      activeWindowId: string;
      maximizedWindowId: string;
      placements: { id: string }[];
    };
    appState: {
      activeSessionId: string;
      sessionHosts: Record<string, string>;
      windowSettings: Record<string, { themed: boolean }>;
    };
  };
  assertEquals(remapped.workspace.layout.activePaneId, "pane-terminal-new-1");
  assertEquals(
    remapped.workspace.layout.root,
    {
      kind: "pane",
      id: "pane-terminal-new-1",
      windowId: "terminal-new-1",
    } as unknown as typeof remapped.workspace.layout.root,
  );
  assertEquals(remapped.windowing.windowIds, ["sessions", "terminal-new-1"]);
  assertEquals(remapped.windowing.minimizedWindowIds, ["terminal-new-1"]);
  assertEquals(remapped.windowing.closedWindowIds, []);
  assertEquals(remapped.windowing.activeWindowId, "terminal-new-1");
  assertEquals(remapped.windowing.maximizedWindowId, "terminal-new-1");
  assertEquals(remapped.windowing.placements.map((p) => p.id), ["sessions", "terminal-new-1"]);
  assertEquals(remapped.appState.activeSessionId, "new-1");
  assertEquals(remapped.appState.sessionHosts, { "new-1": "user@host" });
  assertEquals(remapped.appState.windowSettings, { "new-1": { themed: false } });
});

Deno.test("probeExomuxSessions preserves saved named sessions and sweeps empty stopped ones", async () => {
  const stateRoot = await Deno.makeTempDir({ prefix: "exomux-saved-sessions-" });
  await Deno.chmod(stateRoot, 0o700);
  try {
    const work = await ensureExomuxSessionDirectories(stateRoot, "work");
    await writeExomuxHostDescriptor(work.descriptorPath, {
      schemaVersion: 1,
      hostId: "dead-work",
      url: "ws://127.0.0.1:9/exomux/v1",
      token: createExomuxAuthToken(),
      pid: Deno.pid,
      startedAt: Date.now() - 10_000,
    });
    await writeExomuxTerminalsSnapshot(work.terminalsPath, {
      schemaVersion: 1,
      savedAt: Date.now(),
      hostId: "dead-work",
      reason: "shutdown",
      terminals: [{
        sessionId: "old-a",
        title: "repo",
        command: "/bin/bash",
        args: [],
        cwd: stateRoot,
        columns: 80,
        rows: 24,
        createdAt: 1,
        updatedAt: 2,
        running: true,
        agent: {
          provider: "agy",
          binary: "agy",
          sessionId: "11111111-1111-4111-8111-111111111111",
          cwd: stateRoot,
          resumeArgs: ["--conversation", "11111111-1111-4111-8111-111111111111"],
          detectionSource: "fd",
        },
      }],
    });
    const empty = await ensureExomuxSessionDirectories(stateRoot, "empty");
    await writeExomuxHostDescriptor(empty.descriptorPath, {
      schemaVersion: 1,
      hostId: "dead-empty",
      url: "ws://127.0.0.1:9/exomux/v1",
      token: createExomuxAuthToken(),
      pid: Deno.pid,
      startedAt: Date.now() - 10_000,
    });

    const probes = await probeExomuxSessions({ stateRoot, timeoutMs: 300, processProbe: () => "dead" });
    assertEquals(probes.map((p) => p.name), ["work"]);
    assertEquals(probes[0]!.state, "saved");
    assertEquals(probes[0]!.terminals[0]!.title, "agy: repo");
    assertEquals(await readExomuxHostDescriptor(work.descriptorPath).catch(() => undefined), undefined);
    assertEquals((await readExomuxTerminalsSnapshot(work.terminalsPath))?.terminals.length, 1);
    const listing = formatExomuxSessionList(probes);
    assertStringIncludes(listing, "saved");
    assertStringIncludes(listing, "1 saved: agy: repo");
    assertEquals(resolveExomuxSessionPaths(stateRoot, "work").terminalsPath, work.terminalsPath);
    // Empty stopped session was swept.
    let emptyExists = true;
    try {
      await Deno.lstat(empty.stateDirectory);
    } catch {
      emptyExists = false;
    }
    assertEquals(emptyExists, false);
  } finally {
    await Deno.remove(stateRoot, { recursive: true }).catch(() => undefined);
  }
});

Deno.test("restorePersistedExomuxTerminals honors autoResumeAgents and remaps stored layout", async () => {
  const dir = await Deno.makeTempDir({ prefix: "exomux-restore-test-" });
  try {
    const terminalsPath = `${dir}/terminals.json`;
    await writeExomuxTerminalsSnapshot(terminalsPath, {
      schemaVersion: 1,
      savedAt: Date.now(),
      hostId: "old-host",
      reason: "shutdown",
      terminals: [{
        sessionId: "old-1",
        title: "agent-pane",
        command: "/bin/sh",
        args: [],
        cwd: dir,
        columns: 100,
        rows: 30,
        createdAt: 1,
        updatedAt: 2,
        running: true,
        agent: {
          provider: "agy",
          binary: "agy",
          sessionId: "aaaa1111-1111-4111-8111-111111111111",
          cwd: dir,
          resumeArgs: ["--conversation", "aaaa1111-1111-4111-8111-111111111111"],
          detectionSource: "fd",
        },
      }],
    });
    const fakeStoreMap = new Map<string, unknown>([
      [
        "showcase:exomux:workspace",
        { windowing: { windowIds: ["sessions", "terminal-old-1"], activeWindowId: "terminal-old-1", placements: [] } },
      ],
    ]);
    const store = {
      get: (k: string) => Promise.resolve(fakeStoreMap.get(k)),
      set: (k: string, v: unknown) => {
        fakeStoreMap.set(k, v);
        return Promise.resolve();
      },
      delete: (k: string) => {
        fakeStoreMap.delete(k);
        return Promise.resolve();
      },
    };
    const client = new FakeExomuxClient([]);
    const result = await restorePersistedExomuxTerminals({
      terminalsPath,
      client,
      store,
      storageKey: "showcase:exomux:workspace",
      autoResumeAgents: true,
    });
    assertEquals(result.restoredCount, 1);
    assertEquals(result.resumedAgents, ["agy"]);
    assertStringIncludes(result.statusMessage ?? "", "1 agent resumed: agy");
    assertEquals(client.spawned[0]!.command, "/bin/sh");
    assertEquals(client.spawned[0]!.args?.slice(2), [
      "exomux-resume",
      "agy",
      "--conversation",
      "aaaa1111-1111-4111-8111-111111111111",
    ]);
    const updatedLayout = fakeStoreMap.get("showcase:exomux:workspace") as {
      windowing: { windowIds: string[]; activeWindowId: string };
    };
    assertEquals(updatedLayout.windowing.activeWindowId, `terminal-${result.idMap["old-1"]}`);

    // autoResumeAgents: false spawns the plain shell in cwd.
    const plain = buildExomuxRestoreSpawnOptions(
      (await readExomuxTerminalsSnapshot(terminalsPath))!.terminals[0]!,
      { autoResumeAgents: false, defaultShell: "/bin/sh" },
    );
    assertEquals(plain.command, "/bin/sh");
    assertEquals(plain.args, undefined);
    assertEquals(plain.cwd, dir);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => undefined);
  }
});

Deno.test({
  name: "real PTY restore wrapper invokes agent resume args in cwd and falls back to shell on exit",
  ignore: Deno.build.os !== "linux",
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "exomux-pty-restore-" });
    const markerFile = `${dir}/resumed.txt`;
    const fakeBin = `${dir}/agy`;
    await Deno.writeTextFile(
      fakeBin,
      `#!/bin/sh\necho "CWD=$(pwd) ARGS=$*" > "${markerFile}"\nexit 0\n`,
    );
    await Deno.chmod(fakeBin, 0o755);

    const backend = runtimeHost.runtime === "bun" ? createBunPtyTerminalBackend() : await (async () => {
      const { createSigmaPtyTerminalBackend } = await import("@ubernaut/exotui/terminal");
      return await createSigmaPtyTerminalBackend();
    })().catch(() => undefined);
    if (!backend) {
      await Deno.remove(dir, { recursive: true }).catch(() => undefined);
      return;
    }

    const spawnOptions = buildExomuxRestoreSpawnOptions({
      sessionId: "old-real",
      title: "real-agy",
      command: "/bin/sh",
      args: [],
      cwd: dir,
      columns: 80,
      rows: 24,
      createdAt: 1,
      updatedAt: 2,
      running: true,
      agent: {
        provider: "agy",
        binary: "agy",
        resolvedBinary: fakeBin,
        sessionId: "bbbb2222-2222-4222-8222-222222222222",
        cwd: dir,
        resumeArgs: ["--conversation", "bbbb2222-2222-4222-8222-222222222222"],
        detectionSource: "fd",
      },
    }, { autoResumeAgents: true, defaultShell: "/bin/sh" });

    let output = "";
    const handle = backend.spawn({
      ...spawnOptions,
      onData: (chunk) => {
        output += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
      },
    });
    try {
      // Wait for fake agent to run and drop into fallback /bin/sh.
      const deadline = Date.now() + 4_000;
      let marker = "";
      while (Date.now() < deadline) {
        marker = await Deno.readTextFile(markerFile).catch(() => "");
        if (marker.includes("CWD=")) break;
        await new Promise((r) => setTimeout(r, 40));
      }
      assertStringIncludes(marker, `CWD=${dir}`);
      assertStringIncludes(marker, "ARGS=--conversation bbbb2222-2222-4222-8222-222222222222");
      // Verify the fallback interactive shell is alive and executes commands.
      await handle.write("echo SHELL_ALIVE\n");
      const shellDeadline = Date.now() + 4_000;
      while (Date.now() < shellDeadline && !output.includes("SHELL_ALIVE")) {
        await new Promise((r) => setTimeout(r, 40));
      }
      assertStringIncludes(output, "SHELL_ALIVE");
      await handle.write("exit\n");
      await handle.closed;
    } finally {
      await handle.dispose().catch(() => undefined);
      await Deno.remove(dir, { recursive: true }).catch(() => undefined);
    }
  },
});

Deno.test("serveExomuxHost persists snapshot cleanly via shutdown RPC", async () => {
  const dir = await Deno.makeTempDir({ prefix: "exomux-serve-persist-" });
  const terminalsPath = `${dir}/terminals.json`;
  const authToken = createExomuxAuthToken();
  const server = serveExomuxHost({
    authToken,
    backend: createProcessTerminalBackend(),
    persistence: {
      snapshotPath: () => terminalsPath,
      intervalMs: 60_000,
    },
  });
  try {
    await server.address;
    await server.shutdown();
    const snapshot = await readExomuxTerminalsSnapshot(terminalsPath);
    assert(snapshot);
    assertEquals(snapshot.reason, "shutdown");
    assertEquals(snapshot.terminals, []);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => undefined);
  }
});

Deno.test({
  name: "capturePersistedTerminal reads live Linux /proc tree and FD presence lock",
  ignore: runtimeHost.build.os !== "linux",
  fn: async () => {
    const dir = await Deno.realPath(await Deno.makeTempDir({ prefix: "exomux-proc-capture-" }));
    const homeDir = `${dir}/home`;
    const lockDir = `${homeDir}/.gemini/antigravity-cli/presence`;
    const binDir = `${dir}/bin`;
    const uuid = "cccc3333-3333-4333-8333-333333333333";
    const lockPath = `${lockDir}/${uuid}.lock`;
    const fakeBin = `${binDir}/agy`;
    await Deno.mkdir(lockDir, { recursive: true });
    await Deno.mkdir(binDir, { recursive: true });
    await Deno.writeTextFile(lockPath, "");
    await Deno.writeTextFile(fakeBin, "#!/bin/sh\nexit 0\n");
    await Deno.chmod(fakeBin, 0o755);

    const child = new Deno.Command("bash", {
      args: ["-c", 'exec 9<"$1"; exec -a "$2" sleep 30', "_", lockPath, fakeBin],
      cwd: dir,
      stdin: "null",
      stdout: "null",
      stderr: "null",
    }).spawn();
    try {
      const deadline = Date.now() + 2_000;
      let lockOpened = false;
      while (Date.now() < deadline) {
        try {
          for (const entry of Deno.readDirSync(`/proc/${child.pid}/fd`)) {
            const target = Deno.readLinkSync(`/proc/${child.pid}/fd/${entry.name}`);
            if (target === lockPath) {
              lockOpened = true;
              break;
            }
          }
        } catch {
          // Process may still be starting up.
        }
        if (lockOpened) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      assert(lockOpened, "expected fake agy child to hold presence lock FD open");

      const captured = await capturePersistedTerminal(
        {
          sessionId: "live-proc-1",
          title: "agy",
          command: fakeBin,
          args: [lockPath],
          leaderPid: child.pid,
          columns: 100,
          rows: 30,
          createdAt: 1,
          updatedAt: 2,
          running: true,
        },
        {
          probeContext: {
            ...createDefaultAgentProbeContext(),
            homeDir,
          },
        },
      );
      assertEquals(captured.cwd, dir);
      assertEquals(captured.agent?.provider, "agy");
      assertEquals(captured.agent?.sessionId, uuid);
      assertEquals(captured.agent?.detectionSource, "fd");
      assertEquals(captured.agent?.resumeArgs, ["--conversation", uuid]);
    } finally {
      try {
        child.kill("SIGKILL");
      } catch {
        // Already exited.
      }
      await child.status.catch(() => undefined);
      await Deno.remove(dir, { recursive: true }).catch(() => undefined);
    }
  },
});

function createControllableBackend(): {
  backend: TerminalBackend;
  markExited(index?: number): void;
} {
  const inner = createProcessTerminalBackend();
  const entries: Array<{
    running: boolean;
    real: TerminalSessionHandle;
    resolveClosed: (inspection: ProcessSessionInspection) => void;
  }> = [];
  return {
    backend: {
      id: "controllable-test",
      label: "Controllable test backend",
      pty: false,
      spawn(options: TerminalBackendSpawnOptions): TerminalSessionHandle {
        const real = inner.spawn(options);
        let resolveClosed!: (inspection: ProcessSessionInspection) => void;
        const closed = new Promise<ProcessSessionInspection>((resolve) => {
          resolveClosed = resolve;
        });
        const entry = { running: true, real, resolveClosed };
        entries.push(entry);
        return {
          id: real.id,
          backendId: real.backendId,
          command: real.command,
          output: real.output,
          closed,
          write: (data) => real.write(data),
          resize: (cols, rows) => real.resize(cols, rows),
          kill: async (signal) => {
            entry.running = false;
            return await real.kill(signal);
          },
          inspect: () => {
            const base = real.inspect();
            return entry.running ? base : { ...base, running: false, status: "exited" };
          },
          dispose: async () => {
            entry.running = false;
            await real.dispose();
          },
        };
      },
    },
    markExited(index = 0): void {
      const entry = entries[index]!;
      entry.running = false;
      entry.resolveClosed({
        command: entry.real.command,
        commandLine: entry.real.command.command,
        status: "exited",
        running: false,
        output: entry.real.output.inspect(),
      });
    },
  };
}

Deno.test("Exomux signal shutdown preserves cached agent and title across SIGTERM agent exit", async () => {
  const dir = await Deno.makeTempDir({ prefix: "exomux-signal-agent-race-" });
  const terminalsPath = `${dir}/terminals.json`;
  const authToken = createExomuxAuthToken();
  let agentAlive = true;
  const host = new ExomuxHostController({
    authToken,
    backend: createProcessTerminalBackend(),
    persistence: {
      snapshotPath: () => terminalsPath,
      intervalMs: 60_000,
      lifecycleDebounceMs: 60_000,
      captureSession: (inspectable) =>
        Promise.resolve(
          agentAlive
            ? {
              sessionId: inspectable.sessionId,
              title: "agy",
              command: inspectable.command,
              args: inspectable.args,
              cwd: dir,
              columns: inspectable.columns,
              rows: inspectable.rows,
              createdAt: inspectable.createdAt,
              updatedAt: inspectable.updatedAt,
              running: true,
              agent: {
                provider: "agy",
                binary: "agy",
                sessionId: "dddd4444-4444-4444-8444-444444444444",
                cwd: dir,
                resumeArgs: ["--conversation", "dddd4444-4444-4444-8444-444444444444"],
                detectionSource: "fd",
              },
            }
            : {
              sessionId: inspectable.sessionId,
              title: "bash",
              command: inspectable.command,
              args: inspectable.args,
              cwd: dir,
              columns: inspectable.columns,
              rows: inspectable.rows,
              createdAt: inspectable.createdAt,
              updatedAt: inspectable.updatedAt,
              running: true,
            },
        ),
    },
  });
  const conn = host.connect({ send: () => {}, close: () => {} });
  try {
    await conn.receive(encodeExomuxMessage({ version: 1, type: "auth", token: authToken }));
    await conn.receive(encodeExomuxMessage({
      version: 1,
      type: "spawn",
      requestId: 1,
      command: "/bin/sh",
      args: ["-c", "sleep 30"],
      cwd: dir,
      columns: 90,
      rows: 28,
    }));
    await host.persistNow("periodic");
    agentAlive = false;

    await host.shutdown({ fromSignal: true });

    const snapshot = await readExomuxTerminalsSnapshot(terminalsPath);
    assert(snapshot);
    assertEquals(snapshot.reason, "shutdown");
    assertEquals(snapshot.terminals.length, 1);
    assertEquals(snapshot.terminals[0]!.title, "agy");
    assertEquals(snapshot.terminals[0]!.agent?.provider, "agy");
    assertEquals(snapshot.terminals[0]!.agent?.sessionId, "dddd4444-4444-4444-8444-444444444444");
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => undefined);
  }
});

Deno.test("Exomux signal shutdown preserves recently-exited sessions and skips stale exited ones", async () => {
  const dir = await Deno.makeTempDir({ prefix: "exomux-signal-grace-" });
  try {
    // Case A: recently exited (within 5s grace window) stays in snapshot with cached agent.
    const recentPath = `${dir}/recent.json`;
    let recentNow = 10_000;
    const recentBackend = createControllableBackend();
    const recentToken = createExomuxAuthToken();
    const recentHost = new ExomuxHostController({
      authToken: recentToken,
      backend: recentBackend.backend,
      now: () => recentNow,
      persistence: {
        snapshotPath: () => recentPath,
        intervalMs: 60_000,
        lifecycleDebounceMs: 60_000,
        captureSession: (inspectable) =>
          Promise.resolve({
            sessionId: inspectable.sessionId,
            title: "codex",
            command: inspectable.command,
            args: inspectable.args,
            cwd: dir,
            columns: inspectable.columns,
            rows: inspectable.rows,
            createdAt: inspectable.createdAt,
            updatedAt: inspectable.updatedAt,
            running: true,
            agent: {
              provider: "codex",
              binary: "codex",
              sessionId: "eeee5555-5555-4555-8555-555555555555",
              cwd: dir,
              resumeArgs: ["resume", "eeee5555-5555-4555-8555-555555555555"],
              detectionSource: "fd",
            },
          }),
      },
    });
    const recentConn = recentHost.connect({ send: () => {}, close: () => {} });
    await recentConn.receive(encodeExomuxMessage({ version: 1, type: "auth", token: recentToken }));
    await recentConn.receive(encodeExomuxMessage({
      version: 1,
      type: "spawn",
      requestId: 1,
      command: "/bin/sh",
      args: ["-c", "sleep 30"],
      cwd: dir,
    }));
    await recentHost.persistNow("periodic");
    recentBackend.markExited(0);
    await Promise.resolve();
    await Promise.resolve();
    recentNow += 500;
    await recentHost.shutdown({ fromSignal: true });

    const recentSnapshot = await readExomuxTerminalsSnapshot(recentPath);
    assert(recentSnapshot);
    assertEquals(recentSnapshot.terminals.length, 1);
    assertEquals(recentSnapshot.terminals[0]!.agent?.provider, "codex");

    // Case B: stale exited (> 5s grace window) is skipped while another live session is captured.
    const stalePath = `${dir}/stale.json`;
    let staleNow = 20_000;
    const staleBackend = createControllableBackend();
    const staleToken = createExomuxAuthToken();
    const staleHost = new ExomuxHostController({
      authToken: staleToken,
      backend: staleBackend.backend,
      now: () => staleNow,
      persistence: {
        snapshotPath: () => stalePath,
        intervalMs: 60_000,
        lifecycleDebounceMs: 60_000,
        captureSession: (inspectable) =>
          Promise.resolve({
            sessionId: inspectable.sessionId,
            title: inspectable.title,
            command: inspectable.command,
            args: inspectable.args,
            cwd: dir,
            columns: inspectable.columns,
            rows: inspectable.rows,
            createdAt: inspectable.createdAt,
            updatedAt: inspectable.updatedAt,
            running: true,
          }),
      },
    });
    const staleConn = staleHost.connect({ send: () => {}, close: () => {} });
    await staleConn.receive(encodeExomuxMessage({ version: 1, type: "auth", token: staleToken }));
    await staleConn.receive(encodeExomuxMessage({
      version: 1,
      type: "spawn",
      requestId: 1,
      command: "/bin/sh",
      args: ["-c", "sleep 30"],
      cwd: dir,
      title: "stale-pane",
    }));
    await staleConn.receive(encodeExomuxMessage({
      version: 1,
      type: "spawn",
      requestId: 2,
      command: "/bin/sh",
      args: ["-c", "sleep 30"],
      cwd: dir,
      title: "live-pane",
    }));
    await staleHost.persistNow("periodic");
    staleBackend.markExited(0);
    await Promise.resolve();
    await Promise.resolve();
    staleNow += 10_000;
    await staleHost.shutdown({ fromSignal: true });

    const staleSnapshot = await readExomuxTerminalsSnapshot(stalePath);
    assert(staleSnapshot);
    assertEquals(staleSnapshot.terminals.map((t) => t.title), ["live-pane"]);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => undefined);
  }
});

Deno.test("Exomux signal shutdown never clobbers a non-empty snapshot with an empty list", async () => {
  const dir = await Deno.makeTempDir({ prefix: "exomux-signal-noclobber-" });
  const terminalsPath = `${dir}/terminals.json`;
  const authToken = createExomuxAuthToken();
  try {
    await writeExomuxTerminalsSnapshot(terminalsPath, {
      schemaVersion: 1,
      savedAt: 1_000,
      hostId: "previous-host",
      reason: "periodic",
      terminals: [{
        sessionId: "saved-1",
        title: "important",
        command: "/bin/bash",
        args: [],
        cwd: dir,
        columns: 80,
        rows: 24,
        createdAt: 1,
        updatedAt: 2,
        running: true,
      }],
    });
    const host = new ExomuxHostController({
      authToken,
      backend: createProcessTerminalBackend(),
      persistence: {
        snapshotPath: () => terminalsPath,
        intervalMs: 60_000,
      },
    });
    await host.shutdown({ fromSignal: true });

    const snapshot = await readExomuxTerminalsSnapshot(terminalsPath);
    assert(snapshot);
    assertEquals(snapshot.reason, "periodic");
    assertEquals(snapshot.terminals.length, 1);
    assertEquals(snapshot.terminals[0]!.sessionId, "saved-1");
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => undefined);
  }
});

Deno.test("Exomux RPC shutdown trusts live capture instead of stale cached agent", async () => {
  const dir = await Deno.makeTempDir({ prefix: "exomux-rpc-shutdown-live-" });
  const terminalsPath = `${dir}/terminals.json`;
  const authToken = createExomuxAuthToken();
  let agentRunning = true;
  const host = new ExomuxHostController({
    authToken,
    backend: createProcessTerminalBackend(),
    persistence: {
      snapshotPath: () => terminalsPath,
      intervalMs: 60_000,
      lifecycleDebounceMs: 60_000,
      captureSession: (inspectable) =>
        Promise.resolve(
          agentRunning
            ? {
              sessionId: inspectable.sessionId,
              title: "agy",
              command: inspectable.command,
              args: inspectable.args,
              cwd: dir,
              columns: inspectable.columns,
              rows: inspectable.rows,
              createdAt: inspectable.createdAt,
              updatedAt: inspectable.updatedAt,
              running: true,
              agent: {
                provider: "agy",
                binary: "agy",
                sessionId: "ffff6666-6666-4666-8666-666666666666",
                cwd: dir,
                resumeArgs: ["--conversation", "ffff6666-6666-4666-8666-666666666666"],
                detectionSource: "fd",
              },
            }
            : {
              sessionId: inspectable.sessionId,
              title: "bash",
              command: inspectable.command,
              args: inspectable.args,
              cwd: dir,
              columns: inspectable.columns,
              rows: inspectable.rows,
              createdAt: inspectable.createdAt,
              updatedAt: inspectable.updatedAt,
              running: true,
            },
        ),
    },
  });
  const conn = host.connect({ send: () => {}, close: () => {} });
  try {
    await conn.receive(encodeExomuxMessage({ version: 1, type: "auth", token: authToken }));
    await conn.receive(encodeExomuxMessage({
      version: 1,
      type: "spawn",
      requestId: 1,
      command: "/bin/sh",
      args: ["-c", "sleep 30"],
      cwd: dir,
    }));
    await host.persistNow("periodic");
    agentRunning = false;

    await host.shutdown();

    const snapshot = await readExomuxTerminalsSnapshot(terminalsPath);
    assert(snapshot);
    assertEquals(snapshot.reason, "shutdown");
    assertEquals(snapshot.terminals.length, 1);
    assertEquals(snapshot.terminals[0]!.agent, undefined);
    assertEquals(snapshot.terminals[0]!.title, "bash");
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => undefined);
  }
});

Deno.test("describeExomuxStaleDaemonWarning reports pre-0.7, pre-0.8, and current daemons accurately", () => {
  const base = {
    schemaVersion: 1 as const,
    hostId: "host-1",
    url: "ws://127.0.0.1:40000/exomux/v1",
    token: createExomuxAuthToken(),
    pid: 48434,
    startedAt: 1,
  };
  assertEquals(
    describeExomuxStaleDaemonWarning({ launched: true, descriptor: base, persistSessions: true }),
    undefined,
  );
  const pre07 = describeExomuxStaleDaemonWarning({ launched: false, descriptor: base, persistSessions: true });
  assert(pre07);
  assertStringIncludes(pre07, "daemon predates this client");
  assertStringIncludes(pre07, "48434");

  const v07 = {
    ...base,
    sanitizedChildEnv: true as const,
    queryArbitration: true as const,
    screenSnapshot: true as const,
  };
  const pre08 = describeExomuxStaleDaemonWarning({ launched: false, descriptor: v07, persistSessions: true });
  assert(pre08);
  assertStringIncludes(pre08, "session persistence");
  assertStringIncludes(pre08, "restart it (kill 48434)");

  assertEquals(
    describeExomuxStaleDaemonWarning({ launched: false, descriptor: v07, persistSessions: false }),
    undefined,
  );
  assertEquals(
    describeExomuxStaleDaemonWarning({
      launched: false,
      descriptor: { ...v07, sessionPersistence: true },
      persistSessions: true,
    }),
    undefined,
  );
});
