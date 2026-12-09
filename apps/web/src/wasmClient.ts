import init, {
  build_event_ack_frame,
  build_event_poll_frame,
  core_version as wasmCoreVersion,
  decode_event_json,
  event_frame_advance,
  inspect_preset,
  inspect_setlist,
  move_chain_entry as wasmMoveChainEntry,
  preset_structure as wasmPresetStructure,
  setlist_entries_json as wasmSetlistEntries,
  subset_backup as wasmSubsetBackup,
  verify_backup as wasmVerifyBackup,
} from './wasm/podgo_wasm.js';
import type { BackupVerify } from './types';

let initialised: Promise<void> | null = null;
let wasmMemory: WebAssembly.Memory | null = null;
let initDurationMs: number | null = null;

/** Initialise the WASM module once, even under React StrictMode. */
export function initWasm(): Promise<void> {
  if (!initialised) {
    const started = performance.now();
    initialised = init().then((output) => {
      wasmMemory = output.memory;
      initDurationMs = performance.now() - started;
    });
  }
  return initialised;
}

/** Runtime details for the system-info panel. */
export interface WasmRuntime {
  /** Reserved linear memory, in bytes. Grows but never shrinks. */
  memoryBytes: number;
  /** WebAssembly pages (64 KiB each). */
  memoryPages: number;
  /** Module initialisation time, or `null` before/if unavailable. */
  initMs: number | null;
}

/**
 * Snapshot the WASM allocator state.
 *
 * `memory.buffer.byteLength` is the reserved linear memory, not live heap:
 * WebAssembly memory only grows, so treat it as a high-water mark.
 */
export function wasmRuntime(): WasmRuntime | null {
  if (!wasmMemory) {
    return null;
  }
  const bytes = wasmMemory.buffer.byteLength;
  return {
    memoryBytes: bytes,
    memoryPages: Math.round(bytes / 65536),
    initMs: initDurationMs,
  };
}

export function inspectPreset(bytes: Uint8Array): string {
  return inspect_preset(bytes);
}

export function inspectSetlist(bytes: Uint8Array): string {
  return inspect_setlist(bytes);
}

/** Structured preset view (JSON) for a raw `l6-helix` blob. */
export function presetStructure(bytes: Uint8Array): unknown {
  return JSON.parse(wasmPresetStructure(bytes)) as unknown;
}

/** Move one processing block inside an `l6-helix` container (raw indices). */
export function moveChainEntry(
  bytes: Uint8Array,
  from: number,
  to: number,
): Uint8Array {
  return wasmMoveChainEntry(bytes, from, to);
}

/** Setlist entries (JSON) for a reassembled setlist stream. */
export function setlistEntries(bytes: Uint8Array): unknown {
  return JSON.parse(wasmSetlistEntries(bytes)) as unknown;
}

export function coreVersion(): string {
  return wasmCoreVersion();
}

/** One decoded event-channel notification. */
export interface PedalEvent {
  /** Event opcode (key 105). */
  opcode: number;
  /** Unwrapped payload (key 106, envelope removed); `null` for op 21/49. */
  payload: Record<string, unknown> | null;
}

/**
 * Decode one event-channel frame.
 *
 * Returns `null` for a malformed frame instead of throwing: a bad burst must
 * not stop live synchronisation.
 */
export function decodeEvent(bytes: Uint8Array): PedalEvent | null {
  const parsed = JSON.parse(decode_event_json(bytes)) as
    | PedalEvent
    | { error: string };
  if ('error' in parsed) {
    return null;
  }
  return parsed;
}

/** Build one event-channel poll (`cmd=0x10`). */
export function eventPollFrame(seq: number, cursor: number): Uint8Array {
  return build_event_poll_frame(seq, cursor);
}

/** Build one event-channel acknowledgement (`cmd=0x08`). */
export function eventAckFrame(seq: number, cursor: number): Uint8Array {
  return build_event_ack_frame(seq, cursor);
}

/** Cursor advance for one event data frame, or 0 when malformed. */
export function eventFrameAdvance(bytes: Uint8Array): number {
  return event_frame_advance(bytes);
}

/** Verify a `.pgbak` file in Rust and return its metadata and digest. */
export function verifyBackup(bytes: Uint8Array): BackupVerify {
  return JSON.parse(wasmVerifyBackup(bytes)) as BackupVerify;
}

/**
 * Encode a subset of a verified `.pgbak`.
 *
 * `pairs` is a flat `[setlist, slot, …]` array; the result keeps the same
 * product/firmware header and every selected body byte for byte.
 */
export function subsetBackup(
  bytes: Uint8Array,
  pairs: Uint8Array,
): Uint8Array {
  return wasmSubsetBackup(bytes, pairs);
}

export {
  BackupBuilder,
  BlockFocusFlow,
  BypassAssignFlow,
  BypassFlow,
  BypassRemoveFlow,
  ChainWriteFlow,
  ControllerAssignFlow,
  ControllerRemoveFlow,
  ControllerSweepFlow,
  GlobalEqReadFlow,
  GlobalEqWriteFlow,
  InputTypeFlow,
  ModelWriteFlow,
  ParamWriteFlow,
  ParamBoolFlow,
  PresetFlow,
  ReadFlow,
  RecallFlow,
  RemoveEffectFlow,
  RestoreFlow,
  SavePresetFlow,
  SnapshotFlow,
} from './wasm/podgo_wasm.js';
