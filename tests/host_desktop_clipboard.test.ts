// Copyright 2026 ubernaut. MIT license.

import { assertEquals } from "./deps.ts";
import { sanitizeTerminalClipboardPaste, writeLocalHostClipboard } from "../src/runtime/host_desktop.ts";

Deno.test("sanitizeTerminalClipboardPaste normalizes line endings, strips controls, and bounds bytes", () => {
  assertEquals(sanitizeTerminalClipboardPaste("a\r\nb\rc\x1b[201~\x03\x00"), "a\nb\nc[201~");
  assertEquals(sanitizeTerminalClipboardPaste("hello\tworld\nnext"), "hello\tworld\nnext");
  assertEquals(sanitizeTerminalClipboardPaste("x".repeat(20), 10), undefined);
  assertEquals(sanitizeTerminalClipboardPaste("ééééé", 9), undefined);
  assertEquals(sanitizeTerminalClipboardPaste("éééé", 8), "éééé");
});

Deno.test("writeLocalHostClipboard rejects payloads exceeding maxBytes without spawning", async () => {
  assertEquals(await writeLocalHostClipboard("x".repeat(128), { maxBytes: 64 }), false);
});
