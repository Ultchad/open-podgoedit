import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { readChosenFile, readInputFile } from './androidFiles';
import { isDesktopShell } from './desktop';
import {
  BackupBuilder,
  coreVersion,
  initWasm,
  inspectPreset,
  inspectSetlist,
  moveChainEntry,
  presetStructure,
  setlistEntries,
  type PedalEvent,
} from './wasmClient';

/** Wait for the first event poll when live sync starts. */
const EVENT_PROBE_MS = 1_200;
/** A slow host can miss one poll and answer the next. */
const EVENT_PROBE_ATTEMPTS = 3;
import {
  describeDevice,
  isUserCancellation,
  type PodgoDeviceInfo,
} from './usb/podgoUsb';
import {
  connectToPickerResult,
  requestPedal,
  runningOnAndroidShell,
  usbLinkSupported,
  type PodgoConnection,
} from './usb';
import { readActivePreset, readPresetSlot } from './usb/preset';import { PedalEvents } from './usb/events';
import { readSetlist, type SetlistKind } from './usb/setlist';
import { createFullBackup, createSelectedBackup } from './usb/backup';
import type { BackupTarget } from './usb/backup';
import { restoreFullBackup } from './usb/restore';
import {
  assignParamController,
  assignSnapshotParam,
  focusBlock,
  recallPreset,
  recallSnapshot,
  removeController,
  removeEffect,
  renameSnapshot as renameSnapshotOnPedal,
  savePreset,
  readGlobalEq,
  setSnapshotLedColor as setSnapshotLedColorOnPedal,
  writeBypass,
  writeBypassAssign,
  writeBypassRemove,
  writeChain,
  writeControllerRange,
  writeGlobalEqField,
  writeInputType,
  writeModel,
  writeParam,
  writeParamBool,
} from './usb/write';
import type {
  BackupVerify,
  CatalogModel,
  ChainParamValue,
  PresetStructure,
  Selection,
  SetlistEntry,
} from './types';
import {
  canSwapModel,
  IO_PARAMS,
  modelById,
  modelDefaultParams,
  paramAt,
  parseSlotLabel,
  slotLabel,
  wireIdOf,
} from './catalog';
import type { IoKind } from './catalog';
import PresetList from './components/PresetList';
import PresetView from './components/PresetView';
import BackupRestoreDialog from './components/BackupRestoreDialog';
import PodgoEditImportDialog from './components/PodgoEditImportDialog';
import PresetActionsDialog, {
  type ClipboardEntry,
  type PendingEdit,
  type PasteMode,
} from './components/PresetActionsDialog';
import PresetMenu, {
  type PresetMenuEntry,
} from './components/PresetMenu';
import { validatePresetName, validateSnapshotName } from './presetName';
import {
  globalEqFromReadback,
  globalEqWrites,
  readGlobalSettings,
  type GlobalEqSettings,
  type GlobalEqWrite,
} from './globalSettings';
import { useInstallPrompt } from './useInstallPrompt';
import {
  applyBackupEdits,
  applyBackupGlobals,
  backupFileName,
  clonePreset,
  hasImportedSnapshotParam,
  parsePodgoEditFile,
  presetFileName,
  selectBackupContent,
  serializePgb,
  serializePgp,
  setlistInSelection,
  moveImportedBlock,
  setImportedBlockEnabled,
  setImportedModel,
  setImportedName,
  setImportedParam,
  setImportedIoParam,
  setImportedSnapshot,
  setImportedControllerAssignment,
  setImportedControllerRange,
  setImportedFootswitchAssignment,
  setImportedSnapshotAssignment,
  setImportedSnapshotLedColor,
  setImportedSnapshotName,
  setImportedSnapshotParam,
  removeImportedBlock,
  SNAPSHOT_CONTROLLER_WIRE,
  isSnapshotController,
  EXP_CONTROLLER_1,
  EXP_CONTROLLER_2,
  EXP_TOE_CONTROLLER,
  controllerLabel,
  footswitchSwitchLabel,
  structureToEditPreset,
  toneToStructure,
  type BackupContentSelection,
  type BackupSlotSelection,
  type EditBackup,
  type EditPreset,
} from './podgoEdit';
import { buildZip } from './zip';
import { createDefaultPreset } from './defaultPreset';
import { loadFactoryPresets } from './factoryPresets';
import {
  checkShellBridge,
  SHELL_API_VERSION,
  type ShellBridgeStatus,
} from './shell';
import SavePresetDialog, {
  type SaveBackup,
} from './components/SavePresetDialog';
import SystemInfo from './components/SystemInfo';
import GlobalSettingsDialog from './components/GlobalSettingsDialog';
import UnsavedChangesDialog from './components/UnsavedChangesDialog';

/** Handle for the background event-channel poller. */
interface LiveSyncSession {
  /** Set by disconnect: the loop exits at its next check. */
  stop: boolean;
  /** Held while another operation owns the transport. */
  paused: boolean;
  /** Set by a restart so the loop reopens the channel (cursor reset). */
  rejoin: boolean;
}

type Kind = 'preset' | 'setlist';

type ModuleState =
  | { status: 'loading' }
  | { status: 'ready'; version: string }
  | { status: 'error'; message: string };

interface PanelState {
  source: string;
  text: string;
  error: string | null;
}

type DeviceReport =
  | {
      kind: 'setlist';
      setlist: SetlistKind;
      report: string;
      chunks: number;
      truncated: boolean;
    }
  | {
      kind: 'preset';
      label: string;
      report: string;
      chunks: number;
      truncated: boolean;
    };

const EMPTY_PANEL: PanelState = {
  source: '',
  text: '',
  error: null,
};

const FIXTURES: Record<Kind, string> = {
  preset: `${import.meta.env.BASE_URL}fixtures/spec02_obj22_blob.bin`,
  setlist: `${import.meta.env.BASE_URL}fixtures/user_setlist.bin`,
};
const FACTORY_FIXTURE = `${import.meta.env.BASE_URL}fixtures/factory_setlist_fw250.bin`;
/** Real factory preset bodies, so every factory slot opens offline. */
const FACTORY_BODIES = `${import.meta.env.BASE_URL}fixtures/factory_presets_fw250.pgb`;
const USER_SLOT_COUNT = 128;
const DEFAULT_PRESET_NAME = 'New Preset';

const LABELS: Record<Kind, string> = {
  preset: 'Preset l6-helix',
  setlist: 'Streamed setlist',
};

const SETLIST_LABELS: Record<SetlistKind, string> = {
  0: 'Factory',
  1: 'User',
};

interface WorkingSlot {
  /** Factory only while a bundled factory body is open for editing. */
  setlist: SetlistKind;
  slot: number;
}

interface PendingParam {
  block: number;
  param: number;
  value: number;
  label: string;
}

/** A model swap drafted on the pedal's active preset, applied by Save (op 40). */
interface PendingModel {
  block: number;
  modelId: number;
  noSnapshotBypass: boolean;
  label: string;
}

/** One effect copied from a preset, kept until it is pasted elsewhere. */
interface BlockClipboard {
  model: CatalogModel;
  /** Parameter values positionally, in `model.params` order. */
  params: ChainParamValue[];
}

/**
 * One bounded undo step for the loaded preset.
 *
 * Only the state a user edit can change is kept. The history is cleared when
 * another preset is opened, after a successful save/export and when an
 * editable copy is created, so it never mixes documents.
 */
interface EditorSnapshot {
  structure: PresetStructure | null;
  workingDoc: EditPreset | null;
  workingSlot: WorkingSlot | null;
  pendingParams: Record<string, PendingParam>;
  pendingModels: Record<string, PendingModel>;
  dirty: boolean;
  /** Clone of the working slot's offline document, when it had one. */
  localDoc: EditPreset | null;
  /** Key the clone belongs to (`setlist:slot`), or null without a slot. */
  localDocKey: string | null;
  /** Whether the working slot was flagged as an unsaved draft. */
  slotDirty: boolean;
  /** Short description shown by the undo/redo notice. */
  label: string;
}

/** Steps kept per preset; older edits are dropped. */
const HISTORY_LIMIT = 50;

interface Notice {
  kind: 'error' | 'info';
  text: string;
  /** Optional inline action, e.g. creating a User copy. */
  action?: { label: string; run: () => void };
  /** Optional second inline action, e.g. opening the import dialog. */
  secondaryAction?: { label: string; run: () => void };
}

/** 128 User entries with one seeded preset and empty names elsewhere. */
function emptyUserSetlist(name: string, slot = 0): SetlistEntry[] {
  return Array.from({ length: USER_SLOT_COUNT }, (_, index) => ({
    slot: index,
    name: index === slot ? name : '',
  }));
}

/** Shown if the bundled factory names cannot be read. */
function placeholderFactorySetlist(): SetlistEntry[] {
  return Array.from({ length: USER_SLOT_COUNT }, (_, index) => ({
    slot: index,
    name: `Factory ${slotLabel(index)}`,
  }));
}

function localKey(setlist: number, slot: number): string {
  return `${setlist}:${slot}`;
}

function errorMessage(error: unknown): string {
  if (typeof error === 'string') {
    return error;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

/**
 * Back-button hook the Android shell calls before leaving the page.
 *
 * Returns `true` when the page handled the press (e.g. it closed the preset
 * drawer); `false` lets the shell close the app. Absent outside the shell.
 */
declare global {
  interface Window {
    __podgoBack?: () => boolean;
  }
}

/** Lowercase space-separated hex, for the diagnostics log. */
function frameHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    ' ',
  );
}

/** Base64 encodes bytes for the Android save bridge. */
function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

/** Trigger a browser download for a byte buffer. */
function downloadBytes(
  bytes: Uint8Array,
  filename: string,
  type = 'application/octet-stream',
): void {
  // A WebView cannot save a `blob:` link, so both native shells write the file
  // themselves. The Android side goes to the app's Downloads folder; the
  // desktop side opens a save dialog. The native side reports success and
  // failures itself, which is why nothing is returned here.
  const desktopSave = window.podgoDesktopFiles?.save;
  if (desktopSave) {
    desktopSave(filename, bytesToBase64(bytes)).catch(() => undefined);
    return;
  }
  const androidSave = window.podgoAndroidFiles?.save;
  if (androidSave) {
    androidSave(filename, bytesToBase64(bytes)).catch(() => undefined);
    return;
  }
  const blob = new Blob([new Uint8Array(bytes)], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}

declare global {
  interface Window {
    /** Native file save injected by the Android shell. */
    podgoAndroidFiles?: {
      /** Write `base64` as `name`; resolves to the stored path. */
      save(name: string, base64: string): Promise<string>;
      /** Read back a picked file; see `src/androidFiles.ts`. */
      read(name: string): Promise<string>;
    };
  }
}

/** Lower-case SHA-256 hex digest of a buffer. */
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

/** Byte-for-byte comparison, used to verify an op-5 body read-back. */
function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
}

export default function App() {
  const [module, setModule] = useState<ModuleState>({ status: 'loading' });
  const [panels, setPanels] = useState<Record<Kind, PanelState>>({
    preset: EMPTY_PANEL,
    setlist: EMPTY_PANEL,
  });

  const [usbSupported] = useState(() => usbLinkSupported());
  const [androidShell] = useState(() => runningOnAndroidShell());
  const [desktopShell] = useState(() => isDesktopShell());
  const [shellBridge, setShellBridge] = useState<ShellBridgeStatus | null>(null);
  const { canInstall, install } = useInstallPrompt();
  const [deviceInfo, setDeviceInfo] = useState<PodgoDeviceInfo | null>(null);
  const [usbBusy, setUsbBusy] = useState<string | null>(null);
  const [usbError, setUsbError] = useState<string | null>(null);
  const [deviceReport, setDeviceReport] = useState<DeviceReport | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [logCopied, setLogCopied] = useState(false);
  const developerToolsRef = useRef<HTMLDetailsElement>(null);

  const appendLog = useCallback((message: string) => {
    const stamp = new Date().toISOString().slice(11, 23);
    setLog((current) => {
      const next = [...current, `[${stamp}] ${message}`];
      return next.length > 500 ? next.slice(next.length - 500) : next;
    });
  }, []);

  /** Show USB progress and keep the same text for the diagnostics log. */
  const reportProgress = useCallback(
    (message: string) => {
      setUsbBusy(message);
      appendLog(message);
    },
    [appendLog],
  );

  /** Keep the shortcut target in step with the slot selected in PresetView. */
  const handleSelectionChange = useCallback((selection: Selection) => {
    const block = typeof selection === 'number' ? selection : null;
    selectedBlockRef.current = block;
    setSelectedBlock(block);
  }, []);

  const [structure, setStructure] = useState<PresetStructure | null>(null);
  // After a move the inspector must follow the effect to its new slot. Without
  // this the selection stays on the source index, so a second move acts on a
  // different effect and looks like it went one slot too far. The token makes
  // PresetView re-apply a selection even when the destination index repeats.
  const [moveFocus, setMoveFocus] = useState<{
    index: number;
    token: number;
  } | null>(null);
  const moveFocusTokenRef = useRef(0);
  const [presetBlob, setPresetBlob] = useState<Uint8Array | null>(null);
  const [presetSource, setPresetSource] = useState('—');
  const [setlists, setSetlists] = useState<
    Record<SetlistKind, SetlistEntry[] | null>
  >({ 0: null, 1: null });
  const [activeSetlist, setActiveSetlist] = useState<SetlistKind>(1);
  /** On a phone the librarian becomes an off-canvas drawer. */
  const [libraryOpen, setLibraryOpen] = useState(false);
  // Desktop only: fold the librarian into a slim rail. The phone drawer keeps
  // using `libraryOpen`, so the two states stay independent.
  const [librarianCollapsed, setLibrarianCollapsed] = useState(false);
  const [loaded, setLoaded] = useState<{
    setlist: SetlistKind;
    slot: number;
  } | null>(null);
  // The pedal's write path is always live while a pedal is connected: the old
  // "Enable writing" arm was removed on request, together with the per-action
  // confirmations. An edit reaches the pedal as soon as it is made and Save
  // stores it; nothing is ever sent while no pedal is connected.
  /** True only when the editor shows the preset the pedal has active. */
  const [activePresetLoaded, setActivePresetLoaded] = useState(false);
  /**
   * "Feature in Deployment" toggles for unvalidated but camera-captured
   * hardware features. Persisted so a test session survives a reload.
   */
  const [featureMove, setFeatureMove] = useState<boolean>(() => {
    try {
      return localStorage.getItem('podgo.feature.move') === '1';
    } catch {
      return false;
    }
  });
  /**
   * Permit the Min/Max sweep on EXP controllers (EXP 1/2 and EXP Toe). Their
   * op-37 sweep writes are capture-backed but not hardware-validated, so they
   * stay off until Developer tools > EXP controller test is ticked;
   * footswitches are unaffected.
   */
  const [featureExpController, setFeatureExpController] = useState<boolean>(
    () => {
      try {
        return localStorage.getItem('podgo.feature.exp-controller') === '1';
      } catch {
        return false;
      }
    },
  );
  /**
   * User slot the pedal had active when it was last read.
   *
   * Re-opening that slot means "show the active preset again", not "read some
   * stored slot": the page re-reads object 22 so Save and the bypass control
   * stay available without a manual reload. A slot read of any other position
   * still disarms writes until the active preset is read back.
   */
  const [activePresetAt, setActivePresetAt] = useState<{
    setlist: SetlistKind;
    slot: number;
  } | null>(null);
  const [writing, setWriting] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveBackup, setSaveBackup] = useState<SaveBackup | null>(null);
  const [saveBackupBusy, setSaveBackupBusy] = useState(false);
  const [saveBackupError, setSaveBackupError] = useState<string | null>(null);
  const [saveBusy, setSaveBusy] = useState(false);
  // Promise-based Yes/No/Cancel dialog for a live preset with unsaved edits.
  const [unsavedPrompt, setUnsavedPrompt] = useState<{
    canStore: boolean;
  } | null>(null);
  const unsavedResolverRef = useRef<
    ((choice: 'save' | 'discard' | 'cancel') => void) | null
  >(null);
  const [backupOpen, setBackupOpen] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [freshBackup, setFreshBackup] = useState<BackupVerify | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  /**
   * Preset opened from an offline document (bundled default, local slot or a
   * POD Go Edit import). Edits update this working copy only; nothing is sent
   * to the pedal until the user saves, and `Export .pgp` always works.
   */
  const [workingDoc, setWorkingDoc] = useState<EditPreset | null>(null);
  const [workingSlot, setWorkingSlot] = useState<WorkingSlot | null>(null);
  /** Committed offline documents, keyed `setlist:slot` (User only). */
  const [localDocs, setLocalDocs] = useState<Record<string, EditPreset>>({});
  /**
   * Bundled factory bodies in slot order; `null` marks an empty factory slot.
   * Until the asset loads this holds `null` (bodies unavailable).
   */
  const factoryBodiesRef = useRef<(EditPreset | null)[] | null>(null);
  /** The factory librarian names that go with `factoryBodiesRef`. */
  const factoryNamesRef = useRef<string[] | null>(null);
  /** The working copy changed since it was opened, saved or exported. */
  const [dirty, setDirty] = useState(false);
  /** Offline drafts that were edited but not exported, keyed `setlist:slot`. */
  const [dirtySlots, setDirtySlots] = useState<Record<string, boolean>>({});
  /** Parameter drafts for the active pedal preset, applied by Save. */
  const [pendingParams, setPendingParams] = useState<
    Record<string, PendingParam>
  >({});
  /** Model swaps for the active pedal preset, applied by Save (op 40). */
  const [pendingModels, setPendingModels] = useState<
    Record<string, PendingModel>
  >({});
  /** Bounded undo/redo for edits to the loaded preset, kept in this tab. */
  const historyRef = useRef<{
    past: EditorSnapshot[];
    future: EditorSnapshot[];
  }>({ past: [], future: [] });
  const [historyDepth, setHistoryDepth] = useState({ past: 0, future: 0 });
  /** Effect copied with Ctrl/Cmd+C, ready to paste into another preset. */
  const [blockClipboard, setBlockClipboard] = useState<BlockClipboard | null>(
    null,
  );
  /** 0-based processing slot selected in the editor, reported by PresetView. */
  const [selectedBlock, setSelectedBlock] = useState<number | null>(null);
  /**
   * Synchronous mirror of `selectedBlock` for the global Delete-key handler,
   * which must read the latest selection without waiting for a state render.
   */
  const selectedBlockRef = useRef<number | null>(null);
  /** Sticky message under the header (no pedal, save unavailable, …). */
  const [saveNotice, setSaveNotice] = useState<Notice | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    kind?: number;
    slot?: number;
    /** Opened from the title's ⋯ button, so "Copy to…" asks for a slot. */
    fromTitle?: boolean;
    x: number;
    y: number;
  } | null>(null);
  /** Slot chosen by the right-click "Import .pgp…" action. */
  const [importTarget, setImportTarget] = useState<WorkingSlot | null>(null);
  /**
   * The `.pgb` backup the working copy came from, when it came from one.
   *
   * Kept so **Backup (.pgb)** can rebuild the container: unchanged members are
   * copied verbatim and only the edited setlist slot is rewritten.
   */
  const [importedBackup, setImportedBackup] = useState<EditBackup | null>(null);
  /** Global EQ / device settings window, from the imported backup's `GLOB`. */
  const [globalOpen, setGlobalOpen] = useState(false);
  /** Global EQ read from the connected pedal (op 77), or null when offline. */
  const [globalLiveEq, setGlobalLiveEq] = useState<GlobalEqSettings | null>(
    null,
  );
  const [globalLiveBusy, setGlobalLiveBusy] = useState(false);
  /** User slot the imported backup's preset was opened into. */
  const [backupExportKey, setBackupExportKey] = useState<string | null>(null);
  const [backupExportBusy, setBackupExportBusy] = useState(false);
  const [clipboard, setClipboard] = useState<ClipboardEntry | null>(null);
  /** Raw body of the clipboard preset; the entry keeps only the metadata. */
  const [clipboardBlob, setClipboardBlob] = useState<Uint8Array | null>(null);
  /** Offline document of the clipboard preset, when it has one. */
  const [clipboardDoc, setClipboardDoc] = useState<EditPreset | null>(null);
  const [pending, setPending] = useState<PendingEdit[]>([]);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const connectionRef = useRef<PodgoConnection | null>(null);
  /** Latest `usbBusy` for `await`ed code that must wait for the channel. */
  const usbBusyRef = useRef<string | null>(null);
  usbBusyRef.current = usbBusy;
  /** Latest structure, for event handlers that outlive a render. */
  const structureRef = useRef<PresetStructure | null>(null);
  structureRef.current = structure;
  const activePresetLoadedRef = useRef(false);
  activePresetLoadedRef.current = activePresetLoaded;
  const workingDocRef = useRef<EditPreset | null>(null);
  workingDocRef.current = workingDoc;
  /** Live event poller, stopped on disconnect. */
  const liveSyncRef = useRef<LiveSyncSession | null>(null);
  /** True when the pedal refused the event handshake on this connection. */
  const liveSyncFailedRef = useRef(false);
  /** Latest event handler, kept fresh for the polling loop. */
  const pedalEventsRef = useRef<(events: PedalEvent[]) => void>(() => undefined);
  /** Debounce and re-entrancy guards for re-reading the active preset. */
  const pedalRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const pedalRefreshBusyRef = useRef(false);
  const pedalRefreshAgainRef = useRef(false);

  /**
   * Serialized, coalescing queue for live edits.
   *
   * The pedal applies every write immediately, but the write channel cannot
   * interleave commands: a slider drag would otherwise start a new handshake
   * before the previous command's status. Tasks are keyed by target (for
   * example `block:param`) so only the latest value is sent, and a single
   * promise chain runs them one at a time.
   */
  const liveQueueRef = useRef(
    new Map<string, { label: string; run: () => Promise<unknown> }>(),
  );
  const liveChainRef = useRef<Promise<void>>(Promise.resolve());

  function queueLiveWrite(
    key: string,
    label: string,
    run: () => Promise<unknown>,
  ): void {
    liveQueueRef.current.set(key, { label, run });
    liveChainRef.current = liveChainRef.current.then(() => drainLiveWrites());
  }

  async function drainLiveWrites(): Promise<void> {
    for (;;) {
      const next = liveQueueRef.current.entries().next();
      if (next.done) {
        return;
      }
      const [key, task] = next.value;
      liveQueueRef.current.delete(key);
      try {
        await task.run();
        appendLog(`Live: ${task.label} sent to the pedal (not stored).`);
      } catch (error) {
        const message = errorMessage(error);
        setSaveNotice({
          kind: 'error',
          text: `Live change failed: ${message}`,
        });
        appendLog(`ERROR live ${task.label}: ${message}`);
      } finally {
        // The flow reports progress, which the channel indicator shows; the
        // live queue must release it so Save is not stuck waiting.
        setUsbBusy(null);
        setWriting(false);
      }
    }
  }

  /** Wait until every queued live edit has been sent. */
  async function flushLiveWrites(): Promise<void> {
    let chain: Promise<void>;
    do {
      chain = liveChainRef.current;
      await chain;
    } while (chain !== liveChainRef.current);
  }

  /**
   * Run one pedal operation that is not a single slider edit.
   *
   * Recall, chain uploads and removals each own the write channel for several
   * seconds. They set `writing` so Save, the move and the remove handlers
   * refuse to interleave, and they must release it however they end.
   */
  async function runPedalOperation(task: () => Promise<void>): Promise<void> {
    setWriting(true);
    try {
      await flushLiveWrites();
      await task();
    } finally {
      setWriting(false);
      setUsbBusy(null);
    }
  }

  // Warn before leaving with edits that only exist in this tab.
  useEffect(() => {
    if (!dirty) {
      return;
    }
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  // One startup handshake: a native shell must implement the adapter version
  // this bundle expects. A mismatch still runs, but flags the app package so a
  // stale shell is updated instead of failing in a confusing way later.
  useEffect(() => {
    let cancelled = false;
    void checkShellBridge()
      .then((status) => {
        if (cancelled) {
          return;
        }
        setShellBridge(status);
        if (status.outdated) {
          appendLog(
            `WARNING shell: the app package implements adapter v${
              status.reportedVersion ?? 'unknown'
            }, this bundle expects v${SHELL_API_VERSION}. Update the app package.`,
          );
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          appendLog(`WARNING shell: adapter check failed: ${String(error)}`);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [appendLog]);

  // Escape closes the phone preset drawer.
  useEffect(() => {
    if (!libraryOpen) {
      return;
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setLibraryOpen(false);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [libraryOpen]);

  // Bring the Android back button to the page so it closes whatever is open
  // (the phone preset drawer here) instead of leaving the app mid-edit. The
  // native side asks the page first and only navigates back when the page has
  // nothing to dismiss.
  useEffect(() => {
    if (!androidShell) {
      return;
    }
    window.__podgoBack = () => {
      if (libraryOpen) {
        setLibraryOpen(false);
        return true;
      }
      return false;
    };
    return () => {
      delete window.__podgoBack;
    };
  }, [androidShell, libraryOpen]);

  const run = useCallback(
    (kind: Kind, bytes: Uint8Array, source: string, setlist: SetlistKind = 1) => {
      try {
        const text =
          kind === 'preset' ? inspectPreset(bytes) : inspectSetlist(bytes);
        setPanels((current) => ({
          ...current,
          [kind]: { source, text, error: null },
        }));
      } catch (error) {
        setPanels((current) => ({
          ...current,
          [kind]: { source, text: '', error: errorMessage(error) },
        }));
        if (kind === 'preset') {
          setStructure(null);
          setPresetBlob(null);
        }
        return;
      }

      if (kind === 'preset') {
        try {
          setStructure(presetStructure(bytes) as PresetStructure);
          setPresetBlob(bytes);
          setPresetSource(source);
          setWorkingDoc(null);
          setWorkingSlot(null);
          setDirty(false);
          setPendingParams({});
          setPendingModels({});
          setLoaded(null);
          resetHistory();
          // A file or fixture is not the pedal's active preset: writes would
          // target a different sound, so disarm until the device is re-read.
          setActivePresetLoaded(false);
        } catch {
          // The text report already carries the diagnostic.
        }
      } else {
        try {
          const entries = setlistEntries(bytes) as SetlistEntry[];
          setSetlists((current) => ({ ...current, [setlist]: entries }));
          clearPendingForSetlist(setlist);
          setActiveSetlist(setlist);
        } catch {
          // The text report already carries the diagnostic.
        }
      }
    },
    [],
  );

  const loadFixture = useCallback(
    async (kind: Kind) => {
      try {
        const response = await fetch(FIXTURES[kind]);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status} for ${FIXTURES[kind]}`);
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        run(
          kind,
          bytes,
          `fixture ${FIXTURES[kind].split('/').pop()}`,
          kind === 'setlist' ? 1 : undefined,
        );
      } catch (error) {
        setPanels((current) => ({
          ...current,
          [kind]: { source: '', text: '', error: errorMessage(error) },
        }));
      }
    },
    [run],
  );

  /**
   * Load the real factory bodies (bundled asset), so every factory slot can
   * open offline. Returns `null` when the asset cannot be read; the librarian
   * then keeps the name-only behaviour with a clear notice.
   */
  async function fetchFactoryBodies(): Promise<EditPreset[] | null> {
    try {
      const response = await fetch(FACTORY_BODIES);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} for ${FACTORY_BODIES}`);
      }
      const { slots, names, label } = await loadFactoryPresets(
        await response.json(),
      );
      const bodies = slots.map((preset) => preset as EditPreset);
      factoryBodiesRef.current = bodies;
      factoryNamesRef.current = names;
      appendLog(
        `Factory preset bodies ready (${label}): ${
          bodies.filter(Boolean).length
        } presets.`,
      );
      return bodies;
    } catch (error) {
      setPanels((current) => ({
        ...current,
        setlist: {
          ...current.setlist,
          error:
            `Factory preset bodies unavailable (${errorMessage(error)}); ` +
            'factory slots open only with a pedal.',
        },
      }));
      return null;
    }
  }

  /**
   * Fill the librarian without a pedal: factory names and bodies from the
   * bundled capture, and one neutral User preset ready to edit and export.
   */
  async function seedOfflineLibrary() {
    let factory = placeholderFactorySetlist();
    // The bodies load alongside the names; neither one is required.
    const bodiesPromise = fetchFactoryBodies();
    try {
      const response = await fetch(FACTORY_FIXTURE);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} for ${FACTORY_FIXTURE}`);
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      factory = setlistEntries(bytes) as SetlistEntry[];
      try {
        setPanels((current) => ({
          ...current,
          setlist: {
            source: 'factory_setlist_fw250.bin',
            text: inspectSetlist(bytes),
            error: null,
          },
        }));
      } catch {
        // The names are usable even if the report fails.
      }
    } catch (error) {
      setPanels((current) => ({
        ...current,
        setlist: {
          source: '',
          text: '',
          error: `Factory list unavailable (${errorMessage(error)}); using placeholders.`,
        },
      }));
    }

    await bodiesPromise;
    const factoryNames = factoryNamesRef.current;
    if (factoryNames) {
      // The bodies asset is the source of truth for both names and tones, so
      // an empty factory slot is empty here too (a pedal stream capture can
      // still label empty slots with a placeholder name).
      factory = factory.map((entry) => ({
        ...entry,
        name: factoryNames[entry.slot] ?? '',
      }));
    }

    const preset = createDefaultPreset(DEFAULT_PRESET_NAME);
    preset.setlist = 1;
    preset.slot = 0;
    setSetlists({ 0: factory, 1: emptyUserSetlist(DEFAULT_PRESET_NAME) });
    setLocalDocs({ [localKey(1, 0)]: preset });
    setActiveSetlist(1);
    void openLocalPreset(1, 0, preset);
    appendLog(
      'Offline workspace ready: factory library + a default User preset.',
    );
  }

  useEffect(() => {
    let cancelled = false;
    initWasm()
      .then(() => {
        if (cancelled) {
          return;
        }
        setModule({ status: 'ready', version: coreVersion() });
        void seedOfflineLibrary();
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setModule({ status: 'error', message: errorMessage(error) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(
    () => () => {
      void connectionRef.current?.close();
      connectionRef.current = null;
    },
    [],
  );

  async function onFile(kind: Kind, event: ChangeEvent<HTMLInputElement>) {
    const chosen = await readInputFile(event);
    if (!chosen) {
      return;
    }
    run(kind, chosen.bytes, chosen.name);
  }

  async function connect() {
    setUsbError(null);
    setDeviceReport(null);
    setUsbBusy(
      androidShell || desktopShell
        ? 'Opening the USB device…'
        : 'Selecting the device…',
    );
    appendLog(
      androidShell
        ? 'Opening the POD Go over Android USB host…'
        : desktopShell
          ? 'Opening the POD Go over desktop USB (libusb)…'
          : 'Opening the WebUSB device picker…',
    );
    try {
      const device = await requestPedal();
      setUsbBusy('Opening the vendor interface…');
      appendLog('Device selected; claiming the vendor interface…');
      const connection = await connectToPickerResult(device);
      connectionRef.current = connection;
      liveSyncFailedRef.current = false;
      setDeviceInfo(connection.info);
      setSaveNotice(null);
      appendLog(`Connected: ${describeDevice(connection.info)}`);
      // Fill the page from the pedal right away: both setlists and the active
      // preset, so the editor is usable without pressing Read first.
      await loadFromPedalOnConnect(connection);
      // Then start live sync in the background: it owns the channel from now
      // on, and a transport that cannot poll it must not delay connect.
      if (connectionRef.current === connection) {
        startLiveSync(connection);
      }
    } catch (error) {
      if (isUserCancellation(error)) {
        setUsbError(null);
        appendLog('Device selection cancelled.');
      } else {
        const message = errorMessage(error);
        setUsbError(message);
        appendLog(`ERROR connect: ${message}`);
        console.error('[POD Go] connect failed', error);
      }
    } finally {
      setUsbBusy(null);
    }
  }

  /**
   * Read both setlists and the active preset after connecting.
   *
   * This is the same work as the three Read buttons, run once on connect so
   * the page is usable immediately. Each step is independent: a setlist that
   * fails to read leaves the offline seed in place, and an active-preset read
   * that fails only logs. Unsaved pedal drafts are never discarded.
   */
  async function loadFromPedalOnConnect(connection: PodgoConnection) {
    for (const setlist of [0, 1] as const) {
      const label = SETLIST_LABELS[setlist];
      try {
        setUsbBusy(`Reading the ${label} setlist…`);
        appendLog(`Connect: reading the ${label} setlist…`);
        const result = await readSetlist(connection, setlist, reportProgress);
        setSetlists((current) => ({ ...current, [setlist]: result.entries }));
        clearPendingForSetlist(setlist);
        setActiveSetlist(setlist);
        setDeviceReport({ kind: 'setlist', setlist, ...result });
        if (setlist === 1) {
          // Keep unexported offline drafts, drop clean local copies so a click
          // reads the pedal instead of a stale document.
          setLocalDocs((current) => {
            const kept: Record<string, EditPreset> = {};
            for (const [key, doc] of Object.entries(current)) {
              if (dirtySlots[key]) {
                kept[key] = doc;
              }
            }
            return kept;
          });
        }
        appendLog(
          `Connect: ${label} setlist read, ${result.entries.length} entries.`,
        );
      } catch (error) {
        const message = errorMessage(error);
        appendLog(`WARNING connect (${label} setlist): ${message}`);
        console.warn(`[POD Go] connect ${label} setlist read failed`, error);
      }
    }

    try {
      setUsbBusy('Reading the active preset…');
      appendLog('Connect: reading the active preset…');
      const result = await readActivePreset(connection, reportProgress);
      const slot = result.structure.preset.slot;
      const setlist: SetlistKind =
        result.structure.preset.setlist === 0 ? 0 : 1;
      showPreset(
        result,
        'active preset from pedal',
        'Active preset',
        setlist,
        slot,
      );
      setActivePresetLoaded(true);
      setActivePresetAt(slot === null ? null : { setlist, slot });
      appendLog(
        `Connect: active preset "${result.structure.preset.name || 'unnamed'}" ` +
          `(${SETLIST_LABELS[setlist]} ${
            slot === null ? 'slot unknown' : slotLabel(slot)
          }).`,
      );
    } catch (error) {
      const message = errorMessage(error);
      appendLog(`WARNING connect (active preset): ${message}`);
      console.warn('[POD Go] connect active preset read failed', error);
    } finally {
      setUsbBusy(null);
    }
  }

  /** Read one numeric payload field from a decoded event. */
  function eventNumber(
    payload: Record<string, unknown> | null,
    key: number,
  ): number | null {
    const value = payload?.[String(key)];
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }

  /**
   * Re-read the active preset so the page shows what the pedal now plays.
   *
   * Snapshot recalls and preset changes on the pedal change several values at
   * once; the active edit buffer (object 22) is the authority for all of them.
   * The read is skipped while an offline document is open, because replacing
   * its structure would discard the user's draft.
   */
  async function refreshActivePresetFromPedal(reason: string): Promise<void> {
    if (pedalRefreshBusyRef.current) {
      pedalRefreshAgainRef.current = true;
      return;
    }
    const connection = connectionRef.current;
    if (
      !connection ||
      !activePresetLoadedRef.current ||
      workingDocRef.current !== null
    ) {
      return;
    }
    if (usbBusyRef.current !== null) {
      schedulePedalRefresh(reason);
      return;
    }
    pedalRefreshBusyRef.current = true;
    try {
      await flushLiveWrites();
      const result = await readActivePreset(connection, (message) => {
        appendLog(`Live sync: ${message}`);
      });
      if (connectionRef.current !== connection) {
        return;
      }
      const slot = result.structure.preset.slot;
      const setlist: SetlistKind =
        result.structure.preset.setlist === 0 ? 0 : 1;
      showPreset(
        result,
        'active preset from pedal',
        'Active preset',
        setlist,
        slot,
      );
      setActivePresetLoaded(true);
      setActivePresetAt(slot === null ? null : { setlist, slot });
      appendLog(
        `Live sync: ${reason}; re-read the pedal's active preset ` +
          `(${result.chunks} chunk(s)).`,
      );
    } catch (error) {
      appendLog(`WARNING live sync (${reason}): ${errorMessage(error)}`);
    } finally {
      pedalRefreshBusyRef.current = false;
      if (pedalRefreshAgainRef.current) {
        pedalRefreshAgainRef.current = false;
        schedulePedalRefresh(reason);
      }
    }
  }

  /** Debounce a pedal-triggered re-read so one burst reads once. */
  function schedulePedalRefresh(reason: string): void {
    if (pedalRefreshTimerRef.current !== null) {
      clearTimeout(pedalRefreshTimerRef.current);
    }
    pedalRefreshTimerRef.current = setTimeout(() => {
      pedalRefreshTimerRef.current = null;
      void refreshActivePresetFromPedal(reason);
    }, 300);
  }

  /**
   * Reflect one notification burst in the page.
   *
   * Knob turns and bypass changes carry their new value, so they update the
   * inspector immediately. Snapshot and preset changes alter several values at
   * once, so they mark the active preset for a debounced re-read.
   */
  function handlePedalEvents(events: PedalEvent[]): void {
    let refresh: string | null = null;
    for (const event of events) {
      const payload = event.payload ?? {};
      switch (event.opcode) {
        case 30: {
          const block = eventNumber(payload, 98);
          const param = eventNumber(payload, 28);
          const value = eventNumber(payload, 119);
          if (block === null || param === null || value === null) {
            break;
          }
          const entry = structureRef.current?.chain.find(
            (item) => item.slot === block,
          );
          const previous =
            entry && 'params' in entry ? entry.params[param] : null;
          const next = typeof previous === 'boolean' ? value !== 0 : value;
          if (previous === next) {
            break;
          }
          applyLocalParam(block, param, next);
          appendLog(`Pedal: block ${block} parameter ${param + 1} = ${next}.`);
          break;
        }
        case 49: {
          const block = eventNumber(payload, 98);
          const enabled = payload['59'];
          if (block === null || typeof enabled !== 'boolean') {
            break;
          }
          applyLocalBlockEnabled(block - 1, enabled);
          appendLog(`Pedal: block ${block} ${enabled ? 'enabled' : 'bypassed'}.`);
          break;
        }
        case 42:
        case 46: {
          const index = eventNumber(payload, 92);
          if (index === null) {
            break;
          }
          setStructure((current) =>
            current && current.currentSnapshot !== index
              ? { ...current, currentSnapshot: index }
              : current,
          );
          appendLog(`Pedal: snapshot ${index + 1} is active.`);
          refresh ??= 'snapshot changed';
          break;
        }
        case 4:
        case 8: {
          const setlist = eventNumber(payload, 107);
          const slot = eventNumber(payload, 108);
          const current = structureRef.current?.preset;
          const same =
            current !== undefined &&
            current.setlist === setlist &&
            current.slot === slot;
          if (!same) {
            appendLog(
              `Pedal: preset ${
                setlist === 0 ? 'Factory' : 'User'
              } ${slot === null ? '?' : slotLabel(slot)} loaded.`,
            );
            refresh ??= 'preset changed';
          }
          break;
        }
        case 6: {
          const name = payload['109'];
          if (typeof name !== 'string') {
            break;
          }
          const clean = name.replace(/\0+$/, '');
          setStructure((current) =>
            current
              ? { ...current, preset: { ...current.preset, name: clean } }
              : current,
          );
          const setlist = eventNumber(payload, 107);
          const slot = eventNumber(payload, 108);
          if (setlist !== null && slot !== null) {
            updateSetlistName(setlist === 0 ? 0 : 1, slot, clean);
          }
          break;
        }
        case 22: {
          if (eventNumber(payload, 118) === 16) {
            const tempo = eventNumber(payload, 119);
            if (tempo !== null) {
              setStructure((current) =>
                current ? { ...current, tempo } : current,
              );
            }
          }
          break;
        }
        case 43: {
          const index = eventNumber(payload, 92);
          const name = payload['109'];
          if (index === null || typeof name !== 'string') {
            break;
          }
          const clean = name.replace(/\0+$/, '');
          setStructure((current) =>
            current
              ? {
                  ...current,
                  snapshots: current.snapshots.map((snapshot, position) =>
                    position === index ? { ...snapshot, name: clean } : snapshot,
                  ),
                }
              : current,
          );
          break;
        }
        case 48: {
          const index = eventNumber(payload, 92);
          const color = eventNumber(payload, 66);
          if (index === null || color === null) {
            break;
          }
          setStructure((current) =>
            current
              ? {
                  ...current,
                  snapshots: current.snapshots.map((snapshot, position) =>
                    position === index
                      ? { ...snapshot, ledColor: color }
                      : snapshot,
                  ),
                }
              : current,
          );
          break;
        }
        default:
          break;
      }
    }
    if (refresh !== null) {
      schedulePedalRefresh(refresh);
    }
  }
  pedalEventsRef.current = handlePedalEvents;

  /**
   * Open the event channel and keep polling it until disconnect.
   *
   * A pedal that refuses the handshake still works: the page falls back to
   * manual re-reads instead of failing the connection.
   */
  function beginLiveSync(connection: PodgoConnection): void {
    // A live loop only rejoins the channel. A transport that failed once is
    // not retried: the log already told the user to read manually.
    if (liveSyncRef.current) {
      liveSyncRef.current.rejoin = true;
      liveSyncRef.current.paused = false;
      return;
    }
    if (liveSyncFailedRef.current) {
      return;
    }
    // The channel is opened at the end of this function, once the session is
    // registered; the loop starts polling after one macrotask so a manual
    // read cannot take it back between the handshake and the probe.
    const live: LiveSyncSession = { stop: false, paused: false, rejoin: false };
    liveSyncRef.current = live;
    // A replaced connection ends its loop quietly; its replacement has its
    // own session.
    let adopted = true;
    const polling = new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });

    void (async () => {
      await polling;
      const events = new PedalEvents(connection);
      let announced = false;
      let probed = false;
      let opened = false;
      let pollErrors = 0;
      for (;;) {
        try {
          if (live.stop) {
            return;
          }
          // A manual read may leave the connection on another channel, so
          // older sessions check that before anything else.
          if (announced) {
            const current = connectionRef.current;
            if (current !== connection) {
              if (adopted) {
                adopted = false;
                return;
              }
              // A later manual read kept this connection but switched
              // channels.
              opened = false;
            }
            adopted = true;
          }
          // A manual read may take the connection back at any point, so the
          // channel is opened and probed only while it is ours.
          if (live.paused || usbBusyRef.current !== null) {
            await new Promise<void>((resolve) => {
              setTimeout(resolve, 100);
            });
            continue;
          }
          if (live.rejoin || !opened) {
            live.rejoin = false;
            await events.open();
            opened = true;
            // Another operation may have started during the open.
            if (live.paused || usbBusyRef.current !== null) {
              continue;
            }
            if (connectionRef.current !== connection) {
              continue;
            }
            // The first polls are a probe: a pedal that never answers one
            // cannot be watched live, and a silent loop would hide that. Retry
            // on slow hosts, where the first poll can arrive after the wait.
            if (!probed) {
              for (
                let attempt = 1;
                attempt <= EVENT_PROBE_ATTEMPTS && !probed;
                attempt += 1
              ) {
                probed = await events.probe(EVENT_PROBE_MS);
                if (!probed && attempt < EVENT_PROBE_ATTEMPTS) {
                  await new Promise<void>((resolve) => {
                    setTimeout(resolve, 200 * attempt);
                  });
                }
              }
              if (!probed) {
                if (!live.stop) {
                  liveSyncFailedRef.current = true;
                  // The transport still answered the handshake replies, so
                  // keep it: manual reads stay available and the pedal
                  // behaves exactly as before live sync existed.
                  connectionRef.current = connection;
                  appendLog(
                    'WARNING live sync unavailable: the pedal did not answer ' +
                      'an event poll; changes made on the pedal need Read ' +
                      'active preset.',
                  );
                  liveSyncRef.current = null;
                }
                return;
              }
            }
            continue;
          }
          const batch = await events.poll();
          if (!announced) {
            announced = true;
            appendLog(
              'Live sync: event channel open; pedal changes appear here.',
            );
          }
          pollErrors = 0;
          if (batch.length > 0) {
            pedalEventsRef.current(batch);
          }
          await new Promise<void>((resolve) => {
            setTimeout(resolve, batch.length > 0 ? 40 : 350);
          });
        } catch (error) {
          // A closed connection ends the loop without noise.
          if (live.stop || connectionRef.current !== connection) {
            return;
          }
          if (!probed) {
            liveSyncFailedRef.current = true;
            // Some bridges answer the handshake yet fail the probe; keep the
            // transport so manual reads still work.
            connectionRef.current = connection;
            appendLog(
              `WARNING live sync unavailable: ${errorMessage(
                error,
              )}; changes made on the pedal need Read active preset.`,
            );
            liveSyncRef.current = null;
            return;
          }
          pollErrors += 1;
          if (pollErrors === 1) {
            appendLog(
              `WARNING live sync: ${errorMessage(error)}; changes made on ` +
                'the pedal need Read active preset.',
            );
          }
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 1_000);
          });
        }
      }
    })();
  }

  /**
   * Start live sync without holding up the caller.
   *
   * Polling begins at the next macrotask, so a connect does not collide with
   * its own `usbBusy` indicator: the loop opens the event channel once the
   * connect reads have really finished.
   */
  function startLiveSync(connection: PodgoConnection): void {
    setTimeout(() => {
      try {
        beginLiveSync(connection);
      } catch (error) {
        appendLog(`WARNING live sync: ${errorMessage(error)}`);
      }
    }, 0);
  }

  function stopLiveSync(): void {
    if (liveSyncRef.current) {
      liveSyncRef.current.stop = true;
      liveSyncRef.current = null;
    }
    if (pedalRefreshTimerRef.current !== null) {
      clearTimeout(pedalRefreshTimerRef.current);
      pedalRefreshTimerRef.current = null;
    }
  }

  /** Hold the live poll while another operation reads the pedal. */
  function pauseLiveSync(): void {
    if (liveSyncRef.current) {
      liveSyncRef.current.paused = true;
    }
  }

  /** Let the live poll rejoin the event channel after a manual read. */
  function resumeLiveSync(): void {
    if (liveSyncRef.current) {
      liveSyncRef.current.paused = false;
    }
  }

  async function disconnect() {
    stopLiveSync();
    liveSyncFailedRef.current = false;
    setUsbBusy('Disconnecting…');
    appendLog('Disconnecting…');
    try {
      await connectionRef.current?.close();
      appendLog('Disconnected.');
    } catch (error) {
      const message = errorMessage(error);
      setUsbError(message);
      appendLog(`ERROR disconnect: ${message}`);
      console.error('[POD Go] disconnect failed', error);
    } finally {
      connectionRef.current = null;
      setDeviceInfo(null);
      setDeviceReport(null);
      setActivePresetLoaded(false);
      setActivePresetAt(null);
      setSaveOpen(false);
      setSaveBackup(null);
      setSaveBackupError(null);
      setBackupOpen(false);
      setFreshBackup(null);
      setRestoreError(null);
      setActionsOpen(false);
      setPending([]);
      setUsbBusy(null);
      setSaveNotice(null);
    }
  }

  async function readFromDevice(setlist: SetlistKind) {
    const connection = connectionRef.current;
    if (!connection) {
      return;
    }
    if (!(await confirmDiscardPedalDrafts())) {
      return;
    }
    setUsbError(null);
    setDeviceReport(null);
    setUsbBusy('Handshake…');
    appendLog(`Reading the ${SETLIST_LABELS[setlist]} setlist…`);
    try {
      const result = await readSetlist(connection, setlist, reportProgress);
      setSetlists((current) => ({ ...current, [setlist]: result.entries }));
      clearPendingForSetlist(setlist);
      setActiveSetlist(setlist);
      setDeviceReport({ kind: 'setlist', setlist, ...result });
      if (setlist === 1) {
        // The pedal is the source of truth again, but unexported offline
        // drafts belong to the user: keep those, drop the clean copies so a
        // click reads the pedal instead of a stale local document.
        setLocalDocs((current) => {
          const kept: Record<string, EditPreset> = {};
          for (const [key, doc] of Object.entries(current)) {
            if (dirtySlots[key]) {
              kept[key] = doc;
            }
          }
          return kept;
        });
        setWorkingDoc(null);
        setWorkingSlot(null);
        setDirty(false);
        setPendingParams({});
        setPendingModels({});
        setSaveNotice(null);
      }
      setUsbBusy(null);
      appendLog(
        `Read ${SETLIST_LABELS[setlist]} setlist: ${result.entries.length} entries, ${result.chunks} chunk(s)${
          result.truncated ? ', truncated' : ''
        }.`,
      );
    } catch (error) {
      setUsbBusy(null);
      const message = errorMessage(error);
      setUsbError(message);
      appendLog(`ERROR setlist read: ${message}`);
      console.error('[POD Go] setlist read failed', error);
    }
  }

  function showPreset(
    result: Awaited<ReturnType<typeof readActivePreset>>,
    source: string,
    label: string,
    setlist: SetlistKind,
    slot: number | null,
    options?: { keepDirty?: boolean },
  ) {
    setStructure(result.structure);
    setPresetBlob(result.blob);
    setPresetSource(source);
    setWorkingDoc(null);
    setWorkingSlot(null);
    // A live write (op 21 chain move, ops 28+78 removal) re-reads the preset to
    // refresh the view. That read must not clear the "unsaved changes" flag:
    // the change is on the pedal but not stored until the user presses Save.
    if (!options?.keepDirty) {
      setDirty(false);
    }
    setPendingParams({});
    setPendingModels({});
    setSaveNotice(null);
    resetHistory();
    setPanels((current) => ({
      ...current,
      preset: { source, text: result.report, error: null },
    }));
    setActiveSetlist(setlist);
    if (slot !== null) {
      setLoaded({ setlist, slot });
      // Keep the librarian row in step with the name the pedal reports.
      const name = result.structure.preset.name;
      if (name) {
        updateSetlistName(setlist, slot, name);
      }
    }
    setDeviceReport({ kind: 'preset', label, ...result });
  }

  /**
   * Read the pedal's active preset (object 23 then object 22) and make it the
   * edit target again.
   *
   * Shared by the **Read active preset** button and by re-opening the slot the
   * pedal has active: either way the page must end up holding the pedal's
   * current edit buffer, not a stored slot body, before Save (op 30/71) or the
   * bypass control is allowed to act on it.
   */
  async function loadActivePreset(
    connection: PodgoConnection,
    reason: string,
    options?: { keepDirty?: boolean },
  ): Promise<{
    ok: boolean;
    location: { setlist: SetlistKind; slot: number } | null;
  }> {
    setUsbError(null);
    setDeviceReport(null);
    setUsbBusy('Handshake…');
    appendLog(reason);
    try {
      // The fallback read (object 22 only) cannot tell the slot, so only reuse
      // a name when the editor already shows the pedal's active preset.
      const result = await readActivePreset(
        connection,
        reportProgress,
        activePresetLoaded && loaded
          ? (setlists[loaded.setlist]?.[loaded.slot]?.name ?? '')
          : '',
      );
      const slot = result.structure.preset.slot;
      const setlist: SetlistKind =
        result.structure.preset.setlist === 0 ? 0 : 1;
      showPreset(
        result,
        'active preset from pedal',
        'Active preset',
        setlist,
        slot,
        options,
      );
      const location = slot === null ? null : { setlist, slot };
      setActivePresetLoaded(true);
      setActivePresetAt(location);
      setUsbBusy(null);
      appendLog(
        `Read active preset: ${result.chunks} chunk(s)${
          result.truncated ? ', truncated' : ''
        }, ${result.structure.preset.name || 'unnamed'}.`,
      );
      return { ok: true, location };
    } catch (error) {
      setUsbBusy(null);
      const message = errorMessage(error);
      setUsbError(message);
      appendLog(`ERROR active preset: ${message}`);
      console.error('[POD Go] active preset read failed', error);
      return { ok: false, location: null };
    }
  }

  async function readPresetFromDevice() {
    const connection = connectionRef.current;
    if (!connection) {
      return;
    }
    if (!(await confirmDiscardPedalDrafts())) {
      return;
    }
    // The live poll shares the transport lock. Pause it for this manual read
    // so a pedal that never answers cannot add a 200 ms poll before every
    // reply; the loop rejoins the channel when the read is done.
    pauseLiveSync();
    try {
      await loadActivePreset(connection, 'Reading the active preset…');
    } finally {
      resumeLiveSync();
    }
  }

  async function openSlotFromDevice(
    setlist: SetlistKind,
    entry: SetlistEntry,
  ) {
    const connection = connectionRef.current;
    if (!connection) {
      return;
    }
    if (!(await confirmDiscardPedalDrafts())) {
      return;
    }
    const label = `${SETLIST_LABELS[setlist]} ${slotLabel(entry.slot)}`;

    // Clicking the slot the pedal has active is the user's way of returning to
    // it after browsing another preset. Re-read the active preset instead of
    // the stored slot body: that keeps Save and the bypass control armed, and
    // it picks up the pedal's current edit buffer too.
    if (
      activePresetAt !== null &&
      activePresetAt.setlist === setlist &&
      activePresetAt.slot === entry.slot
    ) {
      const { ok, location } = await loadActivePreset(
        connection,
        `Re-reading the pedal's active preset ${label}…`,
      );
      if (
        ok &&
        location &&
        (location.setlist !== setlist || location.slot !== entry.slot)
      ) {
        setSaveNotice({
          kind: 'info',
          text:
            `The pedal's active preset is now ${SETLIST_LABELS[location.setlist]} ` +
            `${slotLabel(location.slot)}; the editor opened that preset.`,
        });
      }
      return;
    }

    // Switching presets is a real recall (op 20) while a pedal is connected,
    // so the pedal plays the slot and the editor reads back its edit buffer.
    if (connected) {
      setUsbError(null);
      setDeviceReport(null);
      setUsbBusy('Recall…');
      await runPedalOperation(async () => {
        try {
          appendLog(`Recalling ${label} (${entry.name}) on the pedal…`);
          const recalled = await recallPreset(
            connection,
            { setlist, slot: entry.slot },
            reportProgress,
          );
          appendLog(
            `Recall: ${label} after ${recalled.attempts} attempt(s); ` +
              'the pedal now plays that preset. Reading it back…',
          );
          await loadActivePreset(
            connection,
            `Reading the recalled preset ${label}…`,
          );
        } catch (error) {
          const message = errorMessage(error);
          setUsbError(message);
          setSaveNotice({ kind: 'error', text: `Recall failed: ${message}` });
          appendLog(`ERROR recall (${label}): ${message}`);
          console.error('[POD Go] recall failed', error);
        }
      });
      return;
    }

    setUsbError(null);
    setDeviceReport(null);
    setUsbBusy('Handshake…');
    appendLog(`Reading ${label} (${entry.name})…`);
    try {
      const result = await readPresetSlot(
        connection,
        setlist,
        entry.slot,
        entry.name,
        reportProgress,
      );
      showPreset(result, `${label} from pedal`, label, setlist, entry.slot);
      // A slot read fetches a preset without recalling it, so the pedal still
      // runs another sound: writes stay blocked by `activePresetLoaded` until
      // the active preset is read again. The session arm switch is kept.
      setActivePresetLoaded(false);
      setUsbBusy(null);
      appendLog(
        `Read ${label}: ${result.chunks} chunk(s)${
          result.truncated ? ', truncated' : ''
        }.`,
      );
    } catch (error) {
      setUsbBusy(null);
      const message = errorMessage(error);
      setUsbError(message);
      appendLog(`ERROR slot read (${label}): ${message}`);
      console.error('[POD Go] slot read failed', error);
    }
  }

  /**
   * Save the working copy to the pedal.
   *
   * Offline this is deliberately an error: the export path is the supported
   * way to keep a preset without a pedal. On the pedal, queued model swaps
   * (operation 40) and parameter drafts (operation 30) are applied first, then
   * operation 71 stores the active preset (parameters included) in its User
   * slot, so the change survives a preset switch or a reboot. One confirmation
   * covers the whole save.
   *
   * Model writes come from the MIT reference's annotated capture and are not
   * yet validated on hardware here.
   */
  async function saveWorkingPreset() {
    const connection = connectionRef.current;
    if (!connected || !connection) {
      setSaveNotice({
        kind: 'error',
        text:
          'No POD Go connected. Saving to the pedal is unavailable, but ' +
          'Export .pgp still works offline and keeps everything you changed.',
      });
      appendLog(
        'ERROR save: no POD Go connected; Export .pgp remains available.',
      );
      return;
    }
    if (workingDoc) {
      setSaveNotice({
        kind: 'error',
        text:
          'This is an offline preset. This build has no validated path to ' +
          'write a preset body to the pedal; use Export .pgp and open the ' +
          'file in POD Go Edit instead.',
      });
      appendLog(
        'Save: offline preset cannot be written to the pedal; use Export .pgp.',
      );
      return;
    }
    if (!activePresetLoaded) {
      setSaveNotice({
        kind: 'error',
        text: 'Read the active preset from the pedal before saving changes.',
      });
      return;
    }
    const entries = Object.entries(pendingParams);
    const models = Object.entries(pendingModels);
    const changeCount = entries.length + models.length;
    // Live edits are already audible on the pedal but not stored until op 71.
    const liveChanges = dirty;
    if (writing) {
      setSaveNotice({
        kind: 'info',
        text: 'Another pedal write is still running; press Save again in a moment.',
      });
      return;
    }
    // `usbBusy` also covers the connect-time reads, so wait for those instead
    // of ignoring the key press.
    if (usbBusy !== null) {
      await flushLiveWrites();
      // Bounded: a stalled indicator must not silently swallow the save.
      for (
        let waited = 0;
        usbBusyRef.current !== null && waited < 20000;
        waited += 150
      ) {
        await new Promise((resolve) => window.setTimeout(resolve, 150));
      }
    }

    // Operation 71 stores the active preset in a User slot, so the destination
    // must be known. Factory presets cannot be overwritten in place.
    const slot = structure?.preset.slot ?? null;
    const setlist = structure?.preset.setlist ?? null;
    const name = (structure?.preset.name ?? '').trim();
    if (setlist !== 1 || slot === null) {
      setSaveNotice({
        kind: 'error',
        text:
          'The active preset is not in the User setlist, so it cannot be ' +
          'stored in place. Use “Save to slot…” to store it in a User slot.',
      });
      return;
    }
    if (name.length === 0) {
      setSaveNotice({
        kind: 'error',
        text: 'The active preset has no name; rename it before saving.',
      });
      return;
    }
    if (changeCount === 0 && !liveChanges) {
      setSaveNotice({ kind: 'info', text: 'No changes to save.' });
      return;
    }

    const confirmed = window.confirm(
      `Save the active preset to User ${slotLabel(slot)} "${name}"?`,
    );
    if (!confirmed) {
      appendLog('Save cancelled by the user.');
      return;
    }

    if (!(await storeActivePreset(connection))) {
      return;
    }
  }

  /**
   * Store the active preset in its User slot with operation 71.
   *
   * Live changes are already on the pedal, so this only stores: it waits for
   * the write channel, applies any drafts queued while no pedal was connected,
   * sends op 71, then verifies the setlist name. Returns false on failure.
   */
  async function storeActivePreset(
    connection: PodgoConnection,
  ): Promise<boolean> {
    const slot = structure?.preset.slot ?? null;
    const name = (structure?.preset.name ?? '').trim();
    if (slot === null || name.length === 0) {
      setSaveNotice({
        kind: 'error',
        text: 'The active preset has no User slot or name to store.',
      });
      return false;
    }
    setUsbError(null);
    setSaveNotice(null);
    setWriting(true);
    try {
      await flushLiveWrites();
      const applied = await applyPendingDrafts(connection);
      reportProgress(`Storing User ${slotLabel(slot)} "${name}"…`);
      const stored = await savePreset(connection, { slot, name }, reportProgress);
      appendLog(
        `Save: stored after ${stored.attempts} attempt(s); frame ` +
          `${frameHex(stored.frame)}.`,
      );
      setPendingParams({});
      setPendingModels({});
      setDirty(false);
      resetHistory();
      setFreshBackup(null);
      setSaveNotice({
        kind: 'info',
        text:
          `Saved to User ${slotLabel(slot)} "${name}". ` +
          (applied.models || applied.params
            ? `${applied.models} model(s) and ${applied.params} parameter(s) ` +
              'were applied first. '
            : '') +
          'The preset is stored on the pedal.',
      });
      // Confirm the pedal's setlist still reports the stored slot.
      try {
        const list = await readSetlist(connection, 1, reportProgress);
        setSetlists((current) => ({ ...current, 1: list.entries }));
        clearPendingForSetlist(1);
        const entry = list.entries[slot];
        if (entry && entry.name === name) {
          appendLog(`Save verified: User ${slotLabel(slot)} reads "${entry.name}".`);
        } else {
          appendLog(
            `WARNING save verification: User ${slotLabel(slot)} reads "${
              entry?.name ?? '—'
            }", expected "${name}".`,
          );
        }
      } catch (error) {
        appendLog(`WARNING save verification failed: ${errorMessage(error)}`);
      }
      return true;
    } catch (error) {
      const message = errorMessage(error);
      setUsbError(message);
      setSaveNotice({ kind: 'error', text: `Save failed: ${message}` });
      appendLog(`ERROR save: ${message}`);
      console.error('[POD Go] save failed', error);
      return false;
    } finally {
      setWriting(false);
      setUsbBusy(null);
    }
  }

  /** Reflect an accepted write in the in-memory structure only. */
  function applyLocalParam(
    block: number,
    param: number,
    value: number | boolean,
  ) {
    setStructure((current) => {
      if (!current) {
        return current;
      }
      const chain = current.chain.map((entry) => {
        if (entry.slot !== block || !('params' in entry)) {
          return entry;
        }
        return {
          ...entry,
          params: entry.params.map((item, index) =>
            index === param ? value : item,
          ),
        };
      });
      return { ...current, chain };
    });
  }

  /** Reflect an accepted input-type write in the in-memory structure only. */
  function applyLocalInputType(inputType: number) {
    setStructure((current) => {
      if (!current) {
        return current;
      }
      const chain = current.chain.map((entry) =>
        entry.kind === 'input' ? { ...entry, inputType } : entry,
      );
      return { ...current, chain };
    });
  }

  /** Reflect an accepted bypass write in the in-memory structure only. */
  function applyLocalBlockEnabled(block: number, enabled: boolean) {
    setStructure((current) => {
      if (!current) {
        return current;
      }
      const rawSlot = block + 1;
      const chain = current.chain.map((entry) =>
        entry.slot === rawSlot &&
        (entry.kind === 'block' || entry.kind === 'looper')
          ? { ...entry, enabled }
          : entry,
      );
      return { ...current, chain };
    });
  }

  /**
   * Reflect a model swap in the in-memory structure.
   *
   * `block` is the 0-based `dsp0` index (the inspector's processing index).
   * The new entry keeps the block's bypass flags and takes the catalog
   * defaults, which is what the pedal loads. Controllers and snapshot
   * overrides attached to the old model no longer refer to existing
   * parameters, so they are dropped for that block.
   */
  function applyLocalModel(block: number, model: CatalogModel) {
    setStructure((current) => {
      if (!current) {
        return current;
      }
      const rawSlot = block + 1;
      const chain = current.chain.map((entry) => {
        if (entry.slot !== rawSlot) {
          return entry;
        }
        const enabled =
          entry.kind === 'block' || entry.kind === 'looper'
            ? entry.enabled
            : true;
        const noSnapshotBypass =
          entry.kind === 'block' ? entry.noSnapshotBypass : false;
        const params = modelDefaultParams(model);
        const modelId = wireIdOf(model) ?? 0;
        return model.category === 'Looper'
          ? { slot: rawSlot, kind: 'looper' as const, modelId, enabled, params }
          : {
              slot: rawSlot,
              kind: 'block' as const,
              modelId,
              category: null,
              enabled,
              noSnapshotBypass,
              params,
            };
      });
      const controllers = (current.controllers ?? []).filter(
        (entry) => entry.block !== block,
      );
      const snapshots = (current.snapshots ?? []).map((snapshot) => ({
        ...snapshot,
        controllers: (snapshot.controllers ?? []).filter(
          (entry) => entry.block !== block,
        ),
      }));
      return { ...current, chain, controllers, snapshots };
    });
  }

  /**
   * Apply queued model swaps (op 40) then parameter drafts (op 30) to the
   * pedal's active preset. Drafts stay queued until operation 71 succeeds.
   */
  async function applyPendingDrafts(
    connection: PodgoConnection,
  ): Promise<{ models: number; params: number }> {
    const models = Object.values(pendingModels);
    const params = Object.values(pendingParams);
    for (const [index, model] of models.entries()) {
      reportProgress(
        `Saving model ${index + 1}/${models.length}: ${model.label}…`,
      );
      await writeModel(
        connection,
        {
          block: model.block,
          wireId: model.modelId,
          noSnapshotBypass: model.noSnapshotBypass,
        },
        reportProgress,
      );
    }
    for (const [index, edit] of params.entries()) {
      reportProgress(
        `Saving parameter ${index + 1}/${params.length}: ${edit.label}…`,
      );
      await writeParam(
        connection,
        {
          block: edit.block,
          param: edit.param,
          value: edit.value,
        },
        reportProgress,
      );
    }
    return { models: models.length, params: params.length };
  }

  /** Open the save dialog, reusing the active preset's slot and name. */
  function openSaveDialog() {
    if (!connected || !activePresetLoaded || busy) {
      return;
    }
    setSaveBackup(null);
    setSaveBackupError(null);
    setSaveOpen(true);
    appendLog('Save dialog opened.');
  }

  /**
   * Read the destination slot and keep a byte-exact, downloadable backup.
   *
   * A free slot has no preset body: the read reports `key 104 is not a blob`
   * and there is nothing to preserve, so the dialog records an empty backup
   * instead of blocking the save.
   */
  async function prepareSaveBackup(slot: number) {
    const connection = connectionRef.current;
    if (!connection || saveBackupBusy || saveBusy) {
      return;
    }
    setSaveBackup(null);
    setSaveBackupError(null);
    setUsbError(null);
    setSaveBackupBusy(true);
    const existing = setlists[1]?.[slot]?.name ?? '';
    appendLog(
      `Save backup: reading User ${slotLabel(slot)} (${
        existing || 'empty slot'
      }) before writing…`,
    );
    try {
      const result = await readPresetSlot(
        connection,
        1,
        slot,
        existing,
        reportProgress,
      );
      const digest = await sha256Hex(result.blob);
      setSaveBackup({
        slot,
        name: existing,
        size: result.blob.length,
        sha256: digest,
        empty: false,
      });
      downloadBytes(result.blob, `podgo-user-${slotLabel(slot)}-backup.bin`);
      appendLog(
        `Save backup: ${result.blob.length} B from User ${slotLabel(
          slot,
        )}, SHA-256 ${digest}. Download started.`,
      );
    } catch (error) {
      const message = errorMessage(error);
      if (message.includes('not a blob: nil')) {
        setSaveBackup({
          slot,
          name: '',
          size: 0,
          sha256: null,
          empty: true,
        });
        appendLog(
          `Save backup: User ${slotLabel(slot)} is empty; nothing to back up.`,
        );
      } else {
        setSaveBackupError(message);
        appendLog(`ERROR save backup: ${message}`);
        console.error('[POD Go] destination backup failed', error);
      }
    } finally {
      setSaveBackupBusy(false);
      setUsbBusy(null);
    }
  }

  /** Reflect an accepted save in the in-memory structure and librarian. */
  function applyLocalSave(slot: number, name: string) {
    setStructure((current) =>
      current
        ? { ...current, preset: { setlist: 1, slot, name } }
        : current,
    );
    setPresetSource(`User ${slotLabel(slot)} (saved)`);
    setLoaded({ setlist: 1, slot });
    setSetlists((current) => {
      const entries = current[1];
      if (!entries) {
        return current;
      }
      return {
        ...current,
        1: entries.map((entry) =>
          entry.slot === slot ? { ...entry, name } : entry,
        ),
      };
    });
  }

  /**
   * Rename one setlist entry in the in-memory model, plus the loaded preset
   * when it points at the same slot.
   */
  function setLocalName(
    setlist: SetlistKind,
    slot: number,
    name: string,
  ): void {
    setSetlists((current) => {
      const entries = current[setlist];
      if (!entries) {
        return current;
      }
      return {
        ...current,
        [setlist]: entries.map((entry) =>
          entry.slot === slot ? { ...entry, name } : entry,
        ),
      };
    });
    setStructure((current) => {
      if (
        !current ||
        current.preset.setlist === null ||
        current.preset.slot === null
      ) {
        return current;
      }
      const currentSetlist = current.preset.setlist === 0 ? 0 : 1;
      if (currentSetlist !== setlist || current.preset.slot !== slot) {
        return current;
      }
      return { ...current, preset: { ...current.preset, name } };
    });
  }

  function upsertPending(edit: PendingEdit): void {
    setPending((current) => [
      ...current.filter((item) => item.key !== edit.key),
      edit,
    ]);
  }

  function clearPending(setlist: number, slot: number): void {
    const key = `${setlist}:${slot}`;
    setPending((current) => current.filter((item) => item.key !== key));
  }

  /** Show the Yes/No/Cancel dialog and resolve with the chosen button. */
  function askUnsavedChoice(
    canStore: boolean,
  ): Promise<'save' | 'discard' | 'cancel'> {
    // A second prompt cannot open while one is pending; treat the older one as
    // cancelled so its caller never hangs.
    unsavedResolverRef.current?.('cancel');
    return new Promise((resolve) => {
      unsavedResolverRef.current = resolve;
      setUnsavedPrompt({ canStore });
    });
  }

  function answerUnsaved(choice: 'save' | 'discard' | 'cancel'): void {
    const resolve = unsavedResolverRef.current;
    unsavedResolverRef.current = null;
    setUnsavedPrompt(null);
    resolve?.(choice);
  }

  /**
   * Ask before leaving the pedal's preset with changes that were not stored.
   *
   * Live edits are audible on the pedal but are not stored until Save runs
   * operation 71, so switching presets would lose them. The user picks
   * Yes (store first) / No (discard) / Cancel (stay). Returns true when it is
   * fine to continue.
   */
  async function confirmDiscardPedalDrafts(): Promise<boolean> {
    const count =
      Object.keys(pendingParams).length + Object.keys(pendingModels).length;
    const liveUnsaved = activePresetLoaded && dirty && !workingDoc;
    if (!connected || (count === 0 && !liveUnsaved)) {
      return true;
    }
    const connection = connectionRef.current;
    const canStore =
      connection !== null &&
      structure?.preset.setlist === 1 &&
      structure.preset.slot !== null;
    const choice = await askUnsavedChoice(canStore);
    if (choice === 'save' && canStore && connection) {
      if (await storeActivePreset(connection)) {
        return true;
      }
      // The store failed; the notice explains why. Stay on the preset.
      return false;
    }
    if (choice === 'discard') {
      setPendingParams({});
      setPendingModels({});
      setDirty(false);
      appendLog('Discarded the unsaved changes.');
      return true;
    }
    return false;
  }

  /** Record an offline edit so the slot reopens with its draft and chip. */
  function markSlotDirty(key: string): void {
    setDirty(true);
    setDirtySlots((current) =>
      current[key] ? current : { ...current, [key]: true },
    );
  }

  function clearSlotDirty(key: string): void {
    setDirtySlots((current) => {
      if (!current[key]) {
        return current;
      }
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  function slotName(setlist: SetlistKind, slot: number): string {
    return setlists[setlist]?.[slot]?.name ?? '';
  }

  // --- bounded undo/redo ---------------------------------------------------
  // The stack lives in a ref so a key press never acts on stale state, while
  // the depth state re-renders the toolbar buttons. Everything stays in this
  // tab: no history is persisted and nothing is sent to the pedal by undo.

  function syncHistoryDepth(): void {
    setHistoryDepth({
      past: historyRef.current.past.length,
      future: historyRef.current.future.length,
    });
  }

  function resetHistory(): void {
    historyRef.current = { past: [], future: [] };
    syncHistoryDepth();
  }

  /** Snapshot the current editor state, ready to be restored by Undo. */
  function captureHistory(label: string): EditorSnapshot {
    const key = workingSlot
      ? localKey(workingSlot.setlist, workingSlot.slot)
      : null;
    return {
      structure,
      workingDoc: workingDoc ? clonePreset(workingDoc) : null,
      workingSlot,
      pendingParams: { ...pendingParams },
      pendingModels: { ...pendingModels },
      dirty,
      localDoc: key && localDocs[key] ? clonePreset(localDocs[key]) : null,
      localDocKey: key,
      slotDirty: key ? Boolean(dirtySlots[key]) : false,
      label,
    };
  }

  function pushSnapshot(snapshot: EditorSnapshot): void {
    const past = [...historyRef.current.past, snapshot];
    if (past.length > HISTORY_LIMIT) {
      past.splice(0, past.length - HISTORY_LIMIT);
    }
    historyRef.current = { past, future: [] };
    syncHistoryDepth();
  }

  /** Record the state before an edit; call once, before mutating. */
  function pushHistory(label: string): void {
    pushSnapshot(captureHistory(label));
  }

  /**
   * Apply one snapshot. `discardKey` removes the local document an undone
   * action created (the snapshot itself had no working slot).
   */
  function restoreSnapshot(
    snapshot: EditorSnapshot,
    discardKey: string | null,
  ): void {
    setStructure(snapshot.structure);
    setWorkingDoc(
      snapshot.workingDoc ? clonePreset(snapshot.workingDoc) : null,
    );
    setWorkingSlot(snapshot.workingSlot);
    setPendingParams(snapshot.pendingParams);
    setPendingModels(snapshot.pendingModels);
    setDirty(snapshot.dirty);

    const key = snapshot.localDocKey;
    if (key) {
      setLocalDocs((current) => {
        const next = { ...current };
        if (snapshot.localDoc) {
          next[key] = clonePreset(snapshot.localDoc);
        } else {
          delete next[key];
        }
        return next;
      });
      setDirtySlots((current) => {
        const next = { ...current };
        if (snapshot.slotDirty) {
          next[key] = true;
        } else {
          delete next[key];
        }
        return next;
      });
    } else if (discardKey) {
      setLocalDocs((current) => {
        const next = { ...current };
        delete next[discardKey];
        return next;
      });
      setDirtySlots((current) => {
        const next = { ...current };
        delete next[discardKey];
        return next;
      });
    }
  }

  function undoEdit(): void {
    const { past, future } = historyRef.current;
    if (past.length === 0) {
      setSaveNotice({ kind: 'info', text: 'Nothing to undo.' });
      return;
    }
    const snapshot = past[past.length - 1];
    const currentKey = workingSlot
      ? localKey(workingSlot.setlist, workingSlot.slot)
      : null;
    const current = captureHistory(snapshot.label);
    historyRef.current = {
      past: past.slice(0, -1),
      future: [...future, current],
    };
    syncHistoryDepth();
    restoreSnapshot(snapshot, currentKey);
    setSaveNotice({ kind: 'info', text: `Undid ${snapshot.label}.` });
    appendLog(`Undo: ${snapshot.label}.`);
  }

  function redoEdit(): void {
    const { past, future } = historyRef.current;
    if (future.length === 0) {
      setSaveNotice({ kind: 'info', text: 'Nothing to redo.' });
      return;
    }
    const snapshot = future[future.length - 1];
    const currentKey = workingSlot
      ? localKey(workingSlot.setlist, workingSlot.slot)
      : null;
    const current = captureHistory(snapshot.label);
    historyRef.current = {
      past: [...past, current],
      future: future.slice(0, -1),
    };
    syncHistoryDepth();
    restoreSnapshot(snapshot, currentKey);
    setSaveNotice({ kind: 'info', text: `Redid ${snapshot.label}.` });
    appendLog(`Redo: ${snapshot.label}.`);
  }

  function updateSetlistName(
    setlist: SetlistKind,
    slot: number,
    name: string,
  ): void {
    setSetlists((current) => {
      const entries = current[setlist];
      if (!entries) {
        return current;
      }
      return {
        ...current,
        [setlist]: entries.map((entry) =>
          entry.slot === slot ? { ...entry, name } : entry,
        ),
      };
    });
  }

  function firstEmptyUserSlot(): number {
    return setlists[1]?.find((entry) => !entry.name)?.slot ?? 0;
  }

  /**
   * Open one offline document as the working copy.
   *
   * The document is cloned, so parameter edits stay drafts until the user
   * exports (or saves, which is pedal-only and currently unsupported for
   * JSON bodies).
   */
  async function openLocalPreset(
    setlist: SetlistKind,
    slot: number,
    source?: EditPreset,
    options?: {
      fresh?: boolean;
      draftsConfirmed?: boolean;
      /** The `.pgb` this copy came from, when **Backup (.pgb)** is available. */
      backup?: EditBackup | null;
    },
  ): Promise<boolean> {
    const preset = source ?? localDocs[localKey(setlist, slot)];
    if (!preset) {
      return false;
    }
    if (!options?.draftsConfirmed && !(await confirmDiscardPedalDrafts())) {
      return false;
    }
    const key = localKey(setlist, slot);
    const working = clonePreset(preset);
    working.setlist = setlist;
    working.slot = slot;
    // Only the preset that came from a backup can rebuild it; opening any
    // other slot drops the offer so the wrong preset is never exported.
    setImportedBackup(options?.backup ?? null);
    setBackupExportKey(options?.backup ? key : null);
    setWorkingDoc(working);
    setWorkingSlot({ setlist: 1, slot });
    setStructure(toneToStructure(working));
    setPresetBlob(null);
    setPresetSource(
      `${SETLIST_LABELS[setlist]} ${slotLabel(slot)} · offline copy`,
    );
    setActiveSetlist(setlist);
    setLoaded({ setlist, slot });
    setActivePresetLoaded(false);
    // A slot reopens with its draft still flagged; a fresh copy starts clean.
    if (options?.fresh) {
      clearSlotDirty(key);
      setDirty(false);
    } else {
      setDirty(Boolean(dirtySlots[key]));
    }
    setPendingParams({});
    setPendingModels({});
    setSaveNotice(null);
    setActionsOpen(false);
    setImportOpen(false);
    setActionError(null);
    resetHistory();
    appendLog(
      `Opened offline preset "${working.name || 'unnamed'}" at ${
        SETLIST_LABELS[setlist]
      } ${slotLabel(slot)}.`,
    );
    return true;
  }

  /** Start a neutral preset in a User slot (no pedal required). */
  async function startNewPreset(slot?: number): Promise<void> {
    const target = slot ?? firstEmptyUserSlot();
    // A slot that already holds an offline copy or a dirty draft would be
    // silently replaced by a fresh preset, losing the work. Confirm first.
    const targetKey = localKey(1, target);
    const wouldOverwrite =
      localDocs[targetKey] !== undefined ||
      dirtySlots[targetKey] === true ||
      (workingSlot?.setlist === 1 &&
        workingSlot.slot === target &&
        workingDoc !== null);
    if (wouldOverwrite && !window.confirm(
      `Start a new preset in User ${slotLabel(target)}? This replaces the ` +
        'existing preset or unsaved draft in that slot.',
    )) {
      return;
    }
    if (!(await confirmDiscardPedalDrafts())) {
      return;
    }
    const name = slotName(1, target) || DEFAULT_PRESET_NAME;
    const preset = createDefaultPreset(name);
    preset.setlist = 1;
    preset.slot = target;
    setLocalDocs((current) => ({
      ...current,
      [localKey(1, target)]: preset,
    }));
    updateSetlistName(1, target, name);
    void openLocalPreset(1, target, preset, {
      fresh: true,
      draftsConfirmed: true,
    });
    appendLog(`New offline preset at User ${slotLabel(target)}.`);
  }

  /**
   * Create an editable User copy of a factory preset slot.
   *
   * The bundled factory bodies make this a real copy of the factory tone: the
   * body is cloned into the target User slot and renamed after the factory
   * slot. Without the bodies asset (older build, failed download) the copy
   * falls back to the default preset template so the action still works.
   */
  async function startFactoryCopy(
    kind: SetlistKind,
    slot: number,
    targetSlot?: number,
  ): Promise<void> {
    const body = factoryBodiesRef.current?.[slot] ?? null;
    if (!body && kind === 0 && factoryBodiesRef.current !== null) {
      setSaveNotice({
        kind: 'info',
        text: `Factory ${slotLabel(slot)} is empty, so there is no preset to copy.`,
      });
      return;
    }
    const target = targetSlot ?? firstEmptyUserSlot();
    const targetKey = localKey(1, target);
    // A slot that already holds an offline copy or a dirty draft would be
    // silently replaced by a fresh preset, losing the work. Confirm first.
    const wouldOverwrite =
      localDocs[targetKey] !== undefined ||
      dirtySlots[targetKey] === true ||
      (workingSlot?.setlist === 1 &&
        workingSlot.slot === target &&
        workingDoc !== null);
    if (wouldOverwrite && !window.confirm(
      `Copy factory ${slotLabel(slot)} to User ${slotLabel(target)}? This ` +
        'replaces the existing preset or unsaved draft in that slot.',
    )) {
      return;
    }
    if (!(await confirmDiscardPedalDrafts())) {
      return;
    }
    const sourceName = slotName(kind, slot);
    const name = sourceName || body?.name || DEFAULT_PRESET_NAME;
    let preset: EditPreset;
    if (body) {
      preset = clonePreset(body);
      preset.setlist = 1;
      preset.slot = target;
      setImportedName(preset, name);
    } else {
      preset = createDefaultPreset(name);
      preset.setlist = 1;
      preset.slot = target;
    }
    setLocalDocs((current) => ({
      ...current,
      [targetKey]: preset,
    }));
    updateSetlistName(1, target, name);
    await openLocalPreset(1, target, preset, {
      fresh: true,
      draftsConfirmed: true,
    });
    setSaveNotice({
      kind: 'info',
      text: body
        ? `Created an editable User copy of factory ${slotLabel(slot)} ` +
          `“${name}” at User ${slotLabel(target)} with the factory tone. ` +
          'Edit and export it as .pgp; this build cannot write it back to ' +
          'the pedal.'
        : `Created an editable User copy of factory ${slotLabel(slot)} ` +
          `“${name}” at User ${slotLabel(target)}. Factory bodies are not ` +
          'available, so it starts from the default preset template.',
    });
    appendLog(
      `Factory copy: "${name}" (Factory ${slotLabel(slot)}) → User ` +
        `${slotLabel(target)} ${
          body ? 'with the factory body' : 'from the default preset template'
        }.`,
    );
  }

  /**
   * Open a slot.
   *
   * With a pedal connected the click always recalls the slot on the pedal and
   * shows its edit buffer, even when a browser copy of that slot exists: the
   * pedal's preset is what the user hears, so that is what must open. Offline,
   * a local copy opens, otherwise a new document starts.
   */
  function openSlot(kind: SetlistKind, entry: SetlistEntry): void {
    if (connected) {
      void openSlotFromDevice(kind, entry);
      return;
    }
    if (kind === 1) {
      const preset = localDocs[localKey(1, entry.slot)];
      if (preset) {
        void openLocalPreset(1, entry.slot, preset);
        return;
      }
      void startNewPreset(entry.slot);
      return;
    }
    const bodies = factoryBodiesRef.current;
    const body = bodies?.[entry.slot] ?? null;
    if (body) {
      // Open the bundled factory body itself, as an editable draft. It is not
      // a User slot: saving needs the pedal, and edits are kept for Export.
      openFactoryPreset(kind, entry.slot, body);
      return;
    }
    const importAction = {
      label: 'Import a .pgb…',
      run: () => {
        setSaveNotice(null);
        setImportTarget(null);
        setImportOpen(true);
      },
    };
    if (bodies === null) {
      setSaveNotice({
        kind: 'info',
        text:
          'Factory preset bodies are not available in this build. Create ' +
          'an editable User copy from the default preset, import a .pgb ' +
          'backup, or connect the pedal to read this preset.',
        action: {
          label: 'Create User copy',
          run: () => {
            void startFactoryCopy(kind, entry.slot);
          },
        },
        secondaryAction: importAction,
      });
      return;
    }
    // An empty factory slot stays empty: nothing to open, copy or export.
    setSaveNotice({
      kind: 'info',
      text:
        `Factory ${slotLabel(entry.slot)} is empty on the pedal, so there is ` +
        'no preset to open. Pick another slot, or connect the pedal to read it.',
      secondaryAction: importAction,
    });
  }

  /**
   * Show a bundled factory preset as the working copy.
   *
   * The factory slot is read-only in the librarian; edits stay in this tab and
   * export as `.pgp`. Creating a User copy is what commits them to the browser
   * library. Pedal writes stay impossible: the body has no `l6-helix` block.
   *
   * Browsing factory presets reloads the edit buffer silently, like the pedal
   * does when recalling a slot, so unsaved edits are lost with it (the notice
   * says so).
   */
  function openFactoryPreset(
    kind: SetlistKind,
    slot: number,
    body: EditPreset,
  ): void {
    const working = clonePreset(body);
    working.setlist = kind;
    working.slot = slot;
    markSlotDirty(localKey(kind, slot));
    setWorkingDoc(working);
    setWorkingSlot({ setlist: kind, slot });
    setStructure(toneToStructure(working));
    setPresetBlob(null);
    setPresetSource(
      `${SETLIST_LABELS[kind]} ${slotLabel(slot)} · factory preset`,
    );
    setActiveSetlist(kind);
    setLoaded({ setlist: kind, slot });
    setActivePresetLoaded(false);
    setDirty(true);
    setPendingParams({});
    setPendingModels({});
    setImportedBackup(null);
    setBackupExportKey(null);
    setSaveNotice({
      kind: 'info',
      text:
        `Opened factory ${slotLabel(slot)} “${working.name}”. Edits stay in ` +
        'the open preset and export as .pgp; opening another slot discards ' +
        'them. Use “Copy to…” to keep a copy in the User library.',
    });
    setActionsOpen(false);
    setImportOpen(false);
    setActionError(null);
    resetHistory();
    appendLog(
      `Opened factory preset "${working.name || 'unnamed'}" at Factory ` +
        `${slotLabel(slot)} (bundled body).`,
    );
  }

  /**
   * Show a preset imported from POD Go Edit (`.pgp` / `.pgb`).
   *
   * The import lands in the User slot chosen by the right-click menu (or the
   * first empty slot). The JSON is editable and exportable offline; it has no
   * `l6-helix` body, so device writes stay impossible.
   */
  async function openImportedPreset(
    preset: EditPreset,
    label: string,
    source: { setlist: number; slot: number } | null = null,
    backup: EditBackup | null = null,
    replaceSlot: WorkingSlot | null = null,
  ): Promise<{ slot: number; name: string } | null> {
    // Explicit dropped-file replacement target, then the right-click target,
    // then the slot the .pgb entry came from, then the first empty User slot.
    const target: WorkingSlot =
      replaceSlot ??
      importTarget ??
      (source && source.setlist === 1
        ? { setlist: 1, slot: source.slot }
        : { setlist: 1, slot: firstEmptyUserSlot() });
    const stored = clonePreset(preset);
    stored.setlist = 1;
    stored.slot = target.slot;
    const name = stored.name || DEFAULT_PRESET_NAME;
    if (!stored.name) {
      setImportedName(stored, name);
    }
    setLocalDocs((current) => ({
      ...current,
      [localKey(1, target.slot)]: stored,
    }));
    updateSetlistName(1, target.slot, name);
    setImportTarget(null);
    setImportOpen(false);
    // Remember the backup and where this preset sits in it, so Backup (.pgb)
    // can rebuild the container with this slot replaced. The preset itself
    // opens in a User slot; `source` stays the slot inside the backup.
    const fromBackup =
      backup && source && backup.container
        ? { ...backup, source: { setlist: source.setlist, slot: source.slot } }
        : null;
    const opened = await openLocalPreset(1, target.slot, stored, {
      fresh: true,
      backup: fromBackup,
    });
    if (!opened) {
      return null;
    }
    appendLog(
      `Imported "${name}" from ${label} into User ${slotLabel(
        target.slot,
      )} (offline copy, exports as .pgp${
        fromBackup ? ' or .pgb' : ''
      }).`,
    );
    return { slot: target.slot, name };
  }

  /**
   * Import a `.pgp` preset dropped directly onto the preset view.
   *
   * The extension is checked before reading and the parsed document must be a
   * single preset (a `.pgb` backup renamed to `.pgp` is rejected). Validation
   * finishes before anything changes, so a rejected file leaves the current
   * preset and the library untouched. A valid file replaces the preset open in
   * the editor after a Yes/No confirmation; declining leaves the slot as is.
   */
  async function importDroppedPgpFiles(files: File[]): Promise<void> {
    if (files.length !== 1) {
      const message = 'Drop one .pgp preset file at a time.';
      setSaveNotice({ kind: 'error', text: message });
      appendLog(`ERROR import dropped file: ${message}`);
      return;
    }
    const file = files[0];
    if (!file.name.toLowerCase().endsWith('.pgp')) {
      const message =
        `Cannot import “${file.name}”: only .pgp preset files can be ` +
        'dropped here. Use Import/Export for .pgb backups.';
      setSaveNotice({ kind: 'error', text: message });
      appendLog(`ERROR import dropped file “${file.name}”: ${message}`);
      return;
    }
    try {
      const bytes = await readChosenFile(file);
      const parsed = await parsePodgoEditFile(bytes);
      if (parsed.kind !== 'pgp') {
        throw new Error(
          'the file is a .pgb backup, not a .pgp preset; use Import/Export ' +
            'for backups.',
        );
      }
      // Reject a document the editor cannot render before touching the library.
      toneToStructure(parsed.preset);
      const current = currentPresetTarget();
      if (!current) {
        throw new Error('there is no open preset slot to replace.');
      }
      if (current.kind !== 1) {
        throw new Error(
          `Factory ${slotLabel(current.slot)} is read-only; open a User ` +
            'preset to replace with the dropped .pgp file.',
        );
      }
      const currentName =
        slotName(1, current.slot) || structure?.preset.name || '';
      const incomingName = parsed.preset.name || DEFAULT_PRESET_NAME;
      const targetLabel = currentName
        ? `User ${slotLabel(current.slot)} “${currentName}”`
        : `User ${slotLabel(current.slot)}`;
      if (
        !window.confirm(
          `Replace ${targetLabel} with the dropped preset “${incomingName}”?\n\n` +
            'This replaces the browser copy in that slot. The pedal is not ' +
            'written.',
        )
      ) {
        setSaveNotice({
          kind: 'info',
          text: `Drop import cancelled. User ${slotLabel(
            current.slot,
          )} was not changed.`,
        });
        appendLog(
          `Drop import cancelled: User ${slotLabel(current.slot)} was not replaced.`,
        );
        return;
      }
      setImportTarget(null);
      const imported = await openImportedPreset(
        parsed.preset,
        `dropped file “${file.name}”`,
        null,
        null,
        { setlist: 1, slot: current.slot },
      );
      if (!imported) {
        return;
      }
      setSaveNotice({
        kind: 'info',
        text:
          `Replaced User ${slotLabel(imported.slot)} with “${imported.name}” ` +
          `from dropped ${file.name} as an offline copy.`,
      });
    } catch (failure) {
      const detail =
        failure instanceof Error ? failure.message : String(failure);
      const message = `Cannot import “${file.name}”: ${detail}`;
      setSaveNotice({ kind: 'error', text: message });
      appendLog(`ERROR import dropped file “${file.name}”: ${detail}`);
    }
  }

  /**
   * Apply one parameter edit to the working copy.
   *
   * `block` is the 1-based chain slot the inspector shows; the vendor JSON
   * stores it as `dsp0.block<block - 1>`. Only the changed key is written, so
   * unknown fields and untouched values survive the export.
   */
  function editWorkingParam(
    block: number,
    paramIndex: number,
    value: number,
  ): void {
    const entry = structure?.chain.find((item) => item.slot === block);
    const io: IoKind | null =
      entry?.kind === 'input'
        ? 'input'
        : entry?.kind === 'output'
          ? 'output'
          : null;
    const model =
      entry && (entry.kind === 'block' || entry.kind === 'looper')
        ? modelById(entry.modelId)
        : null;
    const param = io
      ? (IO_PARAMS[io][paramIndex] ?? null)
      : paramAt(model, paramIndex);
    if (!param) {
      return;
    }
    if (!workingDoc && !(activePresetLoaded && connected)) {
      setSaveNotice({
        kind: 'error',
        text:
          'This preset is read-only. Open a User preset from the pedal, or ' +
          'import/create an offline preset, then enable editing.',
      });
      return;
    }
    pushHistory('the parameter edit');
    if (workingDoc) {
      if (io) {
        setImportedIoParam(
          workingDoc,
          io,
          param.n,
          param.k === 'bool' ? value === 1 : value,
        );
      } else {
        // Only processing blocks carry snapshot params.
        const snapshotIndex = structure?.currentSnapshot ?? 0;
        if (
          hasImportedSnapshotParam(
            workingDoc,
            snapshotIndex,
            block - 1,
            param.n,
          )
        ) {
          setImportedSnapshotParam(
            workingDoc,
            snapshotIndex,
            block - 1,
            param.n,
            value,
          );
        }
        setImportedParam(workingDoc, block - 1, param.n, value);
      }
      setWorkingDoc({ ...workingDoc });
    } else if (activePresetLoaded && connected) {
      const connection = connectionRef.current;
      if (connection) {
        const ioLabel = io === 'input' ? 'Input' : io === 'output' ? 'Output' : null;
        // The pedal addresses the output by its last raw chain index.
        const rawBlock =
          io === 'output'
            ? (structure ? structure.chain.length - 1 : 1)
            : block;
        queueLiveWrite(
          `${block}:${paramIndex}`,
          `${ioLabel ?? model?.display ?? 'Block'} · ${param.n} = ${value} (live, not stored)`,
          () =>
            param.k === 'bool'
              ? writeParamBool(
                  connection,
                  { block: rawBlock, param: paramIndex, value: value === 1 },
                  reportProgress,
                )
              : writeParam(
                  connection,
                  { block: rawBlock, param: paramIndex, value },
                  reportProgress,
                ),
        );
      } else {
        // Not armed: keep the change in the page and let Save apply it after
        // the user enables writing.
        setPendingParams((current) => ({
          ...current,
          [`${block}:${paramIndex}`]: {
            block,
            param: paramIndex,
            value,
            label: `${model?.display ?? 'Block'} · ${param.n} = ${value}`,
          },
        }));
      }
    } else {
      setSaveNotice({
        kind: 'error',
        text:
          'This preset is read-only. Open a User preset from the pedal, or ' +
          'import/create an offline preset, then enable editing.',
      });
      return;
    }
    applyLocalParam(block, paramIndex, value);
    // A bundled factory body is edited in the working copy only: the factory
    // slot never becomes a local document (that would not persist or reopen).
    // The User copy is what commits the edits.
    if (workingDoc && workingSlot && workingSlot.setlist === 1) {
      const key = localKey(workingSlot.setlist, workingSlot.slot);
      setLocalDocs((current) => ({
        ...current,
        [key]: clonePreset(workingDoc),
      }));
      markSlotDirty(key);
    } else {
      setDirty(true);
    }
    appendLog(
      `Draft: ${model?.display ?? 'block'} · ${param.n} = ${value} (not written).`,
    );
  }

  /**
   * Categories already used by the other blocks. Amp, Cab, Vol, Wah,
   * Send/Return and Looper are single-role blocks, so a second one is
   * refused before anything is written.
   */
  function usedModelCategories(skipSlot: number | null): Set<string> {
    const used = new Set<string>();
    for (const item of structure?.chain ?? []) {
      if (item.kind !== 'block' && item.kind !== 'looper') {
        continue;
      }
      if (skipSlot !== null && item.slot === skipSlot) {
        continue;
      }
      const category = modelById(item.modelId)?.category;
      if (category) {
        used.add(category);
      }
    }
    return used;
  }

  /**
   * Turn the preset read from the pedal into an editable offline copy.
   *
   * A device body is not a `.pgp` document, so this rebuilds one from the
   * structure the editor already shows. The copy stays in the browser: it can
   * be edited and exported as `.pgp`, but this build cannot write a preset
   * body back to the pedal.
   */
  function createEditableCopy(): { doc: EditPreset; slot: number } | null {
    if (!structure) {
      return null;
    }
    if (workingDoc) {
      return {
        doc: workingDoc,
        slot: workingSlot?.slot ?? structure.preset.slot ?? 0,
      };
    }

    const sourceSlot =
      structure.preset.setlist === 1 ? structure.preset.slot : null;
    const slotIsFree = (slot: number) =>
      !(localKey(1, slot) in localDocs) &&
      !setlists[1]?.find((entry) => entry.slot === slot)?.name;
    const slot =
      sourceSlot !== null &&
      !dirtySlots[localKey(1, sourceSlot)] &&
      !localDocs[localKey(1, sourceSlot)]
        ? sourceSlot
        : ((setlists[1] ?? []).find((entry) => slotIsFree(entry.slot))
            ?.slot ?? sourceSlot ?? 0);
    const doc = structureToEditPreset(structure, 1, slot);
    setWorkingDoc(doc);
    setWorkingSlot({ setlist: 1, slot });
    setActiveSetlist(1);
    setLoaded({ setlist: 1, slot });
    setPresetSource(`${SETLIST_LABELS[1]} ${slotLabel(slot)} · editable copy`);
    setLocalDocs((current) => ({
      ...current,
      [localKey(1, slot)]: clonePreset(doc),
    }));
    markSlotDirty(localKey(1, slot));
    setDirty(true);
    setActivePresetLoaded(false);
    setPendingParams({});
    setPendingModels({});
    setSaveNotice({
      kind: 'info',
      text:
        'Editable offline copy created. Model and parameter changes stay in ' +
        'the browser and export as .pgp; this build cannot write a preset ' +
        'body back to the pedal.',
    });
    appendLog(
      `Created an editable copy of "${doc.name || 'unnamed'}" at User ` +
        `${slotLabel(slot)} (offline draft, not written to the pedal).`,
    );
    return { doc, slot };
  }

  /**
   * Load a catalog model into the selected block.
   *
   * On the pedal's active preset the change is a draft: the in-memory
   * structure updates immediately and Save sends operation 40 (load the model,
   * defaults included) followed by operation 71 (store the active preset).
   * Offline documents are edited in JSON directly. With no editable target (a
   * slot read, or no pedal) the first model change asks to rebuild an editable
   * copy, as before.
   *
   * Operation 40 is unit-tested offline but not yet validated on hardware in
   * this repository, and an empty-slot add is the least proven case: the pedal
   * may reject it, which Save then reports.
   */
  function changeModel(index: number | null, model: CatalogModel): void {
    if (index === null || !structure) {
      return;
    }
    const block = index;
    const entry = structure.chain.find((item) => item.slot === block + 1);
    const current =
      entry && (entry.kind === 'block' || entry.kind === 'looper')
        ? modelById(entry.modelId)
        : null;
    if (!canSwapModel(current, model, usedModelCategories(block + 1))) {
      setSaveNotice({
        kind: 'error',
        text: `${model.display} (${model.category ?? 'model'}) cannot go in this slot.`,
      });
      return;
    }

    // Connected and armed: op 40 changes the pedal's edit buffer immediately.
    // Save (op 71) is what stores it, exactly like the official editor.
    if (!workingDoc && connected && activePresetLoaded) {
      const wireId = wireIdOf(model);
      if (wireId === null) {
        setSaveNotice({
          kind: 'error',
          text: `${model.display} has no on-wire id; it cannot be sent to the pedal.`,
        });
        return;
      }
      const rawBlock = block + 1;
      const noSnapshotBypass =
        entry && entry.kind === 'block' ? entry.noSnapshotBypass : false;
      const connection = connectionRef.current;
      pushHistory('the model change');
      // The old model's parameter drafts refer to different parameters.
      setPendingParams((queued) => {
        const next = { ...queued };
        for (const key of Object.keys(next)) {
          if (key.startsWith(`${rawBlock}:`)) {
            delete next[key];
          }
        }
        return next;
      });
      applyLocalModel(block, model);
      setDirty(true);
      setSaveNotice(null);
      if (connection) {
        setWriting(true);
        queueLiveWrite(
          `model:${rawBlock}`,
          `block ${rawBlock} → ${model.display}`,
          () =>
            writeModel(
              connection,
              { block: rawBlock, wireId, noSnapshotBypass },
              reportProgress,
            ),
        );
      }
      appendLog(
        `Live: block ${rawBlock} → ${model.display} (${model.name}); ` +
          'applied to the pedal, press Save to store it.',
      );
      return;
    }

    // Pedal draft: queue op 40 and update the structure the panel shows.
    if (!workingDoc && connected && activePresetLoaded) {
      const wireId = wireIdOf(model);
      if (wireId === null) {
        setSaveNotice({
          kind: 'error',
          text: `${model.display} has no on-wire id; it cannot be sent to the pedal.`,
        });
        return;
      }
      const rawBlock = block + 1;
      const noSnapshotBypass =
        entry && entry.kind === 'block' ? entry.noSnapshotBypass : false;
      pushHistory('the model change');
      setPendingModels((queued) => ({
        ...queued,
        [String(rawBlock)]: {
          block: rawBlock,
          modelId: wireId,
          noSnapshotBypass,
          label: `block ${rawBlock} → ${model.display}`,
        },
      }));
      // The old model's parameter drafts refer to different parameters.
      setPendingParams((queued) => {
        const next = { ...queued };
        for (const key of Object.keys(next)) {
          if (key.startsWith(`${rawBlock}:`)) {
            delete next[key];
          }
        }
        return next;
      });
      applyLocalModel(block, model);
      setDirty(true);
      setSaveNotice(null);
      appendLog(
        `Draft: block ${rawBlock} → ${model.display} (${model.name}); ` +
          'Save sends operation 40 then stores the preset. Not written yet.',
      );
      return;
    }

    const created = workingDoc ? null : createEditableCopy();
    if (!workingDoc && !created) {
      return;
    }
    const doc = created?.doc ?? workingDoc;
    if (!doc) {
      return;
    }
    pushHistory('the model change');
    setImportedModel(doc, block, model);
    const next = { ...doc };
    setWorkingDoc(next);
    setStructure(toneToStructure(next));
    const slot = created?.slot ?? workingSlot?.slot ?? null;
    if (slot !== null && (created || workingSlot?.setlist !== 0)) {
      const key = localKey(1, slot);
      setLocalDocs((currentDocs) => ({
        ...currentDocs,
        [key]: clonePreset(next),
      }));
      markSlotDirty(key);
    } else {
      setDirty(true);
    }
    setSaveNotice(
      created
        ? {
            kind: 'info',
            text:
              `${model.display} loaded on the editable offline copy. ` +
              'Export .pgp to keep it; this build cannot write a preset body ' +
              'back to the pedal.',
          }
        : null,
    );
    appendLog(
      `Draft: block ${block + 1} → ${model.display} (${model.name}), ` +
        'vendor defaults, not written to the pedal.',
    );
  }

  /** Reorder blocks in an offline preset or live on the pedal (op 21). */
  function moveBlock(from: number, to: number): void {
    if (from === to) {
      return;
    }
    if (!workingDoc) {
      if (!featureMove) {
        setSaveNotice({
          kind: 'error',
          text:
            'Effect displacement is a Feature in Deployment. Enable it in ' +
            'Developer tools before reordering the chain on the pedal.',
        });
        return;
      }
      if (!connected || !activePresetLoaded || !connectionRef.current) {
        setSaveNotice({
          kind: 'error',
          text:
            'Read the active preset from the pedal before reordering blocks.',
        });
        return;
      }
      if (writing || busy) {
        return;
      }
      void moveBlockOnPedal(from, to);
      return;
    }
    pushHistory('the block move');
    moveImportedBlock(workingDoc, from, to);
    const next = { ...workingDoc };
    setWorkingDoc(next);
    setStructure(toneToStructure(next));
    // Keep the inspector on the effect that moved, so a follow-up move acts on
    // the same block instead of the slot it used to occupy.
    setMoveFocus({ index: to, token: ++moveFocusTokenRef.current });
    // Stored in the User library only; a factory body stays a working copy.
    if (workingSlot?.setlist === 1) {
      const key = localKey(workingSlot.setlist, workingSlot.slot);
      setLocalDocs((currentDocs) => ({
        ...currentDocs,
        [key]: clonePreset(next),
      }));
      markSlotDirty(key);
    } else {
      setDirty(true);
    }
    setSaveNotice(null);
    appendLog(
      `Draft: moved block ${from + 1} to ${to + 1} (not written to the pedal).`,
    );
  }

  /**
   * Reorder the active preset's chain on the pedal (operation 21).
   *
   * The upload is a whole-chain write, so the blob must come from a fresh
   * object-22 read: any earlier copy would overwrite parameter changes made
   * live. The Rust domain layer splices the chain, the per-snapshot enables
   * and the footswitch targets, then the pedal applies the result.
   */
  async function moveBlockOnPedal(from: number, to: number): Promise<void> {
    const connection = connectionRef.current;
    if (!connection) {
      return;
    }
    setUsbError(null);
    setSaveNotice(null);
    await runPedalOperation(async () => {
      try {
        appendLog(
          "Move: reading the pedal's current edit buffer before the chain upload…",
        );
        const result = await readActivePreset(connection, reportProgress);
        const moved = moveChainEntry(result.blob, from + 1, to + 1);
        reportProgress(
          `Uploading the reordered chain: block ${from + 1} → ${to + 1}…`,
        );
        const sent = await writeChain(
          connection,
          { blob: moved },
          reportProgress,
        );
        appendLog(
          `Live: moved block ${from + 1} to ${to + 1} with operation 21 ` +
            `(${sent.attempts} attempt(s)); applied to the pedal, not stored.`,
        );
        setDirty(true);
        // Operation 21 keeps settling after the last frame. Give the pedal a
        // moment, then re-read; a slow host can miss one refresh and make the
        // next move look broken.
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 300);
        });
        let refresh = await loadActivePreset(
          connection,
          'Refreshing after the chain move…',
          { keepDirty: true },
        );
        if (!refresh.ok) {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 600);
          });
          refresh = await loadActivePreset(
            connection,
            'Retrying the refresh after the chain move…',
            { keepDirty: true },
          );
        }
        if (!refresh.ok) {
          setSaveNotice({
            kind: 'info',
            text:
              `Block moved from ${from + 1} to ${to + 1} on the pedal, but ` +
              'the editor could not re-read it. Use Read active preset ' +
              'before making another change.',
          });
          return;
        }
        // Follow the moved effect so the inspector shows the right block and a
        // second move starts from the new position.
        setMoveFocus({ index: to, token: ++moveFocusTokenRef.current });
        setSaveNotice({
          kind: 'info',
          text:
            `Block moved from ${from + 1} to ${to + 1} on the pedal. ` +
            'The change is live but not stored: press Save to keep it.',
        });
      } catch (error) {
        const message = errorMessage(error);
        setUsbError(message);
        setSaveNotice({ kind: 'error', text: `Chain move failed: ${message}` });
        appendLog(`ERROR chain move: ${message}`);
        console.error('[POD Go] chain move failed', error);
      }
    });
  }

  /**
   * Remove one effect from the active preset (operations 28 then 78).
   *
   * The official editor sends the pair and the pedal then reports the slot as
   * empty; the page re-reads the active preset so the chain (and the snapshot
   * enables) match the pedal again.
   */
  async function removeActiveBlock(block: number): Promise<void> {
    const connection = connectionRef.current;
    if (!connection || !activePresetLoaded || workingDoc) {
      return;
    }
    if (writing || busy) {
      return;
    }
    const raw = block + 1;

    setUsbError(null);
    setSaveNotice(null);
    await runPedalOperation(async () => {
      try {
        reportProgress(`Removing the effect in block ${raw}…`);
        const removed = await removeEffect(
          connection,
          { block: raw },
          reportProgress,
        );
        appendLog(
          `Live: removed block ${raw} with operations 28+78 ` +
            `(${removed.attempts} attempt(s)); applied to the pedal, not stored.`,
        );
        setDirty(true);
        await loadActivePreset(
          connection,
          'Refreshing after removing the effect…',
          { keepDirty: true },
        );
        setSaveNotice({
          kind: 'info',
          text:
            `Effect in block ${raw} removed from the pedal. ` +
            'The change is live but not stored: press Save to keep it.',
        });
      } catch (error) {
        const message = errorMessage(error);
        setUsbError(message);
        setSaveNotice({
          kind: 'error',
          text: `Remove effect failed: ${message}`,
        });
        appendLog(`ERROR remove effect: ${message}`);
        console.error('[POD Go] remove effect failed', error);
      }
    });
  }

  /**
   * Remove one effect from the selected block.
   *
   * Single entry point for the right-click **Remove**, the **Delete** key and
   * the **None** model tile. It edits an offline/imported document in JSON
   * directly; on a connected pedal it removes the effect in the edit buffer
   * (operations 28 then 78); with no editable copy yet it builds one first so
   * the change is kept and can be saved or exported.
   */
  function removeBlock(index: number): void {
    if (!structure) {
      return;
    }
    const entry = structure.chain.find((item) => item.slot === index + 1);
    if (!entry || (entry.kind !== 'block' && entry.kind !== 'looper')) {
      setSaveNotice({
        kind: 'error',
        text:
          'Remove works on an amp, effect or looper block. Input and Output ' +
          'are fixed stages.',
      });
      return;
    }
    if (workingDoc) {
      // Offline / imported document: edit the JSON. One entry point for the
      // shared draft, history and dirty-slot bookkeeping.
      removeBlockOffline(index);
      return;
    }
    if (connected && activePresetLoaded) {
      // Live pedal path: suppress in the edit buffer (ops 28 + 78).
      void removeActiveBlock(index);
      return;
    }
    // A pedal-read preset without an editable copy: build the copy first,
    // then remove in the new document.
    const created = createEditableCopy();
    if (!created) {
      return;
    }
    removeBlockOffline(index);
  }

  /** Edit an offline/imported document to drop one block, keeping history. */
  function removeBlockOffline(block: number): void {
    const doc = workingDoc;
    if (!doc) {
      return;
    }
    pushHistory('the block removal');
    removeImportedBlock(doc, block);
    const next = { ...doc };
    setWorkingDoc(next);
    setStructure(toneToStructure(next));
    // Stored in the User library only; a factory body stays a working copy.
    if (workingSlot?.setlist === 1) {
      const key = localKey(workingSlot.setlist, workingSlot.slot);
      setLocalDocs((currentDocs) => ({
        ...currentDocs,
        [key]: clonePreset(next),
      }));
      markSlotDirty(key);
    } else {
      setDirty(true);
    }
    setSaveNotice(null);
    appendLog(
      `Draft: removed block ${block + 1}; the change is offline and exports ` +
        'as .pgp.',
    );
  }

  /** Copy one amp/effect block for pasting into another preset. */
  function copyBlockAt(index: number): void {
    if (!structure) {
      return;
    }
    const entry = structure.chain.find((item) => item.slot === index + 1);
    if (!entry || (entry.kind !== 'block' && entry.kind !== 'looper')) {
      setSaveNotice({
        kind: 'error',
        text:
          'Copy works on an amp, effect or looper block. Input and Output ' +
          'are fixed stages.',
      });
      return;
    }
    const model = modelById(entry.modelId);
    if (!model) {
      setSaveNotice({
        kind: 'error',
        text: 'This block has no catalog model, so its effect cannot be copied.',
      });
      return;
    }
    setBlockClipboard({ model, params: [...entry.params] });
    setSaveNotice({
      kind: 'info',
      text:
        `Copied ${model.display}. Select a block and use Paste effect, or ` +
        'press Ctrl+V (Cmd+V on a Mac).',
    });
    appendLog(
      `Copied ${model.display} from block ${index + 1} to the effect clipboard.`,
    );
  }

  /** Ctrl/Cmd+C entry point; the effect menu passes an explicit index. */
  function copySelectedBlock(): void {
    if (selectedBlock === null) {
      setSaveNotice({
        kind: 'info',
        text: 'Select an amp or effect block to copy, then press Ctrl+C (Cmd+C on a Mac).',
      });
      return;
    }
    copyBlockAt(selectedBlock);
  }

  /**
   * Paste the effect clipboard into one processing slot.
   *
   * The model and its parameter values are copied; bypass state and snapshot
   * assignments stay with the destination block, because they belong to the
   * preset rather than to the effect. Offline the change edits the JSON
   * document; on the active pedal preset it queues operation 40 plus the
   * parameter drafts (op 30), which Save applies before storing the preset.
   */
  function pasteBlockAt(block: number): void {
    const clip = blockClipboard;
    if (!clip) {
      setSaveNotice({
        kind: 'info',
        text: 'The effect clipboard is empty. Select an effect and copy it first.',
      });
      return;
    }
    if (!structure) {
      return;
    }
    const entry = structure.chain.find((item) => item.slot === block + 1);
    if (
      !entry ||
      (entry.kind !== 'block' &&
        entry.kind !== 'looper' &&
        entry.kind !== 'empty')
    ) {
      setSaveNotice({
        kind: 'error',
        text:
          'Paste needs an amp or effect slot. Input and Output are fixed ' +
          'stages.',
      });
      return;
    }
    const current =
      entry.kind === 'block' || entry.kind === 'looper'
        ? modelById(entry.modelId)
        : null;
    if (!canSwapModel(current, clip.model, usedModelCategories(block + 1))) {
      setSaveNotice({
        kind: 'error',
        text: `${clip.model.display} (${clip.model.category ?? 'model'}) cannot go in this slot.`,
      });
      return;
    }
    const rawBlock = block + 1;

    // Connected and armed: op 40 loads the model, then op 30 applies each
    // copied value, all on the live queue. Save (op 71) stores the result.
    if (
      !workingDoc &&
      connected &&
      activePresetLoaded &&
      connectionRef.current
    ) {
      const connection = connectionRef.current;
      const wireId = wireIdOf(clip.model);
      if (wireId === null) {
        setSaveNotice({
          kind: 'error',
          text: `${clip.model.display} has no on-wire id; it cannot be sent to the pedal.`,
        });
        return;
      }
      const noSnapshotBypass =
        entry.kind === 'block' ? entry.noSnapshotBypass : false;
      pushHistory('the effect paste');
      setPendingParams((queued) => {
        const next = { ...queued };
        for (const key of Object.keys(next)) {
          if (key.startsWith(`${rawBlock}:`)) {
            delete next[key];
          }
        }
        return next;
      });
      applyLocalModel(block, clip.model);
      setDirty(true);
      setSaveNotice(null);
      setWriting(true);
      queueLiveWrite(
        `model:${rawBlock}`,
        `block ${rawBlock} → ${clip.model.display}`,
        () =>
          writeModel(
            connection,
            { block: rawBlock, wireId, noSnapshotBypass },
            reportProgress,
          ),
      );
      // Parameters are queued after the model and coalesced per parameter, so
      // the pedal sees op 40 first and then the copied values.
      clip.model.params.forEach((param, index) => {
        const value = clip.params[index];
        if (typeof value !== 'number') {
          return;
        }
        applyLocalParam(rawBlock, index, value);
        queueLiveWrite(
          `${rawBlock}:${index}`,
          `${clip.model.display} · ${param.n} = ${value} (live, not stored)`,
          () =>
            writeParam(
              connection,
              { block: rawBlock, param: index, value },
              reportProgress,
            ),
        );
      });
      appendLog(
        `Live: pasted ${clip.model.display} into block ${rawBlock} ` +
          '(op 40 + copied parameters); applied to the pedal, press Save to store it.',
      );
      return;
    }

    // Pedal draft: op 40 loads the model, then op 30 applies each value.
    if (!workingDoc && connected && activePresetLoaded) {
      const wireId = wireIdOf(clip.model);
      if (wireId === null) {
        setSaveNotice({
          kind: 'error',
          text: `${clip.model.display} has no on-wire id; it cannot be sent to the pedal.`,
        });
        return;
      }
      const noSnapshotBypass =
        entry.kind === 'block' ? entry.noSnapshotBypass : false;
      pushHistory('the effect paste');
      setPendingModels((queued) => ({
        ...queued,
        [String(rawBlock)]: {
          block: rawBlock,
          modelId: wireId,
          noSnapshotBypass,
          label: `block ${rawBlock} → ${clip.model.display}`,
        },
      }));
      setPendingParams((queued) => {
        const next = { ...queued };
        for (const key of Object.keys(next)) {
          if (key.startsWith(`${rawBlock}:`)) {
            delete next[key];
          }
        }
        clip.model.params.forEach((param, index) => {
          const value = clip.params[index];
          if (typeof value !== 'number') {
            return;
          }
          next[`${rawBlock}:${index}`] = {
            block: rawBlock,
            param: index,
            value,
            label: `${clip.model.display} · ${param.n} = ${value}`,
          };
        });
        return next;
      });
      applyLocalModel(block, clip.model);
      clip.model.params.forEach((_param, index) => {
        const value = clip.params[index];
        if (typeof value === 'number') {
          applyLocalParam(rawBlock, index, value);
        }
      });
      setDirty(true);
      setSaveNotice({
        kind: 'info',
        text:
          `Pasted ${clip.model.display} into block ${rawBlock}. Save sends ` +
          'operation 40, then the copied parameter drafts (op 30), then stores the preset.',
      });
      appendLog(
        `Draft: pasted ${clip.model.display} into block ${rawBlock} ` +
          '(op 40 + copied parameters, not written yet).',
      );
      return;
    }

    // Offline document (or a pedal read-only preset converted on request).
    const created = workingDoc ? null : createEditableCopy();
    if (!workingDoc && !created) {
      return;
    }
    const doc = created?.doc ?? workingDoc;
    if (!doc) {
      return;
    }
    if (created) {
      // Undo should keep the new editable copy and only revert the paste.
      historyRef.current = { past: [], future: [] };
      pushSnapshot({
        structure: toneToStructure(created.doc),
        workingDoc: clonePreset(created.doc),
        workingSlot: { setlist: 1, slot: created.slot },
        pendingParams: {},
        pendingModels: {},
        dirty: true,
        localDoc: clonePreset(created.doc),
        localDocKey: localKey(1, created.slot),
        slotDirty: true,
        label: 'the effect paste',
      });
    } else {
      pushHistory('the effect paste');
    }
    setImportedModel(doc, block, clip.model);
    clip.model.params.forEach((param, index) => {
      const value = clip.params[index];
      if (typeof value === 'number' || typeof value === 'boolean') {
        setImportedParam(doc, block, param.n, value);
      }
    });
    const next = { ...doc };
    setWorkingDoc(next);
    setStructure(toneToStructure(next));
    const slot = created?.slot ?? workingSlot?.slot ?? null;
    if (slot !== null && (created || workingSlot?.setlist !== 0)) {
      const key = localKey(1, slot);
      setLocalDocs((currentDocs) => ({
        ...currentDocs,
        [key]: clonePreset(next),
      }));
      markSlotDirty(key);
    } else {
      setDirty(true);
    }
    setSaveNotice({
      kind: 'info',
      text:
        `Pasted ${clip.model.display} into block ${rawBlock} (draft, not ` +
        'written to the pedal). Ctrl+Z undoes it.',
    });
    appendLog(
      `Draft: pasted ${clip.model.display} into block ${rawBlock} ` +
        '(offline JSON, not written to the pedal).',
    );
  }

  /** Ctrl/Cmd+V entry point; the effect menu passes an explicit index. */
  function pasteSelectedBlock(): void {
    if (!blockClipboard) {
      setSaveNotice({
        kind: 'info',
        text: 'The effect clipboard is empty. Select an effect and press Ctrl+C (Cmd+C on a Mac) first.',
      });
      return;
    }
    if (selectedBlock === null) {
      setSaveNotice({
        kind: 'info',
        text: 'Select an amp or effect slot, then press Ctrl+V to paste.',
      });
      return;
    }
    pasteBlockAt(selectedBlock);
  }

  /**
   * Commit a snapshot-only change to the working copy.
   *
   * Snapshot selection and labels live in the same JSON document as the rest
   * of the preset, so they follow the normal draft contract: the working copy
   * and the local library are updated, Save writes them to the pedal and
   * Export writes them to a `.pgp`.
   */
  function commitSnapshotDraft(
    changed: (doc: EditPreset) => void,
    message: string,
    historyLabel = 'the snapshot edit',
    draft?: { doc: EditPreset; setlist: SetlistKind; slot: number },
  ): void {
    const doc = draft?.doc ?? workingDoc;
    if (!doc) {
      return;
    }
    pushHistory(historyLabel);
    changed(doc);
    const next = { ...doc };
    setWorkingDoc(next);
    setStructure(toneToStructure(next));
    const slot = draft
      ? { setlist: draft.setlist, slot: draft.slot }
      : workingSlot;
    if (slot && slot.setlist === 1) {
      const key = localKey(slot.setlist, slot.slot);
      setLocalDocs((currentDocs) => ({
        ...currentDocs,
        [key]: clonePreset(next),
      }));
      markSlotDirty(key);
    } else {
      setDirty(true);
    }
    setSaveNotice(null);
    appendLog(message);
  }

  /**
   * Select one snapshot.
   *
   * Connected, the pedal is recalled with operation 88 (captured from POD Go
   * Edit in `podgo-snapshots.pcapng`): the sound changes at once, the page
   * shows the values that snapshot recalls, and Save (op 71) stores the pedal
   * state that now includes that snapshot as the active one. Offline, the
   * draft document records the selection.
   */
  function selectSnapshot(index: number): void {
    if (structure?.currentSnapshot === index) {
      return;
    }
    const connection = connectionRef.current;
    if (
      !workingDoc &&
      connected &&
      activePresetLoaded &&
      connection &&
      structure
    ) {
      const label = structure.snapshots[index]?.name || `SNAPSHOT ${index + 1}`;
      if (structure.currentSnapshot !== null) {
        pushHistory('the snapshot change');
      }
      setStructure((current) =>
        current ? { ...current, currentSnapshot: index } : current,
      );
      setDirty(true);
      setSaveNotice(null);
      queueLiveWrite(
        `snapshot:select`,
        `snapshot ${index + 1} (${label})`,
        async () => {
          await recallSnapshot(connection, index, reportProgress);
          // The recall changes several parameter values at once; re-read the
          // edit buffer so the inspector matches the pedal immediately.
          schedulePedalRefresh(`snapshot ${index + 1} recalled`);
        },
      );
      appendLog(
        `Live: recalled snapshot ${index + 1} (${label}) with operation 88; ` +
          'the pedal now plays it, press Save to store it.',
      );
      return;
    }
    if (!workingDoc) {
      setSaveNotice({
        kind: 'info',
        text:
          `Snapshot ${index + 1} is selected in the editor. The pedal keeps ` +
          'its own snapshot: switch it on the pedal. Changing it here is not ' +
          'sent.',
      });
      setStructure((current) =>
        current ? { ...current, currentSnapshot: index } : current,
      );
      return;
    }
    commitSnapshotDraft(
      (doc) => setImportedSnapshot(doc, index),
      `Draft: active snapshot set to ${index + 1} (not written to the pedal).`,
      'the snapshot change',
    );
  }

  /**
   * Rename one snapshot (10 printable ASCII chars).
   *
   * Connected, the label is applied on the pedal immediately with operation
   * 89 (captured: status 0, then the `105:43` notification echoing the name),
   * and the preset is marked dirty so Save (op 71) stores it in the setlist.
   * Offline, only the draft document changes.
   */
  function renameSnapshot(index: number, name: string): void {
    const connection = connectionRef.current;
    if (
      !workingDoc &&
      connected &&
      activePresetLoaded &&
      connection &&
      structure
    ) {
      const error = validateSnapshotName(name);
      if (error) {
        setSaveNotice({ kind: 'error', text: error });
        return;
      }
      pushHistory('the snapshot rename');
      setStructure((current) =>
        current
          ? {
              ...current,
              snapshots: current.snapshots.map((snapshot, snapshotIndex) =>
                snapshotIndex === index ? { ...snapshot, name } : snapshot,
              ),
            }
          : current,
      );
      setDirty(true);
      setSaveNotice(null);
      queueLiveWrite(`snapshot:name`, `snapshot ${index + 1} name`, () =>
        renameSnapshotOnPedal(connection, { index, name }, reportProgress),
      );
      appendLog(
        name
          ? `Live: snapshot ${index + 1} renamed to "${name}" with operation 89; ` +
            'press Save to store it.'
          : `Live: snapshot ${index + 1} custom label cleared with operation 89; ` +
            'press Save to store it.',
      );
      return;
    }
    if (!workingDoc) {
      setSaveNotice({
        kind: 'info',
        text:
          'Snapshot names can be edited on an offline copy. The pedal keeps ' +
          `snapshot ${index + 1} as it is.`,
      });
      return;
    }
    const error = validateSnapshotName(name);
    if (error) {
      setSaveNotice({ kind: 'error', text: error });
      return;
    }
    commitSnapshotDraft(
      (doc) => setImportedSnapshotName(doc, index, name),
      name
        ? `Draft: snapshot ${index + 1} renamed to "${name}" (not written).`
        : `Draft: snapshot ${index + 1} name cleared (not written).`,
      'the snapshot rename',
    );
  }

  /**
   * Assign or remove the Snapshots controller on one parameter.
   *
   * The value currently displayed becomes the starting value in all four
   * snapshots. A parameter already driven by an EXP pedal or footswitch cannot
   * be converted here: doing so would delete that assignment.
   */
  function toggleSnapshotParam(
    block: number,
    paramIndex: number,
    assigned: boolean,
  ): void {
    if (!structure) {
      return;
    }
    const entry = structure.chain.find((item) => item.slot === block + 1);
    const model =
      entry && (entry.kind === 'block' || entry.kind === 'looper')
        ? modelById(entry.modelId)
        : null;
    const param = paramAt(model, paramIndex);
    if (!entry || !param || !('params' in entry)) {
      return;
    }
    const existing = structure.controllers.find(
      (controller) =>
        controller.block === block && controller.paramIndex === paramIndex,
    );
    if (
      assigned &&
      existing &&
      !isSnapshotController(existing.controller) &&
      !workingDoc
    ) {
      setSaveNotice({
        kind: 'error',
        text:
          `${param.n} already has a controller assignment. Choose None in ` +
          'POD Go Edit first; this editor will not overwrite it silently.',
      });
      return;
    }
    const current = entry.params[paramIndex];
    const value = typeof current === 'boolean' ? current : (current ?? 0);

    // Connected: op 37 makes the pedal store one value per snapshot from now
    // on (captured: status 0 then an op-34 controller notification). Save
    // (op 71) stores the assignment with the preset.
    const connection = connectionRef.current;
    if (
      !workingDoc &&
      connected &&
      activePresetLoaded &&
      connection
    ) {
      if (!assigned) {
        setSaveNotice({
          kind: 'info',
          text:
            `${param.n} keeps its Snapshots controller on the pedal. ` +
            'Use None to remove it: the page sends op 36.',
        });
        return;
      }
      pushHistory('the snapshot assignment');
      const controller = SNAPSHOT_CONTROLLER_WIRE;
      setStructure((currentStructure) => {
        if (!currentStructure) {
          return currentStructure;
        }
        const controllers = [
          ...(currentStructure.controllers ?? []).filter(
            (item) =>
              !(item.block === block && item.paramIndex === paramIndex),
          ),
          { block, controller, paramIndex, min: 0, max: 1 },
        ];
        const snapshots = currentStructure.snapshots.map((snapshot) => {
          const stored = (snapshot.controllers ?? []).filter(
            (item) =>
              !(item.block === block && item.paramIndex === paramIndex),
          );
          return {
            ...snapshot,
            controllers: [
              ...stored,
              { block, paramIndex, value, fsEnabled: false },
            ],
          };
        });
        return { ...currentStructure, controllers, snapshots };
      });
      setDirty(true);
      setSaveNotice(null);
      queueLiveWrite(`snapshot:param:${block + 1}:${paramIndex}`, `${param.n} → Snapshots`, () =>
        assignSnapshotParam(
          connection,
          { block: block + 1, param: paramIndex, assigned: true },
          reportProgress,
        ),
      );
      appendLog(
        `Live: ${param.n} on block ${block + 1} now stores a value per ` +
          'snapshot (operation 37); press Save to store it.',
      );
      return;
    }

    if (!workingDoc) {
      setSaveNotice({
        kind: 'info',
        text:
          'Read the pedal\'s active preset first, then assign the Snapshots ' +
          'controller: the pedal needs the assignment to recall the values.',
      });
      return;
    }
    commitSnapshotDraft(
      (doc) =>
        setImportedSnapshotAssignment(
          doc,
          block,
          param.n,
          assigned,
          value,
        ),
      assigned
        ? `Draft: ${param.n} now stores a value per snapshot (starting at ${String(value)}).`
        : `Draft: ${param.n} no longer changes with snapshots.`,
      'the snapshot assignment',
    );
  }

  /**
   * Assign or remove a controller on one parameter.
   *
   * Snapshots uses {@link toggleSnapshotParam}: the live op-37 path, or the
   * offline four-snapshot document path. EXP and footswitch assignments are
   * capture-backed on the wire, and the FS1–FS8 / EXP Toe numbers are inferred
   * from the Line 6 convention, so treat those choices as unvalidated.
   */
  function setParamController(
    block: number,
    paramIndex: number,
    controller: number | null,
  ): void {
    if (!structure) {
      return;
    }
    const entry = structure.chain.find((item) => item.slot === block + 1);
    const model =
      entry && (entry.kind === 'block' || entry.kind === 'looper')
        ? modelById(entry.modelId)
        : null;
    const param = paramAt(model, paramIndex);
    if (!entry || !param || !('params' in entry)) {
      return;
    }

    const existing = structure.controllers.find(
      (item) => item.block === block && item.paramIndex === paramIndex,
    );

    if (controller !== null && isSnapshotController(controller)) {
      if (existing && !isSnapshotController(existing.controller)) {
        setSaveNotice({
          kind: 'error',
          text:
            `${param.n} already follows a controller (${controllerLabel(
              existing.controller,
            )}). Choose None first; this editor will not overwrite it silently.`,
        });
        return;
      }
      toggleSnapshotParam(block, paramIndex, true);
      return;
    }

    if (controller === null && !existing) {
      return;
    }
    const current = entry.params[paramIndex];
    const value = typeof current === 'boolean' ? current : (current ?? 0);

    // Connected pedal: op 37 assigns (controller != null) and op 36 removes.
    // The wire uses the same EXP/FS numbers as the document (`1`/`2`/`3..10`
    // and `12` for the toe switch); Snapshots is handled separately above with
    // its wire number 11. Capture-backed (2026-11-30) for EXP/Snapshots, not
    // yet hardware-validated for FS7/FS8 or EXP Toe.
    const connection = connectionRef.current;
    if (!workingDoc && connected && activePresetLoaded && connection) {
      pushHistory('the controller assignment');
      setStructure((currentStructure) => {
        if (!currentStructure) {
          return currentStructure;
        }
        const stripped = (currentStructure.controllers ?? []).filter(
          (item) => !(item.block === block && item.paramIndex === paramIndex),
        );
        const controllers =
          controller === null
            ? stripped
            : [
                ...stripped,
                {
                  block,
                  controller,
                  paramIndex,
                  min: 0,
                  max: 1,
                },
              ];
        return { ...currentStructure, controllers };
      });
      setDirty(true);
      setSaveNotice(null);
      // A sweep still waiting for this parameter would be re-sent after the
      // remove, which re-assigns the controller on the pedal. Drop it; a new
      // assignment starts from the full sweep anyway.
      liveQueueRef.current.delete(
        `controller-range:${block + 1}:${paramIndex}`,
      );
      // Keep assign and remove as separate queue entries: coalescing them by
      // block/param would drop the assign when both are queued before the
      // first one drains (the pedal then sees only the remove).
      const action = controller === null ? 'remove' : 'assign';
      queueLiveWrite(
        `controller:${block + 1}:${paramIndex}:${action}`,
        controller === null
          ? `${param.n} no longer follows a controller`
          : `${param.n} → ${controllerLabel(controller)}`,
        () =>
          controller === null
            ? removeController(
                connection,
                { block: block + 1, param: paramIndex },
                reportProgress,
              )
            : assignParamController(
                connection,
                {
                  block: block + 1,
                  param: paramIndex,
                  controller,
                  assigned: true,
                },
                reportProgress,
              ),
      );
      appendLog(
        controller === null
          ? `Live: removed ${param.n}'s controller on block ${block + 1} (operation 36); press Save to store it.`
          : `Live: ${param.n} on block ${block + 1} follows ${controllerLabel(
              controller,
            )} (operation 37); press Save to store it.`,
      );
      return;
    }

    if (!workingDoc) {
      setSaveNotice({
        kind: 'info',
        text:
          controller === null
            ? 'Read the active preset from the pedal first (or open an offline copy) to remove a controller.'
            : `${controllerLabel(controller)} assignment needs the active preset loaded on the pedal, or an offline copy.`,
      });
      return;
    }

    commitSnapshotDraft(
      (doc) => {
        // Replacing a Snapshots assignment must also drop the per-snapshot
        // values; otherwise the document keeps values no controller recalls.
        if (existing && isSnapshotController(existing.controller)) {
          setImportedSnapshotAssignment(doc, block, param.n, false, value);
        }
        setImportedControllerAssignment(doc, block, param.n, controller);
      },
      controller === null
        ? `Draft: ${param.n} no longer has a controller.`
        : `Draft: ${param.n} → ${controllerLabel(controller)} (offline; FS numbers unverified).`,
      'the controller assignment',
    );
  }

  /**
   * Move the Min/Max sweep of an existing EXP or footswitch assignment.
   *
   * The manual (pp. 32–33) makes these controller *positions* (0–100 %), not
   * parameter units: Min is where the parameter lands with the pedal at heel
   * or the switch off, Max at toe or on. `min > max` reverses the sweep, which
   * the editor documents as a feature, so nothing is sorted here.
   *
   * Offline this edits the draft's `@min`/`@max` (exported as `.pgp`). On a
   * connected pedal it re-sends op 37 with keys `72`/`73`: the frame shape is
   * captured, the endpoints are not, so the write is ITM and flagged in the
   * log. The value is clamped to `0`…`1` either way.
   */
  function setParamRange(
    block: number,
    paramIndex: number,
    controller: number,
    min: number,
    max: number,
  ): void {
    if (!structure) {
      return;
    }
    const entry = structure.chain.find((item) => item.slot === block + 1);
    const model =
      entry && (entry.kind === 'block' || entry.kind === 'looper')
        ? modelById(entry.modelId)
        : null;
    const param = paramAt(model, paramIndex);
    const existing = structure.controllers.find(
      (item) => item.block === block && item.paramIndex === paramIndex,
    );
    if (!entry || !param || !('params' in entry) || !existing) {
      return;
    }
    // The row acted on a controller that is no longer the assignment (the
    // preset changed under it): drop the write rather than move a sweep that
    // belongs to another source.
    if (existing.controller !== controller) {
      return;
    }
    // Snapshots has no sweep: each snapshot stores its own value.
    if (isSnapshotController(existing.controller)) {
      return;
    }
    // EXP 1/2 (and the toe switch) write op 37 endpoints that no hardware test
    // has confirmed yet; they need Developer tools > EXP controller test. The
    // inspector hides their sliders too, so this is a guard, not the UI.
    if (
      (existing.controller === EXP_CONTROLLER_1 ||
        existing.controller === EXP_CONTROLLER_2 ||
        existing.controller === EXP_TOE_CONTROLLER) &&
      !featureExpController
    ) {
      return;
    }
    const clamp = (value: number) =>
      Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
    const nextMin = clamp(min);
    const nextMax = clamp(max);
    if (nextMin === existing.min && nextMax === existing.max) {
      return;
    }

    const connection = connectionRef.current;
    if (!workingDoc && connected && activePresetLoaded && connection) {
      pushHistory('the controller range');
      setStructure((currentStructure) => {
        if (!currentStructure) {
          return currentStructure;
        }
        const controllers = currentStructure.controllers.map((item) =>
          item.block === block && item.paramIndex === paramIndex
            ? { ...item, min: nextMin, max: nextMax }
            : item,
        );
        return { ...currentStructure, controllers };
      });
      setDirty(true);
      setSaveNotice(null);
      // Coalesce per parameter so a slider drag sends one write, not one per
      // input event; the latest request wins.
      queueLiveWrite(
        `controller-range:${block + 1}:${paramIndex}`,
        `${param.n} sweep ${Math.round(nextMin * 100)}–${Math.round(
          nextMax * 100,
        )}%`,
        () => {
          // The queue may have been waiting while the controller assignment
          // changed (the pedal write before this one takes a second): a sweep
          // sent after a removal would silently re-assign the controller.
          const live = structureRef.current?.controllers.find(
            (item) => item.block === block && item.paramIndex === paramIndex,
          );
          if (!live || live.controller !== existing.controller) {
            return Promise.resolve(null);
          }
          appendLog(
            `Live: ${param.n} on block ${block + 1} reaches ${Math.round(
              nextMin * 100,
            )}–${Math.round(nextMax * 100)}% with ${controllerLabel(
              existing.controller,
            )} (operation 37, endpoints not yet capture-confirmed); press Save to store it.`,
          );
          return writeControllerRange(
            connection,
            {
              block: block + 1,
              param: paramIndex,
              controller: existing.controller,
              min: nextMin,
              max: nextMax,
            },
            reportProgress,
          );
        },
      );
      return;
    }

    if (!workingDoc) {
      setSaveNotice({
        kind: 'info',
        text: 'Min/Max needs the active preset loaded on the pedal, or an offline copy.',
      });
      return;
    }

    commitSnapshotDraft(
      (doc) => {
        setImportedControllerRange(doc, block, param.n, nextMin, nextMax);
      },
      nextMax < nextMin
        ? `Draft: ${param.n} sweep reversed (${Math.round(
            nextMin * 100,
          )}–${Math.round(nextMax * 100)}%).`
        : `Draft: ${param.n} sweep ${Math.round(nextMin * 100)}–${Math.round(
            nextMax * 100,
          )}%.`,
      'the controller range',
    );
  }

  /**
   * Assign a block's bypass (on/off) to a footswitch, or remove it.
   *
   * The manual's "Bypass/Control > Bypass > Switch" setting, stored as the
   * block's `tone.footswitch` entry. On a connected preset this is a live write:
   * op 56 assigns, op 57 removes (captured 2026-12-04, not yet hardware-
   * validated). Offline it edits the JSON document, exportable as `.pgp`.
   * Multiple blocks may share a switch (manual "Merge"), so other blocks keep
   * their entries.
   */
  function setBypassSwitch(block: number, group: number | null): void {
    if (!structure) {
      return;
    }
    const entry = structure.chain.find((item) => item.slot === block + 1);
    if (!entry || entry.kind !== 'block') {
      return;
    }
    const model = modelById(entry.modelId);

    // Connected pedal: op 56 assigns the block to a switch group and op 57
    // removes it. Removal is a distinct command, captured from POD Go Edit on
    // 2026-12-04; it needs the group the block is currently on.
    const connection = connectionRef.current;
    if (
      !workingDoc &&
      connected &&
      activePresetLoaded &&
      connection
    ) {
      if (group === null) {
        const current = structure.footswitches.find(
          (item) => item.block === block + 1,
        );
        if (!current) {
          setSaveNotice({
            kind: 'info',
            text: `Block ${block + 1} is not assigned to a footswitch.`,
          });
          return;
        }
        pushHistory('the footswitch removal');
        setStructure((currentStructure) =>
          currentStructure
            ? {
                ...currentStructure,
                footswitches: currentStructure.footswitches.filter(
                  (item) => item.block !== block + 1,
                ),
              }
            : currentStructure,
        );
        setDirty(true);
        setSaveNotice(null);
        queueLiveWrite(
          `bypass:${block + 1}:remove`,
          `block ${block + 1} no longer toggles with ${footswitchSwitchLabel(
            current.group,
          )}`,
          () =>
            writeBypassRemove(
              connection,
              { block: block + 1, group: current.group },
              reportProgress,
            ),
        );
        appendLog(
          `Live: block ${block + 1} no longer toggles with ${footswitchSwitchLabel(
            current.group,
          )} (operation 57); press Save to store it.`,
        );
        return;
      }

      pushHistory('the footswitch assignment');
      setStructure((currentStructure) => {
        if (!currentStructure) {
          return currentStructure;
        }
        const others = currentStructure.footswitches.filter(
          (item) => item.block !== block + 1,
        );
        return {
          ...currentStructure,
          footswitches: [
            ...others,
            {
              group,
              switch: footswitchSwitchLabel(group),
              block: block + 1,
              label: model?.short ?? entry.kind,
              enabled: true,
            },
          ],
        };
      });
      setDirty(true);
      setSaveNotice(null);
      queueLiveWrite(
        `bypass:${block + 1}`,
        `block ${block + 1} toggles with ${footswitchSwitchLabel(group)}`,
        () =>
          writeBypassAssign(
            connection,
            { block: block + 1, group },
            reportProgress,
          ),
      );
      appendLog(
        `Live: block ${block + 1} now toggles with ${footswitchSwitchLabel(
          group,
        )} (operation 56); press Save to store it.`,
      );
      return;
    }

    if (!workingDoc) {
      setSaveNotice({
        kind: 'info',
        text:
          'Read the active preset from the pedal first, or open an offline ' +
          'copy, to assign a bypass footswitch.',
      });
      return;
    }

    commitSnapshotDraft(
      (doc) =>
        setImportedFootswitchAssignment(
          doc,
          block,
          group,
          model?.short ?? entry.kind,
        ),
      group === null
        ? `Draft: block ${block + 1} is no longer assigned to a footswitch.`
        : `Draft: block ${block + 1} toggles with ${footswitchSwitchLabel(
            group,
          )} (offline; several blocks may share one switch).`,
      'the footswitch assignment',
    );
  }

  /**
   * Bypass or enable one block in the active snapshot.
   *
   * A preset read from the pedal is read-only here, so the first bypass
   * change rebuilds an editable offline copy (and says so). This keeps the
   * control usable on a connected pedal without inventing an unvalidated
   * bypass write.
   */
  function setBlockEnabled(block: number, enabled: boolean): void {
    const index = structure?.currentSnapshot ?? 0;

    // Connected and armed: op 41 changes the pedal's edit buffer immediately.
    if (
      !workingDoc &&
      connected &&
      activePresetLoaded &&
      connectionRef.current
    ) {
      const connection = connectionRef.current;
      pushHistory('the bypass change');
      applyLocalBlockEnabled(block, enabled);
      setDirty(true);
      setSaveNotice(null);
      queueLiveWrite(
        `bypass:${block + 1}`,
        `block ${block + 1} ${enabled ? 'enabled' : 'bypassed'}`,
        () =>
          writeBypass(
            connection,
            { block: block + 1, enabled },
            reportProgress,
          ),
      );
      appendLog(
        `Live: block ${block + 1} ${enabled ? 'enabled' : 'bypassed'} in ` +
          `snapshot ${index + 1}; applied to the pedal, press Save to store it.`,
      );
      return;
    }

    if (!workingDoc) {
      // The pedal body stays read-only: the first bypass change on a
      // pedal-read preset asks for an editable offline copy, then applies the
      // bypass to that copy in the same step.
      const created = createEditableCopy();
      if (!created) {
        return;
      }
      commitSnapshotDraft(
        (doc) => setImportedBlockEnabled(doc, index, block, enabled),
        `Created an editable copy and set block ${block + 1} ` +
          `${enabled ? 'enabled' : 'bypassed'} in snapshot ${index + 1} ` +
          '(not written).',
        'the bypass change',
        { doc: created.doc, setlist: 1, slot: created.slot },
      );
      setSaveNotice({
        kind: 'info',
        text:
          `Block ${block + 1} ${enabled ? 'enabled' : 'bypassed'} on the ` +
          'editable offline copy. The pedal is unchanged: this build has no ' +
          'validated bypass write. Use the effect footswitch on the pedal, ' +
          'or export the copy as .pgp.',
      });
      return;
    }
    commitSnapshotDraft(
      (doc) => setImportedBlockEnabled(doc, index, block, enabled),
      `Draft: block ${block + 1} ${
        enabled ? 'enabled' : 'bypassed'
      } in snapshot ${index + 1} (not written).`,
      'the bypass change',
    );
    setSaveNotice({
      kind: 'info',
      text:
        `Block ${block + 1} ${enabled ? 'enabled' : 'bypassed'} on the ` +
        'offline copy. Nothing was sent to the pedal.',
    });
  }

  /** Change the LED colour of one snapshot. */
  function setSnapshotLedColor(index: number, color: number): void {
    const connection = connectionRef.current;
    if (
      !workingDoc &&
      connected &&
      activePresetLoaded &&
      connection
    ) {
      if (!Number.isInteger(color) || color < 0 || color > 11) {
        return;
      }
      pushHistory('the LED colour change');
      setStructure((current) =>
        current
          ? {
              ...current,
              snapshots: current.snapshots.map((snapshot, snapshotIndex) =>
                snapshotIndex === index ? { ...snapshot, ledColor: color } : snapshot,
              ),
            }
          : current,
      );
      setDirty(true);
      setSaveNotice(null);
      queueLiveWrite(`snapshot:led`, `snapshot ${index + 1} LED colour`, () =>
        setSnapshotLedColorOnPedal(
          connection,
          { index, palette: color },
          reportProgress,
        ),
      );
      appendLog(
        `Live: snapshot ${index + 1} LED colour set to palette ${color} with ` +
          'operation 98; press Save to store it.',
      );
      return;
    }
    if (!workingDoc) {
      setSaveNotice({
        kind: 'info',
        text:
          'Snapshot LED colours can be edited on an offline copy. The pedal ' +
          'keeps its own colours.',
      });
      return;
    }
    commitSnapshotDraft(
      (doc) => setImportedSnapshotLedColor(doc, index, color),
      `Draft: snapshot ${index + 1} LED colour set to palette ${color} (not written).`,
      'the LED colour change',
    );
  }

  /**
   * Rename the preset shown in the editor.
   *
   * Offline copies only change in the page. The pedal's active User preset is
   * stored immediately with operation 71, so the new name survives a preset
   * switch without pressing Save.
   */
  function renameWorkingPreset(): void {
    const preset = workingDoc;
    if (
      !preset &&
      connected &&
      activePresetLoaded &&
      structure?.preset.setlist === 1 &&
      structure.preset.slot !== null
    ) {
      const next = window.prompt(
        'Preset name (printable ASCII, 16 bytes max)',
        structure.preset.name,
      );
      if (next === null) {
        return;
      }
      const error = validatePresetName(next);
      if (error) {
        window.alert(error);
        return;
      }
      void writeRename(next);
      return;
    }
    if (!preset) {
      setSaveNotice({
        kind: 'error',
        text:
          'Rename is available for the active User preset or an offline copy. ' +
          'Read the active preset from the pedal first.',
      });
      return;
    }
    const next = window.prompt(
      'Preset name (printable ASCII, 16 bytes max)',
      preset.name,
    );
    if (next === null) {
      return;
    }
    const error = validatePresetName(next);
    if (error) {
      window.alert(error);
      return;
    }
    pushHistory('the preset rename');
    setImportedName(preset, next);
    setWorkingDoc({ ...preset });
    setStructure((current) =>
      current
        ? { ...current, preset: { ...current.preset, name: next } }
        : current,
    );
    if (workingSlot) {
      const key = localKey(workingSlot.setlist, workingSlot.slot);
      updateSetlistName(workingSlot.setlist, workingSlot.slot, next);
      setLocalDocs((current) => ({
        ...current,
        [key]: clonePreset(preset),
      }));
      markSlotDirty(key);
    } else {
      setDirty(true);
    }
    appendLog(`Draft rename: "${next}" (not written).`);
  }

  /** Download any editable preset as the JSON POD Go Edit opens (`.pgp`). */
  function downloadEditPreset(preset: EditPreset): void {
    const text = serializePgp(preset);
    const bytes = new TextEncoder().encode(text);
    const file = presetFileName(preset.name);
    downloadBytes(bytes, file, 'application/json');
    appendLog(
      `Export: ${file} (${bytes.length} B, ${text.length} code points). ` +
        'POD Go Edit keeps unknown fields; this build only changed what you edited.',
    );
  }

  /** Export the working copy and keep the offline library in sync. */
  function exportWorkingPreset(): void {
    const preset = workingDoc;
    if (!preset) {
      setSaveNotice({
        kind: 'error',
        text:
          'This preset was read from the pedal and has no offline document. ' +
          'Use Developer tools → Download .bin for the raw body, or import a ' +
          '.pgp/.pgb to export one.',
      });
      return;
    }
    downloadEditPreset(preset);
    if (workingSlot) {
      const key = localKey(workingSlot.setlist, workingSlot.slot);
      setLocalDocs((current) => ({
        ...current,
        [key]: clonePreset(preset),
      }));
      clearSlotDirty(key);
    }
    setDirty(false);
    resetHistory();
    setSaveNotice({ kind: 'info', text: 'Exported. The offline copy is up to date.' });
  }

  /**
   * Open the Global window and, when a pedal is connected, read its Global EQ.
   *
   * The read uses op 77 on the write channel (captured 2026-12-08). Values
   * from the pedal override the imported backup's `EQ` so the dialog starts
   * from the device state; a failed read keeps the backup/default values and
   * leaves live writes disabled.
   */
  async function openGlobalSettings(): Promise<void> {
    setGlobalOpen(true);
    setGlobalLiveEq(null);
    const connection = connectionRef.current;
    if (!connected || !connection) {
      return;
    }
    setGlobalLiveBusy(true);
    setUsbBusy('Reading the Global EQ…');
    // The live poll shares the transport lock; pause it so the read does not
    // wait for a poll burst before every reply.
    pauseLiveSync();
    try {
      await flushLiveWrites();
      const readback = await readGlobalEq(connection, (message) =>
        setUsbBusy(message),
      );
      const eq = globalEqFromReadback(readback.enable, readback.values);
      setGlobalLiveEq(eq);
      appendLog(
        `Global EQ read from the pedal: ${
          eq.enable ? 'active' : 'bypassed'
        }, low ${eq.lowFreq} Hz, mid ${eq.midFreq} Hz, high ${eq.highFreq} Hz.`,
      );
    } catch (error) {
      const message = errorMessage(error);
      appendLog(`WARNING Global EQ read failed: ${message}`);
      setSaveNotice({ kind: 'error', text: `Global EQ read failed: ${message}` });
    } finally {
      resumeLiveSync();
      setGlobalLiveBusy(false);
      setUsbBusy(null);
    }
  }

  /** Send the changed Global EQ values one by one (operation 25). */
  async function sendGlobalEqWrites(
    connection: PodgoConnection,
    writes: readonly GlobalEqWrite[],
  ): Promise<void> {
    setWriting(true);
    pauseLiveSync();
    try {
      await flushLiveWrites();
      for (const write of writes) {
        await writeGlobalEqField(connection, write, (message) =>
          setUsbBusy(message),
        );
      }
      appendLog(
        `Global EQ: ${writes.length} changed value(s) sent to the pedal ` +
          '(operation 25; capture-backed, not yet hardware-validated).',
      );
    } catch (error) {
      const message = errorMessage(error);
      setSaveNotice({ kind: 'error', text: `Global EQ write failed: ${message}` });
      appendLog(`ERROR Global EQ: ${message}`);
    } finally {
      resumeLiveSync();
      setWriting(false);
      setUsbBusy(null);
    }
  }

  /**
   * Keep the Global settings draft on the imported backup, so the next
   * Backup (.pgb) export writes it into `GLOB`, and send the changed EQ
   * values to a connected pedal.
   */
  function applyGlobalSettings(globals: Record<string, unknown>): void {
    setGlobalOpen(false);
    const nextEq = readGlobalSettings(globals).eq;
    const previousEq = globalLiveEq;
    if (importedBackup) {
      setImportedBackup(applyBackupGlobals(importedBackup, globals));
      appendLog('Global settings: updated the imported backup copy (GLOB).');
      setSaveNotice({
        kind: 'info',
        text:
          'Global settings updated in this tab. Export Backup (.pgb) from ' +
          'Import/Export to write them into the file.',
      });
    }
    const connection = connectionRef.current;
    if (!connected || !connection || !previousEq) {
      return;
    }
    const writes = globalEqWrites(previousEq, nextEq);
    if (writes.length === 0) {
      return;
    }
    setGlobalLiveEq(nextEq);
    void sendGlobalEqWrites(connection, writes);
  }

  /**
   * Rebuild the imported backup with the edited preset in its slot.
   *
   * Every other member keeps its stored bytes, so impulse responses, globals
   * and unknown members survive. Only the source setlist is re-serialized and
   * recompressed. The file is rebuilt in this tab; nothing is uploaded.
   */
  async function exportBackup(): Promise<void> {
    const preset = workingDoc;
    const backup = importedBackup;
    const key = workingSlot
      ? localKey(workingSlot.setlist, workingSlot.slot)
      : null;
    if (
      !preset ||
      !backup ||
      !backup.source ||
      key === null ||
      key !== backupExportKey
    ) {
      setSaveNotice({
        kind: 'error',
        text:
          'Backup (.pgb) export needs a backup imported from a .pgb file. Open ' +
          'one with Import… first.',
      });
      return;
    }
    if (backupExportBusy) {
      return;
    }
    setBackupExportBusy(true);
    try {
      const edits = new Map<number, Map<number, EditPreset | null>>([
        [backup.source.setlist, new Map([[backup.source.slot, preset]])],
      ]);
      const bytes = await serializePgb(applyBackupEdits(backup, edits));
      const file = backupFileName(`podgo-backup-${new Date()
        .toISOString()
        .slice(0, 10)}`);
      downloadBytes(bytes, file);
      appendLog(
        `Export: ${file} (${bytes.length} B). Setlist ${
          backup.source.setlist
        } slot ${slotLabel(backup.source.slot)} updated; other members copied ` +
          'unchanged.',
      );
      setSaveNotice({
        kind: 'info',
        text: `Exported ${file}. Only the edited slot changed; every other member is byte-identical.`,
      });
      setLocalDocs((current) => ({
        ...current,
        [key]: clonePreset(preset),
      }));
      clearSlotDirty(key);
      setDirty(false);
    } catch (error) {
      const message = errorMessage(error);
      setSaveNotice({
        kind: 'error',
        text: `Backup (.pgb) export failed: ${message}`,
      });
      appendLog(`ERROR export .pgb: ${message}`);
    } finally {
      setBackupExportBusy(false);
    }
  }

  /**
   * Import every non-empty preset of the selected `.pgb` setlists.
   *
   * User presets keep their slot when the browser does not already hold a copy
   * there; Factory presets (and occupied slots) go to the first free User
   * slots. Nothing already in the library is overwritten.
   */
  function importBackupToLibrary(
    backup: EditBackup,
    selection: BackupContentSelection,
    slots?: BackupSlotSelection[],
  ): void {
    const imported: { slot: number; name: string }[] = [];
    const docs: Record<string, EditPreset> = {};
    const used = new Set<number>();
    let skipped = 0;
    let cursor = 0;
    const slotFilter = new Map<string, Set<number>>();
    for (const item of slots ?? []) {
      slotFilter.set(item.tag, item.slots);
    }
    const takeFree = (): number | null => {
      while (cursor < 128) {
        const candidate = cursor;
        cursor += 1;
        if (used.has(candidate) || localKey(1, candidate) in localDocs) {
          continue;
        }
        const entry = setlists[1]?.find((item) => item.slot === candidate);
        if (entry?.name) {
          continue;
        }
        return candidate;
      }
      return null;
    };
    for (const setlist of backup.setlists) {
      if (!setlistInSelection(setlist, selection)) {
        continue;
      }
      const fromUser = setlist.memberTag !== 'SL00';
      for (const [sourceSlot, preset] of setlist.presets.entries()) {
        if (!preset) {
          continue;
        }
        const tag = setlist.memberTag ?? '';
        const restricted = slotFilter.get(tag);
        if (restricted && restricted.size > 0 && !restricted.has(sourceSlot)) {
          continue;
        }
        let target: number | null = null;
        if (
          fromUser &&
          !used.has(sourceSlot) &&
          !(localKey(1, sourceSlot) in localDocs) &&
          !setlists[1]?.find((item) => item.slot === sourceSlot)?.name
        ) {
          target = sourceSlot;
        } else {
          target = takeFree();
        }
        if (target === null) {
          skipped += 1;
          continue;
        }
        used.add(target);
        const stored = clonePreset(preset);
        stored.setlist = 1;
        stored.slot = target;
        const name = stored.name || DEFAULT_PRESET_NAME;
        docs[localKey(1, target)] = stored;
        imported.push({ slot: target, name });
      }
    }
    if (imported.length === 0) {
      throw new Error('No preset to import. Check a setlist that has presets.');
    }
    setLocalDocs((current) => ({ ...current, ...docs }));
    for (const { slot, name } of imported) {
      updateSetlistName(1, slot, name);
    }
    setImportOpen(false);
    setImportTarget(null);
    const first = imported[0];
    const firstDoc = docs[localKey(1, first.slot)];
    if (firstDoc) {
      void openLocalPreset(1, first.slot, firstDoc, {
        fresh: true,
        draftsConfirmed: true,
      });
    }
    appendLog(
      `Imported ${imported.length} preset(s) from the backup into the offline ` +
        `library (User ${imported
          .map((item) => slotLabel(item.slot))
          .join(', ')}).`,
    );
    setSaveNotice({
      kind: 'info',
      text:
        `Imported ${imported.length} preset(s) as offline copies` +
        (skipped > 0 ? `; ${skipped} skipped: no free User slot.` : '.'),
    });
  }

  /** Download the `.pgb` with only the selected parts, or a `.pgp` single preset. */
  async function exportBackupSelection(
    backup: EditBackup,
    selection: BackupContentSelection,
    slots?: BackupSlotSelection[],
    singlePreset?: EditPreset | null,
  ): Promise<void> {
    if (singlePreset) {
      downloadEditPreset(singlePreset);
      return;
    }
    const parts: string[] = [];
    if (selection.factory) {
      parts.push('factory');
    }
    if (selection.user) {
      parts.push('user');
    }
    if (selection.irs) {
      parts.push('irs');
    }
    if (selection.globals) {
      parts.push('globals');
    }
    if (parts.length === 0) {
      throw new Error('Choose at least one part to export.');
    }
    const subset = selectBackupContent(backup, selection, slots);
    const bytes = await serializePgb(subset);
    const stamp = new Date().toISOString().slice(0, 10);
    const file = backupFileName(`podgo-backup-${stamp}-${parts.join('-')}`);
    downloadBytes(bytes, file);
    appendLog(
      `Export: ${file} (${bytes.length} B) with ${parts.join(', ')} from the ` +
        'imported backup; every selected member keeps its bytes.',
    );
    setSaveNotice({
      kind: 'info',
      text: `Exported ${file} (${parts.join(', ')}).`,
    });
  }

  /**
   * Download the selected offline User presets as a playlist: one `.pgp` per
   * preset, bundled in a single `.zip`.
   */
  function exportPlaylist(slots: number[]): void {
    const entries = slots
      .map((slot) => localDocs[localKey(1, slot)])
      .filter((preset): preset is EditPreset => Boolean(preset));
    if (entries.length === 0) {
      setSaveNotice({
        kind: 'error',
        text: 'Choose at least one preset to export to the playlist.',
      });
      return;
    }
    const files = entries.map((preset) => {
      const text = serializePgp(preset);
      return {
        name: presetFileName(preset.name),
        data: new TextEncoder().encode(text),
      };
    });
    const zip = buildZip(files);
    const stamp = new Date().toISOString().slice(0, 10);
    downloadBytes(zip, `playlist-${stamp}.zip`, 'application/zip');
    const total = files.reduce((sum, file) => sum + file.data.length, 0);
    setSaveNotice({
      kind: 'info',
      text: `Exported ${files.length} preset(s) as a playlist (${
        (zip.length / 1024).toFixed(1)
      } kB).`,
    });
    appendLog(
      `Playlist export: ${files.length} preset(s), ${total} B, ` +
        'one .pgp per preset in a single .zip; POD Go Edit keeps unknown fields.',
    );
  }

  /** Export one slot's offline document, when it has one. */
  function exportSlot(kind: SetlistKind, slot: number): void {
    if (workingSlot?.setlist === kind && workingSlot.slot === slot && workingDoc) {
      exportWorkingPreset();
      return;
    }
    const preset =
      localDocs[localKey(kind, slot)] ??
      (kind === 0 ? factoryBodiesRef.current?.[slot] ?? null : null);
    if (!preset) {
      setSaveNotice({
        kind: 'error',
        text:
          'No offline document for this slot. Open it from the pedal and use ' +
          'Developer tools → Download .bin, or import a .pgp/.pgb first.',
      });
      return;
    }
    downloadEditPreset(preset);
  }

  /** Rename a slot in the local library (right-click or double-click). */
  function renameSlot(kind: SetlistKind, slot: number): void {
    if (kind === 0) {
      setSaveNotice({
        kind: 'info',
        text: 'Factory presets are read-only. Rename a User preset instead.',
      });
      return;
    }
    const current = slotName(kind, slot);
    const next = window.prompt(
      'Preset name (printable ASCII, 16 bytes max)',
      current || DEFAULT_PRESET_NAME,
    );
    if (next === null) {
      return;
    }
    const error = validatePresetName(next);
    if (error) {
      window.alert(error);
      return;
    }
    // With a pedal connected, the User setlist is the pedal's. Rename it
    // there (op 71) instead of leaving a page-only marker that the next read
    // silently drops. An open offline document keeps the local behavior.
    if (
      connected &&
      connectionRef.current &&
      kind === 1 &&
      workingDocRef.current === null
    ) {
      void renameSlotOnPedal(slot, next);
      return;
    }
    updateSetlistName(kind, slot, next);
    if (workingSlot?.setlist === kind && workingSlot.slot === slot && workingDoc) {
      setImportedName(workingDoc, next);
      setWorkingDoc({ ...workingDoc });
      setStructure((state) =>
        state ? { ...state, preset: { ...state.preset, name: next } } : state,
      );
      const key = localKey(kind, slot);
      setLocalDocs((docs) => ({ ...docs, [key]: clonePreset(workingDoc) }));
      markSlotDirty(key);
    } else {
      const preset = localDocs[localKey(kind, slot)];
      if (preset) {
        const renamed = clonePreset(preset);
        setImportedName(renamed, next);
        setLocalDocs((docs) => ({
          ...docs,
          [localKey(kind, slot)]: renamed,
        }));
      }
    }
    setPending((list) => [
      ...list.filter((item) => item.key !== localKey(kind, slot)),
      { key: localKey(kind, slot), setlist: kind, slot, name: next, kind: 'rename' },
    ]);
    appendLog(`Local rename: ${SETLIST_LABELS[kind]} ${slotLabel(slot)} → "${next}".`);
  }

  /**
   * Copy one slot into the in-page clipboard.
   *
   * The body is taken from the working copy, the offline document, or — when
   * the pedal is connected — a fresh slot read, so right-clicking any named
   * slot works without opening it first. Copying only reads.
   */
  async function copySlot(kind: SetlistKind, slot: number): Promise<void> {
    const name = slotName(kind, slot);
    const isWorking =
      workingSlot?.setlist === kind && workingSlot.slot === slot;
    const preset =
      (isWorking ? workingDoc : null) ??
      localDocs[localKey(kind, slot)] ??
      (kind === 0 ? factoryBodiesRef.current?.[slot] ?? null : null);
    const blob = isWorking ? presetBlob : null;
    if (preset || blob) {
      setClipboard({ name: name || preset?.name || 'Preset', setlist: kind, slot });
      setClipboardDoc(preset ? clonePreset(preset) : null);
      setClipboardBlob(blob);
      setSaveNotice(null);
      appendLog(
        `Clipboard: "${name || preset?.name || 'unnamed'}" (${SETLIST_LABELS[kind]} ${slotLabel(slot)}).`,
      );
      return;
    }

    // Nothing in memory: read the slot from the pedal (read-only).
    const connection = connectionRef.current;
    if (!connected || !connection) {
      setSaveNotice({
        kind: 'error',
        text:
          name
            ? 'Nothing to copy yet: connect the pedal to read this slot, or open it first.'
            : 'Nothing to copy: this slot is empty.',
      });
      return;
    }
    if (busy) {
      return;
    }
    setSaveNotice(null);
    setUsbBusy('Handshake…');
    appendLog(
      `Copy: reading ${SETLIST_LABELS[kind]} ${slotLabel(slot)} (${
        name || 'unnamed'
      }) from the pedal…`,
    );
    try {
      const result = await readPresetSlot(
        connection,
        kind,
        slot,
        name,
        reportProgress,
      );
      setClipboard({ name: name || result.structure.preset.name, setlist: kind, slot });
      setClipboardDoc(null);
      setClipboardBlob(result.blob);
      appendLog(
        `Clipboard: "${name || result.structure.preset.name || 'unnamed'}" ` +
          `(${SETLIST_LABELS[kind]} ${slotLabel(slot)}, ${result.blob.length} B).`,
      );
    } catch (error) {
      const message = errorMessage(error);
      setSaveNotice({ kind: 'error', text: `Copy failed: ${message}` });
      appendLog(`ERROR copy (${SETLIST_LABELS[kind]} ${slotLabel(slot)}): ${message}`);
      console.error('[POD Go] slot copy failed', error);
    } finally {
      setUsbBusy(null);
    }
  }

  /**
   * Copy a preset to another User slot (the librarian's “Copy to…” action).
   *
   * An offline document is cloned in the page and stays a draft. A pedal body
   * is read first and then written with operation 5, so it uses the same
   * write-armed, confirmed path as Paste.
   */
  async function copyToSlot(
    kind: SetlistKind,
    slot: number,
    askTarget = false,
  ): Promise<void> {
    /** Offline factory slot: there is a bundled body or nothing to copy. */
    const offlineFactory =
      kind === 0 && !connected && factoryBodiesRef.current !== null;
    const isWorking =
      workingSlot?.setlist === kind && workingSlot.slot === slot;
    const preset =
      (isWorking ? workingDoc : null) ??
      localDocs[localKey(kind, slot)] ??
      (kind === 0 ? factoryBodiesRef.current?.[slot] ?? null : null);
    const loadedHere =
      structure?.preset.setlist === kind && structure.preset.slot === slot;
    /** The source is the pedal's current edit buffer, so op 71 can copy it. */
    const activeHere = loadedHere && activePresetLoaded && workingDoc === null;

    const sourceName =
      slotName(kind, slot) ||
      preset?.name ||
      (loadedHere ? structure?.preset.name ?? '' : '');

    // An offline factory copy clones the bundled body. From the title's ⋯
    // menu it asks for the User slot; from the librarian it goes to the first
    // free slot, because the menu already names its source.
    if (offlineFactory && !askTarget) {
      await startFactoryCopy(kind, slot);
      return;
    }

    const entered = window.prompt(
      `Copy "${sourceName || 'preset'}" to which User slot? (e.g. 13A):`,
      '',
    );
    if (entered === null) {
      return;
    }
    const target = parseSlotLabel(entered);
    if (target === null) {
      setSaveNotice({
        kind: 'error',
        text: `“${entered.trim()}” is not a slot. Use a label such as 13A or 01A…32D.`,
      });
      return;
    }
    if (kind === 1 && target === slot) {
      setSaveNotice({ kind: 'info', text: 'Choose a different slot.' });
      return;
    }

    // Offline factory slot, either a bundled body or one from an older build:
    // write the editable User copy `startFactoryCopy` builds. Empty slots
    // have nothing to copy.
    if (kind === 0 && !connected) {
      await startFactoryCopy(kind, slot, target);
      return;
    }

    // Offline document: clone locally, no pedal needed.
    if (preset) {
      const copyName = sourceName || preset.name || DEFAULT_PRESET_NAME;
      const copy = clonePreset(preset);
      copy.setlist = 1;
      copy.slot = target;
      setImportedName(copy, copyName);
      setLocalDocs((current) => ({
        ...current,
        [localKey(1, target)]: copy,
      }));
      updateSetlistName(1, target, copyName);
      setPending((list) => [
        ...list.filter((item) => item.key !== localKey(1, target)),
        {
          key: localKey(1, target),
          setlist: 1,
          slot: target,
          name: copyName,
          kind: 'paste',
        },
      ]);
      setSaveNotice({
        kind: 'info',
        text:
          `Copied “${copyName}” to User ${slotLabel(target)} as a local ` +
          'draft (not written to the pedal).',
      });
      appendLog(
        `Local copy: "${copyName}" → User ${slotLabel(target)} (not written to the pedal).`,
      );
      return;
    }

    // Pedal body: read it, then overwrite the destination with operation 5.
    if (!connected) {
      setSaveNotice({
        kind: 'error',
        text:
          'Connect the pedal to read this slot, or open it first to copy it ' +
          'as an offline document.',
      });
      return;
    }
    const connection = connectionRef.current;
    if (!connection || busy) {
      return;
    }

    // Copying the pedal's active preset does not need a body read: operation
    // 71 stores the current edit buffer in the destination slot. That path is
    // captured from POD Go Edit (docs/protocol/writes.md §2.5) and avoids the
    // unvalidated op-5 stream for the most common copy case.
    if (activeHere) {
      await writeActivePresetToSlot(
        target,
        sourceName || structure?.preset.name || DEFAULT_PRESET_NAME,
      );
      return;
    }

    let blob = loadedHere ? presetBlob : null;
    let copyName = sourceName;
    if (!blob) {
      setUsbBusy('Reading source slot…');
      appendLog(
        `Copy to: reading ${SETLIST_LABELS[kind]} ${slotLabel(slot)} ` +
          `(${sourceName || 'unnamed'})…`,
      );
      try {
        const result = await readPresetSlot(
          connection,
          kind,
          slot,
          sourceName,
          reportProgress,
        );
        blob = result.blob;
        copyName = copyName || result.structure.preset.name;
      } catch (error) {
        const message = errorMessage(error);
        setSaveNotice({ kind: 'error', text: `Copy failed: ${message}` });
        appendLog(
          `ERROR copy (${SETLIST_LABELS[kind]} ${slotLabel(slot)}): ${message}`,
        );
        console.error('[POD Go] copy-to read failed', error);
        return;
      } finally {
        setUsbBusy(null);
      }
    }
    if (!blob) {
      setSaveNotice({
        kind: 'error',
        text: 'The pedal returned no preset body for this slot.',
      });
      return;
    }
    await writeBodyToSlot(
      target,
      copyName || DEFAULT_PRESET_NAME,
      blob,
      'copy',
      { setlist: kind, slot, name: copyName },
    );
  }

  /** Paste or move the clipboard into a User slot, locally. */
  function pasteSlot(
    kind: SetlistKind,
    slot: number,
    mode: PasteMode,
  ): void {
    if (kind === 0) {
      setSaveNotice({ kind: 'info', text: 'Factory slots are read-only.' });
      return;
    }
    if (!clipboard) {
      setSaveNotice({ kind: 'info', text: 'The clipboard is empty.' });
      return;
    }
    if (mode === 'move' && clipboard.setlist === kind && clipboard.slot === slot) {
      setSaveNotice({ kind: 'info', text: 'Choose a different destination for a move.' });
      return;
    }
    if (!clipboardDoc) {
      // A slot copy holds the pedal's raw body. Paste it with operation 5
      // instead of dropping it: this is the same gated path as the advanced
      // dialog, and it is the only way a connected paste can work.
      if (!clipboardBlob) {
        setSaveNotice({ kind: 'error', text: 'The clipboard is empty.' });
        return;
      }
      // Copying the pedal's own active preset and pasting it: the source is
      // the edit buffer, so operation 71 stores it in the destination with
      // its name (the captured path that "Copy to…" already uses). The op-5
      // body stream carries no setlist name, which is why such a paste used
      // to land without a name.
      const clipIsActive =
        clipboard.setlist === structure?.preset.setlist &&
        clipboard.slot === structure?.preset.slot &&
        activePresetLoaded &&
        activePresetAt !== null;
      if (clipIsActive && connected) {
        if (mode === 'move') {
          setSaveNotice({
            kind: 'info',
            text:
              'Moving the active preset is not available yet: there is no ' +
              'evidenced clear operation. Copy it instead, then clear the ' +
              'source on the pedal.',
          });
          return;
        }
        const activeName =
          clipboard.name ||
          structure?.preset.name ||
          DEFAULT_PRESET_NAME;
        void writeActivePresetToSlot(slot, activeName);
        return;
      }
      if (!connected) {
        setSaveNotice({
          kind: 'error',
          text:
            'This clipboard holds a pedal body. Connect the pedal and enable ' +
            'writing to paste it, or open the source preset and copy it as an ' +
            'offline document.',
        });
        return;
      }
      const bodyName = clipboard.name || DEFAULT_PRESET_NAME;
      void writeBodyToSlot(slot, bodyName, clipboardBlob, mode, {
        setlist: clipboard.setlist,
        slot: clipboard.slot,
        name: clipboard.name,
      });
      return;
    }
    const name = clipboard.name || clipboardDoc.name || DEFAULT_PRESET_NAME;
    const dest = clonePreset(clipboardDoc);
    dest.setlist = 1;
    dest.slot = slot;
    setImportedName(dest, name);
    setLocalDocs((current) => ({
      ...current,
      [localKey(1, slot)]: dest,
    }));
    updateSetlistName(1, slot, name);

    if (mode === 'move') {
      const sourceKey = localKey(clipboard.setlist, clipboard.slot);
      updateSetlistName(clipboard.setlist, clipboard.slot, '');
      setLocalDocs((current) => {
        const next = { ...current };
        delete next[sourceKey];
        return next;
      });
      if (
        workingSlot?.setlist === clipboard.setlist &&
        workingSlot.slot === clipboard.slot
      ) {
        setWorkingSlot({ setlist: 1, slot });
      }
    }

    setPending((list) => [
      ...list.filter(
        (item) =>
          item.key !== localKey(1, slot) &&
          !(mode === 'move' && item.key === localKey(clipboard.setlist, clipboard.slot)),
      ),
      { key: localKey(1, slot), setlist: 1, slot, name, kind: mode },
    ]);
    appendLog(
      `Local ${mode}: "${name}" → User ${slotLabel(slot)} (not written to the pedal).`,
    );

    if (
      workingSlot?.setlist === 1 &&
      (workingSlot.slot === slot ||
        (mode === 'move' && workingSlot.slot === clipboard.slot))
    ) {
      void openLocalPreset(1, slot, dest, { fresh: true });
    }
  }

  /** Swap two User slots: drag-and-drop reordering in the local setlist. */
  function moveSlot(from: number, to: number): void {
    if (from === to) {
      return;
    }
    const fromName = slotName(1, from);
    const toName = slotName(1, to);
    updateSetlistName(1, from, toName);
    updateSetlistName(1, to, fromName);
    setLocalDocs((current) => {
      const next = { ...current };
      const fromDoc = next[localKey(1, from)];
      const toDoc = next[localKey(1, to)];
      if (toDoc) {
        next[localKey(1, from)] = toDoc;
      } else {
        delete next[localKey(1, from)];
      }
      if (fromDoc) {
        next[localKey(1, to)] = fromDoc;
      } else {
        delete next[localKey(1, to)];
      }
      return next;
    });
    setPending((list) => {
      const rest = list.filter(
        (item) =>
          item.key !== localKey(1, from) && item.key !== localKey(1, to),
      );
      return [
        ...rest,
        { key: localKey(1, from), setlist: 1, slot: from, name: toName, kind: 'move' },
        { key: localKey(1, to), setlist: 1, slot: to, name: fromName, kind: 'move' },
      ];
    });
    setDirtySlots((current) => {
      const next = { ...current };
      const fromKey = localKey(1, from);
      const toKey = localKey(1, to);
      const fromDirty = next[fromKey];
      const toDirty = next[toKey];
      delete next[fromKey];
      delete next[toKey];
      if (toDirty) {
        next[fromKey] = true;
      }
      if (fromDirty) {
        next[toKey] = true;
      }
      return next;
    });
    if (workingSlot?.setlist === 1) {
      if (workingSlot.slot === from) {
        setWorkingSlot({ setlist: 1, slot: to });
      } else if (workingSlot.slot === to) {
        setWorkingSlot({ setlist: 1, slot: from });
      }
    }
    setDirty(true);
    appendLog(
      `Local move: User ${slotLabel(from)} ↔ User ${slotLabel(to)} (not written to the pedal).`,
    );
  }

  /** Right-click entry point from the librarian. */
  function openPresetMenu(
    kind: SetlistKind,
    entry: SetlistEntry,
    x: number,
    y: number,
  ): void {
    setContextMenu({ kind, slot: entry.slot, x, y });
  }

  /** The preset the editor is showing, for the title's ⋯ menu. */
  function currentPresetTarget(): { kind: SetlistKind; slot: number } | null {
    if (workingSlot) {
      return { kind: workingSlot.setlist, slot: workingSlot.slot };
    }
    const kind = structure?.preset.setlist;
    const slot = structure?.preset.slot;
    if ((kind === 0 || kind === 1) && slot !== null && slot !== undefined) {
      return { kind, slot };
    }
    return null;
  }

  /** Open the same preset menu from the ⋯ button next to the name. */
  function openCurrentPresetMenu(x: number, y: number): void {
    const target = currentPresetTarget();
    if (!target) {
      return;
    }
    setContextMenu({
      kind: target.kind,
      slot: target.slot,
      fromTitle: true,
      x,
      y,
    });
  }

  function menuItems(
    kind: SetlistKind,
    slot: number,
    fromTitle = false,
  ): PresetMenuEntry[] {
    const isWorking =
      workingSlot?.setlist === kind && workingSlot.slot === slot;
    const isLoadedPedal =
      structure?.preset.setlist === kind && structure.preset.slot === slot;
    const name =
      slotName(kind, slot) ||
      (isWorking ? (workingDoc?.name ?? '') : '') ||
      (isLoadedPedal ? (structure?.preset.name ?? '') : '');
    const hasDoc =
      Boolean(localDocs[localKey(kind, slot)]) ||
      (isWorking && Boolean(workingDoc)) ||
      (isLoadedPedal && Boolean(presetBlob));
    /** A bundled factory body makes an offline factory slot actionable. */
    const hasFactoryBody =
      kind === 0 && Boolean(factoryBodiesRef.current?.[slot]);
    const empty = !name && !hasDoc && !hasFactoryBody;
    const items: PresetMenuEntry[] = [
      {
        id: 'menu-open',
        label: empty && kind === 1 ? 'Start a new preset here' : 'Open',
        onSelect: () => openSlot(kind, { slot, name }),
      },
    ];
    if (!empty) {
      items.push({
        id: 'menu-new',
        label: 'New preset here',
        disabled: kind === 0,
        onSelect: () => void startNewPreset(slot),
      });
    }
    items.push(
      'separator',
      {
        id: 'menu-save',
        label: 'Save to Pedal',
        hint: !connected ? 'No pedal connected' : 'Store the preset',
        disabled: !connected,
        onSelect: () => void saveWorkingPreset(),
      },
      {
        id: 'menu-rename',
        label: 'Rename…',
        disabled: kind === 0,
        onSelect: () => renameSlot(kind, slot),
      },
      {
        id: 'menu-copy',
        label: 'Copy',
        disabled: !name && !hasDoc,
        onSelect: () => void copySlot(kind, slot),
      },
      {
        id: 'menu-copy-to',
        label: 'Copy to…',
        hint: connected
          ? 'Another User slot'
          : kind === 0
            ? 'Create an editable User copy'
            : 'Open it first',
        disabled: empty,
        onSelect: () => void copyToSlot(kind, slot, fromTitle),
      },
      {
        id: 'menu-paste',
        label: 'Paste here',
        disabled:
          kind === 0 || !clipboard || (!clipboardDoc && !clipboardBlob),
        onSelect: () => pasteSlot(1, slot, 'paste'),
      },
      {
        id: 'menu-move',
        label: 'Move preset…',
        disabled: kind === 0,
        onSelect: () => {
          const dest = prompt(
            `Move preset to slot (e.g. ${slotLabel(slot)}, 01A…32D):`,
            slotLabel(slot),
          );
          if (dest === null) {
            return;
          }
          const target = parseSlotLabel(dest);
          if (target === null) {
            setSaveNotice({
              kind: 'error',
              text: `“${dest.trim()}” is not a slot. Use a label such as 01A, 12C or 32D.`,
            });
            return;
          }
          if (target === slot) {
            return;
          }
          moveSlot(slot, target);
        },
      },
      'separator',
      {
        id: 'menu-export',
        label: 'Export .pgp',
        disabled:
          !(
            (isWorking && workingDoc) ||
            Boolean(localDocs[localKey(kind, slot)]) ||
            hasFactoryBody
          ),
        onSelect: () => exportSlot(kind, slot),
      },
      {
        id: 'menu-import',
        label: 'Import .pgp…',
        disabled: kind === 0,
        onSelect: () => {
          setImportTarget({ setlist: 1, slot });
          setImportOpen(true);
        },
      },
    );
    return items;
  }

  function openActionsDialog() {
    if (!structure) {
      return;
    }
    setActionError(null);
    setActionsOpen(true);
    appendLog('Preset actions dialog opened.');
  }

  /** Keep the loaded body or offline document in memory. */
  function copyLoadedPreset() {
    if (!structure) {
      setActionError('Load a preset before copying.');
      return;
    }
    if (!presetBlob && !workingDoc) {
      setActionError('No updatable preset is open.');
      return;
    }
    if (structure.preset.setlist === null || structure.preset.slot === null) {
      setActionError('This preset has no setlist/slot; copy it after a slot read.');
      return;
    }
    const setlist: SetlistKind = structure.preset.setlist === 0 ? 0 : 1;
    setClipboard({
      name: structure.preset.name,
      setlist,
      slot: structure.preset.slot,
    });
    setClipboardBlob(presetBlob);
    setClipboardDoc(workingDoc ? clonePreset(workingDoc) : null);
    setActionError(null);
    appendLog(
      `Clipboard: ${structure.preset.name || 'unnamed'} (${
        SETLIST_LABELS[setlist]
      } ${slotLabel(structure.preset.slot)}).`,
    );
  }

  function renameLocal(name: string) {
    if (!structure || structure.preset.setlist === null || structure.preset.slot === null) {
      setActionError('No preset is loaded.');
      return;
    }
    const error = validatePresetName(name);
    if (error) {
      setActionError(error);
      return;
    }
    const setlist: SetlistKind = structure.preset.setlist === 0 ? 0 : 1;
    const slot = structure.preset.slot;
    setLocalName(setlist, slot, name);
    if (workingDoc) {
      setImportedName(workingDoc, name);
      setWorkingDoc({ ...workingDoc });
      setDirty(true);
    }
    const preset = localDocs[localKey(setlist, slot)];
    if (preset) {
      const renamed = clonePreset(preset);
      setImportedName(renamed, name);
      setLocalDocs((current) => ({
        ...current,
        [localKey(setlist, slot)]: renamed,
      }));
    }
    upsertPending({
      key: `${setlist}:${slot}`,
      setlist,
      slot,
      name,
      kind: 'rename',
    });
    setActionError(null);
    appendLog(
      `Local rename: ${SETLIST_LABELS[setlist]} ${slotLabel(slot)} → "${name}" ` +
        '(not written to the pedal).',
    );
  }

  function pasteLocal(
    destSetlist: SetlistKind,
    destSlot: number,
    name: string,
    mode: PasteMode,
  ) {
    if (!clipboard) {
      setActionError('The clipboard is empty.');
      return;
    }
    if (mode === 'move' && destSetlist === clipboard.setlist && destSlot === clipboard.slot) {
      setActionError('Choose a different destination for a move.');
      return;
    }
    const error = validatePresetName(name);
    if (error) {
      setActionError(error);
      return;
    }
    setLocalName(destSetlist, destSlot, name);
    if (clipboardDoc) {
      const dest = clonePreset(clipboardDoc);
      dest.setlist = destSetlist;
      dest.slot = destSlot;
      setImportedName(dest, name);
      setLocalDocs((current) => ({
        ...current,
        [localKey(destSetlist, destSlot)]: dest,
      }));
    }
    upsertPending({
      key: `${destSetlist}:${destSlot}`,
      setlist: destSetlist,
      slot: destSlot,
      name,
      kind: mode,
    });
    if (mode === 'move') {
      // The local model clears the source, but no evidenced operation can
      // clear a slot on the pedal: say so and keep the pending marker.
      setLocalName(clipboard.setlist, clipboard.slot, '');
      setLocalDocs((current) => {
        const next = { ...current };
        delete next[localKey(clipboard.setlist, clipboard.slot)];
        return next;
      });
      upsertPending({
        key: `${clipboard.setlist}:${clipboard.slot}`,
        setlist: clipboard.setlist,
        slot: clipboard.slot,
        name: '',
        kind: 'clear',
      });
    }
    setActionError(null);
    appendLog(
      `Local ${mode}: ${clipboard.name || 'unnamed'} → ${
        SETLIST_LABELS[destSetlist]
      } ${slotLabel(destSlot)} as "${name}" (not written to the pedal).`,
    );
  }

  /** Clear every pending marker once the pedal has been re-read. */
  function clearPendingForSetlist(setlist: SetlistKind): void {
    setPending((current) => current.filter((item) => item.setlist !== setlist));
  }

  async function saveToSlot(slot: number, name: string) {
    const connection = connectionRef.current;
    if (!connection || saveBusy) {
      return;
    }
    if (!activePresetLoaded) {
      appendLog('ERROR save refused: enable editing and read the active preset first.');
      return;
    }
    if (!saveBackup || saveBackup.slot !== slot) {
      setSaveBackupError('Read the destination slot before saving.');
      return;
    }

    setSaveBackupError(null);
    setUsbError(null);
    setSaveBusy(true);
    setUsbBusy('Saving preset…');
    appendLog(
      `Saving the active preset as "${name}" to User ${slotLabel(slot)}…`,
    );
    try {
      const applied = await applyPendingDrafts(connection);
      if (applied.models + applied.params > 0) {
        appendLog(
          `Save: ${applied.models} model(s) and ${applied.params} ` +
            `parameter(s) applied in RAM before storing User ${slotLabel(
              slot,
            )}.`,
        );
      }
      const result = await savePreset(connection, { slot, name }, reportProgress);
      appendLog(
        `Save accepted after ${result.attempts} attempt(s); frame ` +
          `${frameHex(result.frame)}.`,
      );
      setPendingParams({});
      setPendingModels({});
      setDirty(false);
      resetHistory();
      applyLocalSave(slot, name);
      setFreshBackup(null);
      setSaveOpen(false);
      setSaveBackup(null);

      // Confirm the pedal's own setlist now shows the new name.
      try {
        const list = await readSetlist(connection, 1, reportProgress);
        setSetlists((current) => ({ ...current, 1: list.entries }));
        clearPendingForSetlist(1);
        const entry = list.entries[slot];
        if (entry && entry.name === name) {
          appendLog(
            `Save verified: User ${slotLabel(slot)} now reads "${entry.name}".`,
          );
        } else {
          appendLog(
            `WARNING save verification: User ${slotLabel(slot)} reads "${
              entry?.name ?? '—'
            }", expected "${name}".`,
          );
        }
      } catch (error) {
        const message = errorMessage(error);
        appendLog(`WARNING save verification failed: ${message}`);
        console.error('[POD Go] setlist verification failed', error);
      }
      setUsbBusy(null);
    } catch (error) {
      const message = errorMessage(error);
      setUsbError(message);
      setSaveBackupError(message);
      appendLog(`ERROR save: ${message}`);
      console.error('[POD Go] preset save failed', error);
    } finally {
      setSaveBusy(false);
      setUsbBusy(null);
    }
  }

  /**
   * Rename one User slot on the pedal.
   *
   * Operation 71 stores the **active** preset, so the active slot is renamed
   * directly. Any other slot is recalled first (operation 20), renamed while
   * it is active, then the previous preset is recalled back. Unsaved pedal
   * edits are offered Save / Don't save / Cancel before the pedal moves.
   */
  async function renameSlotOnPedal(slot: number, name: string): Promise<void> {
    const connection = connectionRef.current;
    if (!connection || actionBusy) {
      return;
    }
    const error = validatePresetName(name);
    if (error) {
      setActionError(error);
      return;
    }
    const current = structureRef.current;
    const activeSlot =
      current?.preset.setlist === 1 ? current.preset.slot : null;
    if (activeSlot === slot) {
      await writeRename(name);
      return;
    }
    if (!(await confirmDiscardPedalDrafts())) {
      return;
    }

    const previous =
      current?.preset.setlist !== undefined &&
      current.preset.setlist !== null &&
      current.preset.slot !== null
        ? {
            setlist: current.preset.setlist === 0 ? (0 as const) : (1 as const),
            slot: current.preset.slot,
          }
        : null;

    setActionError(null);
    setActionBusy(true);
    setUsbBusy(`Renaming User ${slotLabel(slot)}…`);
    appendLog(
      `Renaming User ${slotLabel(slot)} to "${name}" on the pedal ` +
        '(recall, operation 71, then restore the previous preset)…',
    );
    try {
      await flushLiveWrites();
      await recallPreset(connection, { setlist: 1, slot }, reportProgress);
      const result = await savePreset(
        connection,
        { slot, name },
        reportProgress,
      );
      appendLog(
        `Rename accepted after ${result.attempts} attempt(s) at User ` +
          `${slotLabel(slot)}.`,
      );
      setLocalName(1, slot, name);
      setLocalDocs((currentDocs) => {
        const key = localKey(1, slot);
        const doc = currentDocs[key];
        if (!doc) {
          return currentDocs;
        }
        const renamed = clonePreset(doc);
        setImportedName(renamed, name);
        return { ...currentDocs, [key]: renamed };
      });
      clearPending(1, slot);

      if (previous) {
        await recallPreset(connection, previous, reportProgress);
        await loadActivePreset(
          connection,
          `Restored ${SETLIST_LABELS[previous.setlist]} ${slotLabel(
            previous.slot,
          )} after the rename…`,
        );
      } else {
        await loadActivePreset(
          connection,
          `Reading User ${slotLabel(slot)} after the rename…`,
        );
      }

      const list = await readSetlist(connection, 1, reportProgress);
      setSetlists((state) => ({ ...state, 1: list.entries }));
      clearPendingForSetlist(1);
      const entry = list.entries[slot];
      if (entry?.name === name) {
        appendLog(
          `Rename verified: User ${slotLabel(slot)} now reads "${entry.name}".`,
        );
      } else {
        appendLog(
          `WARNING rename verification: User ${slotLabel(slot)} reads "${
            entry?.name ?? '—'
          }", expected "${name}".`,
        );
      }
    } catch (error) {
      const message = errorMessage(error);
      setActionError(`Rename failed: ${message}`);
      appendLog(`ERROR rename User ${slotLabel(slot)}: ${message}`);
      console.error('[POD Go] slot rename failed', error);
    } finally {
      setActionBusy(false);
      setUsbBusy(null);
    }
  }

  /**
   * Rename the active User preset on the pedal (operation 71).
   *
   * Operation 71 stores the active preset's metadata, so this is only offered
   * when the editor shows the active preset and it belongs to the User setlist.
   * One gate: the write button. No confirmation dialog.
   */
  async function writeRename(name: string) {
    const connection = connectionRef.current;
    if (!connection || actionBusy) {
      return;
    }
    if (!activePresetLoaded) {
      setActionError('Read the active preset from the pedal first.');
      return;
    }
    if (
      !structure ||
      structure.preset.setlist !== 1 ||
      structure.preset.slot === null
    ) {
      setActionError(
        'Renaming on the pedal is limited to the active preset in the User setlist.',
      );
      return;
    }
    const error = validatePresetName(name);
    if (error) {
      setActionError(error);
      return;
    }
    const slot = structure.preset.slot;

    setActionError(null);
    setActionBusy(true);
    setUsbBusy('Renaming preset…');
    appendLog(
      `Renaming the active preset to "${name}" at User ${slotLabel(slot)}…`,
    );
    try {
      // The pedal stores its edit buffer, so any queued live edit must land
      // before the rename or it would be stored under the old name.
      await flushLiveWrites();
      const result = await savePreset(connection, { slot, name }, reportProgress);
      appendLog(
        `Rename accepted after ${result.attempts} attempt(s); frame ` +
          `${frameHex(result.frame)}.`,
      );
      setLocalName(1, slot, name);
      setStructure((current) =>
        current?.preset.setlist === 1 && current.preset.slot === slot
          ? { ...current, preset: { ...current.preset, name } }
          : current,
      );
      setLocalDocs((current) => {
        const key = localKey(1, slot);
        const doc = current[key];
        if (!doc) {
          return current;
        }
        const renamed = clonePreset(doc);
        setImportedName(renamed, name);
        return { ...current, [key]: renamed };
      });
      clearPending(1, slot);
      setDirty(false);
      setFreshBackup(null);

      const list = await readSetlist(connection, 1, reportProgress);
      setSetlists((current) => ({ ...current, 1: list.entries }));
      clearPendingForSetlist(1);
      const entry = list.entries[slot];
      if (entry?.name === name) {
        appendLog(`Rename verified: User ${slotLabel(slot)} now reads "${name}".`);
      } else {
        appendLog(
          `WARNING rename verification: User ${slotLabel(slot)} reads "${
            entry?.name ?? '—'
          }", expected "${name}".`,
        );
      }
    } catch (error) {
      const message = errorMessage(error);
      setActionError(message);
      appendLog(`ERROR rename: ${message}`);
      console.error('[POD Go] rename failed', error);
    } finally {
      setActionBusy(false);
      setUsbBusy(null);
    }
  }

  /**
   * Copy the pedal's active preset into another User slot with operation 71.
   *
   * Operation 71 stores the pedal's current edit buffer under a destination
   * slot and name, so copying the preset the editor already has active needs
   * no body stream. Pending model/parameter drafts are applied first, exactly
   * like Save, so the copy matches what is on screen. The destination name is
   * read back afterwards; a mismatch is reported instead of assumed.
   *
   * The op-71 frame is taken from a POD Go Edit capture (writes.md §2.5). It
   * has not been validated from this build on hardware.
   */
  async function writeActivePresetToSlot(
    destSlot: number,
    name: string,
  ): Promise<void> {
    const connection = connectionRef.current;
    if (!connection) {
      return;
    }
    if (!activePresetLoaded) {
      setActionError('Read the active preset from the pedal before copying it.');
      return;
    }
    const error = validatePresetName(name);
    if (error) {
      setActionError(error);
      return;
    }

    if (actionBusy) {
      return;
    }
    setActionError(null);
    setActionBusy(true);
    setUsbBusy('Copying the active preset…');
    appendLog(
      `Copy: storing the active preset as "${name}" in User ` +
        `${slotLabel(destSlot)} (operation 71)…`,
    );
    try {
      const applied = await applyPendingDrafts(connection);
      if (applied.models + applied.params > 0) {
        appendLog(
          `Copy: ${applied.models} model(s) and ${applied.params} ` +
            'parameter draft(s) applied before storing the destination.',
        );
      }
      const stored = await savePreset(
        connection,
        { slot: destSlot, name },
        reportProgress,
      );
      appendLog(
        `Copy: active preset stored at User ${slotLabel(destSlot)} after ` +
          `${stored.attempts} attempt(s); frame ${frameHex(stored.frame)}.`,
      );

      // The pedal owns this slot now; drop a stale browser draft for it.
      const key = localKey(1, destSlot);
      setLocalDocs((current) => {
        if (!(key in current)) {
          return current;
        }
        const next = { ...current };
        delete next[key];
        return next;
      });
      clearSlotDirty(key);
      setFreshBackup(null);

      // Confirm the destination name; the body came from the edit buffer, so
      // the name is the only value op 71 lets us check directly.
      try {
        const list = await readSetlist(connection, 1, reportProgress);
        setSetlists((current) => ({ ...current, 1: list.entries }));
        const entry = list.entries[destSlot];
        if (entry?.name === name) {
          setSaveNotice({
            kind: 'info',
            text:
              `Copied the active preset to User ${slotLabel(destSlot)} as ` +
              `“${name}”. Recall that slot on the pedal to verify the sound.`,
          });
          appendLog(
            `Copy verified: User ${slotLabel(destSlot)} reads "${entry.name}".`,
          );
        } else {
          setSaveNotice({
            kind: 'error',
            text:
              `The pedal accepted the copy, but User ${slotLabel(destSlot)} ` +
              `reads “${entry?.name || 'empty'}”, expected “${name}”.`,
          });
          appendLog(
            `WARNING copy verification: User ${slotLabel(destSlot)} reads ` +
              `"${entry?.name ?? '—'}", expected "${name}".`,
          );
        }
      } catch (error) {
        appendLog(`WARNING copy verification failed: ${errorMessage(error)}`);
        setSaveNotice({
          kind: 'info',
          text:
            `The active preset was sent to User ${slotLabel(destSlot)} as ` +
            `“${name}”, but the setlist could not be re-read to verify it.`,
        });
      }
    } catch (error) {
      const message = errorMessage(error);
      setActionError(message);
      setSaveNotice({ kind: 'error', text: `Copy failed: ${message}` });
      appendLog(`ERROR copy active preset: ${message}`);
      console.error('[POD Go] active-preset copy failed', error);
    } finally {
      setActionBusy(false);
      setUsbBusy(null);
    }
  }

  /**
   * Write a pedal-body blob to one User slot with operation 5.
   *
   * Shared by **Paste**, **Move** and **Copy to…**. The caller already has a
   * body (the clipboard, a slot read or the active preset); the gates are the
   * same: writing armed, one confirmation, then a read-back of the User
   * setlist. A one-entry `.pgbak` is built with the Rust core and replayed by
   * `RestoreFlow`, so the stream framing is exactly the tested restore path.
   * The slot is overwritten; there is no confirmation dialog after the
   * explicit write button.
   */
  async function writeBodyToSlot(
    destSlot: number,
    name: string,
    blob: Uint8Array,
    mode: PasteMode | 'copy',
    source?: { setlist: SetlistKind; slot: number; name: string },
  ): Promise<void> {
    const connection = connectionRef.current;
    if (!connection || actionBusy) {
      return;
    }
    const error = validatePresetName(name);
    if (error) {
      setActionError(error);
      return;
    }

    setActionError(null);
    setActionBusy(true);
    setUsbBusy('Writing preset…');
    appendLog(
      `Writing "${name}" to User ${slotLabel(destSlot)}` +
        (source
          ? ` from ${SETLIST_LABELS[source.setlist]} ${slotLabel(
              source.slot,
            )} ("${source.name || 'unnamed'}")`
          : ' from the clipboard') +
        ` (operation 5, ${blob.length} B)…`,
    );
    try {
      const builder = new BackupBuilder(
        structure?.product ?? '',
        structure?.firmware ?? '',
      );
      let bytes: Uint8Array;
      try {
        builder.add(1, destSlot, name, blob);
        bytes = builder.finish();
      } finally {
        builder.free();
      }

      // A read session may still be draining late replies. Give them a moment
      // to arrive (and drop them) before the op-5 preamble starts, like the
      // write-channel driver does.
      await connection.discard();
      await new Promise((resolve) => window.setTimeout(resolve, 300));
      await connection.discard();

      const result = await restoreFullBackup(connection, bytes, (progress) => {
        if (progress.done > 0) {
          reportProgress(
            `Preset write ${progress.done}/${progress.total}: User slot ${
              progress.slot ?? '—'
            } (${progress.name || 'unnamed'})…`,
          );
        }
      });
      appendLog(`Preset write: ${result.entries} body streamed. Re-reading User…`);

      const list = await readSetlist(connection, 1, reportProgress);
      setSetlists((current) => ({ ...current, 1: list.entries }));
      // The destination now holds the pedal's bytes, so any browser copy of
      // that slot is stale: drop it and let the pedal be the source again.
      const destKey = localKey(1, destSlot);
      setLocalDocs((current) => {
        if (!current[destKey]) {
          return current;
        }
        const next = { ...current };
        delete next[destKey];
        return next;
      });
      clearSlotDirty(destKey);
      setPending((current) =>
        current.filter((item) => item.key !== destKey),
      );
      if (!list.entries[destSlot]?.name) {
        // Operation 5 does not carry the name slot, so show the name the user
        // asked for instead of leaving the row empty.
        updateSetlistName(1, destSlot, name);
      }
      const entry = list.entries[destSlot];
      const nameOk = entry?.name === name;
      if (nameOk) {
        appendLog(`Preset write: User ${slotLabel(destSlot)} reads "${name}".`);
      } else {
        appendLog(
          `WARNING preset write: User ${slotLabel(destSlot)} reads "${
            entry?.name ?? '—'
          }", expected "${name}". The name may not travel with operation 5 ` +
            '(operation 9 is not sent by this build).',
        );
      }

      // A name match does not prove that the body changed. Read the
      // destination back and compare it byte for byte with what was sent, so
      // the page can say whether the copy actually landed.
      let bodyVerified: boolean | null = null;
      try {
        reportProgress(`Verifying the body at User ${slotLabel(destSlot)}…`);
        const written = await readPresetSlot(
          connection,
          1,
          destSlot,
          name,
          reportProgress,
        );
        bodyVerified = sameBytes(written.blob, blob);
        appendLog(
          bodyVerified
            ? `Preset write body verified: User ${slotLabel(
                destSlot,
              )} matches the source byte for byte.`
            : `WARNING preset write body: User ${slotLabel(
                destSlot,
              )} differs from the source (${written.blob.length} B written, ` +
                `${blob.length} B sent).`,
        );
      } catch (readError) {
        appendLog(
          `WARNING preset write body read-back failed: ${errorMessage(
            readError,
          )}`,
        );
      }

      if (bodyVerified === false) {
        setActionError(
          `The pedal accepted the stream, but User ${slotLabel(
            destSlot,
          )} does not read the source body. The slot may not have changed.`,
        );
        setSaveNotice({
          kind: 'error',
          text:
            `The pedal accepted the write, but User ${slotLabel(destSlot)} ` +
            'does not match the source body. Recall the slot and check it ' +
            'before relying on the copy.',
        });
      } else if (bodyVerified === true && nameOk) {
        setSaveNotice({
          kind: 'info',
          text:
            `Copied “${name}” to User ${slotLabel(destSlot)}. The destination ` +
            'body was read back and matches the source byte for byte.',
        });
      } else if (bodyVerified === true) {
        setSaveNotice({
          kind: 'info',
          text:
            `User ${slotLabel(destSlot)} now holds the copied body ` +
            `(verified byte for byte), but its name still reads “${
              entry?.name || 'empty'
            }”. Operation 9 is not sent by this build; recall the slot to ` +
            'verify the sound.',
        });
      } else {
        setSaveNotice({
          kind: 'info',
          text:
            `The preset was streamed to User ${slotLabel(
              destSlot,
            )}, but the destination body could not be read back. ` +
            'Recall the slot on the pedal to verify it.',
        });
      }

      if (mode === 'move' && source) {
        appendLog(
          `Move: the source ${SETLIST_LABELS[source.setlist]} ` +
            `${slotLabel(source.slot)} was not cleared on the pedal.`,
        );
      }
      setFreshBackup(null);
    } catch (error) {
      const message = errorMessage(error);
      setActionError(message);
      appendLog(`ERROR preset write: ${message}`);
      console.error('[POD Go] preset write failed', error);
    } finally {
      setActionBusy(false);
      setUsbBusy(null);
    }
  }

  /** Write the clipboard body to a User slot (Paste / Move paths). */
  /**
   * Write the clipboard to a User slot from the advanced dialog.
   *
   * The dialog stays open after the write, so it would describe the slot the
   * page showed when it opened. A block-level write guard is therefore started
   * *before* the first `await`: the op-71 store and the op-5 stream also use
   * `actionBusy`, and starting it afterwards let their simulated feedback
   * land in the middle of the operation (seen as stray writes in the fake
   * pedal).
   */
  async function writePaste(destSlot: number, name: string, mode: PasteMode) {
    if (!clipboard || !clipboardBlob) {
      setActionError('The clipboard is empty.');
      return;
    }

    if (actionBusy) {
      return;
    }
    const activeLocation = activePresetLocation();
    setActionBusy(true);
    try {
      // The pedal's own edit buffer is a better source than a body read: op 71
      // stores it with its name (captured), while the op-5 stream carries no
      // setlist name. The slot is the one the pedal reported, because the
      // advanced dialog can be open on another slot.
      if (
        mode === 'paste' &&
        connected &&
        activePresetLoaded &&
        activeLocation &&
        clipboard.setlist === activeLocation.setlist &&
        clipboard.slot === activeLocation.slot
      ) {
        await writeActivePresetToSlot(destSlot, name);
        return;
      }
      await writeBodyToSlot(destSlot, name, clipboardBlob, mode, {
        setlist: clipboard.setlist,
        slot: clipboard.slot,
        name: clipboard.name,
      });
    } finally {
      setActionBusy(false);
    }
  }

  /**
   * Which slot the pedal last reported as active, or `null`.
   *
   * The report is set by `loadActivePreset`, so it stays valid while the
   * librarian or the advanced actions show another slot.
   */
  function activePresetLocation(): {
    setlist: SetlistKind;
    slot: number;
  } | null {
    return activePresetAt;
  }

  /** Open the backup/restore dialog; reads stay available, restore is gated. */
  function openBackupDialog() {
    if (!connected || busy) {
      return;
    }
    setBackupError(null);
    setRestoreError(null);
    setBackupOpen(true);
    appendLog('Backup/restore dialog opened.');
  }

  /**
   * Read the requested slots (or both setlists) and download a `.pgbak`.
   *
   * The result becomes the session's fresh backup: restore stays disabled until
   * one exists.
   */
  async function backupToFile(
    targets: BackupTarget[] | null = null,
  ) {
    const connection = connectionRef.current;
    if (!connection || backupBusy || restoreBusy) {
      return;
    }
    const label = targets === null ? 'Full backup' : 'Selected backup';
    setUsbError(null);
    setBackupError(null);
    setRestoreError(null);
    setBackupBusy(true);
    setUsbBusy(`Starting the ${label.toLowerCase()}…`);
    appendLog(
      targets === null
        ? 'Full backup: reading both setlists and every non-empty slot…'
        : `Selected backup: reading ${targets.length} slot(s)…`,
    );
    try {
      const result =
        targets === null
          ? await createFullBackup(connection, reportProgress)
          : await createSelectedBackup(connection, targets, reportProgress);
      const stamp = new Date()
        .toISOString()
        .replace(/[:.]/g, '-')
        .slice(0, 19);
      const file =
        targets === null
          ? `podgo-full-backup-${stamp}.pgbak`
          : `podgo-selected-backup-${stamp}.pgbak`;
      downloadBytes(result.bytes, file);
      setFreshBackup(result.summary);
      appendLog(
        `${label}: ${result.summary.entries.length} preset(s), ` +
          `${result.bytes.length} B, SHA-256 ${result.summary.digest}. ` +
          'Download started.',
      );
      if (result.skipped.length > 0) {
        appendLog(`${label}: ${result.skipped.length} empty slot(s) skipped.`);
      }
    } catch (error) {
      const message = errorMessage(error);
      setBackupError(message);
      setUsbError(message);
      appendLog(`ERROR ${label.toLowerCase()}: ${message}`);
      console.error('[POD Go] backup failed', error);
    } finally {
      setBackupBusy(false);
      setUsbBusy(null);
    }
  }

  /**
   * Read every non-empty User slot (its `.pgb` includes any IRs stored in each
   * preset body) into a downloadable `.pgbak`. Void through
   * {@link backupToFile} when the pedal is connected.
   */
  async function backupUserLibrary(): Promise<void> {
    const user = setlists[1];
    const targets: BackupTarget[] = user
      ? user
          .filter((entry) => entry.name)
          .map((entry) => ({ setlist: 1 as const, slot: entry.slot }))
      : [];
    if (targets.length === 0) {
      setSaveNotice({
        kind: 'info',
        text: 'The User library is empty — nothing to export.',
      });
      return;
    }
    await backupToFile(targets);
  }

  /**
   * Stream a verified `.pgbak` back to the pedal, then re-read both setlists.
   *
   * Destructive: gated by armed writes and one confirmation. Operation 5 only;
   * see `usb/restore.ts`.
   */
  async function restoreBackup(bytes: Uint8Array, summary: BackupVerify) {
    const connection = connectionRef.current;
    if (!connection || restoreBusy) {
      return;
    }

    setUsbError(null);
    setRestoreError(null);
    setRestoreBusy(true);
    setUsbBusy('Restoring…');
    appendLog(
      `Restore: streaming ${summary.entries.length} preset(s) from a file ` +
        `with SHA-256 ${summary.digest}…`,
    );
    try {
      const result = await restoreFullBackup(connection, bytes, (progress) => {
        if (progress.done === 0) {
          reportProgress(`Restore: ${progress.name}…`);
          return;
        }
        const label = progress.setlist === 0 ? 'Factory' : 'User';
        reportProgress(
          `Restore ${progress.done}/${progress.total}: ${label} slot ${
            progress.slot ?? '—'
          } (${progress.name || 'unnamed'})…`,
        );
      });
      appendLog(
        `Restore: ${result.entries} preset(s) streamed; verifying setlist names…`,
      );

      let checked = 0;
      let mismatches = 0;
      for (const setlist of [0, 1] as const) {
        const list = await readSetlist(connection, setlist, reportProgress);
        setSetlists((current) => ({ ...current, [setlist]: list.entries }));
        const expected = summary.entries.filter(
          (entry) => entry.setlist === setlist,
        );
        for (const entry of expected) {
          checked += 1;
          const current = list.entries[entry.slot];
          if (!current || current.name !== entry.name) {
            mismatches += 1;
            if (mismatches <= 8) {
              appendLog(
                `WARNING restore verification: ${
                  setlist === 0 ? 'Factory' : 'User'
                } slot ${entry.slot} reads "${current?.name ?? '—'}", expected "${
                  entry.name
                }".`,
              );
            }
          }
        }
      }
      if (mismatches === 0) {
        appendLog(`Restore verified: ${checked} name(s) match the backup.`);
      } else {
        appendLog(
          `WARNING restore verification: ${mismatches}/${checked} name(s) differ.`,
        );
      }
      // The pedal no longer matches the pre-restore backup.
      setFreshBackup(null);
      setPending([]);
      setBackupOpen(false);
      setUsbBusy(null);
    } catch (error) {
      const message = errorMessage(error);
      setRestoreError(message);
      setUsbError(message);
      appendLog(`ERROR restore: ${message}`);
      console.error('[POD Go] restore failed', error);
    } finally {
      setRestoreBusy(false);
      setUsbBusy(null);
    }
  }

  async function copyLog() {
    if (log.length === 0) {
      return;
    }
    try {
      await navigator.clipboard.writeText(log.join('\n'));
      setLogCopied(true);
      window.setTimeout(() => setLogCopied(false), 1500);
    } catch (error) {
      const message = `Could not copy the log: ${errorMessage(error)}`;
      setUsbError(message);
      appendLog(`ERROR: ${message}`);
      console.error('[POD Go] clipboard write failed', error);
    }
  }

  /**
   * Open Developer tools and bring the WASM/system details into view.
   *
   * The badge lives in the header, so without this the panel is easy to miss.
   */
  function openSystemInfo() {
    if (developerToolsRef.current) {
      developerToolsRef.current.open = true;
    }
    window.requestAnimationFrame(() => {
      document
        .getElementById('system-info')
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      document
        .getElementById('copy-system-info')
        ?.focus({ preventScroll: true });
    });
  }

  function downloadPreset() {
    if (!presetBlob) {
      return;
    }
    downloadBytes(presetBlob, 'podgo-active-preset.bin');
  }

  const moduleReady = module.status === 'ready';
  const busy = usbBusy !== null;
  const connected = deviceInfo !== null;
  /** **Backup (.pgb)** is only offered for the preset opened from a backup. */
  const canExportBackup =
    importedBackup !== null &&
    workingSlot !== null &&
    backupExportKey === localKey(workingSlot.setlist, workingSlot.slot);
  /** User slots that live only in the browser (offline copy or draft). */
  // Bundled factory bodies are also available in the browser, like User copies.
  const browserSlots = new Set([
    ...Object.keys(localDocs),
    ...(factoryBodiesRef.current ?? []).flatMap((preset, slot) =>
      preset ? [localKey(0, slot)] : [],
    ),
  ]);
  const canEditHere = workingDoc !== null || (connected && activePresetLoaded);
  const editable = canEditHere && !busy;
  const editHint = workingDoc
    ? 'Edits change this offline copy. Use Export .pgp to keep them.'
    : 'Changes reach the pedal as you make them. Press Save (Ctrl+S) to store the preset in its slot.';

  /**
   * Ctrl+S / Cmd+S saves the working copy, exactly like the header button:
   * only while a pedal is connected, the active preset is loaded and writing
   * is enabled. Otherwise it explains why, instead of writing.
   */
  const saveRef = useRef(saveWorkingPreset);
  saveRef.current = saveWorkingPreset;
  const saveBlockReason = !connected
    ? 'No POD Go connected. Export .pgp works offline.'
    : !activePresetLoaded
      ? 'Read the active preset from the pedal before saving.'
      : null;
  const saveBlockRef = useRef<string | null>(saveBlockReason);
  saveBlockRef.current = saveBlockReason;
  const undoRef = useRef(undoEdit);
  undoRef.current = undoEdit;
  const redoRef = useRef(redoEdit);
  redoRef.current = redoEdit;
  const copyBlockRef = useRef(copySelectedBlock);
  copyBlockRef.current = copySelectedBlock;
  const pasteBlockRef = useRef(pasteSelectedBlock);
  pasteBlockRef.current = pasteSelectedBlock;
  const removeBlockRef = useRef(removeBlock);
  removeBlockRef.current = removeBlock;
  const renameRef = useRef(renameWorkingPreset);
  renameRef.current = renameWorkingPreset;
  // Effects registered once read the state they closed over. Every action the
  // listener needs goes through a ref that this render refreshes.
  const saveNoticeRef = useRef(setSaveNotice);
  saveNoticeRef.current = setSaveNotice;

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      // Text fields keep their native shortcuts (undo the typed text, paste
      // text, save the page). A focused slider or checkbox is not text entry,
      // so the editor shortcuts still work there.
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      const type = (target as HTMLInputElement | null)?.type;
      const typing =
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        (tag === 'INPUT' &&
          !['range', 'checkbox', 'radio', 'button'].includes(type ?? 'text'));
      if (typing) {
        return;
      }

      // Delete/Backspace removes the selected effect (right-click Remove,
      // None, and this key all use the same path).
      if (
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        (event.key === 'Delete' || event.key === 'Backspace')
      ) {
        event.preventDefault();
        const block = selectedBlockRef.current;
        if (block !== null) {
          removeBlockRef.current(block);
        }
        return;
      }

      // F2 renames the active preset, like the ⋯ menu's Rename.
      if (event.key === 'F2') {
        event.preventDefault();
        renameRef.current();
        return;
      }

      if (!(event.ctrlKey || event.metaKey) || event.altKey) {
        return;
      }
      const key = event.key.toLowerCase();

      if (key === 's') {
        event.preventDefault();
        const reason = saveBlockRef.current;
        if (reason) {
          saveNoticeRef.current({ kind: 'info', text: reason });
          return;
        }
        void saveRef.current();
        return;
      }

      if (key === 'z') {
        event.preventDefault();
        if (event.shiftKey) {
          redoRef.current();
        } else {
          undoRef.current();
        }
        return;
      }

      if (key === 'y') {
        event.preventDefault();
        redoRef.current();
        return;
      }

      if (key === 'c') {
        // Leave a real text selection to the browser.
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed && selection.toString()) {
          return;
        }
        event.preventDefault();
        copyBlockRef.current();
        return;
      }

      if (key === 'v') {
        event.preventDefault();
        pasteBlockRef.current();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Clicking an effect on a live pedal preset switches the pedal's edit focus
  // to that effect (op 78 block-focus), mirroring the official editor. This is
  // always on for a real processing block on the pedal's active preset; the
  // input/output stages are exempt, and an offline copy has no pedal to select
  // on. It fires from the click, not from a selection effect, so loading a
  // preset does not move the pedal's focus on its own.
  function focusLiveBlock(block: number) {
    const connection = connectionRef.current;
    if (!connection || !connected || !activePresetLoaded || workingDoc !== null) {
      return;
    }
    queueLiveWrite(`focus:${block + 1}`, `select block ${block + 1}`, () =>
      focusBlock(connection, { block: block + 1 }, reportProgress),
    );
  }

  return (
    <main
      className="app"
      data-shell={shellBridge?.capabilities.kind}
      data-shell-outdated={
        shellBridge ? String(shellBridge.outdated) : undefined
      }
    >
      <header className="app-bar">
        <div className="brand">
          <div className="brand-title">
            <h1>
              POD Go <span>Editor</span>
            </h1>
            <ModuleBadge module={module} onOpen={openSystemInfo} />
            {shellBridge?.outdated && (
              <span
                id="shell-bridge-warning"
                className="badge shell-warning"
                title={`This app package implements shell adapter v${
                  shellBridge.reportedVersion ?? 'unknown'
                }; the bundled UI expects v${SHELL_API_VERSION}. Update the app package.`}
              >
                App update needed
              </span>
            )}
            <a
              className="github-link"
              href="https://github.com/Ultchad/open-podgoedit"
              target="_blank"
              rel="noreferrer"
              title="Open the source repository on GitHub"
              aria-label="Open the source repository on GitHub"
            >
              <svg
                viewBox="0 0 16 16"
                width="14"
                height="14"
                aria-hidden="true"
                focusable="false"
              >
                <path
                  fill="currentColor"
                  d="M8 0C3.58 0 0 3.58 0 8a8 8 0 0 0 5.47 7.59c.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.42 7.42 0 0 1 2-.27c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"
                />
              </svg>
            </a>
            {canInstall && (
              <button
                id="install-app"
                type="button"
                className="toolbar-button"
                onClick={() => void install()}
                title="Install this editor so it opens offline from your home screen or app menu"
              >
                Install
              </button>
            )}
          </div>
          <p className="subtitle">
            Unofficial preset editor — Rust core in WebAssembly. Works offline;
            connect a pedal for live reads and writes.
          </p>
        </div>

        <div className="header-actions">
          <button
            id="toggle-presets"
            type="button"
            className="toolbar-button presets-toggle"
            aria-expanded={libraryOpen}
            aria-controls="preset-librarian"
            aria-label="Presets"
            title="Show or hide the preset list"
            onClick={() => setLibraryOpen((open) => !open)}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
              focusable="false"
            >
              <path d="M9 6h11M9 12h11M9 18h11M4 6h1M4 12h1M4 18h1" />
            </svg>
          </button>
          <button
            id="connect"
            type="button"
            className="toolbar-button"
            disabled={
              busy || (!connected && (!moduleReady || !usbSupported))
            }
            data-connected={connected}
            title={
              connected
                ? 'Disconnect from this POD Go'
                : androidShell
                  ? 'Connect a POD Go over Android USB host'
                  : desktopShell
                    ? 'Connect a POD Go over desktop USB (libusb)'
                    : 'Connect a POD Go over WebUSB'
            }
            onClick={() => void (connected ? disconnect() : connect())}
          >
            {connected ? 'Disconnect' : 'Connect'}
          </button>

          <button
            id="global-settings"
            type="button"
            className="toolbar-button"
            disabled={!importedBackup?.globals && !connected}
            onClick={() => void openGlobalSettings()}
            title={
              connected
                ? 'Read the pedal Global EQ (op 77) and send changed values (op 25)'
                : importedBackup?.globals
                  ? "Edit the imported backup's Global EQ and EXP 2/FS7-8 setting (offline)"
                  : 'Connect a pedal or import a .pgb backup to edit global settings'
            }
          >
            Global
          </button>

          <button
            id="import-edit-file"
            type="button"
            className="toolbar-button"
            disabled={!moduleReady || busy}
            onClick={() => {
              setImportTarget(null);
              setImportOpen(true);
            }}
            title="Import a POD Go Edit .pgp preset or .pgb backup, or export chosen parts of a .pgb"
          >
            Import/Export
          </button>
        </div>
      </header>

      {!connected && (
        // <p id="offline-notice" className="notice is-offline" role="status">
        //   <strong>No POD Go connected.</strong> Factory names and one default
        //   User preset are loaded so you can edit and export offline. Saving
        //   needs the pedal; <strong>Export .pgp</strong> always works.
        // </p>
        <p id="offline-notice" className="notice is-offline" role="status">
          <strong>No POD Go connected.</strong> Export always works.
        </p>
      )}

      {saveNotice && (
        <p
          id="save-notice"
          className={`notice ${saveNotice.kind === 'error' ? 'is-error' : 'is-info'}`}
          role="alert"
        >
          {saveNotice.text}
          {saveNotice.action && (
            <>
              {' '}
              <button
                id="notice-action"
                type="button"
                className="notice-action"
                onClick={saveNotice.action.run}
              >
                {saveNotice.action.label}
              </button>
            </>
          )}
          {saveNotice.secondaryAction && (
            <>
              {' '}
              <button
                id="notice-action-secondary"
                type="button"
                className="notice-action"
                onClick={saveNotice.secondaryAction.run}
              >
                {saveNotice.secondaryAction.label}
              </button>
            </>
          )}
        </p>
      )}

      <div
        className={`workspace${librarianCollapsed ? ' is-librarian-collapsed' : ''}`}
      >
        {libraryOpen && (
          <button
            type="button"
            className="librarian-scrim"
            aria-label="Close preset list"
            onClick={() => setLibraryOpen(false)}
          />
        )}
        <PresetList
          setlists={setlists}
          activeSetlist={activeSetlist}
          loadedSetlist={loaded?.setlist ?? null}
          loadedSlot={loaded?.slot ?? null}
          canRead={connected && !busy}
          onSetlist={setActiveSetlist}
          onOpenSlot={(setlist, entry) => {
            setLibraryOpen(false);
            openSlot(setlist, entry);
          }}
          onContextMenu={openPresetMenu}
          onMoveSlot={moveSlot}
          browserSlots={browserSlots}
          open={libraryOpen}
          onClose={() => setLibraryOpen(false)}
          collapsed={librarianCollapsed}
          onToggleCollapsed={() => setLibrarianCollapsed((folded) => !folded)}
        />

        <section className="editor-pane">
          {structure ? (
            <PresetView
              structure={structure}
              source={presetSource}
              busy={busy}
              dirty={dirty}
              focusBlock={moveFocus}
              offline={workingDoc !== null}
              canAssignController={
                workingDoc !== null || (connected && activePresetLoaded)
              }
              editable={editable}
              editHint={editHint}
              onEditParam={editWorkingParam}
              onSelectModel={changeModel}
              onSelectionChange={handleSelectionChange}
              onSelectBlock={
                connected && activePresetLoaded && workingDoc === null
                  ? focusLiveBlock
                  : undefined
              }
              canUndo={historyDepth.past > 0}
              canRedo={historyDepth.future > 0}
              onUndo={undoEdit}
              onRedo={redoEdit}
              onEditCopy={
                workingDoc
                  ? undefined
                  : () => {
                      if (createEditableCopy()) {
                        resetHistory();
                      }
                    }
              }
              onMoveBlock={workingDoc || connected ? moveBlock : undefined}
              canMoveLive={featureMove && connected && activePresetLoaded}
              allowExpRange={featureExpController}
              onSetInputType={
                connected && activePresetLoaded && !workingDoc
                  ? (index) => {
                      const connection = connectionRef.current;
                      if (!connection) {
                        return;
                      }
                      queueLiveWrite(
                        `input-type`,
                        `input type ${index}`,
                        async () => {
                          await writeInputType(
                            connection,
                            { index },
                            reportProgress,
                          );
                          // Keep the selector on the pedal's new value even
                          // before the next full read.
                          applyLocalInputType(index);
                        },
                      );
                    }
                  : undefined
              }
              onSelectSnapshot={selectSnapshot}
              onRenameSnapshot={renameSnapshot}
              onSetSnapshotLedColor={setSnapshotLedColor}
              onSetParamController={
                workingDoc || (connected && activePresetLoaded)
                  ? setParamController
                  : undefined
              }
              onSetParamRange={
                workingDoc || (connected && activePresetLoaded)
                  ? setParamRange
                  : undefined
              }
              onSetBypassSwitch={
                workingDoc || (connected && activePresetLoaded)
                  ? setBypassSwitch
                  : undefined
              }
              onSetBlockEnabled={setBlockEnabled}
              canSetBlockEnabled={connected}
              onRemoveBlock={
                structure && !busy ? (block) => removeBlock(block) : undefined
              }
              onPresetMenu={
                currentPresetTarget() ? openCurrentPresetMenu : undefined
              }
              onCopyBlock={copyBlockAt}
              onPasteBlock={pasteBlockAt}
              canPasteBlock={blockClipboard !== null}
              canSave={moduleReady && !writing && connected}
              onSave={() => void saveWorkingPreset()}
              saveTitle={
                !connected
                  ? 'Connect a POD Go to save. Export .pgp works offline.'
                  : !activePresetLoaded
                    ? 'Read the active preset from the pedal first.'
                    : 'Store the preset in its slot (Ctrl+S)'
              }
              canRename={workingDoc !== null}
              onRename={renameWorkingPreset}
              onImportPgpFiles={importDroppedPgpFiles}
            />
          ) : (
            <div className="empty-editor">
              <h2>No preset loaded</h2>
              <p>
                Pick a User preset on the left to edit and export offline, or
                connect a POD Go to read its presets.
              </p>
            </div>
          )}
        </section>
      </div>

      <details
        className="developer-tools"
        id="developer-tools"
        ref={developerToolsRef}
      >
        <summary>Developer tools — pedal reads, backups and raw reports</summary>
        <p className="hint">
          Everything here is for diagnostics and pedal-only operations. Normal
          editing lives in the header and the preset menu.
        </p>

        <section className="device-card">
          <div className="device-head">
            <div>
              <h2>
                POD Go connection (
                {androidShell
                  ? 'Android USB host'
                  : desktopShell
                    ? 'Desktop USB (libusb)'
                    : 'WebUSB'})
              </h2>
              <p className="hint">
                {androidShell
                  ? 'USB host within the Android app. Reads are always available; each pedal write is confirmed.'
                  : desktopShell
                    ? 'Native libusb inside the desktop app. Reads are always available; each pedal write is confirmed.'
                    : 'Chrome or Edge, page served on 127.0.0.1. Reads are always available; each pedal write is confirmed.'}
              </p>
            </div>
            <DeviceBadge
              supported={usbSupported}
              info={deviceInfo}
              busy={usbBusy}
              error={usbError}
            />
          </div>

          {!usbSupported && (
            <p className="inline-error">
              WebUSB is not available, and this page runs outside the Android
              and desktop apps. File reports remain usable offline; Firefox and
              Safari cannot open the device.
            </p>
          )}

          <div className="actions">
            <button
              id="read-factory"
              type="button"
              disabled={!connected || busy}
              onClick={() => void readFromDevice(0)}
            >
              Read Factory
            </button>
            <button
              id="read-user"
              type="button"
              disabled={!connected || busy}
              onClick={() => void readFromDevice(1)}
            >
              Read User
            </button>
            <button
              id="read-preset"
              type="button"
              disabled={!connected || busy}
              onClick={() => void readPresetFromDevice()}
            >
              Read active preset
            </button>
            <button
              id="backup-restore"
              type="button"
              disabled={!connected || busy}
              onClick={openBackupDialog}
            >
              Full backup / restore
            </button>
            <button
              id="preset-actions"
              type="button"
              disabled={!structure || busy}
              onClick={openActionsDialog}
              title="Pedal-only library writes: rename, paste or move a preset body"
            >
              Advanced preset actions
            </button>
            <button
              id="download-preset"
              type="button"
              disabled={!presetBlob}
              onClick={downloadPreset}
              title="Download the raw l6-helix body of the preset read from the pedal"
            >
              Download .bin
            </button>
            <button
              id="save-to-slot"
              type="button"
              disabled={!connected || !activePresetLoaded || busy}
              onClick={openSaveDialog}
              title="Store the active preset in a User slot (metadata only)"
            >
              Save active preset to slot…
            </button>
          </div>

          {deviceInfo && (
            <p className="device-info">
              {describeDevice(deviceInfo)} ·{' '}
              {'live editing'}
            </p>
          )}
          {usbBusy && <p className="progress">{usbBusy}</p>}
          {usbError && <pre className="report error compact">{usbError}</pre>}

          {log.length > 0 && (
            <details className="diagnostics" open={usbError !== null}>
              <summary>Diagnostics log · {log.length} line(s)</summary>
              <div className="actions">
                <button
                  id="copy-log"
                  type="button"
                  onClick={() => void copyLog()}
                >
                  {logCopied ? 'Copied' : 'Copy log'}
                </button>
              </div>
              <pre className="report log">{log.join('\n')}</pre>
            </details>
          )}

          {deviceReport && (
            <div className="device-report">
              <div className="panel-head">
                <h2>
                  {deviceReport.kind === 'setlist'
                    ? `Setlist ${SETLIST_LABELS[deviceReport.setlist]}`
                    : deviceReport.label}
                </h2>
                <span className="source">
                  {deviceReport.chunks} chunk(s)
                  {deviceReport.truncated ? ' · truncated' : ''}
                </span>
              </div>
              <pre className="report">{deviceReport.report}</pre>
            </div>
          )}
        </section>

        <SystemInfo
          coreVersion={module.status === 'ready' ? module.version : null}
          shell={androidShell ? 'android' : desktopShell ? 'desktop' : 'web'}
          webusbSupported={usbSupported}
          device={deviceInfo}
        />

        <section className="feature-card" aria-label="Feature in Deployment">
          <div className="panel-head">
            <h2>Feature in Deployment</h2>
          </div>
          <p className="hint">
            Camera-captured but not yet vetted on hardware. Enabling it opts
            into the live write, so keep a User slot backed up as a <code>.pgb</code>{' '}
            before testing.
          </p>
          <label className="feature-toggle">
            <input
              id="feature-move"
              type="checkbox"
              checked={featureMove}
              onChange={() => {
                const next = !featureMove;
                setFeatureMove(next);
                try {
                  localStorage.setItem('podgo.feature.move', next ? '1' : '0');
                } catch {
                  /* ignore storage failures */
                }
                appendLog(
                  next
                    ? 'Feature in Deployment: effect displacement ENABLED. Op-21 chain uploads will be sent on a connected pedal.'
                    : 'Feature in Deployment: effect displacement disabled. Op-21 chain uploads stay off.',
                );
              }}
            />
            <span>
              <span className="feature-toggle-name">Effect displacement</span>
              <span className="feature-toggle-desc">
                Allow reordering the chain live (operation 21). Off by default:
                a pedal crash on 2026-11-24 is why it needs testing first.
              </span>
            </span>
          </label>
          <label className="feature-toggle">
            <input
              id="feature-exp-controller"
              type="checkbox"
              checked={featureExpController}
              onChange={() => {
                const next = !featureExpController;
                setFeatureExpController(next);
                try {
                  localStorage.setItem(
                    'podgo.feature.exp-controller',
                    next ? '1' : '0',
                  );
                } catch {
                  /* ignore storage failures */
                }
                appendLog(
                  next
                    ? 'Feature in Deployment: EXP controller test ENABLED. Min/Max is editable for EXP 1/2 and EXP Toe (op-37 endpoints are not yet hardware-validated).'
                    : 'Feature in Deployment: EXP controller test disabled. Min/Max stays on footswitches only.',
                );
              }}
            />
            <span>
              <span className="feature-toggle-name">EXP controller test</span>
              <span className="feature-toggle-desc">
                Show the Min/Max sweep for EXP 1/2 and EXP Toe (operation 37
                keys <code>72</code>/<code>73</code>). Off by default because
                those endpoints are not yet capture-confirmed; footswitches
                always show it.
              </span>
            </span>
          </label>
        </section>

        <details className="offline-tools">
          <summary>Offline reports &amp; files</summary>
          <div className="grid">
            {(['preset', 'setlist'] as const).map((kind) => (
              <section className="panel" key={kind}>
                <div className="panel-head">
                  <h2>{LABELS[kind]}</h2>
                  <span className="source">{panels[kind].source || '—'}</span>
                </div>

                <div className="actions">
                  <button type="button" onClick={() => void loadFixture(kind)}>
                    Load fixture
                  </button>
                  <label className="file">
                    <span>Open a file…</span>
                    <input
                      type="file"
                      accept=".bin,application/octet-stream"
                      onChange={(event) => void onFile(kind, event)}
                    />
                  </label>
                </div>

                {panels[kind].error ? (
                  <pre className="report error">{panels[kind].error}</pre>
                ) : (
                  <pre className="report">
                    {panels[kind].text || 'Waiting…'}
                  </pre>
                )}
              </section>
            ))}
          </div>
        </details>
      </details>

      {contextMenu && (
        <PresetMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={menuItems(
            (contextMenu.kind ?? 0) as SetlistKind,
            contextMenu.slot ?? 0,
            contextMenu.fromTitle === true,
          )}
          onClose={() => setContextMenu(null)}
        />
      )}

      <UnsavedChangesDialog
        open={unsavedPrompt !== null}
        canStore={unsavedPrompt?.canStore ?? false}
        onSave={() => answerUnsaved('save')}
        onDiscard={() => answerUnsaved('discard')}
        onCancel={() => answerUnsaved('cancel')}
      />

      <SavePresetDialog
        open={saveOpen}
        busy={busy || saveBusy || saveBackupBusy}
        defaultSlot={
          structure?.preset.setlist === 1 ? structure.preset.slot : null
        }
        defaultName={structure?.preset.name ?? ''}
        backup={saveBackup}
        backupBusy={saveBackupBusy}
        backupError={saveBackupError}
        onClose={() => {
          setSaveOpen(false);
          setSaveBackup(null);
          setSaveBackupError(null);
        }}
        onPrepareBackup={(slot) => void prepareSaveBackup(slot)}
        onSave={(slot, name) => void saveToSlot(slot, name)}
      />

      <BackupRestoreDialog
        open={backupOpen}
        connected={connected}
        writeArmed={connected}
        busy={busy || saveBusy}
        setlists={setlists}
        freshBackup={freshBackup}
        backupBusy={backupBusy}
        backupError={backupError}
        restoreBusy={restoreBusy}
        restoreError={restoreError}
        onClose={() => {
          setBackupOpen(false);
          setBackupError(null);
          setRestoreError(null);
        }}
        onCreateBackup={(targets) => void backupToFile(targets)}
        onRestore={(bytes, summary) => void restoreBackup(bytes, summary)}
      />

      <PodgoEditImportDialog
        open={importOpen}
        singleSlot={importTarget !== null}
        onClose={() => {
          setImportOpen(false);
          setImportTarget(null);
        }}
        onOpenPreset={(preset, label, source, backup) => {
          void openImportedPreset(preset, label, source, backup);
        }}
        onImportBackup={importBackupToLibrary}
        onExportBackup={exportBackupSelection}
        canExportFromPedal={connected}
        canExportWorkingBackup={canExportBackup}
        onExportWorkingBackup={() => void exportBackup()}
        onExportWorkingPreset={exportWorkingPreset}
        onExportFullBackup={() => void backupToFile(null)}
        onExportUserLibrary={() => void backupUserLibrary()}
        playlistPresets={
          setlists[1]
            ? setlists[1]
                .filter((entry) => Boolean(localDocs[localKey(1, entry.slot)]))
                .map((entry) => ({ slot: entry.slot, name: entry.name }))
            : []
        }
        onExportPlaylist={exportPlaylist}
      />

      <GlobalSettingsDialog
        open={globalOpen}
        globals={importedBackup?.globals ?? null}
        liveEq={globalLiveEq}
        liveBusy={globalLiveBusy}
        onClose={() => setGlobalOpen(false)}
        onApply={applyGlobalSettings}
      />

      <PresetActionsDialog
        open={actionsOpen}
        busy={busy || saveBusy || restoreBusy || backupBusy}
        connected={connected}
        writeArmed={connected}
        activePresetLoaded={activePresetLoaded}
        structure={structure}
        setlists={setlists}
        clipboard={clipboard}
        pending={pending}
        actionBusy={actionBusy}
        actionError={actionError}
        onClose={() => {
          setActionsOpen(false);
          setActionError(null);
        }}
        onCopy={copyLoadedPreset}
        onClearClipboard={() => {
          setClipboard(null);
          setClipboardBlob(null);
          setClipboardDoc(null);
          appendLog('Clipboard cleared.');
        }}
        onRenameLocal={renameLocal}
        onPasteLocal={pasteLocal}
        onRenameWrite={(name) => void writeRename(name)}
        onPasteWrite={(slot, name, mode) => void writePaste(slot, name, mode)}
      />

      <p id="unofficial-disclaimer" className="disclaimer" role="note">
        <strong>Unofficial project.</strong> Not made, endorsed or supported by
        Line 6 / Yamaha Guitar Group, and not linked to the official POD Go Edit
        software. Use it at your own risk: the author is not responsible for any
        damage to your pedal, presets or data. Always keep a backup.
      </p>

      <footer>
        <span>
          Local only — no outgoing network request. Connect a POD Go for live
          reads and writes.
        </span>
        <span>
          Catalog: id → name → range data from the MIT-licensed openpodgo
          project. Vendor icons are not shipped.
        </span>
      </footer>
    </main>
  );
}

function ModuleBadge({
  module,
  onOpen,
}: {
  module: ModuleState;
  onOpen: () => void;
}) {
  if (module.status === 'loading') {
    return (
      <span className="badge loading" title="Loading WASM…">
        <span className="badge-text">Loading WASM…</span>
      </span>
    );
  }
  if (module.status === 'error') {
    return (
      <span className="badge error" title="WASM unavailable">
        <span className="badge-text">WASM unavailable</span>
      </span>
    );
  }
  return (
    <button
      type="button"
      className="badge ready"
      title={`WASM ready · v${module.version} — click for system info`}
      aria-label={`WASM ready, version ${module.version}. Show system info.`}
      onClick={onOpen}
    >
      <span className="badge-text">WASM ready · v{module.version}</span>
    </button>
  );
}

function DeviceBadge({
  supported,
  info,
  busy,
  error,
}: {
  supported: boolean;
  info: PodgoDeviceInfo | null;
  busy: string | null;
  error: string | null;
}) {
  if (!supported) {
    return <span className="badge error">WebUSB unavailable</span>;
  }
  if (busy) {
    return <span className="badge loading">USB busy</span>;
  }
  if (error) {
    return <span className="badge error">USB error</span>;
  }
  if (info) {
    return (
      <span className="badge ready">
        {info.productName} · {info.productId.toString(16).toUpperCase()}
      </span>
    );
  }
  return <span className="badge idle">No device</span>;
}
