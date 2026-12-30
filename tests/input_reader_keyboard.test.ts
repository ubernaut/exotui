import { assertEquals } from "./deps.ts";
import { EventEmitter } from "../src/event_emitter.ts";
import {
  decodeBuffer,
  emitInputEvents,
  hasOpenBracketedPaste,
  type InputEventRecord,
} from "../src/input_reader/mod.ts";
import type { InputEvent, KeyPressEvent } from "../src/input_reader/types.ts";
import type { Stdin } from "../src/types.ts";

const encoder = new TextEncoder();

function decode(code: string): KeyPressEvent {
  const event = fullSnapshot(code)[0];
  if (!event || event.key === "mouse" || event.key === "paste" || event.key === "focus" || event.key === "apc") {
    throw new Error(`Expected key press event for ${JSON.stringify(code)}`);
  }
  return event;
}

function snapshot(code: string) {
  const events: Array<{ key: string; meta: boolean; release: boolean | undefined }> = [];
  for (const event of decodeBuffer(encoder.encode(code))) {
    events.push({
      key: event.key,
      meta: "meta" in event ? event.meta : false,
      release: "release" in event ? event.release : undefined,
    });
  }
  return events;
}

function fullSnapshot(code: string): InputEvent[] {
  const events: InputEvent[] = [];
  for (const event of decodeBuffer(encoder.encode(code))) {
    events.push({ ...event });
  }
  return events;
}

Deno.test("emitInputEvents drains input until EOF and restores event boundaries", async () => {
  const reads = [encoder.encode("ab"), encoder.encode("\x1b[A"), null];
  const rawModes: boolean[] = [];
  const stdin = {
    read(buffer: Uint8Array) {
      const next = reads.shift();
      if (next == null) return Promise.resolve(null);
      buffer.set(next);
      return Promise.resolve(next.length);
    },
    setRaw(value: boolean) {
      rawModes.push(value);
    },
  } as unknown as Stdin;
  const emitter = new EventEmitter<InputEventRecord>();
  const keys: string[] = [];
  emitter.on("keyPress", (event) => {
    keys.push(event.key);
  });

  await emitInputEvents(stdin, emitter, 0);

  assertEquals(keys, ["a", "b", "up"]);
  assertEquals(rawModes, [true]);
});

Deno.test("emitInputEvents honours the cbreak option so multiplexers capture Ctrl+C", async () => {
  const run = async (options: { cbreak?: boolean }) => {
    const reads: (Uint8Array | null)[] = [null];
    let observed: { cbreak?: boolean } | undefined;
    const stdin = {
      read(_buffer: Uint8Array) {
        return Promise.resolve(reads.shift() === null ? null : 0);
      },
      setRaw(_value: boolean, rawOptions?: { cbreak?: boolean }) {
        observed = rawOptions;
      },
    } as unknown as Stdin;
    await emitInputEvents(stdin, new EventEmitter<InputEventRecord>(), 0, options);
    return observed;
  };

  // Default keeps cbreak on POSIX, so ordinary apps still exit on Ctrl+C.
  assertEquals((await run({}))?.cbreak, Deno.build.os !== "windows");
  // Full raw mode delivers Ctrl+C as a keypress for terminal multiplexers.
  assertEquals((await run({ cbreak: false }))?.cbreak, false);
});

Deno.test("emitInputEvents does not throttle immediately available reads by default", async () => {
  const reads = [encoder.encode("a"), encoder.encode("b"), null];
  const timerObservedByRead: boolean[] = [];
  let timerFired = false;
  const timer = setTimeout(() => {
    timerFired = true;
  }, 0);
  const stdin = {
    read(buffer: Uint8Array) {
      timerObservedByRead.push(timerFired);
      const next = reads.shift();
      if (next == null) return Promise.resolve(null);
      buffer.set(next);
      return Promise.resolve(next.length);
    },
    setRaw() {},
  } as unknown as Stdin;
  const emitter = new EventEmitter<InputEventRecord>();
  const keys: string[] = [];
  emitter.on("keyPress", (event) => {
    keys.push(event.key);
  });

  await emitInputEvents(stdin, emitter);
  clearTimeout(timer);

  assertEquals(keys, ["a", "b"]);
  assertEquals(timerObservedByRead, [false, false, false]);
});

Deno.test("emitInputEvents yields after a zero-byte adapter read", async () => {
  const reads: Array<Uint8Array | 0 | null> = [0, encoder.encode("a"), null];
  const timerObservedByRead: boolean[] = [];
  let timerFired = false;
  const timer = setTimeout(() => {
    timerFired = true;
  }, 0);
  const stdin = {
    read(buffer: Uint8Array) {
      timerObservedByRead.push(timerFired);
      const next = reads.shift();
      if (next == null || next === 0) return Promise.resolve(next);
      buffer.set(next);
      return Promise.resolve(next.length);
    },
    setRaw() {},
  } as unknown as Stdin;
  const emitter = new EventEmitter<InputEventRecord>();
  const keys: string[] = [];
  emitter.on("keyPress", (event) => {
    keys.push(event.key);
  });

  await emitInputEvents(stdin, emitter);
  clearTimeout(timer);

  assertEquals(keys, ["a"]);
  assertEquals(timerObservedByRead, [false, true, true]);
});

Deno.test("decodeBuffer maps xterm function keys", () => {
  assertEquals(decode("\x1bOP").key, "f1");
  assertEquals(decode("\x1bOQ").key, "f2");
  assertEquals(decode("\x1bOR").key, "f3");
  assertEquals(decode("\x1bOS").key, "f4");
  assertEquals(decode("\x1b[15~").key, "f5");
});

Deno.test("decodeBuffer maps alternate function key sequences", () => {
  assertEquals(decode("\x1b[11~").key, "f1");
  assertEquals(decode("\x1b[12~").key, "f2");
  assertEquals(decode("\x1b[[C").key, "f3");
  assertEquals(decode("\x1b[[D").key, "f4");
});

Deno.test("decodeBuffer keeps modifier flags on function keys", () => {
  const shifted = decode("\x1b[1;2Q");
  assertEquals(shifted.key, "f2");
  assertEquals(shifted.shift, true);

  const controlled = decode("\x1b[1;5P");
  assertEquals(controlled.key, "f1");
  assertEquals(controlled.ctrl, true);

  const alternateControlled = decode("\x1bO1;5P");
  assertEquals(alternateControlled.key, "f1");
  assertEquals(alternateControlled.ctrl, true);
});

Deno.test("decodeBuffer maps application cursor sequences", () => {
  assertEquals(decode("\x1bOA").key, "up");
  assertEquals(decode("\x1bOB").key, "down");
  assertEquals(decode("\x1bOC").key, "right");
  assertEquals(decode("\x1bOD").key, "left");
});

Deno.test("decodeBuffer splits repeated plain keys from a single read", () => {
  assertEquals(snapshot("jj\r").map((event) => event.key), ["j", "j", "return"]);
});

Deno.test("decodeBuffer splits mixed cursor and plain input from a single read", () => {
  assertEquals(snapshot("\x1b[Bj").map((event) => event.key), ["down", "j"]);
});

Deno.test("decodeBuffer preserves meta-modified characters", () => {
  const [event] = snapshot("\x1ba");
  assertEquals(event.key, "a");
  assertEquals(event.meta, true);
});

Deno.test("decodeBuffer splits batched mouse press and release events", () => {
  const events = snapshot("\x1b[<0;7;5M\x1b[<0;7;5m");
  assertEquals(events.map((event) => event.key), ["mouse", "mouse"]);
  assertEquals(events[0]?.release, false);
  assertEquals(events[1]?.release, true);
});

Deno.test("decodeBuffer emits bracketed paste as one payload event", () => {
  const events = fullSnapshot("\x1b[200~j\x1b[B\nhello\x1b[201~x");

  assertEquals(events.map((event) => event.key), ["paste", "x"]);
  assertEquals(events[0], {
    key: "paste",
    text: "j\x1b[B\nhello",
    buffer: encoder.encode("\x1b[200~j\x1b[B\nhello\x1b[201~"),
  });
});

Deno.test("decodeBuffer waits for complete bracketed paste payloads", () => {
  assertEquals(fullSnapshot("\x1b[200~partial paste").length, 0);
});

Deno.test("decodeBuffer emits terminal focus events", () => {
  const events = fullSnapshot("\x1b[I\x1b[O");

  assertEquals(events, [
    { key: "focus", focused: true, buffer: encoder.encode("\x1b[I") },
    { key: "focus", focused: false, buffer: encoder.encode("\x1b[O") },
  ]);
});

Deno.test("decodeBuffer preserves generated mixed input event boundaries", () => {
  const tokens = [
    { code: "a", key: "a" },
    { code: "Z", key: "Z" },
    { code: "\r", key: "return" },
    { code: "\t", key: "tab" },
    { code: "\x1b[A", key: "up" },
    { code: "\x1b[B", key: "down" },
    { code: "\x1b[[C", key: "f3" },
    { code: "\x1b[<0;7;5M", key: "mouse" },
    { code: "\x1b[<0;7;5m", key: "mouse" },
    { code: "\x1b[I", key: "focus" },
    { code: "\x1b[O", key: "focus" },
    { code: "\x1b[200~a\x1b[B\npaste\x1b[201~", key: "paste" },
  ];
  const random = seededRandom(0x1a90d);

  for (let run = 0; run < 100; run += 1) {
    const selected: typeof tokens = [];
    const count = 1 + Math.floor(random() * 24);
    for (let index = 0; index < count; index += 1) {
      selected.push(tokens[Math.floor(random() * tokens.length)]);
    }

    const code = selected.map((token) => token.code).join("");
    assertEquals(
      fullSnapshot(code).map((event) => event.key),
      selected.map((token) => token.key),
    );
  }
});

Deno.test("decodeBuffer ignores generated incomplete trailing escape sequences", () => {
  const complete = [
    { code: "x", key: "x" },
    { code: "\x1b[C", key: "right" },
    { code: "\x1b[<64;2;3M", key: "mouse" },
    { code: "\x1b[200~payload\x1b[201~", key: "paste" },
  ];
  const incomplete = ["\x1b", "\x1b[", "\x1b[[", "\x1b[<0;7;5", "\x1b[200~partial"];
  const random = seededRandom(0xdec0de);

  for (let run = 0; run < 100; run += 1) {
    const selected: typeof complete = [];
    const count = 1 + Math.floor(random() * 16);
    for (let index = 0; index < count; index += 1) {
      selected.push(complete[Math.floor(random() * complete.length)]);
    }
    const tail = incomplete[Math.floor(random() * incomplete.length)];

    assertEquals(
      fullSnapshot(selected.map((token) => token.code).join("") + tail).map((event) => event.key),
      selected.map((token) => token.key),
    );
  }
});

Deno.test("decodeBuffer flush decodes a lone trailing ESC as the escape key", () => {
  const events: InputEvent[] = [];
  for (const event of decodeBuffer(encoder.encode("a\x1b"), true)) {
    events.push({ ...event });
  }
  assertEquals(events.map((event) => event.key), ["a", "escape"]);
});

Deno.test("emitInputEvents delivers a lone ESC as escape instead of fusing an alt-chord", async () => {
  // First read hands over a bare ESC; the continuation never comes, so the
  // reader must flush it as the escape key rather than waiting to fuse it
  // with the next keypress into meta+x.
  let call = 0;
  const stdin = {
    read(buffer: Uint8Array) {
      call += 1;
      if (call === 1) {
        buffer.set(encoder.encode("\x1b"));
        return Promise.resolve(1);
      }
      if (call === 2) {
        // Resolves well after the escape-flush window.
        return new Promise<number>((resolve) => {
          setTimeout(() => {
            buffer.set(encoder.encode("x"));
            resolve(1);
          }, 120);
        });
      }
      return Promise.resolve(null);
    },
    setRaw() {},
  } as unknown as Stdin;
  const emitter = new EventEmitter<InputEventRecord>();
  const keys: Array<{ key: string; meta: boolean }> = [];
  emitter.on("keyPress", (event) => {
    keys.push({ key: event.key, meta: event.meta });
  });

  await emitInputEvents(stdin, emitter, 0);

  assertEquals(keys, [
    { key: "escape", meta: false },
    { key: "x", meta: false },
  ]);
});

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function decodeMouseEvents(code: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const event of decodeBuffer(encoder.encode(code))) {
    if (event.key === "mouse") events.push({ ...event });
  }
  return events;
}

Deno.test("decodeBuffer maps SGR wheel codes to signed vertical scroll", () => {
  const up = decodeMouseEvents("\x1b[<64;5;6M");
  assertEquals(up.length, 1);
  assertEquals(up[0]!.scroll, -1);
  const down = decodeMouseEvents("\x1b[<65;5;6M");
  assertEquals(down[0]!.scroll, 1);
  const ctrlUp = decodeMouseEvents("\x1b[<80;5;6M");
  assertEquals(ctrlUp[0]!.scroll, -1);
  assertEquals(ctrlUp[0]!.ctrl, true);
});

Deno.test("decodeBuffer never reports SGR horizontal wheel motion as vertical scroll", () => {
  assertEquals(decodeMouseEvents("\x1b[<66;5;6M"), []);
  assertEquals(decodeMouseEvents("\x1b[<67;5;6M"), []);
});

Deno.test("decodeBuffer maps legacy X10 wheel bytes to signed vertical scroll", () => {
  const up = decodeMouseEvents("\x1b[M\x60\x25\x26");
  assertEquals(up.length, 1);
  assertEquals(up[0]!.scroll, -1);
  const down = decodeMouseEvents("\x1b[M\x61\x25\x26");
  assertEquals(down[0]!.scroll, 1);
  assertEquals(decodeMouseEvents("\x1b[M\x62\x25\x26"), []);
});

Deno.test("modifier parameters decode as a bitmask, so chords keep every modifier", () => {
  const pick = (code: string) => {
    const { key, shift, meta, ctrl } = decode(code);
    return { key, shift, meta, ctrl };
  };
  assertEquals(pick("\x1b[1;2A"), { key: "up", shift: true, meta: false, ctrl: false });
  assertEquals(pick("\x1b[1;4C"), { key: "right", shift: true, meta: true, ctrl: false });
  assertEquals(pick("\x1b[1;7D"), { key: "left", shift: false, meta: true, ctrl: true });
  assertEquals(pick("\x1b[1;8B"), { key: "down", shift: true, meta: true, ctrl: true });
  assertEquals(pick("\x1bM"), { key: "M", shift: true, meta: true, ctrl: false });
});

Deno.test("kitty and modifyOtherKeys reports decode to the legacy key names", () => {
  const pick = (code: string) => {
    const { key, shift, meta, ctrl } = decode(code);
    return { key, shift, meta, ctrl };
  };
  assertEquals(pick("\x1b[13;2u"), { key: "return", shift: true, meta: false, ctrl: false });
  assertEquals(pick("\x1b[27u"), { key: "escape", shift: false, meta: false, ctrl: false });
  assertEquals(pick("\x1b[99;5u"), { key: "c", shift: false, meta: false, ctrl: true });
  assertEquals(pick("\x1b[122;6u"), { key: "z", shift: true, meta: false, ctrl: true });
  assertEquals(pick("\x1b[109;4u"), { key: "M", shift: true, meta: true, ctrl: false });
  assertEquals(pick("\x1b[109;3u"), { key: "m", shift: false, meta: true, ctrl: false });
  assertEquals(pick("\x1b[9;5u"), { key: "tab", shift: false, meta: false, ctrl: true });
  assertEquals(pick("\x1b[127;3u"), { key: "backspace", shift: false, meta: true, ctrl: false });
  // Alternate-key and event-type subfields ride along without changing the key.
  assertEquals(pick("\x1b[97:65;6:1u"), { key: "a", shift: true, meta: false, ctrl: true });
  assertEquals(pick("\x1b[27;2;13~"), { key: "return", shift: true, meta: false, ctrl: false });
  assertEquals(pick("\x1b[27;6;122~"), { key: "z", shift: true, meta: false, ctrl: true });
});

Deno.test("emitInputEvents keeps chunked delayed bracketed pastes intact", async () => {
  const body = "line one\n" + "x".repeat(4_096) + "\nline two";
  const full = `\x1b[200~${body}\x1b[201~`;
  const chunks = [
    encoder.encode(full.slice(0, 1200)),
    encoder.encode(full.slice(1200, 3000)),
    encoder.encode(full.slice(3000)),
  ];
  let index = 0;
  const stdin = {
    async read(buffer: Uint8Array) {
      if (index >= chunks.length) return null;
      // Delay past ESCAPE_FLUSH_MS (40ms) to prove open pastes do not split into keypresses.
      if (index > 0) await new Promise((resolve) => setTimeout(resolve, 65));
      const chunk = chunks[index++]!;
      buffer.set(chunk);
      return chunk.length;
    },
    setRaw() {},
  } as unknown as Stdin;
  const emitter = new EventEmitter<InputEventRecord>();
  const pastes: string[] = [];
  const keys: string[] = [];
  emitter.on("paste", (event) => {
    pastes.push(event.text);
  });
  emitter.on("keyPress", (event) => {
    keys.push(event.key);
  });

  await emitInputEvents(stdin, emitter, 0);

  assertEquals(keys, []);
  assertEquals(pastes, [body]);
});

Deno.test("emitInputEvents flushes lone ESC promptly and bounds unterminated bracketed pastes", async () => {
  assertEquals(hasOpenBracketedPaste(encoder.encode("\x1b[200~partial")), true);
  assertEquals(hasOpenBracketedPaste(encoder.encode("\x1b[200~done\x1b[201~")), false);
  assertEquals(hasOpenBracketedPaste(encoder.encode("\x1b")), false);

  // Oversized unterminated paste (> 512 KB) flushes as a PasteEvent instead of hanging or decoding as a key.
  const huge = new Uint8Array(520 * 1024);
  const start = encoder.encode("\x1b[200~");
  huge.set(start, 0);
  huge.fill(0x61, start.length);
  let offset = 0;
  const stdin = {
    read(buffer: Uint8Array) {
      if (offset >= huge.length) return Promise.resolve(null);
      const take = Math.min(buffer.length, huge.length - offset);
      buffer.set(huge.subarray(offset, offset + take));
      offset += take;
      return Promise.resolve(take);
    },
    setRaw() {},
  } as unknown as Stdin;
  const emitter = new EventEmitter<InputEventRecord>();
  const pastes: number[] = [];
  const keys: string[] = [];
  emitter.on("paste", (event) => {
    pastes.push(event.text.length);
  });
  emitter.on("keyPress", (event) => {
    keys.push(event.key);
  });

  await emitInputEvents(stdin, emitter, 0);

  assertEquals(keys, []);
  assertEquals(pastes.reduce((sum, n) => sum + n, 0), huge.length - start.length);
});
