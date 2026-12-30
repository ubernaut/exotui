// Copyright 2026 ubernaut. MIT license.

// Local host clipboard reading/writing and paste sanitization are core exotui
// runtime primitives (`host_desktop.ts`). Exomux binds them to its protocol
// input frame budget and DECSET 2004 bracketed-paste contract.

import { runtimeHost } from "@ubernaut/exotui/runtime";
import {
  readLocalHostClipboard,
  sanitizeTerminalClipboardPaste,
  writeLocalHostClipboard,
} from "@ubernaut/exotui/terminal";
import { EXOMUX_PROTOCOL_LIMITS } from "./protocol.ts";

const MAX_CLIPBOARD_BYTES = EXOMUX_PROTOCOL_LIMITS.inputBytes - 12;
const MAX_CLIPBOARD_WRITE_BYTES = 100_000;
const BRACKETED_PASTE_START = "\x1b[200~";
const BRACKETED_PASTE_END = "\x1b[201~";
const BRACKETED_PASTE_START_BYTES = new TextEncoder().encode(BRACKETED_PASTE_START);
const BRACKETED_PASTE_END_BYTES = new TextEncoder().encode(BRACKETED_PASTE_END);
const TEXT_ENCODER = new TextEncoder();

/** True when Exomux appears to be running inside an SSH session. */
export function isExomuxRemoteTerminalSession(
  env: (name: string) => string | undefined = (name) => {
    try {
      return runtimeHost.env.get(name);
    } catch {
      return undefined;
    }
  },
): boolean {
  return Boolean(env("SSH_CONNECTION") || env("SSH_TTY") || env("SSH_CLIENT"));
}

/** Reads the clipboard of the machine running the viewer, not the daemon. */
export function readExomuxLocalClipboard(): Promise<string | undefined> {
  return readLocalHostClipboard({ maxBytes: MAX_CLIPBOARD_BYTES });
}

/** Writes copied text to the local OS clipboard when available. */
export function writeExomuxLocalClipboard(text: string): Promise<boolean> {
  return writeLocalHostClipboard(text, { maxBytes: MAX_CLIPBOARD_WRITE_BYTES });
}

/** Keep pasted text bounded and prevent it from closing bracketed-paste mode. */
export function sanitizeExomuxClipboard(text: string): string | undefined {
  return sanitizeTerminalClipboardPaste(text, MAX_CLIPBOARD_BYTES);
}

/**
 * Extracts raw paste payload bytes from an input event, stripping outer
 * `ESC [ 200 ~ ... ESC [ 201 ~` framing when present.
 */
export function extractExomuxPastePayload(
  event: { readonly text: string; readonly buffer: Uint8Array },
): Uint8Array {
  if (event.buffer.byteLength > 0) {
    if (
      event.buffer.byteLength >= BRACKETED_PASTE_START_BYTES.byteLength + BRACKETED_PASTE_END_BYTES.byteLength &&
      bytesStartsWith(event.buffer, BRACKETED_PASTE_START_BYTES) &&
      bytesEndsWith(event.buffer, BRACKETED_PASTE_END_BYTES)
    ) {
      return event.buffer.subarray(
        BRACKETED_PASTE_START_BYTES.byteLength,
        event.buffer.byteLength - BRACKETED_PASTE_END_BYTES.byteLength,
      );
    }
    return event.buffer;
  }
  return TEXT_ENCODER.encode(event.text);
}

/**
 * Encodes a paste event for a child terminal according to its DECSET 2004
 * bracketed-paste state. Unwraps outer framing so non-2004 children never see
 * literal `200~`/`201~` escapes, and strips embedded breakout markers when framing.
 */
export function encodeExomuxPasteForChild(
  event: { readonly text: string; readonly buffer: Uint8Array },
  bracketedPasteEnabled: boolean,
): Uint8Array {
  const payload = extractExomuxPastePayload(event);
  if (!bracketedPasteEnabled) return payload;
  const cleaned = stripByteSequence(
    stripByteSequence(payload, BRACKETED_PASTE_START_BYTES),
    BRACKETED_PASTE_END_BYTES,
  );
  const wrapped = new Uint8Array(
    BRACKETED_PASTE_START_BYTES.byteLength + cleaned.byteLength + BRACKETED_PASTE_END_BYTES.byteLength,
  );
  wrapped.set(BRACKETED_PASTE_START_BYTES, 0);
  wrapped.set(cleaned, BRACKETED_PASTE_START_BYTES.byteLength);
  wrapped.set(BRACKETED_PASTE_END_BYTES, BRACKETED_PASTE_START_BYTES.byteLength + cleaned.byteLength);
  return wrapped;
}

function bytesStartsWith(haystack: Uint8Array, prefix: Uint8Array): boolean {
  if (haystack.byteLength < prefix.byteLength) return false;
  for (let i = 0; i < prefix.byteLength; i += 1) {
    if (haystack[i] !== prefix[i]) return false;
  }
  return true;
}

function bytesEndsWith(haystack: Uint8Array, suffix: Uint8Array): boolean {
  if (haystack.byteLength < suffix.byteLength) return false;
  const start = haystack.byteLength - suffix.byteLength;
  for (let i = 0; i < suffix.byteLength; i += 1) {
    if (haystack[start + i] !== suffix[i]) return false;
  }
  return true;
}

function stripByteSequence(input: Uint8Array, needle: Uint8Array): Uint8Array {
  if (needle.byteLength === 0 || input.byteLength < needle.byteLength) return input;
  const chunks: Uint8Array[] = [];
  let cursor = 0;
  let removed = false;
  while (cursor <= input.byteLength - needle.byteLength) {
    let matched = true;
    for (let j = 0; j < needle.byteLength; j += 1) {
      if (input[cursor + j] !== needle[j]) {
        matched = false;
        break;
      }
    }
    if (!matched) {
      cursor += 1;
      continue;
    }
    removed = true;
    if (cursor > 0) chunks.push(input.subarray(0, cursor));
    input = input.subarray(cursor + needle.byteLength);
    cursor = 0;
  }
  if (!removed) return input;
  if (input.byteLength > 0) chunks.push(input);
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
