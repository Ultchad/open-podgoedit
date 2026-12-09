// Device-write paths: one `set_param` (operation 30) or one `save_preset`
// (operation 71) over the write channel.
//
// The Rust flows own the handshake, the frame and the status decoding; this
// module only moves bytes and retries. Both entry points are called only after
// the page has armed writes and the user confirmed the action. A save also
// requires a destination-slot backup, handled by the page.
//
// `set_param` edits the preset in RAM; `save_preset` writes its metadata
// (setlist, slot and name) to the pedal's User list.

import {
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
  ParamBoolFlow,
  ParamWriteFlow,
  RecallFlow,
  RemoveEffectFlow,
  SavePresetFlow,
  SnapshotFlow,
} from '../wasmClient';
import { PodgoUsbError, type PodgoConnection } from './podgoUsb';

/** The pedal often ignores the first write handshake after a read. */
const MAX_WRITE_ATTEMPTS = 5;
/** Handshake replays before the whole flow is restarted. */
const MAX_HANDSHAKE_RETRIES = 5;
const BACKOFF_BASE_MS = 300;
/** Empty 250 ms drain reads accepted after the command before giving up. */
const DRAIN_READS = 8;
/** Time given to late read-channel replies before the handshake starts. */
const READ_SETTLE_MS = 300;

let transactionCounter = 2000;

/** One `set_param` request: raw chain index, parameter position and raw value. */
export interface ParamWriteRequest {
  /** Raw chain index (input is 0), as stored in key 98. */
  block: number;
  /** Catalog parameter position, as stored in key 28. */
  param: number;
  /** Raw DSP value: 0..1 for knobs, display units for other ranges. */
  value: number;
}

/** One `save_preset` request. */
export interface SavePresetRequest {
  /** Destination slot in the User setlist (0-based). */
  slot: number;
  /** Visible name, 1..=16 printable ASCII bytes. */
  name: string;
}

/** One `set_model` request: raw chain index plus the catalog's on-wire id. */
export interface ModelWriteRequest {
  /** Raw chain index (input is 0), as stored in key 98. */
  block: number;
  /** Catalog on-wire model id, stored in key 25. */
  wireId: number;
  /** Existing block flag, stored in key 23. */
  noSnapshotBypass: boolean;
}

/** One `recall_preset` request (operation 20). */
export interface RecallRequest {
  /** Setlist: 0 = Factory, 1 = User. */
  setlist: 0 | 1;
  /** Slot in that setlist (0-based). */
  slot: number;
}

/** One bypass request (operation 41). */
export interface BypassRequest {
  /** Raw chain index (input is 0). */
  block: number;
  /** `true` leaves the effect on; `false` bypasses it. */
  enabled: boolean;
}

/** One remove-effect request (operations 28 and 78). */
export interface RemoveEffectRequest {
  /** Raw chain index (input is 0). */
  block: number;
}

/** Assign a block's bypass onto a switch group (operation 56). */
export interface BypassAssignRequest {
  /** Raw chain index (input is 0). */
  block: number;
  /** 0-based switch group: `0..7` = FS1..FS8, `8` = EXP toe. */
  group: number;
}

/** Remove a parameter's controller (operation 36). */
export interface ControllerRemoveRequest {
  /** Raw chain index (input is 0). */
  block: number;
  /** Catalog parameter position whose controller is cleared. */
  param: number;
}

/** Move an existing controller assignment's sweep (operation 37). */
export interface ControllerSweepRequest {
  /** Raw chain index (input is 0). */
  block: number;
  /** Catalog parameter position that has the controller. */
  param: number;
  /** On-wire controller number (`1` EXP 1, `2` EXP 2, `3..10` FS1..FS8, `12` toe). */
  controller: number;
  /** Controller position the parameter reaches at the controller's minimum (`0`…`1`). */
  min: number;
  /** Controller position at the maximum (`0`…`1`); below `min` reverses. */
  max: number;
}

/** One whole-chain upload (operation 21). */
export interface ChainWriteRequest {
  /** Complete `l6-helix` container to apply. */
  blob: Uint8Array;
}

export interface WriteResult {
  /** Handshake attempts used before the device answered. */
  attempts: number;
  /** Command frame sent, for the diagnostics log. */
  frame: Uint8Array;
  /** Extra payload returned by a read flow (op 77 Global EQ). */
  data?: Record<string, unknown>;
}

/** Common surface of both generated WASM write flows. */
interface WriteFlow {
  phase(): string;
  timeout_ms(): number;
  next_request(): Uint8Array | undefined;
  accept_response(bytes: Uint8Array): void;
  restart_handshake(): void;
  is_finished(): boolean;
  result_json(): string | undefined;
}

/**
 * Flow whose first command chains a follow-up (`remove`: op 28 then op 78).
 *
 * The page has to stop draining the channel once the current command's status
 * arrives, otherwise it waits for a second status that never comes.
 */
interface ChainedWriteFlow extends WriteFlow {
  status_received(): boolean;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Send one write command over the write channel and wait for its status.
 *
 * Hardware log of 2026-11-13 (POD Go Wireless, fw 2.50): the first handshake
 * after a read session is ignored, exactly like the read channel. The retry
 * therefore replays the four handshake packets in place before restarting the
 * whole flow.
 *
 * # Errors
 *
 * Throws when the handshake never completes, the device reports a non-zero
 * status, or no status frame arrives.
 */
async function driveWriteFlow(
  device: PodgoConnection,
  makeFlow: () => WriteFlow,
  label: string,
  onProgress?: (message: string) => void,
): Promise<WriteResult> {
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt += 1) {
    // Queue leftovers of the read session first: `discard` only drops what is
    // already buffered, and a late read reply must not be taken for a write ack.
    device.discard();
    await delay(READ_SETTLE_MS);
    device.discard();
    let flow: WriteFlow;
    try {
      flow = makeFlow();
    } catch (error) {
      throw new PodgoUsbError(messageOf(error));
    }
    let sent: Uint8Array | null = null;
    let handshakeRetries = 0;

    try {
      while (!flow.is_finished()) {
        const frame = flow.next_request();
        if (!frame) {
          throw new PodgoUsbError(
            `flux ${label} bloqué en phase « ${flow.phase()} »`,
          );
        }
        await device.send(frame);
        sent = frame;

        if (flow.phase() === 'command') {
          // The device answers with one or more bare acknowledgements, then a
          // framed echo carrying the status. Keep reading until it arrives.
          let empty = 0;
          let status = false;
          while (!flow.is_finished() && !status && empty < DRAIN_READS) {
            const response = await device.readWrite(flow.timeout_ms());
            if (!response) {
              empty += 1;
              continue;
            }
            empty = 0;
            flow.accept_response(response);
            // A removal chains op 78 after op 28: once this command's status
            // arrived, the follow-up frame must be sent instead of waiting.
            status =
              'status_received' in flow
                ? (flow as ChainedWriteFlow).status_received()
                : flow.is_finished();
          }
          if (!flow.is_finished() && !status) {
            throw new PodgoUsbError(
              `aucun statut du pédalier après la commande ${label}`,
            );
          }
        } else {
          let response = await device.readWrite(flow.timeout_ms());
          while (!response) {
            if (handshakeRetries >= MAX_HANDSHAKE_RETRIES) {
              throw new PodgoUsbError(
                `aucune réponse au handshake ${label}`,
              );
            }
            handshakeRetries += 1;
            onProgress?.(
              `${label} : handshake muet (${handshakeRetries}/${MAX_HANDSHAKE_RETRIES}), nouvelle tentative…`,
            );
            await delay(BACKOFF_BASE_MS * 2 ** (handshakeRetries - 1));
            device.discard();
            flow.restart_handshake();
            const replay = flow.next_request();
            if (!replay) {
              throw new PodgoUsbError(
                `handshake ${label} impossible à rejouer en phase « ${flow.phase()} »`,
              );
            }
            await device.send(replay);
            response = await device.readWrite(flow.timeout_ms());
          }
          flow.accept_response(response);
        }
      }
    } catch (error) {
      lastError = error;
      if (attempt < MAX_WRITE_ATTEMPTS) {
        onProgress?.(
          `${label} : tentative ${attempt}/${MAX_WRITE_ATTEMPTS} échouée, nouvelle tentative…`,
        );
        await delay(BACKOFF_BASE_MS * 2 ** (attempt - 1));
      }
      continue;
    }

    const result = flow.result_json();
    if (!result) {
      throw new PodgoUsbError(
        `le flux ${label} s'est arrêté sans résultat`,
      );
    }
    const parsed = JSON.parse(result) as {
      ok?: boolean;
      message?: string;
      data?: Record<string, unknown>;
    };
    if (parsed.ok !== true) {
      throw new PodgoUsbError(parsed.message ?? 'le pédalier a refusé la commande');
    }
    if (!sent) {
      throw new PodgoUsbError(`aucune commande ${label} n'a été envoyée`);
    }
    return { attempts: attempt, frame: sent, data: parsed.data };
  }

  throw new PodgoUsbError(
    `${label} impossible après ${MAX_WRITE_ATTEMPTS} tentatives: ${messageOf(
      lastError,
    )}`,
  );
}

/**
 * Send one `set_param` command over the write channel.
 */
export async function writeParam(
  device: PodgoConnection,
  request: ParamWriteRequest,
  onProgress?: (message: string) => void,
): Promise<WriteResult> {
  return driveWriteFlow(
    device,
    () => {
      try {
        return new ParamWriteFlow(
          request.block,
          request.param,
          request.value,
          (transactionCounter += 1),
        );
      } catch (error) {
        throw new PodgoUsbError(
          `paramètre non écrivable: ${messageOf(error)}`,
        );
      }
    },
    'Écriture',
    onProgress,
  );
}

/**
 * Send one `set_model` command over the write channel.
 *
 * The pedal loads the model with its own defaults and reports them on the
 * event channel. The layout comes from the MIT reference's annotated capture
 * (`change-pedal-from-app.pcapng`, packet 35) and is not yet validated on
 * hardware in this repository.
 */
export async function writeModel(
  device: PodgoConnection,
  request: ModelWriteRequest,
  onProgress?: (message: string) => void,
): Promise<WriteResult> {
  return driveWriteFlow(
    device,
    () =>
      new ModelWriteFlow(
        request.block,
        request.wireId,
        request.noSnapshotBypass,
        (transactionCounter += 1),
      ),
    'Changement de modèle',
    onProgress,
  );
}

/**
 * Save the active preset to a User-setlist slot (operation 71).
 *
 * The command is metadata-only: it stores the active preset under `slot` with
 * `name` and does not upload the preset body. The caller must read and keep a
 * backup of the destination slot first.
 */
export async function savePreset(
  device: PodgoConnection,
  request: SavePresetRequest,
  onProgress?: (message: string) => void,
): Promise<WriteResult> {
  return driveWriteFlow(
    device,
    () => {
      try {
        return new SavePresetFlow(
          1,
          request.slot,
          request.name,
          (transactionCounter += 1),
        );
      } catch (error) {
        throw new PodgoUsbError(
          `sauvegarde impossible: ${messageOf(error)}`,
        );
      }
    },
    'Sauvegarde',
    onProgress,
  );
}

/**
 * Recall a stored preset (operation 20).
 *
 * This is what turns a preset switch into an audible change: it loads the slot
 * into the pedal's edit buffer. The status is `1` in the captured editor; the
 * flow accepts `0` as well.
 */
export async function recallPreset(
  device: PodgoConnection,
  request: RecallRequest,
  onProgress?: (message: string) => void,
): Promise<WriteResult> {
  return driveWriteFlow(
    device,
    () => {
      try {
        return new RecallFlow(
          request.setlist,
          request.slot,
          (transactionCounter += 1),
        );
      } catch (error) {
        throw new PodgoUsbError(`rappel impossible: ${messageOf(error)}`);
      }
    },
    'Rappel du preset',
    onProgress,
  );
}

/**
 * Recall one snapshot on the pedal (operation 88).
 *
 * Captured from POD Go Edit in `podgo-snapshots.pcapng` (2026-11-24): the
 * pedal answers status `0`, then sends the `105:42` and `105:46` snapshot
 * notifications. The index is 0-based.
 */
export async function recallSnapshot(
  device: PodgoConnection,
  index: number,
  onProgress?: (message: string) => void,
): Promise<WriteResult> {
  return driveWriteFlow(
    device,
    () => {
      try {
        return SnapshotFlow.recall(index, (transactionCounter += 1));
      } catch (error) {
        throw new PodgoUsbError(
          `rappel de snapshot impossible: ${messageOf(error)}`,
        );
      }
    },
    `Rappel du snapshot ${index + 1}`,
    onProgress,
  );
}

/**
 * Rename one snapshot (operation 89).
 *
 * `name` is at most 10 printable ASCII bytes; the encoder appends the NUL the
 * pedal stores. The pedal answers status `0` and the `105:43` notification.
 * The label is applied live; Save (op 71) is what stores it in the setlist.
 */
export async function renameSnapshot(
  device: PodgoConnection,
  request: { index: number; name: string },
  onProgress?: (message: string) => void,
): Promise<WriteResult> {
  return driveWriteFlow(
    device,
    () => {
      try {
        return SnapshotFlow.rename(
          request.index,
          request.name,
          (transactionCounter += 1),
        );
      } catch (error) {
        throw new PodgoUsbError(
          `renommage de snapshot impossible: ${messageOf(error)}`,
        );
      }
    },
    `Renommage du snapshot ${request.index + 1}`,
    onProgress,
  );
}

/**
 * Set one snapshot's LED palette entry (operation 98).
 *
 * `palette` is `0` Auto … `11` Off. The pedal answers status `0` and the
 * `105:48` notification.
 */
export async function setSnapshotLedColor(
  device: PodgoConnection,
  request: { index: number; palette: number },
  onProgress?: (message: string) => void,
): Promise<WriteResult> {
  return driveWriteFlow(
    device,
    () => {
      try {
        return SnapshotFlow.ledColor(
          request.index,
          request.palette,
          (transactionCounter += 1),
        );
      } catch (error) {
        throw new PodgoUsbError(
          `couleur de snapshot impossible: ${messageOf(error)}`,
        );
      }
    },
    `Couleur du snapshot ${request.index + 1}`,
    onProgress,
  );
}

/**
 * Assign one parameter to the Snapshots controller (operation 37).
 *
 * `block` is the raw chain index and `param` the catalog position. The pedal
 * answers status `0` followed by an op-34 controller notification; only the
 * assigning direction has a capture.
 */
export async function assignSnapshotParam(
  device: PodgoConnection,
  request: { block: number; param: number; assigned: boolean },
  onProgress?: (message: string) => void,
): Promise<WriteResult> {
  return driveWriteFlow(
    device,
    () =>
      SnapshotFlow.param(
        request.block,
        request.param,
        request.assigned,
        (transactionCounter += 1),
      ),
    `Contrôle snapshots du block ${request.block}`,
    onProgress,
  );
}

/**
 * Assign a parameter to a controller (operation 37).
 *
 * `controller` is the on-wire number (`1` EXP 1, `2` EXP 2, `3..8` = FS1..FS6,
 * `11` Snapshots). Generalises [`assignSnapshotParam`] so FS/EXP assignments
 * reach the pedal. Itm: capture-backed but not yet hardware-validated.
 */
export async function assignParamController(
  device: PodgoConnection,
  request: {
    block: number;
    param: number;
    controller: number;
    assigned: boolean;
  },
  onProgress?: (message: string) => void,
): Promise<WriteResult> {
  return driveWriteFlow(
    device,
    () =>
      new ControllerAssignFlow(
        request.block,
        request.param,
        request.controller,
        request.assigned,
        (transactionCounter += 1),
      ),
    `Contrôleur du block ${request.block}`,
    onProgress,
  );
}

/**
 * Move the Min/Max sweep of an existing controller assignment (operation 37).
 *
 * Re-sends the assignment with keys `72`/`73` set to the requested controller
 * positions (`0`…`1`); the captured editor frame shape is reused, but no
 * capture yet shows a Min/Max drag, so this is ITM and unconfirmed on
 * hardware. A `min` above `max` reverses the sweep.
 */
export async function writeControllerRange(
  device: PodgoConnection,
  request: ControllerSweepRequest,
  onProgress?: (message: string) => void,
): Promise<WriteResult> {
  return driveWriteFlow(
    device,
    () =>
      new ControllerSweepFlow(
        request.block,
        request.param,
        request.controller,
        request.min,
        request.max,
        (transactionCounter += 1),
      ),
    'Plage du contrôleur',
    onProgress,
  );
}

/**
 * Set one block's bypass state (operation 41).
 *
 * Key `59` carries the enabled flag (`false` = bypassed). The pedal echoes the
 * new state as an op-49 notification.
 */
export async function writeBypass(
  device: PodgoConnection,
  request: BypassRequest,
  onProgress?: (message: string) => void,
): Promise<WriteResult> {
  return driveWriteFlow(
    device,
    () =>
      new BypassFlow(
        request.block,
        request.enabled,
        (transactionCounter += 1),
      ),
    'Contournement',
    onProgress,
  );
}

/**
 * Assign a block's bypass onto a footswitch/expression group (operation 56).
 *
 * `group` is 0-based (`0..7` = FS1..FS8, `8` = EXP toe). The pedal reports the
 * move as an op-31 assignment. Reproduced from a capture but **not yet
 * hardware-validated** from this build, so callers should present it as an
 * unconfirmed live write.
 */
export async function writeBypassAssign(
  device: PodgoConnection,
  request: BypassAssignRequest,
  onProgress?: (message: string) => void,
): Promise<WriteResult> {
  return driveWriteFlow(
    device,
    () =>
      new BypassAssignFlow(
        request.block,
        request.group,
        (transactionCounter += 1),
      ),
    'Affectation du footswitch',
    onProgress,
  );
}

/**
 * Remove a block's bypass-footswitch assignment (operation 57).
 *
 * `group` is the 0-based group the block is currently assigned to. Captured
 * from POD Go Edit on 2026-12-04; the pedal confirms with an op-33
 * notification. **Not yet hardware-validated** from this build.
 */
export async function writeBypassRemove(
  device: PodgoConnection,
  request: BypassAssignRequest,
  onProgress?: (message: string) => void,
): Promise<WriteResult> {
  return driveWriteFlow(
    device,
    () =>
      new BypassRemoveFlow(
        request.block,
        request.group,
        (transactionCounter += 1),
      ),
    'Retrait du footswitch',
    onProgress,
  );
}

/**
 * Remove a parameter's controller binding (operation 36).
 *
 * Clears the EXP/FS/snapshots assignment on one parameter. Reproduced from a
 * capture but **not yet hardware-validated** from this build.
 */
export async function removeController(
  device: PodgoConnection,
  request: ControllerRemoveRequest,
  onProgress?: (message: string) => void,
): Promise<WriteResult> {
  return driveWriteFlow(
    device,
    () =>
      new ControllerRemoveFlow(
        request.block,
        request.param,
        (transactionCounter += 1),
      ),
    'Retrait du contrôleur',
    onProgress,
  );
}

/**
 * Select/focus one chain block on the pedal (operation 78).
 *
 * Mirrors a click in the editor: the pedal switches its edit focus to the
 * block at raw index `block`. Captured from the official editor (2026-11-30);
 * itm, not yet hardware-validated.
 */
export async function focusBlock(
  device: PodgoConnection,
  request: { block: number },
  onProgress?: (message: string) => void,
): Promise<WriteResult> {
  return driveWriteFlow(
    device,
    () => new BlockFocusFlow(request.block, (transactionCounter += 1)),
    `Sélection du block ${request.block}`,
    onProgress,
  );
}

/**
 * Set the input stage's discrete input type (operation 42).
 *
 * `index` is the pedal's input-type index (`1` Guitar, `2` Wireless,
 * `3` Guitar + Wireless, `4` USB 3/4 — confirmed on hardware 2026-12-01).
 */
export async function writeInputType(
  device: PodgoConnection,
  request: { index: number },
  onProgress?: (message: string) => void,
): Promise<WriteResult> {
  return driveWriteFlow(
    device,
    () => new InputTypeFlow(0, request.index, (transactionCounter += 1)),
    'Type d’entrée',
    onProgress,
  );
}

/**
 * Set one boolean parameter (operation 30), e.g. the input stage's Input Gate.
 */
export async function writeParamBool(
  device: PodgoConnection,
  request: { block: number; param: number; value: boolean },
  onProgress?: (message: string) => void,
): Promise<WriteResult> {
  return driveWriteFlow(
    device,
    () =>
      new ParamBoolFlow(
        request.block,
        request.param,
        request.value,
        (transactionCounter += 1),
      ),
    'Interrupteur',
    onProgress,
  );
}

/**
 * Remove one effect (operations 28 then 78).
 *
 * The two commands share one write session; the Rust flow builds the second
 * one after the first status and advances the cursor from that status.
 */
export async function removeEffect(
  device: PodgoConnection,
  request: RemoveEffectRequest,
  onProgress?: (message: string) => void,
): Promise<WriteResult> {
  return driveWriteFlow(
    device,
    () => new RemoveEffectFlow(request.block, (transactionCounter += 1)),
    'Suppression de l’effet',
    onProgress,
  );
}

/**
 * Upload a whole preset body (operation 21).
 *
 * Reordering is only possible by uploading the complete chain, so the caller
 * must pass the `l6-helix` container to apply. That container should come from
 * a fresh object-22 read, with the move already applied by the Rust domain
 * layer, so the upload matches the pedal's current edit buffer.
 *
 * Unlike a single command, the pedal answers while the stream is still being
 * written. The flow is therefore driven frame by frame, with one response read
 * after each frame; the status advances the cursor and bare acks are ignored.
 */
export async function writeChain(
  device: PodgoConnection,
  request: ChainWriteRequest,
  onProgress?: (message: string) => void,
): Promise<WriteResult> {
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt += 1) {
    device.discard();
    await delay(READ_SETTLE_MS);
    device.discard();

    let flow: ChainWriteFlow;
    try {
      flow = new ChainWriteFlow(request.blob, (transactionCounter += 1));
    } catch (error) {
      throw new PodgoUsbError(`écriture de chaîne impossible: ${messageOf(error)}`);
    }

    let lastFrame: Uint8Array | null = null;
    try {
      while (!flow.is_finished()) {
        const frame = flow.next_request();
        if (frame) {
          await device.send(frame);
          lastFrame = frame;
          onProgress?.(
            `Envoi de la chaîne… ${flow.describe()}`,
          );
        }
        while (flow.expects_response() && !flow.is_finished()) {
          const response = await device.readWrite(flow.timeout_ms());
          if (response === null) {
            flow.accept_timeout();
          } else {
            flow.accept_response(response);
          }
        }
      }

      const result = flow.result_json();
      if (!result) {
        throw new PodgoUsbError('le flux de chaîne s’est arrêté sans résultat');
      }
      const parsed = JSON.parse(result) as { ok?: boolean; message?: string };
      if (parsed.ok !== true) {
        throw new PodgoUsbError(
          parsed.message ?? 'le pédalier a refusé la chaîne',
        );
      }
      if (!lastFrame) {
        throw new PodgoUsbError('aucune trame de chaîne n’a été envoyée');
      }
      return { attempts: attempt, frame: lastFrame };
    } catch (error) {
      lastError = error;
      if (attempt < MAX_WRITE_ATTEMPTS) {
        onProgress?.(
          `Chaîne : tentative ${attempt}/${MAX_WRITE_ATTEMPTS} échouée, nouvelle tentative…`,
        );
        await delay(BACKOFF_BASE_MS * 2 ** (attempt - 1));
      }
    } finally {
      flow.free();
    }
  }

  throw new PodgoUsbError(
    `écriture de chaîne impossible après ${MAX_WRITE_ATTEMPTS} tentatives: ${messageOf(
      lastError,
    )}`,
  );
}

/** One Global EQ scalar write (operation 25). */
export interface GlobalEqFieldRequest {
  /** Op-25 field id (`190`…`200`, `203`). */
  field: number;
  /** Frequency (Hz), gain (dB), Q, or the bypass flag as `0`/`1`. */
  value: number;
  /** True for the bypass field, which travels as a MessagePack bool. */
  boolean?: boolean;
}

/** Global EQ state returned by operation 77. */
export interface GlobalEqReadback {
  enable: boolean;
  /**
   * Key `55` in wire order: low freq, low Q, low gain, mid freq, mid Q, mid
   * gain, high freq, high Q, high gain, low cut, high cut, then two numbers
   * the capture never changed.
   */
  values: number[];
}

/**
 * Write one Global EQ scalar (operation 25).
 *
 * Captured from POD Go Edit 2.50 on 2026-12-08 (`podgo-webui-a11-p0.pcapng`):
 * `{102, 100: 25, 101: {118: field, 119: value}}`. The editor used command
 * byte `0x04` for the first value of a compound edit and `0x0c` for the
 * second; this build sends one value at a time with the normal `0x04`.
 * ITM: capture-backed, not yet hardware-validated from this build.
 */
export async function writeGlobalEqField(
  device: PodgoConnection,
  request: GlobalEqFieldRequest,
  onProgress?: (message: string) => void,
): Promise<WriteResult> {
  return driveWriteFlow(
    device,
    () =>
      new GlobalEqWriteFlow(
        request.field,
        request.value,
        request.boolean === true,
        (transactionCounter += 1),
      ),
    'Global EQ',
    onProgress,
  );
}

/**
 * Read the whole Global EQ (operation 77).
 *
 * Captured in the same session: the pedal answers
 * `{102, 103: 0, 104: {63: enable, 55: [13 numbers]}}`. This is the only
 * Global EQ read in the repository's captures, so it is ITM until a pedal
 * pass confirms it from this build.
 */
export async function readGlobalEq(
  device: PodgoConnection,
  onProgress?: (message: string) => void,
): Promise<GlobalEqReadback> {
  const result = await driveWriteFlow(
    device,
    () => new GlobalEqReadFlow((transactionCounter += 1)),
    'Lecture Global EQ',
    onProgress,
  );
  const data = result.data;
  const enable = data?.enable;
  const values = data?.values;
  if (typeof enable !== 'boolean' || !Array.isArray(values)) {
    throw new PodgoUsbError(
      'le pédalier n’a pas renvoyé l’état du Global EQ',
    );
  }
  const numbers = values.filter(
    (value): value is number => typeof value === 'number' && Number.isFinite(value),
  );
  if (numbers.length < 11) {
    throw new PodgoUsbError(
      'le pédalier a renvoyé un Global EQ incomplet',
    );
  }
  return { enable, values: numbers };
}
