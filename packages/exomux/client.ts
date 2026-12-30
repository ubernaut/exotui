// Copyright 2023 Im-Beast. MIT license.

import { type RuntimeFile, type RuntimeFileInfo, runtimeHost } from "@ubernaut/exotui/runtime";

import {
  createExomuxAuthToken,
  decodeExomuxData,
  decodeExomuxServerMessage,
  encodeExomuxData,
  encodeExomuxMessage,
  EXOMUX_PROTOCOL_VERSION,
  type ExomuxAcknowledgedMessage,
  type ExomuxAttachedMessage,
  type ExomuxClientRequest,
  type ExomuxErrorMessage,
  type ExomuxServerMessage,
  type ExomuxSessionDescriptor,
  isExomuxAuthToken,
} from "./protocol.ts";
import type {
  ExomuxAttachResult,
  ExomuxClientPort,
  ExomuxConnectionState,
  ExomuxOutputFrame,
  ExomuxSessionSummary,
  ExomuxSpawnOptions,
} from "./model.ts";
import { exomuxDebugLog } from "./debug_log.ts";

const DESCRIPTOR_SCHEMA_VERSION = 1 as const;
const DEFAULT_CONNECT_TIMEOUT_MS = 6_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 8_000;
const STARTUP_POLL_MS = 40;
/**
 * How long a `host.json.lock` is honoured before it is treated as abandoned.
 * A launching client holds one while it starts a daemon, so anything that
 * reasons about "this session has no descriptor" must respect the same window
 * or it will judge a session that is coming up as one that has gone away.
 */
export const EXOMUX_STARTUP_LOCK_STALE_MS = 30_000;
const STARTUP_LOCK_STALE_MS = EXOMUX_STARTUP_LOCK_STALE_MS;
// One maximum-sized output frame is about 87.5 KiB after base64/JSON encoding.
// Sixteen frames leave useful headroom beneath legacy hosts' 2 MiB outbound cap.
const MAX_ATTACH_REPLAY_FRAMES = 16;

/** Private descriptor written by the daemon after its loopback listener is ready. */
export interface ExomuxLocalHostDescriptor {
  readonly schemaVersion: typeof DESCRIPTOR_SCHEMA_VERSION;
  readonly hostId: string;
  readonly url: string;
  readonly token: string;
  readonly pid: number;
  readonly startedAt: number;
  /** New hosts advertise replay backpressure; absence identifies legacy queue behavior. */
  readonly flowControlledReplay?: true;
  readonly sharedWorkspace?: true;
  /** Absence identifies a daemon that hands PTY children the host terminal's identity. */
  readonly sanitizedChildEnv?: true;
  /** New hosts arbitrate `reply` messages so only one attached client answers child queries. */
  readonly queryArbitration?: true;
  /** New hosts maintain a shadow screen model to restore rotated replays via ANSI snapshots. */
  readonly screenSnapshot?: true;
  /** New hosts persist live terminal metadata to `terminals.json` for cold-restart restore. */
  readonly sessionPersistence?: true;
}

/** Minimal WebSocket seam used by deterministic client tests. */
export interface ExomuxWebSocketLike {
  readonly readyState: number;
  readonly bufferedAmount: number;
  binaryType: BinaryType;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: Event & { data?: unknown }) => void): void;
  removeEventListener(type: string, listener: (event: Event & { data?: unknown }) => void): void;
}

export interface ConnectExomuxWebSocketOptions {
  readonly url: string;
  readonly authToken: string;
  readonly requestTimeoutMs?: number;
  readonly flowControlledReplay?: boolean;
  readonly sharedWorkspace?: boolean;
  readonly queryArbitration?: boolean;
  readonly screenSnapshot?: boolean;
  /** Retry lost transports after authentication; never launches or replaces a daemon. Default: true. */
  readonly reconnect?: boolean;
  /** Initial retry delay, doubling up to five seconds. */
  readonly reconnectDelayMs?: number;
  readonly createWebSocket?: (url: string) => ExomuxWebSocketLike;
}

/** How the bootstrap may resolve the recorded local host. */
export type ExomuxConnectMode = "attach-or-launch" | "attach-only" | "launch-only";

/** What the recorded pid turns out to be once the host stops answering. */
export type ExomuxProcessProbeResult = "dead" | "foreign" | "daemon" | "unknown";

/** Injectable pid inspection so bootstrap recovery is deterministic in tests. */
export type ExomuxProcessProbe = (pid: number) => ExomuxProcessProbeResult | Promise<ExomuxProcessProbeResult>;

/** Why a recorded descriptor had to be cleared before this connection. */
export interface ExomuxDescriptorRecovery {
  /** `stale-process`: the pid is dead or recycled. `unresponsive-host`: it looks like a daemon but never answered. */
  readonly reason: "stale-process" | "unresponsive-host";
  readonly pid: number;
  readonly hostId: string;
  /** Set when the unresponsive descriptor was preserved for inspection instead of removed. */
  readonly quarantinedPath?: string;
}

/** Bounded client bootstrap options for reusing or launching the local host. */
export interface ConnectExomuxLocalHostOptions {
  readonly stateDirectory?: string;
  readonly descriptorPath?: string;
  readonly mainModuleUrl?: URL;
  readonly timeoutMs?: number;
  readonly requestTimeoutMs?: number;
  readonly mode?: ExomuxConnectMode;
  /** Whether a newly launched daemon should persist terminal snapshots (`--memory` when false). */
  readonly persistSessions?: boolean;
  readonly processProbe?: ExomuxProcessProbe;
  readonly createWebSocket?: (url: string) => ExomuxWebSocketLike;
  readonly spawnDaemon?: (options: {
    readonly descriptorPath: string;
    readonly authToken: string;
    readonly mainModuleUrl: URL;
  }) => void | Promise<void>;
}

export interface ConnectedExomuxLocalHost {
  readonly client: ExomuxWebSocketClient;
  readonly descriptor: ExomuxLocalHostDescriptor;
  readonly launched: boolean;
  /** Present when a crashed or wedged predecessor's descriptor was cleared first. */
  readonly recovery?: ExomuxDescriptorRecovery;
}

interface ExomuxStartupLock {
  readonly file: RuntimeFile;
  readonly token: string;
}

/** One piece of shared desktop state, as relayed by the host. */
export interface ExomuxWorkspaceUpdate {
  readonly key: string;
  readonly revision: number;
  readonly payload: unknown;
}

export class ExomuxClientError extends Error {
  constructor(readonly code: string, message: string, readonly closeCode?: number, readonly closeReason?: string) {
    super(message);
    this.name = "ExomuxClientError";
  }
}

interface PendingRequest {
  readonly expected: ReadonlySet<ExomuxServerMessage["type"]>;
  readonly resolve: (message: ExomuxServerMessage) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

type ExomuxRequestWithoutId = ExomuxClientRequest extends infer Request
  ? Request extends ExomuxClientRequest ? Omit<Request, "requestId"> : never
  : never;

interface ClientAttachment {
  readonly sessionId: string;
  readonly onOutput: (frame: ExomuxOutputFrame) => void;
  readonly onSession?: (session: ExomuxSessionSummary) => void;
  readonly replay: ExomuxOutputFrame[];
  readonly liveQueue: ExomuxOutputFrame[];
  /** WebSocket delivery and host replay are monotonic for each session. */
  highestSequence: number;
  barrier?: number;
  collecting: boolean;
  /** Fulfilled with an error when replay cannot complete; never rejects orphaned. */
  readonly replayReady: Promise<Error | undefined>;
  readonly settleReplay: (error?: Error) => void;
}

interface ExomuxAttachmentOptions {
  readonly sinceSequence?: number;
  readonly onOutput: (frame: ExomuxOutputFrame) => void;
  readonly onSession?: (session: ExomuxSessionSummary) => void;
}

/** Strict request-correlated client for the detached local WebSocket host. */
export class ExomuxWebSocketClient implements ExomuxClientPort {
  #socket: ExomuxWebSocketLike;
  readonly #options: ConnectExomuxWebSocketOptions;
  readonly #reconnectDelayMs: number;
  readonly #connectionListeners = new Set<(state: ExomuxConnectionState) => void>();
  #reconnectTimer?: ReturnType<typeof setTimeout>;
  #reconnectAttempt = 0;
  #lastDisconnect?: Error;
  readonly #authToken: string;
  readonly #requestTimeoutMs: number;
  readonly #flowControlledReplay: boolean;
  readonly #sharedWorkspace: boolean;
  readonly #queryArbitration: boolean;
  readonly #screenSnapshot: boolean;
  readonly #pending = new Map<number, PendingRequest>();
  readonly #attachments = new Map<string, ClientAttachment>();
  readonly #sessionListeners = new Set<(session: ExomuxSessionSummary) => void>();
  readonly #workspaceListeners = new Set<(state: ExomuxWorkspaceUpdate) => void>();
  readonly #latestSequences = new Map<string, number>();
  /** Authentication completion is a result so late consumers cannot orphan a rejection. */
  #readyResult!: Promise<Error | undefined>;
  #attachTail: Promise<void> = Promise.resolve();
  #settleReady!: (error?: Error) => void;
  #readyTimer?: ReturnType<typeof setTimeout>;
  #hostId?: string;
  #terminalError?: Error;
  #connected = false;
  #disposed = false;
  #requestId = 0;

  readonly #onOpen = (_event: Event & { data?: unknown }) => {
    if (this.#disposed || this.#terminalError) return;
    try {
      this.#socket.send(encodeExomuxMessage({
        version: EXOMUX_PROTOCOL_VERSION,
        type: "auth",
        token: this.#authToken,
      }));
    } catch {
      this.#failConnection(new ExomuxClientError("auth-send-failed", "Could not authenticate with Exomux host."));
    }
  };
  readonly #onMessage = (event: Event & { data?: unknown }) => this.#acceptMessage(event.data);
  readonly #onClose = (event: Event & { data?: unknown }) => {
    if (this.#disposed) return;
    const { code, reason } = event as CloseEvent;
    const detail = code === undefined ? "" : ` (${code}${reason ? `: ${reason.slice(0, 120)}` : ""})`;
    const error = new ExomuxClientError(
      "connection-closed",
      `Exomux host connection closed${detail}.`,
      code,
      reason?.slice(0, 120),
    );
    // An error event can precede close. Retain the more useful close details
    // even when that error already started recovery.
    if (this.#terminalError) {
      exomuxDebugLog("connection", error.message);
      if (this.#terminalError instanceof ExomuxClientError && this.#terminalError.code === "connection-error") {
        this.#lastDisconnect = error;
        this.#notifyConnection();
      }
    } else this.#failConnection(error);
  };
  readonly #onError = (_event: Event & { data?: unknown }) => {
    if (this.#disposed) return;
    this.#failConnection(new ExomuxClientError("connection-error", "Exomux host connection failed."));
  };

  constructor(options: ConnectExomuxWebSocketOptions) {
    const url = normalizeLoopbackWebSocketUrl(options.url);
    if (!isExomuxAuthToken(options.authToken)) {
      throw new ExomuxClientError("invalid-auth", "Exomux host token is invalid.");
    }
    this.#authToken = options.authToken;
    this.#requestTimeoutMs = normalizeTimeout(options.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS);
    this.#reconnectDelayMs = normalizeTimeout(options.reconnectDelayMs, 250);
    this.#flowControlledReplay = options.flowControlledReplay === true;
    this.#sharedWorkspace = options.sharedWorkspace === true;
    this.#queryArbitration = options.queryArbitration === true;
    this.#screenSnapshot = options.screenSnapshot === true;
    this.#options = { ...options, url };
    this.#socket = options.createWebSocket?.(url) ?? new WebSocket(url);
    this.#listen();
  }

  #listen(): void {
    this.#socket.binaryType = "arraybuffer";
    this.#readyResult = new Promise<Error | undefined>((resolve) => {
      this.#settleReady = resolve;
    });
    this.#socket.addEventListener("open", this.#onOpen);
    this.#socket.addEventListener("message", this.#onMessage);
    this.#socket.addEventListener("close", this.#onClose);
    this.#socket.addEventListener("error", this.#onError);
    this.#readyTimer = setTimeout(() => {
      this.#failConnection(new ExomuxClientError("connect-timeout", "Exomux host authentication timed out."));
    }, this.#requestTimeoutMs);
  }

  get connected(): boolean {
    return this.#connected && !this.#disposed;
  }

  get queryArbitration(): boolean {
    return this.#queryArbitration;
  }

  get hostId(): string | undefined {
    return this.#hostId;
  }

  get connectionState(): ExomuxConnectionState {
    return {
      connected: this.connected,
      reconnecting: this.#reconnectTimer !== undefined ||
        (!this.#disposed && this.#hostId !== undefined && !this.#connected && !this.#terminalError),
      error: this.#lastDisconnect,
    };
  }

  subscribeConnection(listener: (state: ExomuxConnectionState) => void): () => void {
    this.#connectionListeners.add(listener);
    return () => {
      this.#connectionListeners.delete(listener);
    };
  }

  #notifyConnection(): void {
    const state = this.connectionState;
    for (const listener of [...this.#connectionListeners]) {
      try {
        listener(state);
      } catch { /* A consumer cannot stop transport recovery. */ }
    }
  }

  /** Waits until the host has accepted the first-message authentication token. */
  async ready(): Promise<this> {
    const error = await this.#readyResult;
    if (error) throw error;
    if (this.#terminalError) throw this.#terminalError;
    return this;
  }

  list(): Promise<readonly ExomuxSessionSummary[]> {
    return this.#list();
  }

  async #list(deadline?: number): Promise<readonly ExomuxSessionSummary[]> {
    const response = await this.#request({ version: 1, type: "list" }, ["sessions"], deadline);
    if (response.type !== "sessions") throw responseMismatch();
    const sessions = response.sessions.map(sessionSummary);
    for (const session of sessions) this.#rememberSession(session);
    return sessions;
  }

  async spawn(options: ExomuxSpawnOptions): Promise<ExomuxSessionSummary> {
    const response = await this.#request({
      version: 1,
      type: "spawn",
      command: options.command,
      ...(options.args ? { args: [...options.args] } : {}),
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.env ? { env: { ...options.env } } : {}),
      ...(options.columns !== undefined ? { columns: options.columns } : {}),
      ...(options.rows !== undefined ? { rows: options.rows } : {}),
      ...(options.title !== undefined ? { title: options.title } : {}),
    }, ["spawned"]);
    if (response.type !== "spawned") throw responseMismatch();
    const session = sessionSummary(response.session);
    this.#rememberSession(session);
    return session;
  }

  attach(
    sessionId: string,
    options: ExomuxAttachmentOptions,
  ): Promise<ExomuxAttachResult> {
    const deadline = Date.now() + this.#requestTimeoutMs;
    if (this.#flowControlledReplay) return this.#attachSession(sessionId, options, deadline);
    // Legacy hosts enqueue a complete replay synchronously. Serialize these
    // handshakes so several terminals cannot aggregate past one socket's cap.
    const operation = this.#attachTail.then(() => this.#attachSession(sessionId, options, deadline));
    this.#attachTail = operation.then(() => undefined, () => undefined);
    return operation;
  }

  async #attachSession(
    sessionId: string,
    options: ExomuxAttachmentOptions,
    deadline: number,
  ): Promise<ExomuxAttachResult> {
    if (this.#attachments.has(sessionId)) {
      throw new ExomuxClientError("attachment-exists", "Exomux session already has a client attachment.");
    }
    // Refresh immediately before attaching: an initial inventory may be stale
    // by the time earlier serialized terminals finish replaying.
    if (!this.#flowControlledReplay) await this.#list(deadline);
    const requestedSince = options.sinceSequence ?? 0;
    const expectedLatest = this.#latestSequences.get(sessionId);
    const boundedSince = this.#flowControlledReplay || expectedLatest === undefined
      ? requestedSince
      : Math.max(requestedSince, expectedLatest - MAX_ATTACH_REPLAY_FRAMES);
    let settleReplay!: (error?: Error) => void;
    const replayReady = new Promise<Error | undefined>((resolve) => {
      settleReplay = resolve;
    });
    const attachment: ClientAttachment = {
      sessionId,
      onOutput: options.onOutput,
      onSession: options.onSession,
      replay: [],
      liveQueue: [],
      highestSequence: boundedSince,
      collecting: true,
      replayReady,
      settleReplay,
    };
    this.#attachments.set(sessionId, attachment);
    let response: ExomuxAttachedMessage;
    try {
      const message = await this.#request(
        {
          version: 1,
          type: "attach",
          sessionId,
          ...(boundedSince > 0 || options.sinceSequence !== undefined ? { afterSequence: boundedSince } : {}),
          ...(this.#screenSnapshot ? { snapshotFallback: true } : {}),
        },
        ["attached"],
        deadline,
      );
      if (message.type !== "attached") throw responseMismatch();
      response = message;
      this.#rememberSession(sessionSummary(response.session));
      attachment.barrier = response.latestSequence;
      if (
        response.latestSequence <= boundedSince ||
        response.replayFromSequence > response.latestSequence ||
        attachment.replay.some((frame) => frame.sequence >= response.latestSequence)
      ) {
        attachment.settleReplay();
      }
      const replayError = await this.#waitForReplay(attachment, deadline);
      if (replayError) {
        // Once the host acknowledges an attach, abandoning its replay barrier
        // would leave an active server-side replay lane. Closing only this
        // client connection cancels that lane while daemon PTYs remain alive.
        if (!this.#terminalError) this.#failConnection(replayError);
        throw replayError;
      }
    } catch (error) {
      if (this.#attachments.get(sessionId) === attachment) this.#attachments.delete(sessionId);
      throw error;
    }
    attachment.collecting = false;
    // Frames received past the attach barrier must still be returned in order.
    // Delivering them through onOutput before this promise resolves lets the
    // caller advance its watermark (or clear on truncation) before replaying
    // the older snapshot, which can silently discard the replay.
    const replay = [...attachment.replay.splice(0), ...attachment.liveQueue.splice(0)]
      .sort((left, right) => left.sequence - right.sequence);
    return {
      session: sessionSummary(response.session),
      replay,
      truncated: response.truncated || boundedSince > requestedSince,
      ...(response.snapshot === true ? { snapshot: true } : {}),
    };
  }

  async detach(sessionId: string): Promise<boolean> {
    const response = await this.#request({ version: 1, type: "detach", sessionId }, ["ack"]);
    assertAck(response, "detach", sessionId);
    this.#attachments.delete(sessionId);
    return true;
  }

  async input(sessionId: string, data: string | Uint8Array): Promise<boolean> {
    const response = await this.#request({
      version: 1,
      type: "input",
      sessionId,
      data: encodeExomuxData(data),
    }, ["ack"]);
    assertAck(response, "input", sessionId);
    return true;
  }

  async reply(sessionId: string, data: string | Uint8Array): Promise<boolean> {
    if (!this.#queryArbitration) return await this.input(sessionId, data);
    const response = await this.#request({
      version: 1,
      type: "reply",
      sessionId,
      data: encodeExomuxData(data),
    }, ["ack"]);
    assertAck(response, "reply", sessionId);
    return true;
  }

  async resize(sessionId: string, columns: number, rows: number): Promise<boolean> {
    const response = await this.#request({ version: 1, type: "resize", sessionId, columns, rows }, ["ack"]);
    assertAck(response, "resize", sessionId);
    return true;
  }

  subscribeSessions(listener: (session: ExomuxSessionSummary) => void): () => void {
    this.#sessionListeners.add(listener);
    return () => {
      this.#sessionListeners.delete(listener);
    };
  }

  /**
   * Publishes one piece of shared desktop state. The host retains the newest
   * revision and relays it to every other attached client; a stale revision is
   * dropped, so a reconnecting client cannot roll the desktop back.
   */
  async publishWorkspace(key: string, revision: number, payload: unknown): Promise<boolean> {
    // A daemon outlives the client that launched it, so a freshly installed
    // client routinely meets a host from the previous version. Sending a
    // message that host cannot parse is fatal — it answers an unknown type by
    // closing the connection, which takes every live terminal with it. Publish
    // only when the daemon's own descriptor said it understands the channel.
    if (!this.#sharedWorkspace) return false;
    const response = await this.#request({ version: 1, type: "workspace", key, revision, payload }, ["ack"]);
    assertAck(response, "workspace");
    return true;
  }

  /** Shared state from another client, or replayed when this client attaches. */
  subscribeWorkspace(listener: (state: ExomuxWorkspaceUpdate) => void): () => void {
    this.#workspaceListeners.add(listener);
    return () => {
      this.#workspaceListeners.delete(listener);
    };
  }

  async kill(sessionId: string): Promise<boolean> {
    const response = await this.#request({ version: 1, type: "kill", sessionId }, ["ack"]);
    assertAck(response, "kill", sessionId);
    this.#attachments.delete(sessionId);
    this.#latestSequences.delete(sessionId);
    return true;
  }

  async ping(): Promise<number> {
    const response = await this.#request({ version: 1, type: "ping" }, ["pong"]);
    if (response.type !== "pong") throw responseMismatch();
    return response.timestamp;
  }

  async shutdownHost(): Promise<boolean> {
    const response = await this.#request({ version: 1, type: "shutdown" }, ["ack"]);
    assertAck(response, "shutdown");
    return true;
  }

  /** Asks the daemon to relocate its descriptor to a new path (session rename). */
  async renameDescriptor(descriptorPath: string): Promise<boolean> {
    const response = await this.#request({ version: 1, type: "rename", descriptorPath }, ["ack"]);
    assertAck(response, "rename");
    return true;
  }

  dispose(): Promise<void> {
    if (this.#disposed) return Promise.resolve();
    this.#disposed = true;
    this.#connected = false;
    clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = undefined;
    this.#connectionListeners.clear();
    this.#clearReadyTimer();
    this.#removeSocketListeners();
    const error = this.#terminalError ?? new ExomuxClientError("client-disposed", "Exomux client was disposed.");
    this.#terminalError = error;
    this.#settleReady(error);
    this.#rejectPending(error);
    for (const attachment of this.#attachments.values()) attachment.settleReplay(error);
    this.#attachments.clear();
    this.#latestSequences.clear();
    try {
      this.#socket.close(1000, "client-disposed");
    } catch {
      // Socket teardown remains best effort and never owns host PTYs.
    }
    return Promise.resolve();
  }

  async #request(
    request: ExomuxRequestWithoutId,
    expected: readonly ExomuxServerMessage["type"][],
    deadline?: number,
  ): Promise<ExomuxServerMessage> {
    // Do not queue input or mutations across an outage: their delivery is
    // ambiguous and replaying them can execute a user's command twice.
    if (this.#hostId && !this.connected) {
      throw this.#lastDisconnect ?? new ExomuxClientError("not-connected", "Exomux client is reconnecting.");
    }
    const readyError = await this.#readyResult;
    if (readyError) throw readyError;
    if (!this.connected) {
      throw this.#terminalError ?? new ExomuxClientError("not-connected", "Exomux client is not connected.");
    }
    const timeoutMs = this.#remainingRequestTimeout(deadline);
    const requestId = this.#nextRequestId();
    const message = { ...request, requestId } as ExomuxClientRequest;
    return await new Promise<ExomuxServerMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(requestId);
        reject(requestTimeoutError());
      }, timeoutMs);
      this.#pending.set(requestId, { expected: new Set(expected), resolve, reject, timer });
      try {
        this.#socket.send(encodeExomuxMessage(message));
      } catch {
        clearTimeout(timer);
        this.#pending.delete(requestId);
        const error = new ExomuxClientError("send-failed", "Exomux host request could not be sent.");
        reject(error);
        this.#failConnection(error);
      }
    });
  }

  #acceptMessage(raw: unknown): void {
    if (this.#disposed || this.#terminalError) return;
    if (typeof raw !== "string") {
      this.#failConnection(new ExomuxClientError("binary-message", "Exomux host sent an unsupported frame."));
      return;
    }
    let message: ExomuxServerMessage;
    try {
      message = decodeExomuxServerMessage(raw);
    } catch {
      this.#failConnection(new ExomuxClientError("invalid-message", "Exomux host sent an invalid message."));
      return;
    }
    if (message.type === "ready") {
      if (this.#connected) {
        this.#failConnection(new ExomuxClientError("duplicate-ready", "Exomux host repeated authentication."));
        return;
      }
      if (this.#hostId !== undefined && this.#hostId !== message.hostId) {
        this.#failConnection(
          new ExomuxClientError("host-generation-mismatch", "Exomux host changed; reattach explicitly."),
        );
        return;
      }
      this.#connected = true;
      this.#hostId = message.hostId;
      this.#clearReadyTimer();
      this.#settleReady();
      this.#reconnectAttempt = 0;
      exomuxDebugLog("connection", "Host authenticated.");
      this.#notifyConnection();
      return;
    }
    if (!this.#connected) {
      this.#failConnection(new ExomuxClientError("ready-required", "Exomux host did not authenticate first."));
      return;
    }
    if (message.type === "workspace-state") {
      const update: ExomuxWorkspaceUpdate = {
        key: message.key,
        revision: message.revision,
        payload: message.payload,
      };
      for (const listener of [...this.#workspaceListeners]) {
        try {
          listener(update);
        } catch {
          // One listener's failure must not stop the rest from adopting.
        }
      }
      return;
    }
    if (message.type === "output") {
      this.#acceptOutput(message.sessionId, message.sequence, message.data);
      return;
    }
    if (message.type === "session-state") {
      const session = sessionSummary(message.session);
      this.#rememberSession(session);
      this.#attachments.get(message.session.id)?.onSession?.(session);
      for (const listener of [...this.#sessionListeners]) {
        try {
          listener(session);
        } catch {
          // One listener's failure must not starve the rest.
        }
      }
      return;
    }
    if (message.type === "error") {
      this.#acceptError(message);
      return;
    }
    const requestId = "requestId" in message ? message.requestId : undefined;
    if (requestId === undefined) {
      this.#failConnection(new ExomuxClientError("uncorrelated-message", "Exomux host response was uncorrelated."));
      return;
    }
    const pending = this.#pending.get(requestId);
    if (!pending) return;
    this.#pending.delete(requestId);
    clearTimeout(pending.timer);
    if (!pending.expected.has(message.type)) {
      pending.reject(responseMismatch());
      return;
    }
    pending.resolve(message);
  }

  #acceptOutput(sessionId: string, sequence: number, encoded: string): void {
    const attachment = this.#attachments.get(sessionId);
    if (!attachment) return;
    this.#rememberSequence(sessionId, sequence);
    let data: Uint8Array;
    try {
      data = decodeExomuxData(encoded);
    } catch {
      this.#failConnection(new ExomuxClientError("invalid-output", "Exomux host sent invalid terminal output."));
      return;
    }
    const frame = { sessionId, sequence, data };
    // The host assigns strictly increasing per-session sequences and WebSocket
    // preserves frame order. A watermark therefore rejects replay/live overlap
    // without retaining one Set entry for every byte stream frame forever.
    if (sequence <= attachment.highestSequence) return;
    attachment.highestSequence = sequence;
    if (!attachment.collecting) {
      attachment.onOutput(frame);
      return;
    }
    if (attachment.barrier !== undefined && sequence > attachment.barrier) attachment.liveQueue.push(frame);
    else attachment.replay.push(frame);
    if (attachment.barrier !== undefined && sequence >= attachment.barrier) attachment.settleReplay();
  }

  #acceptError(message: ExomuxErrorMessage): void {
    const error = new ExomuxClientError(message.code, message.message);
    if (message.requestId === undefined) {
      this.#failConnection(error);
      return;
    }
    const pending = this.#pending.get(message.requestId);
    if (!pending) return;
    this.#pending.delete(message.requestId);
    clearTimeout(pending.timer);
    pending.reject(error);
  }

  #nextRequestId(): number {
    if (this.#requestId >= Number.MAX_SAFE_INTEGER) {
      throw new ExomuxClientError("request-id-exhausted", "Exomux request ids are exhausted.");
    }
    return ++this.#requestId;
  }

  #rememberSession(session: ExomuxSessionSummary): void {
    this.#rememberSequence(session.id, session.sequence);
  }

  #rememberSequence(sessionId: string, sequence: number): void {
    this.#latestSequences.set(sessionId, Math.max(sequence, this.#latestSequences.get(sessionId) ?? 0));
  }

  async #waitForReplay(attachment: ClientAttachment, deadline: number): Promise<Error | undefined> {
    const timeoutMs = this.#remainingRequestTimeout(deadline);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<Error>((resolve) => {
      timer = setTimeout(() => resolve(requestTimeoutError()), timeoutMs);
    });
    try {
      return await Promise.race([attachment.replayReady, timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  #remainingRequestTimeout(deadline?: number): number {
    const remaining = deadline === undefined
      ? this.#requestTimeoutMs
      : Math.min(this.#requestTimeoutMs, Math.ceil(deadline - Date.now()));
    if (remaining <= 0) throw requestTimeoutError();
    return remaining;
  }

  #failConnection(error: Error): void {
    if (this.#disposed || this.#terminalError) return;
    this.#terminalError = error;
    this.#lastDisconnect = error;
    exomuxDebugLog("connection", `${error.name}: ${error.message}`);
    this.#connected = false;
    this.#clearReadyTimer();
    this.#settleReady(error);
    this.#rejectPending(error);
    for (const attachment of this.#attachments.values()) attachment.settleReplay(error);
    this.#attachments.clear();
    const retryable = error instanceof ExomuxClientError && [
      "connection-closed",
      "connection-error",
      "auth-send-failed",
      "send-failed",
      "connect-timeout",
      "request-timeout",
    ].includes(error.code);
    if (this.#hostId && this.#options.reconnect !== false && retryable) {
      const delay = Math.min(5_000, this.#reconnectDelayMs * 2 ** Math.min(this.#reconnectAttempt++, 5));
      this.#reconnectTimer = setTimeout(() => {
        this.#reconnectTimer = undefined;
        if (this.#disposed) return;
        this.#removeSocketListeners();
        this.#terminalError = undefined;
        try {
          this.#socket = this.#options.createWebSocket?.(this.#options.url) ?? new WebSocket(this.#options.url);
          this.#listen();
        } catch {
          this.#failConnection(new ExomuxClientError("connection-error", "Exomux host reconnect failed."));
        }
      }, delay);
    }
    this.#notifyConnection();
    try {
      this.#socket.close(1011, "client-failed");
    } catch {
      // Connection is already unusable.
    }
  }

  #rejectPending(error: Error): void {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.#pending.clear();
  }

  #clearReadyTimer(): void {
    if (this.#readyTimer !== undefined) clearTimeout(this.#readyTimer);
    this.#readyTimer = undefined;
  }

  #removeSocketListeners(): void {
    this.#socket.removeEventListener("open", this.#onOpen);
    this.#socket.removeEventListener("message", this.#onMessage);
    this.#socket.removeEventListener("close", this.#onClose);
    this.#socket.removeEventListener("error", this.#onError);
  }
}

/** Opens and authenticates one existing loopback host connection. */
export async function connectExomuxWebSocket(
  options: ConnectExomuxWebSocketOptions,
): Promise<ExomuxWebSocketClient> {
  return await new ExomuxWebSocketClient(options).ready();
}

/** Reuses a healthy daemon or atomically launches one detached local host. */
export async function connectOrLaunchExomuxLocalHost(
  options: ConnectExomuxLocalHostOptions = {},
): Promise<ConnectedExomuxLocalHost> {
  const stateDirectory = options.stateDirectory ?? defaultExomuxStateDirectory();
  const descriptorPath = options.descriptorPath ?? joinLocalPath(stateDirectory, "host.json");
  const lockPath = `${descriptorPath}.lock`;
  const timeoutMs = normalizeTimeout(options.timeoutMs, DEFAULT_CONNECT_TIMEOUT_MS);
  const mode = options.mode ?? "attach-or-launch";
  // Attaching must not leave state behind for sessions that never existed.
  if (mode !== "attach-only") await ensurePrivateExomuxStateDirectory(stateDirectory);

  let deadline = Date.now() + timeoutMs;
  let recovery: ExomuxDescriptorRecovery | undefined;
  const acceptExisting = async (
    connection: Omit<ConnectedExomuxLocalHost, "launched" | "recovery">,
  ): Promise<ConnectedExomuxLocalHost> => {
    if (mode === "launch-only") {
      await connection.client.dispose();
      throw new ExomuxClientError("session-exists", "An Exomux host is already running for this session.");
    }
    return { ...connection, launched: false, ...(recovery ? { recovery } : {}) };
  };

  const existing = await resolveExistingDescriptor(descriptorPath, options, deadline).catch((error: unknown) => {
    // A session that never launched has no state directory at all; report it
    // as absent instead of as an unsafe path.
    if (
      mode === "attach-only" && error instanceof ExomuxClientError && error.code === "unsafe-state-directory"
    ) return {} as ExistingDescriptorResolution;
    throw error;
  });
  recovery = existing.recovery;
  if (existing.connection) return await acceptExisting(existing.connection);
  if (mode === "attach-only") throw attachOnlyUnavailable(recovery);
  // Recovering from a wedged host consumed the connect budget; the replacement
  // launch gets a full window of its own so recovery cannot starve it.
  if (recovery) deadline = Date.now() + timeoutMs;

  let lock: ExomuxStartupLock | undefined;
  while (!lock) {
    lock = await tryAcquireStartupLock(lockPath);
    if (lock) break;
    const raced = await resolveExistingDescriptor(descriptorPath, options, deadline);
    recovery = raced.recovery ?? recovery;
    if (raced.connection) return await acceptExisting(raced.connection);
    if (Date.now() >= deadline) {
      throw new ExomuxClientError("startup-timeout", "Timed out waiting for the local Exomux host.");
    }
    await removeStaleStartupLock(lockPath);
    await delay(STARTUP_POLL_MS);
  }

  try {
    const raced = await resolveExistingDescriptor(descriptorPath, options, deadline);
    recovery = raced.recovery ?? recovery;
    if (raced.connection) return await acceptExisting(raced.connection);
    const authToken = createExomuxAuthToken();
    const mainModuleUrl = options.mainModuleUrl ?? new URL("./main.ts", import.meta.url);
    if (options.spawnDaemon) {
      await options.spawnDaemon({ descriptorPath, authToken, mainModuleUrl });
    } else {
      spawnDetachedExomuxDaemon({
        descriptorPath,
        authToken,
        mainModuleUrl,
        persistSessions: options.persistSessions,
      });
    }
    while (Date.now() < deadline) {
      const launched = await tryConnectDescriptor(descriptorPath, options);
      if (launched) return { ...launched, launched: true, ...(recovery ? { recovery } : {}) };
      await delay(STARTUP_POLL_MS);
    }
    throw new ExomuxClientError("startup-timeout", "The local Exomux host did not become ready.");
  } finally {
    try {
      lock.file.close();
    } finally {
      await removeStartupLockIfOwned(lockPath, lock.token);
    }
  }
}

function attachOnlyUnavailable(recovery?: ExomuxDescriptorRecovery): ExomuxClientError {
  if (recovery?.reason === "unresponsive-host") {
    return new ExomuxClientError(
      "existing-host-unreachable",
      `The recorded Exomux host (pid ${recovery.pid}) did not respond; its descriptor was ` +
        (recovery.quarantinedPath ? `quarantined at ${recovery.quarantinedPath}.` : "cleared."),
    );
  }
  if (recovery) {
    return new ExomuxClientError(
      "stale-session-host",
      `The recorded Exomux host (pid ${recovery.pid}) is gone; its stale descriptor was removed.`,
    );
  }
  return new ExomuxClientError("no-session-host", "No Exomux host is recorded for this session.");
}

/** Reads and strictly validates a private local-host descriptor. */
export async function readExomuxHostDescriptor(path: string): Promise<ExomuxLocalHostDescriptor | undefined> {
  await assertPrivateExistingDirectory(localDirname(path));
  let info: RuntimeFileInfo;
  try {
    info = await runtimeHost.lstat(path);
  } catch (error) {
    if (error instanceof runtimeHost.errors.NotFound) return undefined;
    throw error;
  }
  if (!info.isFile || info.isSymlink) {
    throw new ExomuxClientError("unsafe-descriptor", "Host descriptor is not a file.");
  }
  if (runtimeHost.build.os !== "windows" && info.mode !== null && (info.mode & 0o077) !== 0) {
    throw new ExomuxClientError("unsafe-descriptor", "Host descriptor must not be accessible by other users.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await runtimeHost.readTextFile(path));
  } catch {
    return undefined;
  }
  return normalizeExomuxHostDescriptor(parsed);
}

/** Atomically writes one owner-readable descriptor after the daemon is listening. */
export async function writeExomuxHostDescriptor(
  path: string,
  descriptorValue: ExomuxLocalHostDescriptor,
): Promise<void> {
  const descriptor = normalizeExomuxHostDescriptor(descriptorValue);
  const parent = localDirname(path);
  await ensurePrivateExomuxStateDirectory(parent);
  const temporary = `${path}.tmp-${crypto.randomUUID()}`;
  let file: RuntimeFile | undefined;
  try {
    file = await runtimeHost.open(temporary, { createNew: true, write: true, mode: 0o600 });
    const bytes = new TextEncoder().encode(`${JSON.stringify(descriptor)}\n`);
    let offset = 0;
    while (offset < bytes.length) {
      const written = await file.write(bytes.subarray(offset));
      if (written <= 0) throw new ExomuxClientError("descriptor-write-failed", "Host descriptor write stalled.");
      offset += written;
    }
    await file.sync();
    file.close();
    file = undefined;
    await runtimeHost.rename(temporary, path);
    await chmodPrivateFile(path);
  } finally {
    file?.close();
    await removeRegularFile(temporary);
  }
}

/** Removes a descriptor only when it still identifies the caller's host generation. */
export async function removeExomuxHostDescriptor(path: string, hostId: string): Promise<void> {
  const descriptor = await readExomuxHostDescriptor(path).catch(() => undefined);
  if (descriptor?.hostId === hostId) await removeRegularFile(path);
}

/** Default private state directory shared by the launcher and detached daemon. */
export function defaultExomuxStateDirectory(): string {
  let root: string | undefined;
  try {
    root = runtimeHost.build.os === "windows"
      ? runtimeHost.env.get("LOCALAPPDATA") ?? runtimeHost.env.get("USERPROFILE")
      : runtimeHost.env.get("XDG_STATE_HOME") ??
        (runtimeHost.env.get("HOME") ? joinLocalPath(runtimeHost.env.get("HOME")!, ".local/state") : undefined);
  } catch {
    root = undefined;
  }
  if (!root) throw new ExomuxClientError("state-directory-unavailable", "No private state directory is available.");
  return joinLocalPath(root, "deno-tui/exomux");
}

function sessionSummary(descriptor: ExomuxSessionDescriptor): ExomuxSessionSummary {
  const status = descriptor.running
    ? "running"
    : descriptor.status === "exited" || descriptor.status === "cancelled"
    ? "exited"
    : "failed";
  return Object.freeze({
    id: descriptor.id,
    title: descriptor.title,
    commandLine: descriptor.commandLine,
    status,
    running: descriptor.running,
    columns: descriptor.columns,
    rows: descriptor.rows,
    sequence: descriptor.latestSequence,
    createdAt: descriptor.createdAt,
    updatedAt: descriptor.updatedAt,
  });
}

function assertAck(
  message: ExomuxServerMessage,
  operation: ExomuxAcknowledgedMessage["operation"],
  sessionId?: string,
): asserts message is ExomuxAcknowledgedMessage {
  if (
    message.type !== "ack" || message.operation !== operation ||
    (sessionId !== undefined && message.sessionId !== sessionId)
  ) {
    throw responseMismatch();
  }
}

function responseMismatch(): ExomuxClientError {
  return new ExomuxClientError("response-mismatch", "Exomux host response did not match its request.");
}

function requestTimeoutError(): ExomuxClientError {
  return new ExomuxClientError("request-timeout", "Exomux host request timed out.");
}

function normalizeLoopbackWebSocketUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ExomuxClientError("invalid-url", "Exomux host URL is invalid.");
  }
  if (
    url.protocol !== "ws:" || url.username || url.password || url.hash ||
    (url.hostname !== "127.0.0.1" && url.hostname !== "[::1]" && url.hostname !== "::1")
  ) {
    throw new ExomuxClientError("invalid-url", "Exomux host must use an explicit loopback WebSocket URL.");
  }
  return url.href;
}

function normalizeExomuxHostDescriptor(value: unknown): ExomuxLocalHostDescriptor {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalidDescriptor();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Object.keys(descriptors);
  const required = ["schemaVersion", "hostId", "url", "token", "pid", "startedAt"];
  // Unknown keys are IGNORED rather than rejected: a descriptor is written by
  // whichever daemon happens to be running, which may be newer than this
  // client. Rejecting its file would strand every terminal that daemon holds.
  // Structural checks stay strict — the file is parsed, not trusted.
  if (
    Object.getPrototypeOf(value) !== Object.prototype || Object.getOwnPropertySymbols(value).length > 0 ||
    required.some((key) => !keys.includes(key)) ||
    keys.some((key) => !("value" in descriptors[key]!) || !descriptors[key]!.enumerable)
  ) {
    throw invalidDescriptor();
  }
  const record = value as Record<string, unknown>;
  if (
    record.schemaVersion !== DESCRIPTOR_SCHEMA_VERSION || typeof record.hostId !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(record.hostId) || !isExomuxAuthToken(record.token) ||
    !Number.isSafeInteger(record.pid) || (record.pid as number) < 1 ||
    typeof record.startedAt !== "number" || !Number.isFinite(record.startedAt) || record.startedAt < 0 ||
    (keys.includes("flowControlledReplay") && record.flowControlledReplay !== true) ||
    (keys.includes("sharedWorkspace") && record.sharedWorkspace !== true) ||
    (keys.includes("sanitizedChildEnv") && record.sanitizedChildEnv !== true) ||
    (keys.includes("queryArbitration") && record.queryArbitration !== true) ||
    (keys.includes("screenSnapshot") && record.screenSnapshot !== true) ||
    (keys.includes("sessionPersistence") && record.sessionPersistence !== true)
  ) {
    throw invalidDescriptor();
  }
  return Object.freeze({
    schemaVersion: 1,
    hostId: record.hostId,
    url: normalizeLoopbackWebSocketUrl(record.url as string),
    token: record.token,
    pid: record.pid as number,
    startedAt: Math.floor(record.startedAt),
    ...(record.flowControlledReplay === true ? { flowControlledReplay: true as const } : {}),
    ...(record.sharedWorkspace === true ? { sharedWorkspace: true as const } : {}),
    ...(record.sanitizedChildEnv === true ? { sanitizedChildEnv: true as const } : {}),
    ...(record.queryArbitration === true ? { queryArbitration: true as const } : {}),
    ...(record.screenSnapshot === true ? { screenSnapshot: true as const } : {}),
    ...(record.sessionPersistence === true ? { sessionPersistence: true as const } : {}),
  });
}

function invalidDescriptor(): ExomuxClientError {
  return new ExomuxClientError("invalid-descriptor", "Exomux host descriptor is invalid.");
}

async function tryConnectDescriptor(
  path: string,
  options: ConnectExomuxLocalHostOptions,
): Promise<Omit<ConnectedExomuxLocalHost, "launched"> | undefined> {
  const descriptor = await readExomuxHostDescriptor(path).catch(() => undefined);
  if (!descriptor) return undefined;
  let client: ExomuxWebSocketClient | undefined;
  try {
    client = await connectExomuxWebSocket({
      url: descriptor.url,
      authToken: descriptor.token,
      requestTimeoutMs: options.requestTimeoutMs ?? Math.min(1_500, options.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS),
      flowControlledReplay: descriptor.flowControlledReplay === true,
      sharedWorkspace: descriptor.sharedWorkspace === true,
      queryArbitration: descriptor.queryArbitration === true,
      screenSnapshot: descriptor.screenSnapshot === true,
      createWebSocket: options.createWebSocket,
    });
    await client.ping();
    if (client.hostId !== descriptor.hostId) throw new ExomuxClientError("host-generation-mismatch", "Host changed.");
    return { client, descriptor };
  } catch {
    await client?.dispose();
    return undefined;
  }
}

interface ExistingDescriptorResolution {
  readonly connection?: Omit<ConnectedExomuxLocalHost, "launched" | "recovery">;
  readonly recovery?: ExomuxDescriptorRecovery;
}

/**
 * Connects to the recorded host, or clears a descriptor that can no longer be
 * served: a dead or recycled pid is removed immediately, and a pid that still
 * looks like an Exomux daemon but never answers is quarantined once the
 * deadline passes. A crashed predecessor can therefore never permanently block
 * new launches — the old behavior of retaining the descriptor and failing did
 * exactly that whenever a crash left a wedged host or its pid was recycled.
 */
async function resolveExistingDescriptor(
  path: string,
  options: ConnectExomuxLocalHostOptions,
  deadline: number,
): Promise<ExistingDescriptorResolution> {
  let descriptor = await readExomuxHostDescriptor(path);
  if (!descriptor) return {};
  const probe = options.processProbe ?? probeExomuxHostProcess;
  while (true) {
    const connection = await tryConnectDescriptor(path, options);
    if (connection) return { connection };
    const current = await readExomuxHostDescriptor(path);
    if (!current) return {};
    descriptor = current;
    const process = await probe(descriptor.pid);
    if (process === "dead" || process === "foreign") {
      await removeExomuxHostDescriptor(path, descriptor.hostId);
      return { recovery: { reason: "stale-process", pid: descriptor.pid, hostId: descriptor.hostId } };
    }
    if (Date.now() >= deadline) {
      const quarantinedPath = await quarantineExomuxHostDescriptor(path, descriptor.hostId);
      return {
        recovery: {
          reason: "unresponsive-host",
          pid: descriptor.pid,
          hostId: descriptor.hostId,
          ...(quarantinedPath ? { quarantinedPath } : {}),
        },
      };
    }
    await delay(STARTUP_POLL_MS);
  }
}

/**
 * Distinguishes a live Exomux daemon from a dead pid and from an unrelated
 * process that merely recycled the recorded pid after a crash. Argv is the
 * discriminator — the daemon always carries a literal `--daemon` flag — because
 * a recycled pid is otherwise indistinguishable from a wedged host. A live pid
 * whose argv is empty is a zombie: it cannot own a listener, so it is dead here.
 */
export async function probeExomuxHostProcess(pid: number): Promise<ExomuxProcessProbeResult> {
  if (runtimeHost.build.os !== "linux") return "unknown";
  let cmdline: string;
  try {
    cmdline = await runtimeHost.readTextFile(`/proc/${pid}/cmdline`);
  } catch (error) {
    if (error instanceof runtimeHost.errors.NotFound) return "dead";
    return "unknown";
  }
  const argv = cmdline.split("\0").filter((argument) => argument.length > 0);
  if (argv.length === 0) return "dead";
  return argv.includes("--daemon") ? "daemon" : "foreign";
}

/**
 * Preserves an unresponsive host's descriptor beside the live path — keeping
 * its pid and token available for manual inspection or a `kill` — so that a
 * replacement host can be launched. Returns the quarantine path, or undefined
 * when the descriptor changed hands or could not be moved; launching proceeds
 * either way because the daemon rewrites the live path atomically.
 */
export async function quarantineExomuxHostDescriptor(path: string, hostId: string): Promise<string | undefined> {
  const descriptor = await readExomuxHostDescriptor(path).catch(() => undefined);
  if (descriptor?.hostId !== hostId) return undefined;
  const target = `${path}.unresponsive`;
  try {
    await removeRegularFile(target);
    await runtimeHost.rename(path, target);
    return target;
  } catch {
    return undefined;
  }
}

/**
 * Argv handed to `runtimeHost.execPath()` to bring up the detached host.
 *
 * A compiled binary is its own runtime: `runtimeHost.execPath()` points at Exomux
 * rather than at `deno`, so it accepts only Exomux's own flags and rejects a
 * leading `run`. `import.meta.url` is no help either — inside a standalone
 * binary it resolves under the virtual compile root, a path that does not exist
 * on disk. In that mode the process re-execs itself with just the daemon flags.
 */
export function exomuxDaemonLaunchArgs(options: {
  readonly descriptorPath: string;
  readonly mainModuleUrl: URL;
  /** When false, passes `--memory` so the daemon skips terminal persistence. */
  readonly persistSessions?: boolean;
  /** Defaults to the real build mode; tests exercise both branches explicitly. */
  readonly standalone?: boolean;
  /** Runtime override makes launch arguments testable without spawning. */
  readonly runtime?: "deno" | "bun";
}): string[] {
  const daemonFlags = [
    "--daemon",
    `--descriptor=${options.descriptorPath}`,
    ...(options.persistSessions === false ? ["--memory"] : []),
  ];
  if (options.standalone ?? runtimeHost.build.standalone) return daemonFlags;
  const runtime = options.runtime ?? (typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "bun" : "deno");
  const runtimeFlags = runtime === "bun" ? ["run"] : ["run", "-A", "--unstable-webgpu"];
  return [...runtimeFlags, fileUrlToLocalPath(options.mainModuleUrl), ...daemonFlags];
}

function spawnDetachedExomuxDaemon(options: {
  descriptorPath: string;
  authToken: string;
  mainModuleUrl: URL;
  persistSessions?: boolean;
}): void {
  const daemonArgs = exomuxDaemonLaunchArgs({
    descriptorPath: options.descriptorPath,
    mainModuleUrl: options.mainModuleUrl,
    persistSessions: options.persistSessions,
  });
  const launch = detachedDaemonCommand(daemonArgs);
  const child = new runtimeHost.Command(launch.command, {
    args: launch.args,
    env: { EXOMUX_TOKEN: options.authToken },
    stdin: "null",
    stdout: "null",
    stderr: "null",
  }).spawn();
  child.unref();
}

function detachedDaemonCommand(daemonArgs: readonly string[]): { command: string; args: string[] } {
  if (runtimeHost.build.os === "windows") {
    // Windows has no POSIX controlling terminal or session signal group. With
    // all standard handles detached, unref is sufficient to release the UI.
    return { command: runtimeHost.execPath(), args: [...daemonArgs] };
  }
  if (runtimeHost.build.os !== "linux") {
    throw new ExomuxClientError(
      "daemon-detach-unavailable",
      `True detached daemon sessions are not supported on ${runtimeHost.build.os}.`,
    );
  }
  const setsid = trustedSetsidPath();
  if (!setsid) {
    throw new ExomuxClientError(
      "daemon-detach-unavailable",
      "Exomux requires a trusted setsid executable to detach its local host.",
    );
  }
  // --fork guarantees the program is not a process-group leader before
  // setsid(2), so the daemon receives a new SID/PGID even in unusual parents.
  return { command: setsid, args: ["--fork", runtimeHost.execPath(), ...daemonArgs] };
}

function trustedSetsidPath(): string | undefined {
  for (const path of ["/usr/bin/setsid", "/bin/setsid"]) {
    try {
      const info = runtimeHost.lstatSync(path);
      if (info.isFile && !info.isSymlink) return path;
    } catch (error) {
      if (!(error instanceof runtimeHost.errors.NotFound)) throw error;
    }
  }
  return undefined;
}

/** Creates or validates one 0700 state directory; sessions and the launcher share it. */
export async function ensurePrivateExomuxStateDirectory(path: string): Promise<void> {
  let created = false;
  let info: RuntimeFileInfo;
  try {
    info = await runtimeHost.lstat(path);
  } catch (error) {
    if (!(error instanceof runtimeHost.errors.NotFound)) throw error;
    await runtimeHost.mkdir(path, { recursive: true, mode: 0o700 });
    created = true;
    info = await runtimeHost.lstat(path);
  }
  if (!info.isDirectory || info.isSymlink) {
    throw new ExomuxClientError("unsafe-state-directory", "Exomux state path is not a private directory.");
  }
  if (runtimeHost.build.os !== "windows") {
    if (created) await runtimeHost.chmod(path, 0o700);
    const mode = (await runtimeHost.stat(path)).mode;
    if (mode !== null && (mode & 0o077) !== 0) {
      throw new ExomuxClientError(
        "unsafe-state-directory",
        "Exomux state directory must not be accessible by group or other users.",
      );
    }
  }
}

async function assertPrivateExistingDirectory(path: string): Promise<void> {
  let info: RuntimeFileInfo;
  try {
    info = await runtimeHost.lstat(path);
  } catch (error) {
    if (error instanceof runtimeHost.errors.NotFound) {
      throw new ExomuxClientError("unsafe-state-directory", "Exomux descriptor parent does not exist.");
    }
    throw error;
  }
  if (!info.isDirectory || info.isSymlink) {
    throw new ExomuxClientError("unsafe-state-directory", "Exomux descriptor parent is not a private directory.");
  }
  if (runtimeHost.build.os !== "windows" && info.mode !== null && (info.mode & 0o077) !== 0) {
    throw new ExomuxClientError(
      "unsafe-state-directory",
      "Exomux descriptor parent must not be accessible by other users.",
    );
  }
}

async function chmodPrivateFile(path: string): Promise<void> {
  if (runtimeHost.build.os !== "windows") await runtimeHost.chmod(path, 0o600);
}

async function tryAcquireStartupLock(path: string): Promise<ExomuxStartupLock | undefined> {
  const token = crypto.randomUUID();
  let file: RuntimeFile;
  try {
    file = await runtimeHost.open(path, { createNew: true, write: true, mode: 0o600 });
  } catch (error) {
    if (error instanceof runtimeHost.errors.AlreadyExists) return undefined;
    throw error;
  }
  try {
    const bytes = new TextEncoder().encode(JSON.stringify({ token, pid: runtimeHost.pid, startedAt: Date.now() }));
    let offset = 0;
    while (offset < bytes.byteLength) {
      const written = await file.write(bytes.subarray(offset));
      if (written <= 0) throw new ExomuxClientError("startup-lock-write-failed", "Startup lock write stalled.");
      offset += written;
    }
    await file.sync();
    return { file, token };
  } catch (error) {
    file.close();
    await removeStartupLockIfOwned(path, token);
    throw error;
  }
}

async function removeStaleStartupLock(path: string): Promise<void> {
  try {
    const info = await runtimeHost.lstat(path);
    if (!info.isFile || info.isSymlink) return;
    const modified = info.mtime?.getTime();
    if (modified === undefined || Date.now() - modified <= STARTUP_LOCK_STALE_MS) return;
    const owner = normalizeStartupLock(await runtimeHost.readTextFile(path));
    // Lock owners are launching clients, not daemons: only a dead pid is stale.
    if (!owner || (await probeExomuxHostProcess(owner.pid)) !== "dead") return;
    await removeStartupLockIfOwned(path, owner.token);
  } catch (error) {
    if (!(error instanceof runtimeHost.errors.NotFound)) throw error;
  }
}

async function removeStartupLockIfOwned(path: string, token: string): Promise<void> {
  try {
    const info = await runtimeHost.lstat(path);
    if (!info.isFile || info.isSymlink) return;
    const owner = normalizeStartupLock(await runtimeHost.readTextFile(path));
    if (owner?.token === token) await runtimeHost.remove(path);
  } catch (error) {
    if (!(error instanceof runtimeHost.errors.NotFound)) throw error;
  }
}

function normalizeStartupLock(value: string): { token: string; pid: number } | undefined {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const record = parsed as Record<string, unknown>;
    if (
      typeof record.token !== "string" || !/^[0-9a-f-]{36}$/.test(record.token) ||
      !Number.isSafeInteger(record.pid) || (record.pid as number) < 1
    ) return undefined;
    return { token: record.token, pid: record.pid as number };
  } catch {
    return undefined;
  }
}

async function removeRegularFile(path: string): Promise<void> {
  try {
    const info = await runtimeHost.lstat(path);
    if (info.isFile && !info.isSymlink) await runtimeHost.remove(path);
  } catch (error) {
    if (!(error instanceof runtimeHost.errors.NotFound)) throw error;
  }
}

function normalizeTimeout(value: number | undefined, fallback: number): number {
  const timeout = value ?? fallback;
  if (!Number.isSafeInteger(timeout) || timeout < 100 || timeout > 120_000) {
    throw new ExomuxClientError("invalid-timeout", "Exomux timeout is outside the supported range.");
  }
  return timeout;
}

function joinLocalPath(parent: string, child: string): string {
  const separator = runtimeHost.build.os === "windows" ? "\\" : "/";
  return `${parent.replace(/[\\/]+$/g, "")}${separator}${child.replace(/^[\\/]+/g, "")}`;
}

function localDirname(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index <= 0 ? "." : path.slice(0, index);
}

function fileUrlToLocalPath(url: URL): string {
  if (url.protocol !== "file:") throw new ExomuxClientError("invalid-main-module", "Daemon module must be local.");
  let path = decodeURIComponent(url.pathname);
  if (runtimeHost.build.os === "windows" && /^\/[A-Za-z]:/.test(path)) path = path.slice(1).replaceAll("/", "\\");
  return path;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
