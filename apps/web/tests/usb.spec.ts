import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

/**
 * Pedal reads, backups and raw reports live in the collapsed Developer tools
 * section, so a test has to open it before clicking those controls.
 */
async function openDevTools(page: Page): Promise<void> {
  const details = page.locator('#developer-tools');
  const open = await details.evaluate(
    (element) => (element as HTMLDetailsElement).open,
  );
  if (!open) {
    await details.locator('> summary').click();
  }
}

/**
 * Export lives in the preset ⋯ menu (it is no longer a toolbar button). Open
 * the menu, read the Export item's state, then close it again.
 */
async function menuExportDisabled(page: Page): Promise<boolean> {
  await page.locator('#preset-more').click();
  const disabled = await page.locator('#menu-export').isDisabled();
  await page.keyboard.press('Escape');
  return disabled;
}

/**
 * Build a small streamed setlist (`[{109: {109: name, 123, 124, 125}}]`) so a
 * backup/restore test does not need 256 real slots.
 */
function smallSetlist(names: string[]): string {
  const out: number[] = [0xdc, 0x00, names.length];
  names.forEach((name, index) => {
    const raw = new TextEncoder().encode(`${name}\0`);
    out.push(
      0x81,
      0xcd,
      (index >> 8) & 0xff,
      index & 0xff,
      0x84,
      0xcd,
      0x00,
      0x6d,
      0xa0 | raw.length,
      ...raw,
      0x7b,
      0xc2,
      0x7c,
      0xc2,
      0x7d,
      0x00,
    );
  });
  return Buffer.from(Uint8Array.from(out)).toString('base64');
}

interface PgbakEntry {
  setlist: number;
  slot: number;
  name: string;
  blob: Buffer;
}

/** Minimal reader for the `.pgbak` header/entries (the writer is in Rust). */
function readPgbak(buffer: Buffer): {
  product: string;
  firmware: string;
  entries: PgbakEntry[];
} {
  expect(buffer.toString('latin1', 0, 8)).toBe('PODGOBK\0');
  expect(buffer.readUInt16LE(8)).toBe(1);
  const count = buffer.readUInt32LE(12);
  const productLength = buffer.readUInt16LE(16);
  const firmwareLength = buffer.readUInt16LE(18);
  let pos = 64;
  const product = buffer.toString('utf8', pos, pos + productLength);
  pos += productLength;
  const firmware = buffer.toString('utf8', pos, pos + firmwareLength);
  pos += firmwareLength;
  const entries: PgbakEntry[] = [];
  for (let index = 0; index < count; index += 1) {
    const setlist = buffer[pos];
    const slot = buffer[pos + 1];
    const nameLength = buffer[pos + 2];
    pos += 4;
    const blobLength = buffer.readUInt32LE(pos);
    pos += 4;
    const name = buffer.toString('utf8', pos, pos + nameLength);
    pos += nameLength;
    const blob = buffer.subarray(pos, pos + blobLength);
    pos += blobLength + 32; // per-entry SHA-256
    entries.push({ setlist, slot, name, blob });
  }
  return { product, firmware, entries };
}

// Minimal MessagePack reader shared by the fake pedal and the assertions.
type MsgValue =
  | number
  | boolean
  | null
  | string
  | MsgValue[]
  | { [key: number]: MsgValue };

/** One snapshot command decoded by the fake pedal. */
interface LooseCommand {
  op: number | null;
  tx: number | null;
  fields: Record<number, MsgValue>;
  /** Write-channel command byte (header[11]); op 36 uses 0x0c. */
  command: number;
  /** Header length byte, for diagnostics only. */
  length: number;
}

function readMsgpack(
  data: Uint8Array,
  start: number,
): { value: MsgValue; next: number } {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const tag = data[start];
  if (tag <= 0x7f) {
    return { value: tag, next: start + 1 };
  }
  if (tag >= 0xe0) {
    return { value: tag - 0x100, next: start + 1 };
  }
  if ((tag & 0xf0) === 0x80) {
    const entries: { [key: number]: MsgValue } = {};
    let pos = start + 1;
    for (let index = 0; index < (tag & 0x0f); index += 1) {
      const key = readMsgpack(data, pos);
      const value = readMsgpack(data, key.next);
      entries[Number(key.value)] = value.value;
      pos = value.next;
    }
    return { value: entries, next: pos };
  }
  if ((tag & 0xf0) === 0x90) {
    const items: MsgValue[] = [];
    let pos = start + 1;
    for (let index = 0; index < (tag & 0x0f); index += 1) {
      const item = readMsgpack(data, pos);
      items.push(item.value);
      pos = item.next;
    }
    return { value: items, next: pos };
  }
  if ((tag & 0xe0) === 0xa0) {
    const length = tag & 0x1f;
    const text = new TextDecoder().decode(
      data.slice(start + 1, start + 1 + length),
    );
    return { value: text, next: start + 1 + length };
  }
  switch (tag) {
    case 0xc0:
      return { value: null, next: start + 1 };
    case 0xc2:
      return { value: false, next: start + 1 };
    case 0xc3:
      return { value: true, next: start + 1 };
    case 0xca:
      return { value: view.getFloat32(start + 1), next: start + 5 };
    case 0xcb:
      return { value: view.getFloat64(start + 1), next: start + 9 };
    case 0xcc:
      return { value: data[start + 1], next: start + 2 };
    case 0xcd:
      return { value: view.getUint16(start + 1), next: start + 3 };
    case 0xce:
      return { value: view.getUint32(start + 1), next: start + 5 };
    case 0xcf:
      return { value: Number(view.getBigUint64(start + 1)), next: start + 9 };
    case 0xd0:
      return { value: view.getInt8(start + 1), next: start + 2 };
    case 0xd1:
      return { value: view.getInt16(start + 1), next: start + 3 };
    case 0xd2:
      return { value: view.getInt32(start + 1), next: start + 5 };
    case 0xd9: {
      const length = data[start + 1];
      const text = new TextDecoder().decode(
        data.slice(start + 2, start + 2 + length),
      );
      return { value: text, next: start + 2 + length };
    }
    default:
      throw new Error(`unsupported MessagePack tag 0x${tag.toString(16)}`);
  }
}

/** Operation code (key 100) of one recorded OUT frame. */
function writeOp(row: number[]): number | null {
  const body = readMsgpack(new Uint8Array(row), 24).value as {
    [key: number]: MsgValue;
  };
  const op = body[100];
  return typeof op === 'number' ? op : null;
}

/**
 * Recorded OUT frames with the op-78 block-focus writes removed.
 *
 * Clicking a processing block on a live preset now always sends op 78, so
 * tests that assert the writes of a specific edit filter those focus frames
 * out instead of counting them as part of the edit.
 */
async function writesWithoutFocus(page: Page): Promise<number[][]> {
  const writes = await page.evaluate(
    () =>
      (window as unknown as { __podgoWrites?: number[][] }).__podgoWrites ?? [],
  );
  return writes.filter((row) => writeOp(row) !== 78);
}

/** Number of op-77 Global EQ reads the fake pedal answered. */
async function globalEqReads(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      (window as unknown as { __podgoGlobalEqReads?: number })
        .__podgoGlobalEqReads ?? 0,
  );
}

/** Op-25 Global EQ writes the app sent, as decoded commands. */
async function globalEqWrites(page: Page): Promise<LooseCommand[]> {
  return page.evaluate(
    () =>
      (window as unknown as { __podgoGlobalEqWrites?: LooseCommand[] })
        .__podgoGlobalEqWrites ?? [],
  );
}

/**
 * In-page fake WebUSB device.
 *
 * It answers the exact five-packet handshake, OPEN_PRESETS, OPEN_STREAM and
 * chunk requests, and slices the real User-setlist fixture into 496-byte
 * payloads at 256-byte offsets. The application still uses the real WASM
 * `ReadFlow`, so this test covers request building, response parsing,
 * absolute-offset reassembly and the UI wiring.
 *
 * Two switches reproduce the hardware symptoms reported on 2026-11-12:
 * `ignoreObject23` makes the device silent for object 23, and `eventFlood`
 * keeps event-channel frames arriving on the IN endpoint.
 */
function fakeWebUsb({
  fixture,
  factoryFixture,
  preset,
  ignoreObject23 = false,
  eventFlood = false,
  padObject = false,
  dropHandshakeAfterObject = false,
  dropFirstWriteHandshake = false,
  spuriousEmptyFirstChunk = false,
  truncatePresetRead = 0,
}: {
  fixture: string;
  factoryFixture?: string;
  preset?: string;
  ignoreObject23?: boolean;
  eventFlood?: boolean;
  padObject?: boolean;
  dropHandshakeAfterObject?: boolean;
  dropFirstWriteHandshake?: boolean;
  spuriousEmptyFirstChunk?: boolean;
  /** 1-based object-22 read to cut short; a retry then succeeds. */
  truncatePresetRead?: number;
}): void {
  const bytes = Uint8Array.from(atob(fixture), (char) => char.charCodeAt(0));
  const factoryBytes = factoryFixture
    ? Uint8Array.from(atob(factoryFixture), (char) => char.charCodeAt(0))
    : null;
  const presetBlob = preset
    ? Uint8Array.from(atob(preset), (char) => char.charCodeAt(0))
    : null;

  // The setlist fixture is real, but a save must be visible on the next read.
  // Extract the 128 names once and rebuild the stream when op 71 changes one.
  function scanSetlistNames(buffer: Uint8Array): string[] {
    const names: string[] = [];
    for (let i = 0; i + 4 < buffer.length && names.length < 128; i += 1) {
      if (buffer[i] !== 0xcd || buffer[i + 1] !== 0x00 || buffer[i + 2] !== 0x6d) {
        continue;
      }
      const tag = buffer[i + 3];
      if (tag < 0xa0 || tag > 0xbf) {
        continue;
      }
      const length = tag & 0x1f;
      const text = new TextDecoder().decode(
        buffer.slice(i + 4, i + 4 + length),
      );
      names.push(text.replace(/\0+$/, ''));
      i += 3 + length;
    }
    return names;
  }

  function buildSetlist(names: string[]): Uint8Array {
    const out: number[] = [0xdc, 0x00, 0x80];
    names.forEach((name, index) => {
      const raw = new TextEncoder().encode(`${name}\0`);
      out.push(
        0x81,
        0xcd,
        (index >> 8) & 0xff,
        index & 0xff,
        0x84,
        0xcd,
        0x00,
        0x6d,
        0xa0 | raw.length,
        ...raw,
        0x7b,
        0xc2,
        0x7c,
        0xc2,
        0x7d, // key 125: one NUL byte
        0x00,
      );
    });
    return Uint8Array.from(out);
  }

  const setlistNames = scanSetlistNames(bytes);
  // A test may pass a short list (`smallSetlist`) instead of the 128-entry
  // fixture; pad it to 128 so an op-71 save to a later slot is visible.
  while (setlistNames.length < 128) {
    setlistNames.push('');
  }
  let setlistBytes = buildSetlist(setlistNames);
  // The slot the fake pedal reports as active. Object 23 (state) carries the
  // slot and object 22 (the blob) answers with the preset body, so a recall
  // picks the slot it recalled.
  let activeSlot = 2;
  // The active preset arrives as a complete {102, 103, 104} message whose key
  // 104 is a bin8 blob: `83 cd 00 66 <txn> cd 00 67 00 cd 00 68 c4 <len>`.
  function objectMessageFor(blob: Uint8Array): Uint8Array {
    const message = new Uint8Array(14 + blob.length);
    message.set([
      0x83, 0xcd, 0x00, 0x66, 0xcd, 0x03, 0xea, 0xcd, 0x00, 0x67, 0x00, 0xcd,
      0x00, 0x68,
    ]);
    // bin8 for blobs under 256 bytes, bin16 otherwise.
    if (blob.length < 256) {
      const out = new Uint8Array(14 + 2 + blob.length);
      out.set(message.slice(0, 14));
      out[14] = 0xc4;
      out[15] = blob.length;
      out.set(blob, 16);
      return out;
    }
    const out = new Uint8Array(14 + 3 + blob.length);
    out.set(message.slice(0, 14));
    out[14] = 0xc5;
    out[15] = (blob.length >> 8) & 0xff;
    out[16] = blob.length & 0xff;
    out.set(blob, 17);
    return out;
  }
  let objectMessage = presetBlob ? objectMessageFor(presetBlob) : new Uint8Array(0);
  if (padObject && objectMessage.length > 0) {
    // Hardware symptom: the last chunk is sent at full size, so zero padding
    // follows the MessagePack map. The blob's own length is authoritative.
    const padded = new Uint8Array(objectMessage.length + 9);
    padded.set(objectMessage);
    objectMessage = padded;
  }
  // Object 23 (active state): {102: 1002, 103: 0, 104: {107: 0, 108: 2,
  // 109: "US Deluxe Nrm\0"}}. Keys are encoded as uint16, like the device.
  // Object 23 (state): the pedal's active location and edit-buffer name.
  function stateMessageFor(slot: number): Uint8Array {
    const name = new TextEncoder().encode('US Deluxe Nrm\0');
    const head = Uint8Array.from([
      0x83, 0xcd, 0x00, 0x66, 0xcd, 0x03, 0xea, 0xcd, 0x00, 0x67, 0x00, 0xcd,
      0x00, 0x68, 0x83, 0xcd, 0x00, 0x6b, 0x01, 0xcd, 0x00, 0x6c,
      slot & 0xff, 0xcd, 0x00, 0x6d, 0xd9, name.length,
    ]);
    const out = new Uint8Array(head.length + name.length);
    out.set(head);
    out.set(name, head.length);
    return out;
  }
  // The operation byte of an open request is at index 30 (the MessagePack body
  // starts at 24: `83 66 cd <txn> 64 <op> …`).
  const objectOperation = (request: Uint8Array) =>
    request.length > 30 && request[11] === 0x04 ? request[30] : null;
  // `null` until an object-22/23 open: setlist reads reuse the chunk shape
  // without opening a preset object, so they must keep serving the setlist.
  let currentObject: number | null = null;
  // `0` after an open stream that selected Factory, `1` for User.
  let currentSetlist = 1;
  // Object-22 opens seen so far (one full read may include several objects).
  let presetBodyReads = 0;
  // A stray empty ack is owed before the next object-22 data chunk.
  let emptyChunkPending = false;
  // The real data frame that follows that bare ack in the same transfer.
  let followUpFrame: Uint8Array | null = null;
  let dropNextRequest = false;
  let droppedHandshake = false;
  const queued: Uint8Array[] = [];
  let pendingIn: ((result: USBInTransferResult) => void) | null = null;
  let droppedWriteHandshake = false;

  const outEndpoint: USBEndpoint = {
    endpointNumber: 0x01,
    direction: 'out',
    type: 'bulk',
    packetSize: 512,
  };
  // WebUSB reports the endpoint number without the direction bit: the bulk IN
  // endpoint is address 0x81, so `endpointNumber` is 1, like the OUT endpoint.
  const inEndpoint: USBEndpoint = {
    endpointNumber: 0x01,
    direction: 'in',
    type: 'bulk',
    packetSize: 512,
  };
  const alternate: USBAlternateInterface = {
    alternateSetting: 0,
    interfaceClass: 0xff,
    interfaceSubclass: 0,
    interfaceProtocol: 0,
    endpoints: [outEndpoint, inEndpoint],
  };
  const iface: USBInterface = {
    interfaceNumber: 0,
    alternate,
    alternates: [alternate],
    claimed: false,
  };
  const configuration: USBConfiguration = {
    configurationValue: 1,
    configurationName: 'fake POD Go',
    interfaces: [iface],
  };

  function view(data: Uint8Array): DataView {
    return new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  // --- Write channel (0x1080 -> 0x03ED) ----------------------------------
  //
  // The fake pedal answers the four handshake packets, then the `set_param`
  // command with one framed status echo. Every request is recorded on
  // `window.__podgoWrites` so the test can check the frame the app built.

  function writeHeader(
    request: Uint8Array,
    total: number,
    framed: boolean,
  ): Uint8Array {
    const response = new Uint8Array(total);
    response[0] = framed ? 0x19 : 0x0c;
    response[3] = 0x18;
    // Mirror source/destination: 0x03ED -> 0x1080 for write responses.
    response[4] = request[6];
    response[5] = request[7];
    response[6] = request[4];
    response[7] = request[5];
    response[9] = request[9];
    response[11] = 0x04;
    return response;
  }

  function bareWriteAck(request: Uint8Array): Uint8Array {
    return writeHeader(request, 16, false);
  }

  function framedWriteAck(request: Uint8Array, body: Uint8Array): Uint8Array {
    const response = writeHeader(request, 16 + 8 + body.length, true);
    response[16] = 0x00;
    response[17] = 0x00;
    response[18] = 0x06;
    response[19] = 0x00;
    response[20] = body.length & 0xff;
    response[21] = (body.length >> 8) & 0xff;
    response.set(body, 24);
    return response;
  }

  /** `{102: transaction, 103: status, 104: nil}`, 9 bytes. */
  function statusBody(transaction: number, status = 0): Uint8Array {
    return Uint8Array.from([
      0x83,
      0x66,
      0xcd,
      (transaction >> 8) & 0xff,
      transaction & 0xff,
      0x67,
      status,
      0x68,
      0xc0,
    ]);
  }

  /**
   * Minimal reader for a write command body: the outer map is
   * `{102: tx, 100: op, 101: {…}}`. Only `op`, `108` and `109` are needed.
   * Fixed keys and canonical widths keep this small; the unit tests cover the
   * full encoder.
   */
  function readCommandBody(
    data: Uint8Array,
    start: number,
  ): { op: number; slot: number; name: string; recallSlot: number } {
    let op = 0;
    let slot = -1;
    let name = '';
    let recallSlot = -1;
    let pos = start;
    const outer = data[pos++] & 0x0f;
    for (let i = 0; i < outer; i += 1) {
      const key = data[pos++];
      if (key === 0x66) {
        // 102: transaction, uint8/16/32/64 or fixint.
        const tag = data[pos++];
        pos +=
          tag === 0xcc
            ? 1
            : tag === 0xcd
              ? 2
              : tag === 0xce
                ? 4
                : tag === 0xcf
                  ? 8
                  : 0;
      } else if (key === 0x64) {
        op = data[pos++];
      } else if (key === 0x65) {
        const inner = data[pos++] & 0x0f;
        for (let j = 0; j < inner; j += 1) {
          const innerKey = data[pos++];
          if (innerKey === 0x6b || innerKey === 0x6c) {
            const tag = data[pos++];
            const value =
              tag === 0xcc
                ? data[pos++]
                : tag === 0xcd
                  ? (data[pos++] << 8) | data[pos++]
                  : tag;
            if (innerKey === 0x6c) {
              // Key 108 is the save destination (op 71) and the recall slot
              // (op 20); the caller picks the right one from `op`.
              slot = value;
              recallSlot = value;
            }
          } else if (innerKey === 0x6d) {
            const tag = data[pos++];
            const length = tag & 0x1f;
            name = new TextDecoder()
              .decode(data.slice(pos, pos + length))
              .replace(/\0+$/, '');
            pos += length;
          } else {
            // Any other parameter value is irrelevant here.
            const tag = data[pos++];
            pos +=
              tag === 0xca
                ? 4
                : tag === 0xcb
                  ? 8
                  : tag === 0xcc
                    ? 1
                    : tag === 0xcd
                      ? 2
                      : tag === 0xce
                        ? 4
                        : tag === 0xcf
                          ? 8
                          : 0;
          }
        }
      }
    }
    return { op, slot, name, recallSlot };
  }

  interface ChainState {
    total: number;
    body: Uint8Array;
    received: number;
    statusSent: boolean;
  }
  let chainStream: ChainState | null = null;
  // True once the first op-21 frame opened a stream; continuations follow.
  let chainOpen = false;

  function writeResponseFor(request: Uint8Array): Uint8Array | null {
    const seq = request[9];
    if (seq < 0x05) {
      // Hardware symptom (2026-11-13): the first write handshake after a read
      // session is ignored. One silent packet per session; the driver must
      // replay the sequence in place.
      if (dropFirstWriteHandshake && !droppedWriteHandshake) {
        droppedWriteHandshake = true;
        return null;
      }
      // Handshake packets 1-3 get a bare ack; packet 4 opens object 76 and
      // carries a framed status, which advances the write cursor.
      return seq === 0x04
        ? framedWriteAck(request, statusBody(1000))
        : bareWriteAck(request);
    }

    // `set_param` / `save_preset` command body: {102: tx, 100: op, 101: {…}}.
    const store = window as unknown as {
      __podgoWrites?: number[][];
      __podgoRecall?: number[];
      __podgoChain?: number;
      __podgoSnapshots?: Array<LooseCommand>;
      __podgoGlobalEqReads?: number;
      __podgoGlobalEqWrites?: Array<LooseCommand>;
    };
    // Snapshot, bypass-assign/remove and controller-remove commands (op
    // 88/89/98/37, op 56/57, op 36) answer status 0 and are recorded for the
    // assertions. They are decoded on their own because their inner keys
    // (92, 66, 74, 29, 102) are not the ones the generic reader follows.
    const loose = looseCommand(request);
    // Global EQ: op 77 reads the whole state, op 25 writes one scalar. Both
    // are capture-backed (`podgo-webui-a11-p0.pcapng`, 2026-12-08).
    if (loose && loose.op === 77) {
      store.__podgoGlobalEqReads = (store.__podgoGlobalEqReads ?? 0) + 1;
      return framedWriteAck(request, globalEqBody(loose.tx ?? 0));
    }
    if (loose && loose.op === 25) {
      (store.__podgoGlobalEqWrites ??= []).push(loose);
      applyGlobalEqWrite(loose.fields);
      return framedWriteAck(request, statusBody(loose.tx ?? 0));
    }
    if (
      loose &&
      loose.op !== null &&
      [37, 36, 56, 57, 88, 89, 98].includes(loose.op)
    ) {
      (store.__podgoSnapshots ??= []).push(loose);
      return framedWriteAck(request, statusBody(loose.tx ?? 0));
    }

    store.__podgoWrites = store.__podgoWrites ?? [];
    store.__podgoWrites.push(Array.from(request));
    if (!chainOpen) {
      // Anything that is not a continuation starts a fresh command.
      chainStream = null;
    }
    if (isChainStart(request)) {
      chainOpen = true;
      (store as unknown as { __podgoChainOpened?: number }).__podgoChainOpened =
        ((store as unknown as { __podgoChainOpened?: number })
          .__podgoChainOpened ?? 0) + 1;
      chainStream = { total: 0, body: new Uint8Array(0), received: 0, statusSent: false };
      return chainResponseFor(request);
    }
    if (chainOpen && chainStream) {
      return chainResponseFor(request);
    }
    const decoded = readCommandBody(request, 24);
    if (decoded.op === 71) {
      const slot = decoded.slot;
      const savedName = decoded.name;
      if (
        Number.isInteger(slot) &&
        slot >= 0 &&
        slot < setlistNames.length
      ) {
        setlistNames[slot] = savedName;
        setlistBytes = buildSetlist(setlistNames);
      }
    }
    if (decoded.op === 20) {
      // Recall: the pedal loads the slot into its edit buffer and answers
      // status 1, as in `podgo-bypass-and-remove-effect.pcapng`.
      const target = decoded.recallSlot;
      store.__podgoRecall = store.__podgoRecall ?? [];
      store.__podgoRecall.push(target);
      if (Number.isInteger(target) && target >= 0 && target < 128) {
        activeSlot = target;
        if (presetBlob) {
          objectMessage = objectMessageFor(presetBlob);
        }
      }
      const transaction =
        request.length > 28 ? (request[27] << 8) | request[28] : 0;
      return framedWriteAck(request, statusBody(transaction, 1));
    }
    const transaction =
      request.length > 28 ? (request[27] << 8) | request[28] : 0;
    return framedWriteAck(request, statusBody(transaction));
  }

  // --- Global EQ (op 25 write, op 77 read) -------------------------------
  //
  // The page reads the whole EQ with op 77 and writes one changed value at a
  // time with op 25, like the 2026-12-08 editor capture. The state is kept
  // here so a second read reflects the writes.
  const globalEqValues = [
    110, 0.707, 0, 2000, 0.707, 0, 8000, 0.707, 0, 19.9, 20100, 0, 0,
  ];
  let globalEqEnable = true;

  /** `{102: tx, 103: 0, 104: {63: enable, 55: [13 f32]}}`. */
  function globalEqBody(transaction: number): Uint8Array {
    const body = new Uint8Array(13 + globalEqValues.length * 5);
    body.set(
      [
        0x83,
        0x66,
        0xcd,
        (transaction >> 8) & 0xff,
        transaction & 0xff,
        0x67,
        0x00,
        0x68,
        0x82,
        0x3f,
        globalEqEnable ? 0xc3 : 0xc2,
        0x37,
        0x9d,
      ],
      0,
    );
    const view = new DataView(body.buffer);
    globalEqValues.forEach((value, index) => {
      body[13 + index * 5] = 0xca;
      view.setFloat32(14 + index * 5, value, false);
    });
    return body;
  }

  function applyGlobalEqWrite(fields: Record<number, MsgValue>): void {
    const field = fields[118];
    const value = fields[119];
    if (field === 203) {
      globalEqEnable = value === true;
      return;
    }
    if (
      typeof field === 'number' &&
      field >= 190 &&
      field <= 200 &&
      typeof value === 'number'
    ) {
      globalEqValues[field - 190] = value;
    }
  }

  // --- Chain upload (op 21 on the write channel) ---------------------------
  //
  // The official editor streams the whole `l6-helix` container: the first
  // frame carries the subheader and the total length, continuations carry raw
  // bytes, and the pedal answers one framed status 1 while the stream runs.


  function chainResponseFor(request: Uint8Array): Uint8Array | null {
    const chain = chainStream;
    if (!chain) {
      return null;
    }
    let chunk: Uint8Array;
    const framed = isChainStart(request);
    if (framed) {
      chain.total =
        request[20] |
        (request[21] << 8) |
        (request[22] << 16) |
        (request[23] << 24);
      chain.body = new Uint8Array(chain.total);
      chain.received = 0;
      chain.statusSent = false;
      chunk = request.slice(24);
    } else {
      chunk = request.slice(16);
    }
    const room = Math.min(chunk.length, chain.total - chain.received);
    if (room > 0) {
      chain.body.set(chunk.slice(0, room), chain.received);
      chain.received += room;
    }
    const store = window as unknown as {
      __podgoChain?: number;
      __podgoChainRaw?: number[];
    };
    if (chain.received >= chain.total) {
      store.__podgoChain = chain.total;
      store.__podgoChainRaw = Array.from(chain.body);
    }
    if (chain.received >= chain.total && !chain.statusSent) {
      chain.statusSent = true;
      chainOpen = false;
      const transaction =
        chain.total > 1 ? (chain.body[2] << 8) | chain.body[3] : 0;
      return framedWriteAck(request, statusBody(transaction, 1));
    }
    return bareWriteAck(request);
  }

  // Detect a first op-21 frame before the generic command path consumes it.
  // Declared with `function` so the hoisted `writeResponseFor` can call it.
  function isChainStart(request: Uint8Array): boolean {
    return (
      request.length >= 32 &&
      request[4] === 0x80 &&
      request[5] === 0x10 &&
      request[24] === 0x83 &&
      request[16] === 0x01 &&
      request[17] === 0x00 &&
      request[18] === 0x06 &&
      request[19] === 0x00 &&
      // MessagePack body: {102: tx, 100: 21, 101: {110: <blob>}}. The
      // subheader and length take 16..24, then 83 66 cd <tx hi> <tx lo> 64 15.
      request[24] === 0x83 &&
      request[25] === 0x66 &&
      request[26] === 0xcd &&
      request[29] === 0x64 &&
      request[30] === 21
    );
  }

  // --- Restore stream (op 5 on the read channel) ---------------------------
  //
  // The app streams one op-5 message per preset. The fake acknowledges every
  // frame with a framed status 1, as the pedal does in
  // `podgo-backup-restore.pcapng`. Completed messages are recorded on
  // `window.__podgoRestore` for the test.

  interface RestoreState {
    declared: number;
    received: number;
    setlist: number;
    slot: number;
  }
  let restore: RestoreState | null = null;

  function skipValue(data: Uint8Array, start: number): number {
    const tag = data[start];
    if (tag <= 0x7f || tag >= 0xe0) {
      return start + 1;
    }
    switch (tag) {
      case 0xc0:
      case 0xc2:
      case 0xc3:
      case 0xc4:
      case 0xd9:
        return start + 2 + (tag === 0xd9 || tag === 0xc4 ? data[start + 1] : 0);
      case 0xcc:
        return start + 2;
      case 0xcd:
        return start + 3;
      case 0xce:
        return start + 5;
      case 0xcf:
        return start + 9;
      case 0xca:
        return start + 5;
      case 0xcb:
        return start + 9;
      case 0xc5:
        return start + 3 + ((data[start + 1] << 8) | data[start + 2]);
      case 0xda:
        return start + 3 + ((data[start + 1] << 8) | data[start + 2]);
      case 0xdb:
        return (
          start +
          5 +
          ((data[start + 1] << 24) |
            (data[start + 2] << 16) |
            (data[start + 3] << 8) |
            data[start + 4])
        );
      default:
        return start + 1;
    }
  }

  function readSmallUint(data: Uint8Array, start: number): [number, number] {
    const tag = data[start];
    if (tag === 0xcc) {
      return [data[start + 1], start + 2];
    }
    if (tag === 0xcd) {
      return [(data[start + 1] << 8) | data[start + 2], start + 3];
    }
    if (tag === 0xce) {
      return [
        (data[start + 1] << 24) |
          (data[start + 2] << 16) |
          (data[start + 3] << 8) |
          data[start + 4],
        start + 5,
      ];
    }
    return [tag & 0x7f, start + 1];
  }

  /**
   * Loose read of a write command: `{102: tx, 100: op, 101: {…}}` with every
   * inner key decoded into `fields`. Used for the snapshot commands, whose
   * keys (92, 66, 74, 29, 28) do not overlap the generic reader's.
   */
  function looseCommand(request: Uint8Array): LooseCommand | null {
    // A short command frame is length byte + 15 header bytes + the 8-byte
    // subheader + body, so the body starts at 24 and the frame may be only 36
    // bytes long (op 88).
    if (request.length < 28 || request[16] !== 0x01 || request[19] !== 0x00) {
      return null;
    }
    // This runs inside the page, where the Node-side reader is unavailable,
    // so decode the few tags a snapshot command uses here.
    try {
      let pos = 24;
      const tag = request[pos++];
      if ((tag & 0xf0) !== 0x80) {
        return null;
      }
      const readValue = (): MsgValue => {
        const head = request[pos++];
        if (head <= 0x7f) {
          return head;
        }
        if (head === 0xc2) {
          return false;
        }
        if (head === 0xc3) {
          return true;
        }
        if (head === 0xc0) {
          return null;
        }
        if (head === 0xca) {
          const view = new DataView(
            request.buffer,
            request.byteOffset + pos,
            4,
          );
          pos += 4;
          return view.getFloat32(0);
        }
        if (head === 0xcb) {
          const view = new DataView(
            request.buffer,
            request.byteOffset + pos,
            8,
          );
          pos += 8;
          return view.getFloat64(0);
        }
        if (head === 0xcc) {
          return request[pos++];
        }
        if (head === 0xcd) {
          const value = (request[pos] << 8) | request[pos + 1];
          pos += 2;
          return value;
        }
        if (head === 0xce) {
          const value =
            (request[pos] << 24) |
            (request[pos + 1] << 16) |
            (request[pos + 2] << 8) |
            request[pos + 3];
          pos += 4;
          return value >>> 0;
        }
        if ((head & 0xf0) === 0x80) {
          const entries: { [key: number]: MsgValue } = {};
          for (let index = 0; index < (head & 0x0f); index += 1) {
            const key = readValue();
            entries[Number(key)] = readValue();
          }
          return entries;
        }
        if ((head & 0xf0) === 0x90) {
          const items: MsgValue[] = [];
          for (let index = 0; index < (head & 0x0f); index += 1) {
            items.push(readValue());
          }
          return items;
        }
        if (head === 0xd9) {
          const length = request[pos++];
          const text = new TextDecoder().decode(
            request.slice(pos, pos + length),
          );
          pos += length;
          return text;
        }
        if ((head & 0xe0) === 0xa0) {
          const length = head & 0x1f;
          const text = new TextDecoder().decode(
            request.slice(pos, pos + length),
          );
          pos += length;
          return text;
        }
        throw new Error(`unsupported tag 0x${head.toString(16)}`);
      };
      const outer: { [key: number]: MsgValue } = {};
      for (let index = 0; index < (tag & 0x0f); index += 1) {
        const key = readValue();
        outer[Number(key)] = readValue();
      }
      const fields: Record<number, MsgValue> = {};
      const inner = outer[101];
      if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
        for (const [key, value] of Object.entries(inner)) {
          fields[Number(key)] = value;
        }
      }
      return {
        op: typeof outer[100] === 'number' ? outer[100] : null,
        tx: typeof outer[102] === 'number' ? outer[102] : null,
        fields,
        command: request[11],
        length: request[0],
      };
    } catch {
      return null;
    }
  }

  /** Parse an op-5 first frame, or `null` for any other read frame. */
  function restoreStart(
    request: Uint8Array,
  ): { setlist: number; slot: number; declared: number } | null {
    if (
      request.length < 32 ||
      request[4] !== 0x01 ||
      request[5] !== 0x10 ||
      request[16] !== 0x01 ||
      request[17] !== 0x00 ||
      request[18] !== 0x02 ||
      request[19] !== 0x00 ||
      request[24] !== 0x83
    ) {
      return null;
    }
    // Outer map {102: tx, 100: op, 101: {…}}.
    let pos = 25;
    if (request[pos] !== 0x66) {
      return null;
    }
    pos += 1;
    pos = skipValue(request, pos); // 102: transaction
    if (request[pos] !== 0x64 || request[pos + 1] !== 0x05) {
      return null;
    }
    pos += 2;
    if (request[pos] !== 0x65) {
      return null;
    }
    pos += 1;
    const count = request[pos] & 0x0f;
    pos += 1;
    let setlist = -1;
    let slot = -1;
    for (let index = 0; index < count; index += 1) {
      const key = request[pos];
      pos += 1;
      if (key === 0x6b) {
        const [value, next] = readSmallUint(request, pos);
        setlist = value;
        pos = next;
      } else if (key === 0x6c) {
        const [value, next] = readSmallUint(request, pos);
        slot = value;
        pos = next;
      } else {
        pos = skipValue(request, pos);
      }
    }
    const declared =
      (request[20] |
        (request[21] << 8) |
        (request[22] << 16) |
        (request[23] << 24)) >>>
      0;
    return { setlist, slot, declared };
  }

  function restoreStatusFrame(
    request: Uint8Array,
    status: number,
  ): Uint8Array {
    const body = statusBody(0, status);
    const total = 16 + 8 + body.length;
    const padded = (total + 3) & ~3;
    const response = new Uint8Array(padded);
    // Capture shape: header `u16` = 16 + body length, then `00 00 02 00`.
    response[0] = (16 + body.length) & 0xff;
    response[1] = (16 + body.length) >> 8;
    response[3] = 0x18;
    response[4] = request[6];
    response[5] = request[7];
    response[6] = request[4];
    response[7] = request[5];
    response[9] = (request[9] + 1) & 0xff;
    response[11] = 0x04;
    response[12] = request[12];
    response[13] = request[13];
    response[14] = request[14];
    response[15] = request[15];
    response[16] = 0x00;
    response[17] = 0x00;
    response[18] = 0x02;
    response[19] = 0x00;
    response[20] = body.length & 0xff;
    response[21] = (body.length >> 8) & 0xff;
    response.set(body, 24);
    return response;
  }

  /**
   * Accumulate stream bytes and acknowledge every frame.
   *
   * The pedal answers each USB packet with `{102, 103: 1, 104: nil}`
   * (`podgo-backup-restore.pcapng`), not a fixed 1536-byte window.
   */
  function restoreResponse(
    request: Uint8Array,
    data: number,
  ): Uint8Array | null {
    if (!restore) {
      return null;
    }
    const real = Math.min(data, restore.declared - restore.received);
    restore.received += real;
    const state = restore;
    const done = state.received >= state.declared;

    if (done) {
      recordRestore(state);
      restore = null;
    }
    return restoreStatusFrame(request, 1);
  }

  function recordRestore(state: RestoreState): void {
    const store = window as unknown as {
      __podgoRestore?: Array<{ setlist: number; slot: number; bytes: number }>;
    };
    store.__podgoRestore = store.__podgoRestore ?? [];
    store.__podgoRestore.push({
      setlist: state.setlist,
      slot: state.slot,
      bytes: state.received,
    });
  }

  // A continuation of a streamed op-21 upload: write-channel header, no
  // subheader, carrying raw MessagePack bytes.
  function isChainContinuation(request: Uint8Array): boolean {
    return (
      chainStream !== null &&
      request.length > 16 &&
      request[4] === 0x80 &&
      request[5] === 0x10 &&
      !(
        request[16] === 0x01 &&
        request[17] === 0x00 &&
        request[18] === 0x06 &&
        request[19] === 0x00
      )
    );
  }

  function responseFor(request: Uint8Array): Uint8Array | null {
    // Event channel (0x1002 -> 0x03F0): mirror the handshake, poll and ack.
    // A poll echo (`cmd=0x10`) ends a burst; pushed data frames are queued
    // separately by `__podgoPushEvent`.
    if (
      request[4] === 0x02 &&
      request[5] === 0x10 &&
      request[6] === 0xf0 &&
      request[7] === 0x03
    ) {
      return eventMirror(request);
    }
    if (
      (request[4] === 0x80 && request[5] === 0x10) ||
      isChainContinuation(request)
    ) {
      return writeResponseFor(request);
    }
    if (request[4] === 0x01 && request[5] === 0x10) {
      const start = restoreStart(request);
      if (start) {
        restore = { ...start, received: 0 };
        const response = restoreResponse(request, request.length - 24);
        if (response) {
          return response;
        }
      } else if (restore && request.length > 16) {
        const response = restoreResponse(request, request.length - 16);
        if (response) {
          return response;
        }
      }
    }
    // Every branch below is a read-channel request. A write-channel packet
    // (0x1080 -> 0x03ED) can be the same size, so check the direction first.
    const isReadChannel = request[4] === 0x01 && request[5] === 0x10;
    if (!isReadChannel) {
      return new Uint8Array(16);
    }
    // A new read session starts with its 20-byte handshake packet: drop the
    // object opened by a previous session so a later setlist read is served.
    if (
      request.length === 20 &&
      request[4] === 0x01 &&
      request[5] === 0x10
    ) {
      currentObject = null;
    }
    // `OPEN_STREAM` selects the setlist at byte 34. A write-channel request
    // must not match: a short command (op 28/41/71) is 40 bytes once the
    // subheader is counted, exactly like this packet.
    if (
      request.length === 40 &&
      request[11] === 0x0c &&
      request[4] === 0x01 &&
      request[5] === 0x10 &&
      request[6] !== 0xed
    ) {
      currentSetlist = request[34] === 0 ? 0 : 1;
    }
    const seq = request[9];
    const cursor =
      (request[12] |
        (request[13] << 8) |
        (request[14] << 16) |
        (request[15] << 24)) >>>
      0;
    let payload = new Uint8Array(0);

    const operation = objectOperation(request);
    if (operation === 23 && ignoreObject23) {
      // Hardware symptom: the device stays silent for object 23.
      return null;
    }
    if (operation === 22 || operation === 23) {
      // Streamed object: the open acknowledgement carries no data.
      currentObject = operation;
      if (operation === 22) {
        presetBodyReads += 1;
        emptyChunkPending = spuriousEmptyFirstChunk;
      }
      payload = new Uint8Array(0);
    } else if (
      request.length === 16 &&
      seq >= 0x08 &&
      cursor >= 0x1000
    ) {
      let stream =
        currentObject === 23
          ? stateMessageFor(activeSlot)
          : currentObject === 22 && objectMessage.length > 0
            ? objectMessage
            : currentSetlist === 0 && factoryBytes
              ? factoryBytes
              : setlistBytes;
      if (
        currentObject === 22 &&
        truncatePresetRead !== 0 &&
        presetBodyReads === truncatePresetRead
      ) {
        // Slow-host symptom: the stream stops one chunk early.
        stream = stream.slice(0, Math.max(0, stream.length - 64));
      }
      if (currentObject === 22 && emptyChunkPending) {
        // Slow-host symptom: a bare ack arrives before the first data frame,
        // and the data follows immediately on the same request.
        emptyChunkPending = false;
        payload = new Uint8Array(0);
        const relative = cursor - 0x1000;
        if (relative < stream.length) {
          const end = Math.min(relative + 496, stream.length);
          followUpFrame = readFrame(request, stream.slice(relative, end));
        }
      } else {
        const relative = cursor - 0x1000;
        if (relative < stream.length) {
          const end = Math.min(relative + 496, stream.length);
          payload = stream.slice(relative, end);
        } else if (dropHandshakeAfterObject && !droppedHandshake) {
          // The pedal goes silent on the first handshake after an object.
          droppedHandshake = true;
          dropNextRequest = true;
        }
      }
    }

    return readFrame(request, payload);
  }

  function readFrame(request: Uint8Array, payload: Uint8Array): Uint8Array {
    const response = new Uint8Array(16 + payload.length);
    response[0] = 0x08;
    response[3] = 0x18;
    // Mirror source/destination so the transport accepts this as the reply.
    response[4] = request[6];
    response[5] = request[7];
    response[6] = request[4];
    response[7] = request[5];
    response[9] = request[9];
    response[11] = 0x04;
    response.set(payload, 16);
    return response;
  }

  function deliver(packet: Uint8Array): void {
    if (pendingIn) {
      const resolve = pendingIn;
      pendingIn = null;
      resolve({ status: 'ok', data: view(packet) });
    } else {
      queued.push(packet);
    }
  }

  // A busy pedal also pushes event-channel frames (`0x03F0 → 0x1002`). They
  // are queued by the transport and must not starve the read channel. The
  // timer keeps the flood asynchronous: returning frames in a synchronous
  // loop would starve the page's timers (and hide the real timeout).
  function scheduleEventFrame(): void {
    const resolve = pendingIn;
    if (!resolve) {
      return;
    }
    setTimeout(() => {
      if (pendingIn === resolve) {
        pendingIn = null;
        resolve({ status: 'ok', data: view(eventFrame()) });
      }
    }, 20);
  }

  // A busy pedal also pushes event-channel frames (`0x03F0 → 0x1002`). They
  // are queued by the transport and must not starve the read channel.
  function eventFrame(): Uint8Array {
    const frame = new Uint8Array(32);
    frame[0] = 0x10;
    frame[3] = 0x18;
    frame[4] = 0xf0;
    frame[5] = 0x03;
    frame[6] = 0x02;
    frame[7] = 0x10;
    frame[11] = 0x04;
    return frame;
  }

  function isEventFrame(packet: Uint8Array): boolean {
    return packet.length >= 8 && packet[4] === 0xf0 && packet[5] === 0x03;
  }

  /** Mirror an event-channel request, keeping its command byte. */
  function eventMirror(request: Uint8Array): Uint8Array {
    const response = new Uint8Array(16);
    response[0] = 0x08;
    response[3] = 0x18;
    response[4] = request[6];
    response[5] = request[7];
    response[6] = request[4];
    response[7] = request[5];
    response[9] = request[9];
    response[11] = request[11];
    return response;
  }

  const device = {
    opened: false,
    vendorId: 0x0e41,
    productId: 0x4247,
    productName: 'POD Go (fake)',
    configuration: null as USBConfiguration | null,
    configurations: [configuration],
    async open() {
      this.opened = true;
    },
    async close() {
      this.opened = false;
    },
    async selectConfiguration(value: number) {
      if (value !== 1) {
        throw new Error(`unexpected configuration ${value}`);
      }
      this.configuration = configuration;
    },
    async claimInterface(number: number) {
      if (number !== 0) {
        throw new Error(`unexpected interface ${number}`);
      }
      iface.claimed = true;
    },
    async releaseInterface() {
      iface.claimed = false;
    },
    async selectAlternateInterface() {
      // no-op
    },
    async clearHalt() {
      // no-op
    },
    async reset() {
      // no-op
    },
    async transferIn(endpointNumber: number): Promise<USBInTransferResult> {
      if (endpointNumber !== 0x01) {
        throw new Error(`unexpected IN endpoint ${endpointNumber}`);
      }
      const next = queued.shift();
      if (next) {
        return { status: 'ok', data: view(next) };
      }
      return new Promise((resolve) => {
        pendingIn = resolve;
        if (eventFlood) {
          scheduleEventFrame();
        }
      });
    },
    async transferOut(
      endpointNumber: number,
      data: BufferSource,
    ): Promise<USBOutTransferResult> {
      if (endpointNumber !== 0x01) {
        throw new Error(`unexpected OUT endpoint ${endpointNumber}`);
      }
      const request = new Uint8Array(
        data.buffer,
        data.byteOffset,
        data.byteLength,
      );
      if (dropNextRequest) {
        dropNextRequest = false;
        return { status: 'ok', bytesWritten: request.length };
      }
      followUpFrame = null;
      const response = responseFor(request);
      if (response) {
        // With `eventFlood`, an event frame lands ahead of the reply so the
        // transport has to skip it to reach the mirrored channel.
        if (eventFlood && !isEventFrame(response)) {
          deliver(eventFrame());
        }
        deliver(response);
        if (followUpFrame) {
          // A slow host delivers the data frame right after the bare ack.
          deliver(followUpFrame);
          followUpFrame = null;
        }
      }
      return { status: 'ok', bytesWritten: request.length };
    },
  };

  const fakeUsb = {
    async requestDevice() {
      return device;
    },
    async getDevices() {
      return [device];
    },
    addEventListener() {
      // no-op
    },
    removeEventListener() {
      // no-op
    },
  };

  Object.defineProperty(navigator, 'usb', {
    value: fakeUsb,
    configurable: true,
  });

  // Push one event-channel data frame as if the pedal emitted it. The live
  // sync poll picks it up on its next read and acknowledges it.
  (window as unknown as {
    __podgoPushEvent?: (frame: number[]) => void;
  }).__podgoPushEvent = (frame: number[]) => {
    deliver(Uint8Array.from(frame));
  };

  // Let another test drive the same pedal state through a different
  // transport (the Android USB bridge): one request in, the reply or `null`
  // out, both base64.
  (window as unknown as {
    __podgoFakeBridgeReply?: (requestBase64: string) => string | null;
  }).__podgoFakeBridgeReply = (requestBase64: string) => {
    const request = Uint8Array.from(atob(requestBase64), (char) =>
      char.charCodeAt(0),
    );
    const response = responseFor(request);
    if (!response) {
      return null;
    }
    let binary = '';
    for (const byte of response) {
      binary += String.fromCharCode(byte);
    }
    return btoa(binary);
  };
}

/**
 * Build one event-channel data frame carrying `{105: opcode, 106: payload}`.
 *
 * The fake pedal only moves bytes, so this small MessagePack encoder is enough
 * for the live-sync tests: integer keys, fixint/number and boolean values.
 */
function notificationFrame(
  opcode: number,
  payload: Array<[number, number | boolean]>,
): number[] {
  const encode = (value: number | boolean): number[] => {
    if (typeof value === 'boolean') {
      return [value ? 0xc3 : 0xc2];
    }
    if (Number.isInteger(value) && value >= 0 && value < 128) {
      return [value];
    }
    const buffer = new ArrayBuffer(8);
    new DataView(buffer).setFloat64(0, value);
    return [0xcb, ...new Uint8Array(buffer)];
  };
  const map = (entries: Array<[number, number | boolean]>): number[] => [
    0x80 | entries.length,
    ...entries.flatMap(([key, value]) => [key, ...encode(value)]),
  ];
  // Outer notification map `{105: opcode, 106: payload}`. The inner map is
  // spliced in directly because its values are not plain numbers.
  const body = [0x82, 105, ...encode(opcode), 106, ...map(payload)];
  // Raw-window body: the decoder falls back to MessagePack at offset 16.
  const frame = new Array<number>(16).fill(0);
  frame[3] = 0x18;
  frame[4] = 0xf0;
  frame[5] = 0x03;
  frame[6] = 0x02;
  frame[7] = 0x10;
  frame[11] = 0x04;
  return frame.concat(body);
}

/**
 * Minimal MessagePack reader for the write-frame assertions: maps (numeric
 * keys), fixints, uint/int, float32/64, bool and nil are enough for the
 * `set_param` body.
 */
test('reads the User setlist over a fake WebUSB device', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => errors.push(error.message));

  const fixture = readFileSync(
    new URL('../public/fixtures/user_setlist.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);

  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );
  await expect(page.locator('.device-info')).toContainText('live editing');
  // Displayed addresses keep the USB direction bit: OUT 0x01 / IN 0x81.
  await expect(page.locator('.device-info')).toContainText('OUT 0x01 / IN 0x81');

  await page.locator('#read-user').click();
  const report = page.locator('.device-report .report');
  await expect(report).toContainText('setlist:   128 entries');
  await expect(report).toContainText('slot 127');
  await expect(report).toContainText('Preset 037');
  await expect(page.locator('.device-report .source')).toContainText(
    '13 chunk',
  );

  // One button handles both directions: it reads Disconnect while connected
  // and returns to Connect after closing the session.
  await expect(page.locator('#connect')).toHaveText('Disconnect');
  await page.setViewportSize({ width: 320, height: 844 });
  const headerPositions = await page.locator('.header-actions > button').evaluateAll(
    (buttons) => buttons.map((button) => {
      const rect = button.getBoundingClientRect();
      return {
        top: rect.top,
        right: rect.right,
        clipped: button.scrollWidth > button.clientWidth,
      };
    }),
  );
  expect(headerPositions).toHaveLength(4);
  for (const position of headerPositions) {
    expect(position.top).toBe(headerPositions[0].top);
    expect(position.right).toBeLessThanOrEqual(320);
    expect(position.clipped).toBe(false);
  }
  await page.locator('#connect').click();
  await expect(page.locator('#connect')).toHaveText('Connect');
  await expect(page.locator('.device-card .badge')).toHaveText('No device');

  expect(errors).toEqual([]);
});

test('reads the active preset over a fake WebUSB device', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => errors.push(error.message));

  const fixture = readFileSync(
    new URL('../public/fixtures/user_setlist.bin', import.meta.url),
  ).toString('base64');
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, {
    fixture,
    preset,
    padObject: true,
    dropHandshakeAfterObject: true,
  });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);

  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  await page.locator('#read-preset').click();
  const report = page.locator('.device-report .report');
  await expect(report).toContainText('container: l6-helix');
  await expect(report).toContainText('round-trip: byte-identical');
  await expect(page.locator('.device-report h2')).toHaveText('Active preset');
  await expect(page.locator('.device-report .source')).toContainText(
    /\d+ chunk\(s\)/,
  );

  // The editor pane is driven by the structured object-23/22 read.
  await expect(page.locator('.preset-title')).toContainText('01C');
  await expect(page.locator('.preset-title')).toContainText('US Deluxe Nrm');
  await expect(page.locator('.preset-item.is-loaded')).toHaveCount(1);
  await expect(page.locator('.preset-item.is-loaded')).toContainText(
    'US Deluxe Nrm',
  );

  const blocks = page.locator('.block-tile');
  await expect(blocks).toHaveCount(10);
  await expect(blocks.nth(0)).toContainText('Volume');
  await expect(blocks.nth(1)).toContainText('Conductor');
  await expect(blocks.nth(7)).toContainText('Parametric');
  await expect(blocks.nth(0).locator('.block-assign')).toHaveText('EXP Toe');
  await expect(blocks.nth(7).locator('.block-assign')).toHaveText('FS1');
  await expect(page.locator('.chain-end')).toHaveCount(2);

  await expect(page.locator('.inspector-model')).toHaveText('Volume');
  await expect(page.locator('.param-row').first()).toContainText('Pedal');
  // The fixture stores EXP 2 on the Volume block's Pedal parameter. The read
  // must carry the controller's target block so the inspector shows EXP2;
  // without `block` in the structure JSON every controller vanished.
  await expect(
    page.locator('.param-row').first().locator('.param-controller'),
  ).toHaveText('EXP2');

  // The diagnostics log keeps a copyable trace of the session.
  await expect(page.locator('.diagnostics summary')).toContainText(
    'Diagnostics log',
  );
  await expect(page.locator('.report.log')).toContainText('Read active preset:');
  await page.locator('.diagnostics summary').click();
  await expect(page.locator('#copy-log')).toBeVisible();

  expect(errors).toEqual([]);
});

test('opens a preset slot from the librarian over a fake WebUSB device', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => errors.push(error.message));

  const fixture = readFileSync(
    new URL('../public/fixtures/user_setlist.bin', import.meta.url),
  ).toString('base64');
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);

  await page.locator('#connect').click();
  await page.locator('#read-user').click();
  await expect(page.locator('.preset-item')).toHaveCount(128);
  await expect(page.locator('.device-report .report')).toContainText(
    'setlist:   128 entries',
  );
  await expect(page.locator('.report.error')).toHaveCount(0);

  // Operation 4 with {107: 1, 108: 5}: reads the slot body without recalling
  // it on the pedal, then names it from the setlist entry.
  const item = page
    .locator('.preset-item')
    .filter({ hasText: 'Preset 005' })
    .first();
  await item.click();

  await expect(page.locator('.preset-title')).toContainText('02B');
  // The click recalled User 02B, so the editor shows the pedal's edit buffer.
  await expect(page.locator('.report.log')).toContainText(
    'Recall: User 02B after',
  );
  await expect(page.locator('.preset-title')).toContainText('02B');
  const report = page.locator('.device-report .report');
  await expect(report).toContainText('container: l6-helix');
  await expect(report).toContainText('round-trip: byte-identical');
  // After the recall the librarian highlights 02B with the pedal's own name.
  await expect(page.locator('.preset-item.is-loaded')).not.toHaveCount(0);
  await expect(page.locator('.block-tile')).toHaveCount(10);

  expect(errors).toEqual([]);
});

/**
 * Regression for the hardware report of 2026-11-12: with the pedal also
 * pushing event-channel frames, "Read active preset" timed out after five
 * handshake attempts, and a librarian click failed with
 * "MessagePack string is not valid UTF-8".
 *
 * The fake device reproduces both symptoms:
 * - object 23 never answers (the read must fall back to object 22 alone);
 * - event frames keep arriving on the IN endpoint (the transport must not let
 *   them starve the read channel).
 */
test('falls back to an object-22 read when object 23 does not answer', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  const fixture = readFileSync(
    new URL('../public/fixtures/user_setlist.bin', import.meta.url),
  ).toString('base64');
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, {
    fixture,
    preset,
    ignoreObject23: true,
    eventFlood: true,
  });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  // The fake device stays silent for object 23, so the click cannot settle
  // until the fallback read finishes: do not wait for the click itself.
  await page
    .locator('#read-preset')
    .click({ noWaitAfter: true, timeout: 2_000 })
    .catch(() => undefined);

  // The fallback reads object 22 only, so the slot is unknown and the body
  // still parses into the editor.
  await expect(page.locator('.preset-title-name')).toHaveText('Active preset', {
    timeout: 15_000,
  });
  await expect(page.locator('.preset-title .preset-slot')).toHaveText('——');
  await expect(page.locator('.device-report .report')).toContainText(
    'round-trip: byte-identical',
  );
  await expect(page.locator('.block-tile')).toHaveCount(10);
  await expect(page.locator('.report.error')).toHaveCount(0);

  expect(errors).toEqual([]);
});

test('sends live parameter edits then stores them with Ctrl+S', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => errors.push(error.message));

  const fixture = readFileSync(
    new URL('../public/fixtures/user_setlist.bin', import.meta.url),
  ).toString('base64');
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, {
    fixture,
    preset,
    dropFirstWriteHandshake: true,
  });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  // Connecting reads both setlists and the active preset automatically, so the
  // editor is editable right away.
  await expect(page.locator('.preset-title')).toContainText('US Deluxe Nrm');
  await expect(page.locator('.readonly-chip')).toHaveText('draft');

  // There is no write arm any more: writing is live as soon as a pedal is
  // connected, and the only pop-up left is the Save confirmation.
  await expect(page.locator('#arm-writes')).toHaveCount(0);
  await expect(page.locator('#save-preset')).toBeEnabled();

  // Processing tile 2 is Tube Drive, stored in raw chain slot 3 (input = 0).
  await page.locator('.block-tile').nth(2).click();
  await expect(page.locator('.inspector-model')).toHaveText('Tube Drive');
  await expect(page.locator('#param-value-0')).toHaveText('4.2');
  await page.locator('#param-value-0').click();
  const input = page.locator('#param-input-0');
  await expect(input).toHaveValue('4.2');
  await input.fill('5');
  await input.press('Enter');

  // Armed, the edit is live: operation 30 already reached the pedal, and the
  // chip still says unsaved because nothing is stored yet.
  await expect(page.locator('.readonly-chip')).toHaveText('unsaved changes');
  await expect(page.locator('.report.log')).toContainText(
    'Live: Tube Drive · Drive = 0.5 (live, not stored) sent to the pedal',
  );
  const writesBefore = await writesWithoutFocus(page);
  expect(writesBefore).toHaveLength(1);
  const liveBody = readMsgpack(new Uint8Array(writesBefore[0]), 24).value;
  const live = liveBody as { [key: number]: MsgValue };
  expect(live[100]).toBe(30);
  const liveInner = live[101] as { [key: number]: MsgValue };
  expect(liveInner[98]).toBe(3);
  expect(liveInner[26]).toBe(0);
  expect(liveInner[28]).toBe(0);
  expect(liveInner[29]).toBe(true);
  expect(liveInner[119]).toBeCloseTo(0.5, 6);

  // Ctrl+S is the same as the Save button: one confirmation, then operation
  // 71 stores the preset whose edit buffer is already live. Text fields keep
  // their native Ctrl+S, so leave the parameter input first.
  await page.locator('.inspector-model').click();
  let dialogMessage = '';
  page.once('dialog', (dialog) => {
    dialogMessage = dialog.message();
    void dialog.accept();
  });
  await page.keyboard.press('Control+s');

  await expect(page.locator('.report.log')).toContainText('Save: stored');
  // The pedal ignored the first write handshake; the driver replayed it.
  await expect(page.locator('.report.log')).toContainText(
    'handshake muet (1/5)',
  );
  expect(dialogMessage).toContain('Save the active preset to User');
  await expect(page.locator('#save-notice')).toContainText(
    'Saved to User',
  );
  await expect(page.locator('#save-notice')).toContainText(
    'The preset is stored on the pedal.',
  );

  // The accepted value is reflected immediately without re-reading the pedal.
  const row = page.locator('.inspector .param-row').first();
  await expect(row.locator('.param-name')).toHaveText('Drive');
  await expect(row.locator('.param-value')).toHaveText('5.0');
  await expect(page.locator('.report.error')).toHaveCount(0);

  // Two commands: the live parameter (op 30) then the store (op 71), so the
  // change survives a preset switch or a reboot.
  const writes = await writesWithoutFocus(page);
  expect(writes).toHaveLength(2);

  const stored = readMsgpack(new Uint8Array(writes[1]), 24).value as {
    [key: number]: MsgValue;
  };
  expect(stored[100]).toBe(71);
  const destination = stored[101] as { [key: number]: MsgValue };
  expect(destination[107]).toBe(1);
  expect(destination[109]).toBe('US Deluxe Nrm\0');

  expect(errors).toEqual([]);
});

test('reads the Global EQ from the pedal and sends only changed values', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => errors.push(error.message));

  const fixture = readFileSync(
    new URL('../public/fixtures/user_setlist.bin', import.meta.url),
  ).toString('base64');
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );
  await expect(page.locator('.preset-title')).toContainText('US Deluxe Nrm');

  // No backup is imported: the connection alone opens the Global window and
  // the dialog starts from the pedal's op-77 read.
  await expect(page.locator('#global-settings')).toBeEnabled();
  await page.locator('#global-settings').click();
  await expect(page.locator('#global-dialog-title')).toHaveText(
    'Global settings',
  );
  await expect(page.locator('.modal-hint')).toContainText(
    'Read from the connected pedal',
  );
  await expect(page.locator('#global-eq-enable')).toBeChecked();
  await expect(page.locator('#global-eq-low-freq')).toHaveValue('110');
  await expect(page.locator('#global-eq-low-q')).toHaveValue('0.707');
  await expect(page.locator('#global-eq-low-cut')).toHaveValue('19.9');
  await expect(page.locator('#global-eq-high-cut')).toHaveValue('20100');
  // Device settings need a backup, so that tab stays disabled.
  await expect(page.locator('#global-tab-device')).toBeDisabled();
  expect(await globalEqReads(page)).toBe(1);

  // Applying without touching anything writes nothing.
  await page.locator('#global-apply').click();
  await expect(page.locator('#global-dialog-title')).toHaveCount(0);
  expect(await globalEqWrites(page)).toHaveLength(0);

  // A second open reads the pedal again; only the low cut changes.
  await page.locator('#global-settings').click();
  await expect(page.locator('.modal-hint')).toContainText(
    'Read from the connected pedal',
  );
  expect(await globalEqReads(page)).toBe(2);
  await page.locator('#global-eq-low-cut').fill('25');
  await page.locator('#global-apply').click();
  await expect.poll(async () => (await globalEqWrites(page)).length).toBe(1);

  const writes = await globalEqWrites(page);
  expect(writes[0].op).toBe(25);
  expect(writes[0].fields[118]).toBe(199);
  expect(Number(writes[0].fields[119])).toBeCloseTo(25, 5);
  await expect(page.locator('.report.log')).toContainText(
    'Global EQ: 1 changed value(s) sent to the pedal',
  );

  // The write reached the fake pedal: a later read shows the new low cut.
  await page.locator('#global-settings').click();
  await expect(page.locator('#global-eq-low-cut')).toHaveValue('25');

  expect(errors).toEqual([]);
});

test('saves the active preset after backing up the destination slot', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => errors.push(error.message));

  const fixture = readFileSync(
    new URL('../public/fixtures/user_setlist.bin', import.meta.url),
  ).toString('base64');
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  // A save needs the active preset and an enabled editing session.
  await page.locator('#read-preset').click();
  await expect(page.locator('.block-tile')).toHaveCount(10);

  await page.locator('#save-to-slot').click();
  await expect(page.locator('#save-dialog-title')).toBeVisible();

  await page.locator('#save-slot').fill('36');
  await page.locator('#save-name').fill('Saved Lead');

  // Saving stays disabled until the destination has been read and kept.
  await expect(page.locator('#save-confirm')).toBeDisabled();
  await page.locator('#save-backup').click();
  await expect(page.locator('.save-backup code')).toHaveText(/^[0-9a-f]{64}$/);
  await expect(page.locator('#save-ack')).toBeEnabled();
  await page.locator('#save-ack').check();
  await expect(page.locator('#save-confirm')).toBeEnabled();
  await page.locator('#save-confirm').click();

  await expect(page.locator('.save-dialog')).toHaveCount(0);
  await expect(page.locator('.report.log')).toContainText('Save accepted');
  await expect(page.locator('.report.log')).toContainText('Save verified');
  await expect(page.locator('.preset-title-name')).toHaveText('Saved Lead');
  await expect(page.locator('.preset-list')).toContainText('Saved Lead');

  const writes = await page.evaluate(
    () =>
      (window as unknown as { __podgoWrites?: number[][] }).__podgoWrites ?? [],
  );
  expect(writes).toHaveLength(1);
  const decoded = readMsgpack(new Uint8Array(writes[0]), 24).value;
  const body = decoded as { [key: number]: MsgValue };
  expect(body[100]).toBe(71);
  const inner = body[101] as { [key: number]: MsgValue };
  expect(inner[107]).toBe(1);
  expect(inner[108]).toBe(36);
  expect(inner[109]).toBe('Saved Lead\0');

  expect(errors).toEqual([]);
});

test('backs up every slot and restores the streamed file', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => errors.push(error.message));

  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const factoryFixture = smallSetlist(['Factory A']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, factoryFixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  // Restore needs editing enabled, and that needs a loaded preset.
  await page.locator('#read-preset').click();
  await expect(page.locator('.preset-title')).toContainText('US Deluxe Nrm');

  await page.locator('#backup-restore').click();
  await expect(page.locator('#backup-dialog-title')).toBeVisible();
  await expect(page.locator('#restore-confirm')).toBeDisabled();
  // The disabled button says what is missing, in one line.
  await expect(page.locator('#restore-blockers')).toContainText(
    'open a .pgbak file',
  );

  // Download a full backup; it doubles as the optional safety copy and as the
  // file to restore. It is not a precondition.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#backup-create').click(),
  ]);
  await expect(page.locator('#backup-fresh-digest')).toHaveText(/^[0-9a-f]{64}$/);
  await expect(page.locator('.backup-dialog .save-backup-info').first()).toContainText(
    '3',
  );

  // Re-open the downloaded file: Rust verifies it and the diff lists both
  // setlists. The write button is the only gate, so it turns on immediately.
  const path = await download.path();
  expect(path).not.toBeNull();
  await page.locator('#restore-file').setInputFiles(path ?? '');
  await expect(page.locator('#restore-diff')).toContainText('Factory');
  await expect(page.locator('#restore-diff')).toContainText('User');
  await expect(page.locator('#restore-confirm-word')).toHaveCount(0);
  await expect(page.locator('#restore-ack')).toHaveCount(0);
  await expect(page.locator('#restore-blockers')).toHaveCount(0);
  await expect(page.locator('#restore-confirm')).toBeEnabled();

  // No confirmation pop-up: the button itself starts the stream.
  await page.locator('#restore-confirm').click();
  await expect(page.locator('.backup-dialog')).toHaveCount(0, {
    timeout: 30_000,
  });
  await expect(page.locator('.report.log')).toContainText(
    'Restore verified: 3 name(s) match the backup.',
  );

  // The fake records one completed op-5 message per preset, in file order
  // (Factory first, then User).
  const messages = await page.evaluate(
    () =>
      (
        window as unknown as {
          __podgoRestore?: Array<{
            setlist: number;
            slot: number;
            bytes: number;
          }>;
        }
      ).__podgoRestore ?? [],
  );
  expect(messages).toHaveLength(3);
  expect(messages.map((message) => `${message.setlist}:${message.slot}`)).toEqual(
    ['0:0', '1:0', '1:1'],
  );
  expect(messages.every((message) => message.bytes > 0)).toBe(true);

  expect(errors).toEqual([]);
});

test('backs up only the selected setlist or slots', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => errors.push(error.message));

  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const factoryFixture = smallSetlist(['Factory A']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, factoryFixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  await page.locator('#backup-restore').click();
  await expect(page.locator('#backup-dialog-title')).toBeVisible();

  // User setlist scope: two entries, no Factory slot in the file.
  await page.locator('#backup-scope-user').check();
  await expect(page.locator('#backup-create')).toHaveText(
    'Download 2 preset(s)',
  );
  const [userDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#backup-create').click(),
  ]);
  const userBackup = readPgbak(
    readFileSync((await userDownload.path()) ?? ''),
  );
  expect(userBackup.entries.map((entry) => `${entry.setlist}:${entry.slot}`)).toEqual([
    '1:0',
    '1:1',
  ]);
  expect(userBackup.entries.map((entry) => entry.name)).toEqual([
    'Lead A',
    'Lead B',
  ]);
  expect(userBackup.entries.every((entry) => entry.blob.length > 0)).toBe(
    true,
  );

  // Custom scope: one Factory slot only.
  await page.locator('#backup-scope-custom').check();
  await page.locator('.backup-picker-tabs button').first().click();
  await page.locator('[data-backup-slot="0:0"]').check();
  await expect(page.locator('#backup-picked-count')).toHaveText(
    '1 slot(s) selected.',
  );
  const [factoryDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#backup-create').click(),
  ]);
  const factoryBackup = readPgbak(
    readFileSync((await factoryDownload.path()) ?? ''),
  );
  expect(
    factoryBackup.entries.map((entry) => `${entry.setlist}:${entry.slot}`),
  ).toEqual(['0:0']);
  expect(factoryBackup.entries[0]?.name).toBe('Factory A');

  expect(errors).toEqual([]);
});

test('restores only the checked presets from a .pgbak', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => errors.push(error.message));

  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const factoryFixture = smallSetlist(['Factory A']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, factoryFixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await page.locator('#read-preset').click();
  await expect(page.locator('.preset-title')).toContainText('US Deluxe Nrm');

  await page.locator('#backup-restore').click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#backup-create').click(),
  ]);
  await page.locator('#restore-file').setInputFiles((await download.path()) ?? '');
  await expect(page.locator('#restore-selection')).toBeVisible();
  await expect(page.locator('[data-restore-entry]')).toHaveCount(3);
  await expect(page.locator('#restore-confirm')).toHaveText(
    'Restore 3 preset(s)',
  );

  // Nothing selected: restore is refused with a specific reason.
  await page.locator('#restore-select-none').click();
  await expect(page.locator('#restore-confirm')).toBeDisabled();
  await expect(page.locator('#restore-blockers')).toContainText(
    'select at least one preset',
  );
  await page.locator('#restore-select-all').click();

  // Keep only User 01A; Factory and User 01B stay checked off.
  await page.locator('[data-restore-entry="0:0"]').uncheck();
  await page.locator('[data-restore-entry="1:1"]').uncheck();
  await expect(page.locator('#restore-confirm')).toHaveText(
    'Restore 1 preset(s)',
  );

  await page.locator('#restore-confirm').click();
  await expect(page.locator('.backup-dialog')).toHaveCount(0, {
    timeout: 30_000,
  });
  await expect(page.locator('.report.log')).toContainText(
    'Restore verified: 1 name(s) match the backup.',
  );

  const messages = await page.evaluate(
    () =>
      (
        window as unknown as {
          __podgoRestore?: Array<{
            setlist: number;
            slot: number;
            bytes: number;
          }>;
        }
      ).__podgoRestore ?? [],
  );
  expect(messages.map((entry) => `${entry.setlist}:${entry.slot}`)).toEqual([
    '1:0',
  ]);
  expect(errors).toEqual([]);
});

test('copies, pastes, moves and renames presets in the local library', async ({
  page,
}) => {
  const fixture = readFileSync(
    new URL('../public/fixtures/user_setlist.bin', import.meta.url),
  ).toString('base64');
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  await page.locator('#read-user').click();
  await expect(page.locator('.librarian-count')).toHaveText('128/128');

  await page.locator('#read-preset').click();
  await expect(page.locator('.preset-title')).toContainText('US Deluxe Nrm');

  await page.locator('#preset-actions').click();
  await expect(page.locator('#preset-actions-title')).toBeVisible();

  // Copy puts the loaded body in the in-page clipboard.
  await page.locator('#copy-preset').click();
  await expect(page.locator('#clipboard-info')).toContainText('US Deluxe Nrm');

  // Paste into User slot 5: local model + pending marker only.
  await page.locator('#paste-slot').selectOption('5');
  await page.locator('#paste-name').fill('Copied Lead');
  await page.locator('#paste-local').click();
  await expect(page.locator('#pending-edits')).toContainText(
    'paste → Copied Lead',
  );

  // Rename the loaded preset locally.
  await page.locator('#rename-name').fill('My Lead');
  await page.locator('#rename-local').click();
  await expect(page.locator('#pending-edits')).toContainText(
    'rename → My Lead',
  );

  // Move the clipboard to User slot 6: the destination gets the body and the
  // local source is marked as cleared, but nothing is written to the pedal.
  await page.locator('#paste-slot').selectOption('6');
  await page.locator('#paste-name').fill('Moved Lead');
  await page.locator('#move-local').click();
  await expect(page.locator('#pending-edits')).toContainText(
    'move → Moved Lead',
  );
  await expect(page.locator('#pending-edits')).toContainText(
    'cleared locally (not written)',
  );

  // No write was attempted: the fake records no restore stream and no
  // operation 71.
  const pedal = await page.evaluate(
    () =>
      (window as unknown as {
        __podgoRestore?: unknown[];
        __podgoWrites?: number[][];
      }) ?? {},
  );
  expect(pedal.__podgoRestore ?? []).toHaveLength(0);
  expect(pedal.__podgoWrites ?? []).toHaveLength(0);

  await page.locator('.preset-actions .modal-close').click();

  // The librarian reflects the local paste/move names on the User tab.
  await page.getByRole('tab', { name: /User/ }).click();
  await expect(
    page.locator('.preset-item').nth(5).locator('.preset-name'),
  ).toHaveText('Copied Lead');
  await expect(
    page.locator('.preset-item').nth(6).locator('.preset-name'),
  ).toHaveText('Moved Lead');
});

test('writes a paste and a rename without confirmation dialogs', async ({
  page,
}) => {
  // A save to 02D must be visible in the re-read setlist: use the real
  // 128-entry fixture, whose names the fake scanner rebuilds after op 71.
  const fixture = readFileSync(
    new URL('../public/fixtures/user_setlist.bin', import.meta.url),
  ).toString('base64');
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );
  await page.locator('#read-user').click();
  await page.locator('#read-preset').click();
  await expect(page.locator('.preset-title')).toContainText('US Deluxe Nrm');

  // Arming is the only switch; no full backup is required.
  await page.locator('#preset-actions').click();
  await expect(page.locator('#preset-actions-title')).toBeVisible();
  await expect(page.locator('#actions-blockers')).toHaveCount(0);

  await page.locator('#copy-preset').click();
  // The write channel shares the read session; a slow fake handshake must not
  // be mistaken for a failure.
  await expect(page.locator('#clipboard-info')).toContainText('US Deluxe Nrm', {
    timeout: 20_000,
  });
  await page.locator('#paste-slot').selectOption('7');
  await page.locator('#paste-name').fill('Pasted Lead');
  await expect(page.locator('#paste-write')).toBeEnabled();

  // No confirmation pop-up for a paste any more.
  await page.locator('#paste-write').click();

  // Copying the pedal's active preset and pasting it uses the captured
  // operation 71 path, which carries the name; no op-5 body stream is sent.
  const messages = await page.evaluate(
    () =>
      (
        window as unknown as {
          __podgoRestore?: Array<{ setlist: number; slot: number }>;
        }
      ).__podgoRestore ?? [],
  );
  expect(messages).toHaveLength(0);
  // The store ends with its own verification; wait for that instead of the
  // first log line, so the fake has finished recording the command. The
  // pasted copy is the last op 71; the earlier ones are the two copies.
  await expect(page.locator('.report.log')).toContainText(
    'Copy verified: User 02D reads "Pasted Lead"',
  );
  const writes = await page.evaluate(
    () =>
      (window as unknown as { __podgoWrites?: number[][] }).__podgoWrites ?? [],
  );
  const readCommand = (row: number[]) => {
    const frame = new Uint8Array(row);
    expect(Array.from(frame.slice(16, 20))).toEqual([0x01, 0x00, 0x06, 0x00]);
    return readMsgpack(frame, 24).value as { [key: number]: MsgValue };
  };
  const ops = writes.map((row) => readCommand(row)[100]);
  expect(ops.every((op) => op === 71)).toBe(true);
  const decoded = readCommand(writes[writes.length - 1]);
  const inner = decoded[101] as { [key: number]: MsgValue };
  expect(inner[108]).toBe(7);
  expect(inner[109]).toBe('Pasted Lead\0');

  // Rename the active User preset: still one confirmation, no backup.
  await page.locator('#rename-name').fill('Renamed Lead');
  await expect(page.locator('#rename-write')).toBeEnabled();
  await page.locator('#rename-write').click();
  await expect(page.locator('.report.log')).toContainText('Rename accepted');
  // The fake rebuilds the setlist after op 71, so the verification re-read
  // confirms the new name.
  await expect(page.locator('.report.log')).toContainText(
    'Rename verified: User 01C now reads "Renamed Lead"',
    { timeout: 20_000 },
  );
});

test('shows an offline message when WebUSB is missing', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'usb', {
      value: undefined,
      configurable: true,
    });
  });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await expect(page.locator('#connect')).toBeDisabled();
  await expect(page.locator('#offline-notice')).toBeVisible();
  await openDevTools(page);
  await expect(page.locator('.device-card .badge')).toHaveText(
    /WebUSB unavailable/,
  );
  await expect(page.locator('.inline-error')).toContainText(
    "WebUSB is not available",
  );
});


test('recalls the clicked slot on the pedal', async ({ page }) => {
  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  // Opening another slot is a real recall: the pedal plays the slot and the
  // editor reads its edit buffer back.
  await page.getByRole('tab', { name: /User/ }).click();
  await page.locator('.preset-item').nth(1).click();
  await expect(page.locator('.report.log')).toContainText(
    'Recall: User 01B after',
  );
  await expect(page.locator('.preset-title-name')).toHaveText('US Deluxe Nrm');
  await expect(page.locator('#save-to-slot')).toBeEnabled();
  const recall = await page.evaluate(
    () =>
      (window as unknown as { __podgoRecall?: number[] }).__podgoRecall ?? [],
  );
  expect(recall).toEqual([1]);
});

/**
 * Leaving a preset with unsaved live changes asks once with three buttons:
 * Yes (save), No (discard), Cancel (stay). Yes stores the current preset
 * (op 71) before the recall.
 */
test('asks Yes / No / Cancel when switching with unsaved changes', async ({
  page,
}) => {
  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  // Make a live change so the preset is dirty.
  await page.locator('.block-tile').nth(2).click();
  await page.locator('#param-value-0').click();
  await page.locator('#param-input-0').fill('5');
  await page.locator('#param-input-0').press('Enter');
  await expect(page.locator('.readonly-chip')).toHaveText('unsaved changes');
  await page.getByRole('tab', { name: /User/ }).click();

  // 1. Cancel keeps the editor on the current preset and sends no recall.
  await page.locator('.preset-item').nth(1).click();
  await expect(page.locator('#unsaved-cancel')).toBeVisible();
  await expect(page.locator('#unsaved-no')).toBeEnabled();
  await expect(page.locator('#unsaved-yes')).toBeEnabled();
  await page.locator('#unsaved-cancel').click();
  await expect(page.locator('.preset-title-name')).toHaveText('US Deluxe Nrm');
  const afterCancel = await page.evaluate(
    () =>
      (window as unknown as { __podgoRecall?: number[] }).__podgoRecall ?? [],
  );
  expect(afterCancel).toEqual([]);

  // 2. "Yes" stores the active preset with op 71, then recalls the slot.
  await page.locator('.preset-item').nth(1).click();
  await expect(page.locator('#unsaved-yes')).toBeVisible();
  await page.locator('#unsaved-yes').click();
  await expect(page.locator('.report.log')).toContainText('Save: stored');
  await expect(page.locator('.report.log')).toContainText(
    'Recall: User 01B after',
  );
  const stored = await page.evaluate(
    () =>
      (window as unknown as { __podgoWrites?: number[][] }).__podgoWrites ?? [],
  );
  const ops = stored.map(
    (row) =>
      (readMsgpack(new Uint8Array(row), 24).value as { [key: number]: MsgValue })[
        100
      ],
  );
  // The store comes before the recall, so the pedal switches after saving.
  expect(ops.indexOf(71)).toBeGreaterThanOrEqual(0);
  expect(ops.indexOf(20)).toBeGreaterThan(ops.indexOf(71));
});

/**
 * Hardware report: after browsing another slot and clicking the pedal's active
 * slot again, Save stayed disabled until "Read active preset" was pressed by
 * hand. Re-opening the active slot is the user's way of saying "show that
 * preset again", so it must re-read the edit buffer and keep Save enabled.
 */
test('re-opening the pedal active slot re-reads its edit buffer', async ({
  page,
}) => {
  // Object 23 in the fake device reports setlist 1, slot 2.
  const fixture = smallSetlist(['Lead A', 'Lead B', 'Lead C']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );
  await expect(page.locator('#save-to-slot')).toBeEnabled();

  // Armed, browsing a stored slot recalls it on the pedal too, so the editor
  // keeps acting on the preset the pedal is playing.
  await page.getByRole('tab', { name: /User/ }).click();
  await page.locator('.preset-item').nth(0).click();
  await expect(page.locator('.report.log')).toContainText(
    'Recall: User 01A after',
  );
  await expect(page.locator('#save-to-slot')).toBeEnabled();
  await expect(page.locator('.inspector-state.is-toggle')).toHaveCount(1);

  // Clicking the slot the pedal now has active re-reads its edit buffer
  // instead of opening the stored body again.
  await page.locator('.preset-item').nth(0).click();
  await expect(page.locator('.report.log')).toContainText(
    "Re-reading the pedal's active preset",
  );
  await expect(page.locator('.preset-title-name')).toHaveText('US Deluxe Nrm');
  await expect(page.locator('#save-to-slot')).toBeEnabled();
  await expect(page.locator('.inspector-state.is-toggle')).toHaveCount(1);
  await expect(page.locator('.report.error')).toHaveCount(0);
});

/**
 * Opening a slot always switches the pedal to it, even when the browser holds
 * an offline copy of that slot: the pedal's preset is what the user hears.
 */
test('recalls the slot even when a browser copy exists', async ({ page }) => {
  const fixture = smallSetlist(['Lead A', 'Lead B', 'Lead C', 'Lead D']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );
  await page.getByRole('tab', { name: /User/ }).click();

  // Copy the active preset into 01C with operation 5.
  await page.locator('.preset-item[data-slot="0"]').click({ button: 'right' });
  await expect(page.locator('#menu-copy-to')).toBeEnabled();
  page.once('dialog', (dialog) => void dialog.accept('01C'));
  await page.locator('#menu-copy-to').click();
  await expect(page.locator('.report.log')).toContainText(
    'Preset write body verified: User 01C',
  );

  // Move away, then click 01C: the pedal's preset must open, not a copy.
  await page.locator('.preset-item').filter({ hasText: '01D' }).first().click();
  await expect(page.locator('.report.log')).toContainText(
    'Recall: User 01D after',
    { timeout: 15_000 },
  );
  await page.locator('.preset-item').filter({ hasText: '01C' }).first().click();
  await expect(page.locator('.report.log')).toContainText(
    'Recall: User 01C after',
    { timeout: 15_000 },
  );
  const recall = await page.evaluate(
    () =>
      (window as unknown as { __podgoRecall?: number[] }).__podgoRecall ?? [],
  );
  expect(recall).toContain(2);
});

test('removes an effect with operations 28 and 78 from the block menu', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => errors.push(error.message));

  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );
  // Tile 2 is Tube Drive (raw chain slot 3). Right-click it and remove it.
  await page.locator('.block-tile').nth(2).click({ button: 'right' });
  await expect(page.locator('#block-menu-remove')).toContainText(
    'Remove Tube Drive',
  );
  await page.locator('#block-menu-remove').click();

  await expect(page.locator('.report.log')).toContainText(
    'Live: removed block 3 with operations 28+78',
  );
  await expect(page.locator('#save-notice')).toContainText(
    'Effect in block 3 removed from the pedal',
  );
  await expect(page.locator('#save-notice')).toContainText(
    'press Save to keep it',
  );

  const writes = await page.evaluate(
    () =>
      (window as unknown as { __podgoWrites?: number[][] }).__podgoWrites ?? [],
  );
  expect(writes).toHaveLength(2);
  const first = readMsgpack(new Uint8Array(writes[0]), 24).value as {
    [key: number]: MsgValue;
  };
  const second = readMsgpack(new Uint8Array(writes[1]), 24).value as {
    [key: number]: MsgValue;
  };
  expect(first[100]).toBe(28);
  expect(second[100]).toBe(78);
  for (const body of [first, second]) {
    const inner = body[101] as { [key: number]: MsgValue };
    expect(inner[98]).toBe(3);
  }
  // The second command starts after the first status, not the command frame.
  const secondFrame = new Uint8Array(writes[1]);
  const firstFrame = new Uint8Array(writes[0]);
  const cursor = (frame: Uint8Array) =>
    frame[12] | (frame[13] << 8) | (frame[14] << 16) | (frame[15] << 24);
  expect(cursor(secondFrame) >>> 0).toBe((cursor(firstFrame) + 17) >>> 0);

  // Regression: the re-read after the removal used to clear the dirty flag, so
  // Save answered "No changes to save" even though the effect was gone from
  // the pedal. It must now offer to store the removal (op 71).
  let dialogMessage = '';
  page.once('dialog', (dialog) => {
    dialogMessage = dialog.message();
    void dialog.accept();
  });
  await page.locator('#save-preset').click();
  await expect(page.locator('.report.log')).toContainText('Save: stored');
  expect(dialogMessage).toContain('Save the active preset');
  const afterSave = await page.evaluate(
    () =>
      (window as unknown as { __podgoWrites?: number[][] }).__podgoWrites ?? [],
  );
  expect(afterSave).toHaveLength(3);
  const stored = readMsgpack(new Uint8Array(afterSave[2]), 24).value as {
    [key: number]: MsgValue;
  };
  expect(stored[100]).toBe(71);
  expect(errors).toEqual([]);
});

/**
 * Reordering an armed preset is operation 21: the editor re-reads the pedal's
 * edit buffer, splices the chain with the Rust domain layer and streams the
 * whole container back. The stream is driven frame by frame.
 */
test('keeps the pedal move disabled until a hardware test', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => errors.push(error.message));

  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  // Reordering the chain with op 21 crashed the pedal on 2026-11-24. The
  // encoder now reproduces both captured official-editor uploads, but the
  // menu stays visible and disabled until a hardware test.
  await page.locator('.block-tile').nth(2).click({ button: 'right' });
  await expect(page.locator('#block-menu-move-left')).toBeDisabled();
  await expect(page.locator('#block-menu-move-right')).toBeDisabled();
  await expect(page.locator('#block-menu-move-left')).toContainText(
    'awaiting pedal test',
  );
  await page.keyboard.press('Escape');

  const writes = await page.evaluate(
    () =>
      (window as unknown as { __podgoWrites?: number[][] }).__podgoWrites ?? [],
  );
  expect(writes).toHaveLength(0);
  const opened = await page.evaluate(
    () =>
      (window as unknown as { __podgoChainOpened?: number })
        .__podgoChainOpened ?? 0,
  );
  expect(opened).toBe(0);
  expect(errors).toEqual([]);
});

test('streams one op-21 chain upload with a single cursor when effect displacement is enabled', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => errors.push(error.message));

  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  await page.locator('#feature-move').check();
  await page.locator('.block-tile').nth(2).click({ button: 'right' });
  await page.locator('#block-menu-move-right').click();

  // The fake pedal records the reassembled container once every frame arrived.
  const received = await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __podgoChain?: number }).__podgoChain ?? 0,
      ),
    )
    .toBeGreaterThan(0);
  void received;

  const frames = await page.evaluate(
    () =>
      (window as unknown as { __podgoWrites?: number[][] }).__podgoWrites ?? [],
  );
  // Chain frames are op-21 write-channel frames after the 16-byte header.
  const chainFrames = frames.filter(
    (frame) =>
      frame.length > 24 &&
      frame[4] === 0x80 &&
      frame[5] === 0x10 &&
      frame[11] === 4,
  );
  expect(chainFrames.length).toBeGreaterThan(1);
  const cursor = (frame: number[]) =>
    (frame[12] |
      (frame[13] << 8) |
      (frame[14] << 16) |
      (frame[15] << 24)) >>>
    0;
  // Every frame of one message shares the message-start cursor; advancing it
  // per in-stream status is what made the pedal ignore the move.
  expect(new Set(chainFrames.map(cursor)).size).toBe(1);
  const raw = await page.evaluate(
    () =>
      (window as unknown as { __podgoChainRaw?: number[] }).__podgoChainRaw ??
      [],
  );
  // The move adds the official 128-byte scratch list under key 12.
  expect(raw.length).toBeGreaterThan(3823);

  // Regression: the refresh after the op-21 upload used to clear the dirty
  // flag, so Save answered "No changes to save" even though the chain had
  // moved live. It must now prompt to store the move (op 71).
  let dialogMessage = '';
  page.once('dialog', (dialog) => {
    dialogMessage = dialog.message();
    void dialog.dismiss();
  });
  await page.locator('#save-preset').click();
  await expect.poll(() => dialogMessage).toContain('Save the active preset');
  await expect(page.locator('#save-notice')).not.toContainText(
    'No changes to save',
  );
  expect(errors).toEqual([]);
});

test('completes a second chain move after a stray empty chunk', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => errors.push(error.message));

  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, {
    fixture,
    preset,
    spuriousEmptyFirstChunk: true,
  });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );
  await page.locator('#feature-move').check();

  // First move: the read tolerates the bare ack and the upload succeeds.
  await page.locator('.block-tile').nth(2).click({ button: 'right' });
  await page.locator('#block-menu-move-right').click();
  await expect(page.locator('#save-notice')).toContainText(
    'Block moved from 3 to 4',
  );

  // Second move used to fail on the refresh read. It must work the same way.
  await page.locator('.block-tile').nth(3).click({ button: 'right' });
  await page.locator('#block-menu-move-left').click();
  await expect(page.locator('#save-notice')).toContainText(
    'Block moved from 4 to 3',
  );
  await expect(page.locator('#save-notice')).not.toHaveClass(/is-error/);
  expect(errors).toEqual([]);
});

test('retries a truncated active-preset read instead of failing the load', async ({
  page,
}) => {
  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, {
    fixture,
    preset,
    truncatePresetRead: 1,
  });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  // The first body read is cut short; the page re-reads from scratch.
  await expect(page.locator('pre.log')).toContainText('Connect: active preset');
  await expect(page.locator('pre.log')).toContainText('nouvelle tentative');
  await expect(page.locator('#save-to-slot')).toBeEnabled();
});

/**
 * Hardware report: "copy to another preset" did nothing. Copying the preset
 * the pedal has active must store its edit buffer with operation 71 instead
 * of streaming an unvalidated operation-5 body read.
 */
test('copies the pedal active preset with operation 71', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  const fixture = smallSetlist(['Lead A', 'Lead B', 'Lead C']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );
  await expect(page.locator('#save-to-slot')).toBeEnabled();

  // The active preset is open; copy it from the title's ⋯ menu.
  await page.locator('#preset-more').click();
  await expect(page.locator('#menu-copy-to')).toBeEnabled();

  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type());
    void dialog.accept(dialog.type() === 'prompt' ? '01A' : undefined);
  });
  await page.locator('#menu-copy-to').click();

  await expect(page.locator('.report.log')).toContainText(
    'Copy: storing the active preset as "US Deluxe Nrm" in User 01A',
  );
  await expect(page.locator('.report.log')).toContainText(
    'Copy verified: User 01A reads "US Deluxe Nrm"',
  );
  await expect(page.locator('#save-notice')).toContainText(
    'Copied the active preset to User 01A',
  );
  // One prompt (the destination slot); overwriting it needs no confirmation.
  expect(dialogs).toEqual(['prompt']);

  const writes = await page.evaluate(
    () =>
      (window as unknown as { __podgoWrites?: number[][] }).__podgoWrites ?? [],
  );
  expect(writes).toHaveLength(1);
  const decoded = readMsgpack(new Uint8Array(writes[0]), 24).value;
  const body = decoded as { [key: number]: MsgValue };
  expect(body[100]).toBe(71);
  const inner = body[101] as { [key: number]: MsgValue };
  expect(inner[107]).toBe(1);
  expect(inner[108]).toBe(0);
  expect(inner[109]).toBe('US Deluxe Nrm\0');
  await expect(page.locator('.report.error')).toHaveCount(0);

  expect(errors).toEqual([]);
});

/**
 * The Android shell exposes `window.podgoAndroidUsb` instead of WebUSB. The
 * bridge methods are synchronous on purpose: they are served from a queue the
 * fake pedal fills, like the native reader thread does.
 */
function fakeAndroidBridge(): void {
  type Reply = (request: string) => string | null;
  const reply = () =>
    (window as unknown as { __podgoFakeBridgeReply?: Reply })
      .__podgoFakeBridgeReply;
  const inbox: string[] = [];
  (window as unknown as { podgoAndroidUsb?: unknown }).podgoAndroidUsb = {
    present: true,
    apiVersion: () => 1,
    open: () => 'POD Go (fake) (0x4247)',
    close: () => undefined,
    discard: () => {
      inbox.length = 0;
    },
    write: (data: string) => {
      const answer = reply()?.(data);
      if (answer) {
        // The pedal also pushes an event frame ahead of the reply; the
        // bridge must skip it without losing the reply.
        inbox.push(
          btoa(String.fromCharCode(0x19, 0x0c, 0x00, 0x18, 0xf0, 0x03, 0x02, 0x10)),
        );
        inbox.push(answer);
      }
    },
    read: () => (inbox.length > 0 ? inbox.shift()! : null),
  };
}

test('reads a pedal through the Android USB bridge', async ({ page }) => {
  const fixture = readFileSync(
    new URL('../public/fixtures/user_setlist.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'usb', { value: undefined, configurable: true });
  });
  await page.addInitScript(fakeAndroidBridge);
  await page.addInitScript(fakeWebUsb, { fixture });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // No picker, and no WebUSB warning: the shell owns the USB permission.
  await openDevTools(page);
  await expect(page.locator('.device-card .inline-error')).toHaveCount(0);
  await expect(page.locator('.device-card h2')).toContainText('Android USB host');

  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );
  // The connection reads the setlists by itself, like a WebUSB connection.
  const report = page.locator('.device-report .report');
  await expect(report).toContainText('setlist:   128 entries');
  await expect(report).toContainText('slot 127');

  // A second read proves that manual reads still work after live sync was
  // refused, and that they report cleanly.
  await page.locator('#read-user').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );
  await expect(page.locator('.report.log')).toContainText(
    'Read User setlist: 128 entries',
  );
  await expect(page.locator('.report.error')).toHaveCount(0);

  // Live sync is not left on by mistake here: this bridge reports a single
  // reply per request and cannot carry the pedal's event channel.
  await expect(page.locator('.report.log')).not.toContainText(
    'Live sync: event channel open',
  );
  await expect(page.locator('.report.log')).toContainText(
    'changes made on the pedal need Read active preset',
  );
});

test('copies a pedal slot from the right-click menu without opening it', async ({
  page,
}) => {
  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  await page.getByRole('tab', { name: /User/ }).click();
  // Slot 2 is not open: the body has to come from a pedal read.
  await page.locator('.preset-item').nth(1).click({ button: 'right' });
  await expect(page.locator('#menu-copy')).toBeEnabled();
  await page.locator('#menu-copy').click();

  await expect(page.locator('.report.log')).toContainText(
    'Copy: reading User',
  );
  await expect(page.locator('#save-notice')).toHaveCount(0);
  await expect(page.locator('.report.log')).toContainText('Clipboard:');
  await expect(page.locator('.report.error')).toHaveCount(0);
});

test('copies a pedal slot to another slot from the right-click menu', async ({
  page,
}) => {
  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  await page.getByRole('tab', { name: /User/ }).click();
  await page.locator('.preset-item').nth(1).click({ button: 'right' });
  await expect(page.locator('#menu-copy-to')).toBeEnabled();

  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type());
    // The destination prompt takes a POD Go slot label; slot 7 is 02D.
    void dialog.accept(dialog.type() === 'prompt' ? '02D' : undefined);
  });
  await page.locator('#menu-copy-to').click();

  await expect(page.locator('.report.log')).toContainText(
    'Copy to: reading User',
  );
  await expect(page.locator('.report.log')).toContainText('Preset write:');
  await expect(page.locator('.report.log')).toContainText(
    'body verified: User 02D matches the source byte for byte',
    { timeout: 20_000 },
  );
  expect(dialogs).toEqual(['prompt']);

  const writes = await page.evaluate(
    () =>
      (
        window as unknown as {
          __podgoRestore?: Array<{ setlist: number; slot: number }>;
        }
      ).__podgoRestore ?? [],
  );
  expect(writes).toHaveLength(1);
  expect(`${writes[0].setlist}:${writes[0].slot}`).toBe('1:7');
  await expect(page.locator('.report.error')).toHaveCount(0);
});

test('pastes a copied pedal body into another slot from the menu', async ({
  page,
}) => {
  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );
  await page.getByRole('tab', { name: /User/ }).click();

  // Copy reads the body; it does not open the slot or make a local document.
  await page.locator('.preset-item').nth(0).click({ button: 'right' });
  await page.locator('#menu-copy').click();
  await expect(page.locator('.report.log')).toContainText('Clipboard:');

  // Paste used to refuse a pedal body. It now writes it with operation 5.
  await page.locator('.preset-item').nth(1).click({ button: 'right' });
  await expect(page.locator('#menu-paste')).toBeEnabled();
  await page.locator('#menu-paste').click();
  await expect(page.locator('.report.log')).toContainText('Preset write:');

  const writes = await page.evaluate(
    () =>
      (
        window as unknown as {
          __podgoRestore?: Array<{ setlist: number; slot: number }>;
        }
      ).__podgoRestore ?? [],
  );
  expect(writes).toHaveLength(1);
  expect(`${writes[0].setlist}:${writes[0].slot}`).toBe('1:1');
  await expect(page.locator('.report.error')).toHaveCount(0);
});

/**
 * The Tauri shell exposes `window.__TAURI__.core.invoke`. Commands resolve to
 * promises, and the fake keeps the same one-request-in / one-reply-out queue as
 * the Android bridge, so the shared reply matching is what gets exercised.
 */
function fakeDesktopShell(): void {
  type Reply = (request: string) => string | null;
  const state = {
    inbox: [] as string[],
    saves: [] as Array<{ name: string; base64: string }>,
  };
  (
    window as unknown as { __podgoDesktopState?: typeof state }
  ).__podgoDesktopState = state;

  const reply = () =>
    (window as unknown as { __podgoFakeBridgeReply?: Reply })
      .__podgoFakeBridgeReply;

  (window as unknown as { __TAURI__?: unknown }).__TAURI__ = {
    core: {
      invoke: async (command: string, args?: Record<string, unknown>) => {
        switch (command) {
          case 'shell_api_version':
            return 1;
          case 'usb_open':
            return {
              productId: 0x4247,
              productName: 'POD Go (fake)',
              interfaceNumber: 0,
              endpointOut: 1,
              endpointIn: 0x81,
            };
          case 'usb_close':
          case 'usb_discard':
            state.inbox.length = 0;
            return null;
          case 'usb_write': {
            const answer = reply()?.(String(args?.data ?? ''));
            if (answer) {
              // An event frame arrives ahead of every reply; it must be skipped.
              state.inbox.push(
                btoa(
                  String.fromCharCode(
                    0x19,
                    0x0c,
                    0x00,
                    0x18,
                    0xf0,
                    0x03,
                    0x02,
                    0x10,
                  ),
                ),
              );
              state.inbox.push(answer);
            }
            return null;
          }
          case 'usb_read':
            return state.inbox.length > 0 ? state.inbox.shift()! : null;
          case 'save_file':
            state.saves.push({
              name: String(args?.name ?? ''),
              base64: String(args?.base64 ?? ''),
            });
            return null;
          default:
            throw new Error(`unknown desktop command: ${command}`);
        }
      },
    },
  };
}

test('reads a pedal through the desktop USB bridge', async ({ page }) => {
  const fixture = readFileSync(
    new URL('../public/fixtures/user_setlist.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'usb', {
      value: undefined,
      configurable: true,
    });
  });
  await page.addInitScript(fakeDesktopShell);
  await page.addInitScript(fakeWebUsb, { fixture });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  // No picker and no "WebUSB is not available" warning: the shell owns USB.
  await expect(page.locator('.device-card h2')).toContainText(
    'Desktop USB (libusb)',
  );
  await expect(page.locator('.device-card .inline-error')).toHaveCount(0);

  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );
  const report = page.locator('.device-report .report');
  await expect(report).toContainText('setlist:   128 entries');
  await expect(report).toContainText('slot 127');

  // A second read proves the transport survives request after request.
  await page.locator('#read-user').click();
  await expect(report).toContainText('slot 127');
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );
});

test('saves an export through the desktop save dialog', async ({ page }) => {
  await page.addInitScript(fakeDesktopShell);
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  await page.locator('#preset-more').click();
  await page.locator('#menu-export').click();

  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __podgoDesktopState?: { saves: unknown[] };
            }
          ).__podgoDesktopState?.saves.length ?? 0,
      ),
    )
    .toBe(1);

  const saved = await page.evaluate(() => {
    const state = (
      window as unknown as {
        __podgoDesktopState?: {
          saves: Array<{ name: string; base64: string }>;
        };
      }
    ).__podgoDesktopState;
    return state?.saves[0] ?? null;
  });
  expect(saved?.name).toBe('New_Preset.pgp');
  // `save_file` receives the whole document, not a truncated preview.
  const text = Buffer.from(saved!.base64, 'base64').toString('utf8');
  expect(text.length).toBeGreaterThan(100);
  expect(text).toContain('New Preset');
});

/**
 * Behaviour change (user request): with the official editor, a change is
 * applied to the pedal immediately and only Save stores it. Bypass now sends
 * operation 41 as soon as the toggle is tapped, without an offline copy.
 */
test('sends op 41 when bypass is tapped on a connected preset', async ({
  page,
}) => {
  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  // Tile 2 is Tube Drive (a block with a bypass toggle); the raw chain index
  // is one-based.
  const tileIndex = 2;
  await page.locator('.block-tile').nth(tileIndex).click();
  await expect(page.locator('.inspector-model')).toHaveText('Tube Drive');
  const toggle = page.locator('.inspector-state.is-toggle').first();
  // The fixture stores Tube Drive bypassed; the first tap enables it.
  await expect(toggle).toHaveText('bypassed');

  await toggle.click();

  // Live: the chip still says unsaved, the toggle flips, no copy is made.
  await expect(toggle).toHaveText('active');
  await expect(page.locator('.readonly-chip')).toHaveText('unsaved changes');
  await expect(page.locator('.report.log')).toContainText(
    'Live: block 3 enabled sent to the pedal (not stored).',
  );

  const writes = await writesWithoutFocus(page);
  expect(writes).toHaveLength(1);
  const body = readMsgpack(new Uint8Array(writes[0]), 24).value as {
    [key: number]: MsgValue;
  };
  expect(body[100]).toBe(41);
  const inner = body[101] as { [key: number]: MsgValue };
  expect(inner[98]).toBe(tileIndex + 1);
  expect(inner[59]).toBe(true);

  // Save stores the preset the pedal is already playing, without re-sending
  // the parameter or model.
  page.once('dialog', (dialog) => void dialog.accept());
  await page.locator('#save-preset').click();
  await expect(page.locator('.report.log')).toContainText('Save: stored');
  // Save re-reads the User setlist and ends with its own verification; wait
  // for that so a read session cannot interleave with the write count.
  await expect(page.locator('.report.log')).toContainText(
    /Save verified: User 01C reads "US Deluxe Nrm"|save verification/,
    { timeout: 20_000 },
  );
  const after = await writesWithoutFocus(page);
  expect(after).toHaveLength(2);
  expect(
    (readMsgpack(new Uint8Array(after[1]), 24).value as {
      [key: number]: MsgValue;
    })[100],
  ).toBe(71);
});

test('opens the preset menu from the ⋯ next to the name', async ({ page }) => {
  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  await expect(page.locator('#preset-more')).toBeVisible();
  await page.locator('#preset-more').click();
  await expect(page.locator('#menu-rename')).toBeVisible();
  await expect(page.locator('#menu-copy-to')).toBeVisible();
  await expect(page.locator('#menu-save')).toBeVisible();
});

/**
 * A bypass tap on a connected preset sends op 41 straight away and never
 * builds an offline copy or asks a question.
 */
test('bypasses a block on a connected preset without any pop-up', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => errors.push(error.message));

  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  let dialogs = 0;
  page.on('dialog', (dialog) => {
    dialogs += 1;
    void dialog.accept();
  });

  const toggle = page.locator('.inspector-state.is-toggle').first();
  await expect(toggle).toBeVisible();
  const before = await toggle.textContent();
  await toggle.click();

  await expect(toggle).not.toHaveText(before ?? '');
  await expect(page.locator('.report.log')).toContainText(
    'sent to the pedal (not stored).',
  );
  expect(dialogs).toBe(0);
  expect(errors).toEqual([]);

  const writes = await page.evaluate(
    () =>
      (window as unknown as { __podgoWrites?: number[][] }).__podgoWrites ?? [],
  );
  const ops = writes.map(
    (row) =>
      (readMsgpack(new Uint8Array(row), 24).value as { [key: number]: MsgValue })[
        100
      ],
  );
  expect(ops).toContain(41);
});

test.describe('editing a connected preset on a phone viewport', () => {
  test.use({
    viewport: { width: 412, height: 915 },
    hasTouch: true,
    isMobile: true,
  });

  test('shows the preset ⋯ without hiding Save', async ({
    page,
  }) => {
    const fixture = smallSetlist(['Lead A', 'Lead B']);
    const preset = readFileSync(
      new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
    ).toString('base64');
    await page.addInitScript(fakeWebUsb, { fixture, preset });

    await page.goto('/');
    await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
    await openDevTools(page);
    await page.locator('#connect').click();
    await expect(page.locator('.device-card .badge')).toHaveText(
      /POD Go \(fake\)/,
    );

    await expect(page.locator('#preset-more')).toBeVisible();
    await expect(page.locator('#save-preset')).toBeVisible();
    await expect(page.locator('#arm-writes')).toHaveCount(0);

    const box = await page.locator('#preset-more').boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x + box!.width).toBeLessThanOrEqual(412);
  });

  test('drafts a model change and saves it with op 40', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') {
        errors.push(message.text());
      }
    });
    page.on('pageerror', (error) => errors.push(error.message));
    let dialogSeen = false;
    const dialogMessages: string[] = [];
    page.on('dialog', (dialog) => {
      dialogSeen = true;
      dialogMessages.push(dialog.message());
      void dialog.accept();
    });

    const fixture = readFileSync(
      new URL('../public/fixtures/user_setlist.bin', import.meta.url),
    ).toString('base64');
    const preset = readFileSync(
      new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
    ).toString('base64');
    await page.addInitScript(fakeWebUsb, { fixture, preset });

    await page.goto('/');
    await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
    await openDevTools(page);
    await page.locator('#connect').click();
    await expect(page.locator('.device-card .badge')).toHaveText(
      /POD Go \(fake\)/,
    );
    await expect(page.locator('.preset-title')).toContainText('US Deluxe Nrm');
  
    // Select the Amp block and note its processing index (raw chain = +1).
    const ampIndex = await page.locator('.block-tile').evaluateAll((nodes) =>
      nodes.findIndex((node) =>
        node.querySelector('.block-foot')?.textContent?.includes('Amp'),
      ),
    );
    expect(ampIndex).toBeGreaterThanOrEqual(0);
    await page.locator('.block-tile').nth(ampIndex).tap();
    await expect(
      page.locator('.block-tile').nth(ampIndex),
    ).toHaveClass(/is-selected/);

    await page.getByRole('tab', { name: 'Models' }).tap();
    const current = await page.locator('.inspector-model').textContent();
    const tiles = page.locator(
      '.model-tile.is-selectable:not(.is-blocked):not(.is-none)',
    );
    await expect(tiles.first()).toBeVisible();
    let target = tiles.first();
    for (let index = 0; index < (await tiles.count()); index += 1) {
      const tile = tiles.nth(index);
      const name = await tile.locator('.model-name').textContent();
      if (name !== current) {
        target = tile;
        break;
      }
    }
    const chosen = (await target.locator('.model-name').textContent()) ?? '';
    const catalog = JSON.parse(
      readFileSync(
        new URL('../src/catalog/catalog.json', import.meta.url),
        'utf8',
      ),
    ) as {
      models: Record<string, { short: string; category: string | null }>;
    };
    let expectedWireId: number | null = null;
    for (const [id, model] of Object.entries(catalog.models)) {
      if (model.short === chosen && model.category === 'Amp') {
        expectedWireId = Number(id);
        break;
      }
    }
    expect(expectedWireId).not.toBeNull();

    // No confirmation and no offline copy: the change is a pedal draft.
    await target.tap();
    expect(dialogSeen).toBe(false);
    await expect(page.locator('.editor-source')).not.toContainText(
      'editable copy',
    );
    await expect(page.locator('.inspector-model')).toHaveText(chosen);
    await expect(page.locator('.readonly-chip')).toHaveText('unsaved changes');

    // Armed, the swap is live: operation 40 already reached the pedal. Match
    // the model write, not the op-78 focus log from selecting the block.
    await expect(page.locator('.report.log')).toContainText(
      /Live: block \d+ → .+ sent to the pedal \(not stored\)\./,
    );
    const writesBefore = await writesWithoutFocus(page);
    expect(writesBefore).toHaveLength(1);

    await page.locator('#save-preset').tap();
    await expect(page.locator('.report.log')).toContainText('Save: stored');
    expect(dialogMessages.at(-1)).toContain('Save the active preset');
    await expect(page.locator('#save-notice')).toContainText(
      'The preset is stored on the pedal.',
    );
    await expect(page.locator('.report.log')).toContainText('Save: stored');

    // Operation 40 carries the raw block and the nested model node; operation
    // 71 then stores the preset. The layout follows the MIT reference capture.
    const writes = await writesWithoutFocus(page);
    expect(writes).toHaveLength(2);
    const modelBody = readMsgpack(new Uint8Array(writes[0]), 24).value as {
      [key: number]: MsgValue;
    };
    expect(modelBody[100]).toBe(40);
    const modelInner = modelBody[101] as { [key: number]: MsgValue };
    expect(modelInner[98]).toBe(ampIndex + 1);
    const node = modelInner[100] as { [key: number]: MsgValue };
    expect(typeof node[23]).toBe('boolean');
    expect(node[25]).toBe(expectedWireId);
    expect(node[26]).toBe(-1);

    const stored = readMsgpack(new Uint8Array(writes[1]), 24).value as {
      [key: number]: MsgValue;
    };
    expect(stored[100]).toBe(71);
    expect(errors).toEqual([]);
  });

  test('creates an editable copy with the toolbar button', async ({ page }) => {
    const fixture = readFileSync(
      new URL('../public/fixtures/user_setlist.bin', import.meta.url),
    ).toString('base64');
    const preset = readFileSync(
      new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
    ).toString('base64');
    await page.addInitScript(fakeWebUsb, { fixture, preset });

    await page.goto('/');
    await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
    await openDevTools(page);
    await page.locator('#connect').click();
    await expect(page.locator('.device-card .badge')).toHaveText(
      /POD Go \(fake\)/,
    );

    // The pedal preset is read-only until the user asks for a copy.
    expect(await menuExportDisabled(page)).toBe(true);
    await page.locator('#edit-copy').tap();
    await expect(page.locator('.editor-source')).toContainText('editable copy');
    expect(await menuExportDisabled(page)).toBe(false);
    await expect(page.locator('#save-notice')).toContainText(
      'Editable offline copy created',
    );
    await expect(page.locator('.report.log')).toContainText(
      'Created an editable copy',
    );
  });

  test('adds an effect to an empty slot and sends op 40 there', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') {
        errors.push(message.text());
      }
    });
    page.on('pageerror', (error) => errors.push(error.message));

    const fixture = readFileSync(
      new URL('../public/fixtures/user_setlist.bin', import.meta.url),
    ).toString('base64');
    const preset = readFileSync(
      new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
    ).toString('base64');
    await page.addInitScript(fakeWebUsb, { fixture, preset });

    await page.goto('/');
    await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
    await openDevTools(page);
    await page.locator('#connect').click();
    await expect(page.locator('.device-card .badge')).toHaveText(
      /POD Go \(fake\)/,
    );
  
    // Pick an empty slot: the raw chain index is its processing index + 1.
    const emptyIndex = await page.locator('.block-tile').evaluateAll((nodes) =>
      nodes.findIndex((node) => node.classList.contains('is-empty')),
    );
    expect(emptyIndex).toBeGreaterThanOrEqual(0);
    await page.locator('.block-tile').nth(emptyIndex).tap();
    await expect(
      page.locator('.block-tile').nth(emptyIndex),
    ).toHaveClass(/is-selected/);

    await page.getByRole('tab', { name: 'Models' }).tap();
    const tile = page
      .locator('.model-tile.is-selectable:not(.is-blocked)')
      .first();
    await expect(tile).toBeVisible();
    await tile.tap();
    await expect(page.locator('.readonly-chip')).toHaveText('unsaved changes');
    // The slot shows the new model, not the empty-slot placeholder.
    await expect(page.locator('.block-tile').nth(emptyIndex)).not.toHaveClass(
      /is-empty/,
    );

    await expect(page.locator('.report.log')).toContainText(
      /Live: block \d+ → .+ sent to the pedal \(not stored\)\./,
    );
    page.once('dialog', (dialog) => void dialog.accept());
    await page.locator('#save-preset').tap();
    await expect(page.locator('.report.log')).toContainText('Save: stored');
    const writes = await writesWithoutFocus(page);
    expect(writes).toHaveLength(2);
    const modelBody = readMsgpack(new Uint8Array(writes[0]), 24).value as {
      [key: number]: MsgValue;
    };
    expect(modelBody[100]).toBe(40);
    const inner = modelBody[101] as { [key: number]: MsgValue };
    expect(inner[98]).toBe(emptyIndex + 1);
    expect(errors).toEqual([]);
  });

  test('pastes a copied effect on the active preset with op 40', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') {
        errors.push(message.text());
      }
    });
    page.on('pageerror', (error) => errors.push(error.message));

    const fixture = readFileSync(
      new URL('../public/fixtures/user_setlist.bin', import.meta.url),
    ).toString('base64');
    const preset = readFileSync(
      new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
    ).toString('base64');
    await page.addInitScript(fakeWebUsb, { fixture, preset });

    await page.goto('/');
    await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
    await openDevTools(page);
    await page.locator('#connect').click();
    await expect(page.locator('.device-card .badge')).toHaveText(
      /POD Go \(fake\)/,
    );
  
    // Copy a block from the active preset, then paste it back into the same
    // slot: the clipboard path is the same as copying between presets.
    const index = await page.locator('.block-tile').evaluateAll((nodes) =>
      nodes.findIndex(
        (node) =>
          !node.classList.contains('is-empty') &&
          !node.querySelector('.block-foot')?.textContent?.includes('Input') &&
          !node.querySelector('.block-foot')?.textContent?.includes('Output'),
      ),
    );
    expect(index).toBeGreaterThanOrEqual(0);
    await page.locator('.block-tile').nth(index).tap();
    await expect(page.locator('.block-tile').nth(index)).toHaveClass(
      /is-selected/,
    );
    const model = await page.locator('.inspector-model').textContent();

    await page.keyboard.press('Control+c');
    await expect(page.locator('#save-notice')).toContainText(
      `Copied ${model}`,
    );
    await page.keyboard.press('Control+v');
    await expect(page.locator('.report.log')).toContainText(
      'op 40 + copied parameters)',
    );
    await expect(page.locator('.readonly-chip')).toHaveText('unsaved changes');

    // Undo clears the queued op 40/op 30 drafts; redo restores them.
    await page.keyboard.press('Control+z');
    await expect(page.locator('#save-notice')).toContainText(
      'Undid the effect paste',
    );
    await expect(page.locator('.readonly-chip')).not.toHaveText(
      'unsaved changes',
    );
    await page.keyboard.press('Control+Shift+z');
    await expect(page.locator('#save-notice')).toContainText(
      'Redid the effect paste',
    );
    await expect(page.locator('.readonly-chip')).toHaveText('unsaved changes');

    await expect(page.locator('.report.log')).toContainText(
      'sent to the pedal (not stored).',
    );
    page.once('dialog', (dialog) => void dialog.accept());
    await page.locator('#save-preset').tap();
    await expect(page.locator('.report.log')).toContainText('Save: stored');

    // Operation 40 first, then one op 30 per numeric parameter, then op 71.

    // Pending drafts are flushed before the store command.
    const writes = await writesWithoutFocus(page);
    expect(writes.length).toBeGreaterThanOrEqual(3);
    const readOp = (row: number[]) => writeOp(row);
    expect(readOp(writes[0])).toBe(40);
    expect(readOp(writes[writes.length - 1])).toBe(71);
    for (let row = 1; row < writes.length - 1; row += 1) {
      expect(readOp(writes[row])).toBe(30);
    }
    const modelBody = readMsgpack(new Uint8Array(writes[0]), 24).value as {
      [key: number]: MsgValue;
    };
    const inner = modelBody[101] as { [key: number]: MsgValue };
    expect(inner[98]).toBe(index + 1);
    expect(errors).toEqual([]);
  });
});

/**
 * Snapshot editing on a connected pedal: recall (op 88), rename (op 89), LED
 * colour (op 98) and parameter assignment (op 37). All four frames come from
 * `podgo-snapshots.pcapng` (2026-11-24, official editor, fw 2.50).
 */
test('renames the active preset directly on the pedal', async ({ page }) => {
  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );
  await expect(page.locator('.preset-title')).toContainText('US Deluxe Nrm');

  // Rename from the header menu: no copy, no advanced dialog. The name prompt
  // is the only dialog.
  page.once('dialog', (dialog) => void dialog.accept('Direct Lead'));
  await page.locator('#preset-more').click();
  await page.locator('#menu-rename').click();

  await expect(page.locator('.report.log')).toContainText(
    'Rename verified: User',
  );
  await expect(page.locator('.preset-title')).toContainText('Direct Lead');

  const writes = await page.evaluate(
    () =>
      (window as unknown as { __podgoWrites?: number[][] }).__podgoWrites ?? [],
  );
  expect(writes).toHaveLength(1);
  const stored = readMsgpack(new Uint8Array(writes[0]), 24).value as {
    [key: number]: MsgValue;
  };
  expect(stored[100]).toBe(71);
  const destination = stored[101] as { [key: number]: MsgValue };
  expect(destination[107]).toBe(1);
  expect(destination[109]).toBe('Direct Lead\0');
});

test('renames a non-active User slot by recalling it, then restores the previous preset', async ({
  page,
}) => {
  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  page.once('dialog', (dialog) => void dialog.accept('Lead Z'));
  await page
    .locator('.preset-item[data-slot="0"]')
    .click({ button: 'right' });
  await page.locator('#menu-rename').click();

  await expect(page.locator('.report.log')).toContainText(
    'Rename verified: User 01A now reads "Lead Z"',
  );
  await expect(
    page.locator('.preset-item[data-slot="0"] .preset-name'),
  ).toHaveText('Lead Z');

  // The pedal was recalled to slot 0, renamed there, then recalled back to
  // the preset it was playing (slot 2 in the fake pedal's state object).
  const recalls = await page.evaluate(
    () =>
      (window as unknown as { __podgoRecall?: number[] }).__podgoRecall ?? [],
  );
  expect(recalls).toEqual([0, 2]);

  const writes = await page.evaluate(
    () =>
      (window as unknown as { __podgoWrites?: number[][] }).__podgoWrites ?? [],
  );
  const renames = writes
    .map(
      (frame) =>
        readMsgpack(new Uint8Array(frame), 24).value as {
          [key: number]: MsgValue;
        },
    )
    .filter((body) => body[100] === 71);
  expect(renames).toHaveLength(1);
  const destination = renames[0][101] as { [key: number]: MsgValue };
  expect(destination[108]).toBe(0);
  expect(destination[109]).toBe('Lead Z\0');
});

test('applies pedal events to the page without re-reading', async ({ page }) => {
  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );
  await expect(page.locator('.report.log')).toContainText(
    'Live sync: event channel open',
  );

  // A knob turn on the pedal (op 30): block 3, parameter 1 (Drive) = 0.5.
  await page.locator('.block-tile').nth(2).click();
  await expect(page.locator('.inspector-model')).toHaveText('Tube Drive');
  await page.evaluate((frame) => {
    (
      window as unknown as { __podgoPushEvent?: (bytes: number[]) => void }
    ).__podgoPushEvent?.(frame);
  }, notificationFrame(30, [[98, 3], [28, 0], [119, 0.5]]));

  await expect(page.locator('.report.log')).toContainText(
    'Pedal: block 3 parameter 1 = 0.5',
  );
  const drive = page.locator('.inspector .param-row').first();
  await expect(drive.locator('.param-name')).toHaveText('Drive');
  await expect(drive.locator('.param-value')).toHaveText('5.0');

  // A snapshot switch on the pedal (op 42): the page follows immediately.
  await page.evaluate((frame) => {
    (
      window as unknown as { __podgoPushEvent?: (bytes: number[]) => void }
    ).__podgoPushEvent?.(frame);
  }, notificationFrame(42, [[92, 2]]));
  await expect(page.locator('.report.log')).toContainText(
    'Pedal: snapshot 3 is active',
  );
});

test('recalls, renames and colours snapshots on the pedal', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  const fixture = readFileSync(
    new URL('../public/fixtures/user_setlist.bin', import.meta.url),
  ).toString('base64');
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );
  await expect(page.locator('.preset-title')).toContainText('US Deluxe Nrm');

  const chips = page.locator('.snapshot');
  await expect(chips).toHaveCount(4);

  // Recall snapshot 2: the pedal gets op 88 with index 1.
  await chips.nth(1).click();
  await expect(page.locator('.report.log')).toContainText(
    'Live: recalled snapshot 2',
  );
  await expect(chips.nth(1)).toHaveClass(/is-active/);
  await expect(page.locator('.readonly-chip')).toHaveText('unsaved changes');

  // Rename snapshot 1 through its context menu: op 89 with the NUL-terminated
  // name, applied immediately.
  await chips.nth(0).click({ button: 'right' });
  await page.locator('#snapshot-menu-rename').click();
  const editor = page.locator('.snapshot-input').first();
  await editor.fill('test1');
  await editor.press('Enter');
  await expect(page.locator('.report.log')).toContainText(
    'Live: snapshot 1 renamed to "test1"',
  );
  await expect(chips.nth(0)).toContainText('test1');

  // LED colour from the same menu: op 98 with palette 8 (Blue).
  await chips.nth(0).click({ button: 'right' });
  await page
    .locator('.snapshot-menu')
    .getByRole('menuitemradio', { name: 'Blue' })
    .click();
  await expect(page.locator('.report.log')).toContainText(
    'LED colour set to palette 8',
  );

  // Select the amp block (its Drive parameter has no controller on this
  // fixture), then assign it to the Snapshots controller: op 37. EXP/FS are
  // also live-assignable now (op 37 with their wire numbers, removal via
  // op 36), so the menu is not restricted to Snapshots on a connected preset.
  await page.locator('.block-tile').nth(5).click();
  const controller = page.locator('.param-controller').first();
  await expect(controller).toBeVisible();
  await expect(controller).toHaveAttribute('aria-pressed', 'false');
  await controller.click();
  const controllerMenu = page.getByRole('menu', { name: /Controller for/ });
  await expect(
    controllerMenu.getByRole('menuitem', { name: /EXP 1/ }),
  ).toBeEnabled();
  await expect(
    controllerMenu.getByRole('menuitem', { name: /FS 1/ }),
  ).toBeEnabled();
  await controllerMenu
    .getByRole('menuitem', { name: /^Snapshots/ })
    .click();
  await expect(page.locator('.report.log')).toContainText(
    'now stores a value per snapshot (operation 37)',
  );

  // Save (op 71) stores all of it in the setlist.
  page.once('dialog', (dialog) => void dialog.accept());
  await page.locator('#save-preset').click();
  await expect(page.locator('.report.log')).toContainText('Save: stored');

  const commands = await page.evaluate(
    () =>
      (window as unknown as { __podgoSnapshots?: LooseCommand[] })
        .__podgoSnapshots ?? [],
  );
  const ops = commands.map((command) => command.op);
  expect(ops).toEqual([88, 89, 98, 37]);
  expect(commands[0].fields[92]).toBe(1);
  expect(commands[1].fields[92]).toBe(0);
  expect(commands[1].fields[109]).toBe('test1\0');
  expect(commands[2].fields[66]).toBe(8);
  // Block index 5 (the amp) is raw chain index 6.
  expect(commands[3].fields[98]).toBe(6);
  expect(commands[3].fields[74]).toBe(11);
  expect(commands[3].fields[29]).toBe(true);

  const writes = await writesWithoutFocus(page);
  expect(writes).toHaveLength(1);
  const stored = readMsgpack(new Uint8Array(writes[0]), 24).value as {
    [key: number]: MsgValue;
  };
  expect(stored[100]).toBe(71);
  expect(errors).toEqual([]);
});

test('assigns and removes an FS controller on a connected preset (op 37/36)', async ({
  page,
}) => {
  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );
  await expect(page.locator('.readonly-chip')).toHaveText('draft');

  // Select the first processing block; its first parameter opens a controller
  // menu where FS/EXP are now live-assignable.
  await page.locator('.block-tile').first().click();
  const controller = page.locator('.param-controller').first();
  await controller.click();
  await page
    .getByRole('menu', { name: /Controller for/ })
    .getByRole('menuitem', { name: 'FS 3' })
    .click();
  await expect(page.locator('.report.log')).toContainText(
    'follows FS3 (operation 37',
  );

  // Narrow the sweep: each Min/Max move re-sends op 37 with keys 72/73. The
  // frame shape is captured, but the endpoints are ITM (not yet validated).
  await expect(page.locator('#param-min-0')).toBeVisible();
  const min = page.locator('#param-min-0');
  const max = page.locator('#param-max-0');
  await min.focus();
  await min.press('Home');
  for (let step = 0; step < 20; step += 1) {
    await min.press('ArrowRight');
  }
  await max.focus();
  await max.press('End');
  for (let step = 0; step < 25; step += 1) {
    await max.press('ArrowLeft');
  }
  const percents = () =>
    page.locator('.param-range-pct').allTextContents();
  await expect.poll(percents).toEqual(['20%', '75%']);
  await expect(page.locator('.report.log')).toContainText(
    /reaches 20–75% with FS3 \(operation 37, endpoints not yet/,
  );

  // Remove the assignment: op 36.
  await controller.click();
  await page
    .getByRole('menu', { name: /Controller for/ })
    .getByRole('menuitem', { name: 'None' })
    .click();
  await expect(page.locator('.report.log')).toContainText(
    'operation 36',
  );

  const commands = await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            (
              window as unknown as { __podgoSnapshots?: LooseCommand[] }
            ).__podgoSnapshots?.some((record) => record.op === 36) ?? false,
        ),
      { timeout: 20_000 },
    )
    // Wait for the remove frame itself, not just some frame: the sweep writes
    // are queued and drained one per pass, so the count settles early.
    .toBe(true);
  void commands;
  const records = await page.evaluate(
    () =>
      (window as unknown as { __podgoSnapshots?: LooseCommand[] })
        .__podgoSnapshots ?? [],
  );
  // Assign (37) first, coalesced sweep writes (37), then the remove (36). No
  // sweep may follow the remove: it would re-assign the controller on the
  // pedal after the user asked to clear it.
  const removeIndex = records.findIndex((record) => record.op === 36);
  expect(removeIndex).toBeGreaterThan(0);
  expect(records[records.length - 1].op).toBe(36);
  expect(records.every((record) => record.op === 37 || record.op === 36)).toBe(
    true,
  );
  const sweepRecords = records.slice(1, removeIndex);
  expect(sweepRecords.length).toBeGreaterThan(0);
  for (const record of sweepRecords) {
    expect(record.command).toBe(0x04);
    expect(record.fields[74]).toBe(5);
    expect(record.fields[98]).toBe(1);
    // The endpoints are controller positions in 0…1.
    expect(record.fields[72]).toBeGreaterThanOrEqual(0);
    expect(record.fields[72]).toBeLessThanOrEqual(1);
    expect(record.fields[73]).toBeGreaterThanOrEqual(0);
    expect(record.fields[73]).toBeLessThanOrEqual(1);
  }
  const lastSweep = sweepRecords[sweepRecords.length - 1];
  expect(lastSweep.fields[72]).toBeCloseTo(0.2, 5);
  expect(lastSweep.fields[73]).toBeCloseTo(0.75, 5);
  // Controller removal (op 36) is the one write that uses command byte 0x0c;
  // the assign keeps the normal 0x04.
  const assign = records[0];
  const remove = records.find((record) => record.op === 36)!;
  expect(assign.command).toBe(0x04);
  expect(remove.command).toBe(0x0c);
  // FS 3 is wire controller 5 on op 37; raw chain index is one-based (block 0 -> 1).
  expect(assign.fields[74]).toBe(5);
  expect(assign.fields[98]).toBe(1);
  expect(remove.fields[98]).toBe(1);
  expect(remove.fields[28]).toBe(0);
});

test('assigns and removes a bypass footswitch on a connected preset (op 56/57)', async ({
  page,
}) => {
  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  // Pick a block with no pre-set bypass (Tube Drive at index 2) and move its
  // bypass to FS 1 (group 0, 0-based).
  await page.locator('.block-tile').nth(2).click();
  const bypass = page.getByRole('button', { name: 'Bypass footswitch' });
  await bypass.click();
  await page
    .getByRole('menu', { name: 'Bypass footswitch' })
    .getByRole('menuitem', { name: /^FS1/ })
    .click();
  await expect(bypass).toHaveText('FS1');
  await expect(page.locator('.report.log')).toContainText(
    'FS1 sent to the pedal (not stored)',
  );

  const commands = await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __podgoSnapshots?: LooseCommand[] })
            .__podgoSnapshots?.length ?? 0,
      ),
    )
    .toBe(1);
  void commands;
  const records = await page.evaluate(
    () =>
      (window as unknown as { __podgoSnapshots?: LooseCommand[] })
        .__podgoSnapshots ?? [],
  );
  expect(records[0].op).toBe(56);
  // Raw chain index is one-based; block index 2 -> raw 3. Group 0 = FS1.
  expect(records[0].fields[98]).toBe(3);
  expect(records[0].fields[102]).toBe(0);

  // Remove the assignment: operation 57, with the group it currently uses.
  await bypass.click();
  await page.locator('#bypass-none-2').click();
  await expect(bypass).toHaveText('FS');
  await expect(page.locator('.report.log')).toContainText(
    'no longer toggles with FS1 (operation 57)',
  );
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __podgoSnapshots?: LooseCommand[] })
            .__podgoSnapshots?.length ?? 0,
      ),
    )
    .toBe(2);
  const afterRemove = await page.evaluate(
    () =>
      (window as unknown as { __podgoSnapshots?: LooseCommand[] })
        .__podgoSnapshots ?? [],
  );
  expect(afterRemove[1].op).toBe(57);
  expect(afterRemove[1].command).toBe(0x04);
  expect(afterRemove[1].fields[98]).toBe(3);
  expect(afterRemove[1].fields[102]).toBe(0);
});

test('clicking an effect always sends op 78 on a live preset', async ({
  page,
}) => {
  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  // No feature toggle: clicking a processing block switches the pedal's
  // selected effect by default.
  await page.locator('.block-tile').nth(2).click();

  const writes = await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as { __podgoWrites?: number[][] }
          ).__podgoWrites?.length ?? 0,
      ),
    )
    .toBeGreaterThan(0);
  void writes;
  const frames = await page.evaluate(
    () =>
      (window as unknown as { __podgoWrites?: number[][] }).__podgoWrites ?? [],
  );
  const decode = (frame: number[]) =>
    readMsgpack(new Uint8Array(frame), 24).value as {
      [key: number]: MsgValue;
    };
  // Clicking a block sends an op-78 block-focus for its raw index.
  const focus = frames.map(decode).find((body) => body[100] === 78);
  expect(focus).toBeTruthy();
  const inner = focus![101] as { [key: number]: MsgValue };
  expect(inner[98]).toBeGreaterThanOrEqual(1);
});

test('output pan uses the pedal Left/Center/Right scale', async ({ page }) => {
  const fixture = smallSetlist(['Lead A', 'Lead B']);
  const preset = readFileSync(
    new URL('../public/fixtures/spec02_obj22_blob.bin', import.meta.url),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  await page.locator('.chain-end').nth(1).click();
  const pan = page.locator('.param-row').filter({ hasText: 'Pan' }).first();
  // Fixture pan is raw 0.5, which the pedal shows as Center.
  await expect(pan.locator('.param-value')).toHaveText('Center');
  await expect(pan.locator('.param-range span')).toHaveText([
    'Left 100',
    'Right 100',
  ]);

  // The slider runs in the pedal's -100..100 display units.
  const slider = pan.locator('input[type="range"]');
  await slider.focus();
  await slider.press('Home');
  await expect(pan.locator('.param-value')).toHaveText('Left 100');
  await slider.press('End');
  await expect(pan.locator('.param-value')).toHaveText('Right 100');
});

test('input-type selector shows the pedal value and sends op 42', async ({
  page,
}) => {
  const fixture = smallSetlist(['Lead A', 'Lead B']);
  // This copy stores Wireless (index 2), so a hardcoded default would fail.
  const preset = readFileSync(
    new URL(
      '../public/fixtures/spec02_obj22_input_wireless.bin',
      import.meta.url,
    ),
  ).toString('base64');
  await page.addInitScript(fakeWebUsb, { fixture, preset });

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await openDevTools(page);
  await page.locator('#connect').click();
  await expect(page.locator('.device-card .badge')).toHaveText(
    /POD Go \(fake\)/,
  );

  // Click the Input stage: it exposes the input-type selector.
  await page.locator('.chain-end').first().click();
  const selector = page.locator('.input-type select');
  await expect(selector).toBeVisible();
  // Label/index mapping confirmed on hardware 2026-12-01.
  await expect(selector.locator('option')).toHaveText([
    'Guitar',
    'Wireless',
    'Guitar + Wireless',
    'USB 3/4',
  ]);
  // The selector starts on the preset's stored input type (Wireless = 2),
  // not a hardcoded Guitar default.
  await expect(selector).toHaveValue('2');

  // Switch to USB 3/4 (index 4): op 42 `{98: 0, 51: 4}`.
  await selector.selectOption('4');
  // The accepted write updates the controlled selector before a full re-read.
  await expect(selector).toHaveValue('4');
  const writes = await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as { __podgoWrites?: number[][] }
          ).__podgoWrites?.length ?? 0,
      ),
    )
    .toBeGreaterThan(0);
  void writes;
  const frames = await page.evaluate(
    () =>
      (window as unknown as { __podgoWrites?: number[][] }).__podgoWrites ?? [],
  );
  const decode = (frame: number[]) =>
    readMsgpack(new Uint8Array(frame), 24).value as {
      [key: number]: MsgValue;
    };
  const inputType = frames.map(decode).find((body) => body[100] === 42);
  expect(inputType).toBeTruthy();
  const inner = inputType![101] as { [key: number]: MsgValue };
  expect(inner[98]).toBe(0);
  expect(inner[51]).toBe(4);
});
