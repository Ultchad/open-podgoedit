// Preset editor pane: toolbar, signal chain and inspector, in the POD Go Edit
// layout. The values come from the structured view rendered by the Rust core.
// Parameter edits update the working copy only; the page writes them when the
// user saves. Toolbar actions stay deliberately small: save and export live
// here, everything else is in the header or the right-click menu.

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  categoryColor,
  modelById,
  processingChain,
  slotLabel,
} from '../catalog';
import { MAX_SNAPSHOT_NAME_LENGTH } from '../presetName';
import {
  // SNAPSHOT_LED_COLORS,
  snapshotLedColor,
  snapshotLedSwatchClass,
} from '../snapshot';
import type {
  CatalogModel,
  ControllerAssignment,
  PresetStructure,
  Selection,
} from '../types';
import BlockInspector from './BlockInspector';
import PresetMenu, { type PresetMenuEntry } from './PresetMenu';
import SignalChain from './SignalChain';
import SnapshotMenu from './SnapshotMenu';

interface Props {
  structure: PresetStructure;
  source: string;
  busy: boolean;
  /** The working copy changed since it was opened or saved. */
  dirty: boolean;
  /**
   * Select a processing block after a move. The token changes on every move so
   * the same destination index still re-applies; without this the inspector
   * stayed on the source slot and a second move acted on the wrong effect.
   */
  focusBlock?: { index: number; token: number } | null;
  /** The preset has an offline JSON document that can be exported. */
  offline: boolean;
  /** True when a parameter's EXP/FS/bypass controller can be authored here:
   * an offline draft, or a connected pedal with the active preset loaded. */
  canAssignController: boolean;
  /** This preset can be edited in the page right now (drafts only). */
  editable: boolean;
  /** Hint shown above the parameter controls. */
  editHint: string | null;
  onEditParam: (block: number, paramIndex: number, value: number) => void;
  /** Load a model into the selected block (may build an editable copy). */
  onSelectModel?: (index: number | null, model: CatalogModel) => void;
  /** Report the selected chain position so page-level shortcuts know the target. */
  onSelectionChange?: (selection: Selection) => void;
  /** The user clicked a processing block (live op-78 block focus). */
  onSelectBlock?: (index: number) => void;
  /** Bounded undo/redo for edits to this preset. */
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** Create an editable offline copy of a pedal-read preset. */
  onEditCopy?: () => void;
  /** Reorder blocks by drag and drop; absent for read-only presets. */
  onMoveBlock?: (from: number, to: number) => void;
  /** When set, the live chain-reorder (op 21, Feature in Deployment) is armed. */
  canMoveLive?: boolean;
  /**
   * Show the Min/Max sweep for EXP controllers (Feature in Deployment). Off
   * by default: the op-37 endpoints are not hardware-validated yet.
   */
  allowExpRange?: boolean;
  /** Select one snapshot in an offline draft. */
  onSelectSnapshot?: (index: number) => void;
  /** Rename one snapshot; absent for read-only presets. */
  onRenameSnapshot?: (index: number, name: string) => void;
  /** Change a snapshot's LED palette colour; absent for read-only presets. */
  onSetSnapshotLedColor?: (index: number, color: number) => void;
  /** Assign or remove a controller on a parameter (offline draft, or Snapshots live). */
  onSetParamController?: (
    block: number,
    paramIndex: number,
    controller: number | null,
  ) => void;
  /**
   * Move an existing controller assignment's Min/Max sweep. The values are
   * controller positions (`0`…`1`); `min > max` reverses the sweep.
   */
  onSetParamRange?: (
    block: number,
    paramIndex: number,
    controller: number,
    min: number,
    max: number,
  ) => void;
  /** Assign or remove the selected block's bypass footswitch (offline draft). */
  onSetBypassSwitch?: (block: number, group: number | null) => void;
  /** Bypass or enable a block in the active snapshot. */
  onSetBlockEnabled?: (block: number, enabled: boolean) => void;
  /** Set the input stage's discrete input type (op 42); live-only. */
  onSetInputType?: (index: number) => void;
  /** Remove one effect from the active preset (operations 28 then 78). */
  onRemoveBlock?: (block: number) => void;
  /**
   * The page turns the first bypass tap on a pedal-read preset into an
   * editable copy, so the toggle stays visible even without a working copy.
   */
  canSetBlockEnabled?: boolean;
  /** Open the page-level preset menu (the ⋯ next to the preset name). */
  onPresetMenu?: (x: number, y: number) => void;
  /** Copy one processing slot to the in-tab effect clipboard. */
  onCopyBlock?: (index: number) => void;
  /** Paste the effect clipboard into one processing slot. */
  onPasteBlock?: (index: number) => void;
  /** True when the effect clipboard holds something. */
  canPasteBlock?: boolean;
  canSave: boolean;
  onSave: () => void;
  saveTitle: string;
  canRename: boolean;
  onRename: () => void;
  /** Import files dropped onto the preset view (validated by the page). */
  onImportPgpFiles?: (files: File[]) => void | Promise<void>;
}

const SETLISTS = ['Factory', 'User'] as const;

export default function PresetView({
  structure,
  source,
  busy,
  dirty,
  focusBlock,
  offline,
  canAssignController,
  editable,
  editHint,
  onEditParam,
  onSelectModel,
  onSelectionChange,
  onSelectBlock,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onEditCopy,
  onMoveBlock,
  canMoveLive,
  allowExpRange = false,
  onSelectSnapshot,
  onRenameSnapshot,
  onSetSnapshotLedColor,
  onSetParamController,
  onSetParamRange,
  onSetBypassSwitch,
  onSetInputType,
  onSetBlockEnabled,
  canSetBlockEnabled = false,
  onRemoveBlock,
  onPresetMenu,
  onCopyBlock,
  onPasteBlock,
  canPasteBlock = false,
  canSave,
  onSave,
  saveTitle,
  // canRename,
  // onRename,
  onImportPgpFiles,
}: Props) {
  const processing = processingChain(structure.chain);
  const [selected, setSelected] = useState<Selection>(() =>
    firstSelection(processing),
  );
  const [editingSnapshot, setEditingSnapshot] = useState<number | null>(null);
  const [snapshotDraft, setSnapshotDraft] = useState('');
  const [snapshotMenu, setSnapshotMenu] = useState<{
    x: number;
    y: number;
    index: number;
  } | null>(null);
  const [blockMenu, setBlockMenu] = useState<{
    x: number;
    y: number;
    index: number;
  } | null>(null);
  const [longPressTimer, setLongPressTimer] = useState<number | null>(null);
  const [dropState, setDropState] = useState<'idle' | 'over' | 'importing'>(
    'idle',
  );
  const dragDepth = useRef(0);

  const carriesFiles = (event: React.DragEvent): boolean =>
    Array.from(event.dataTransfer?.types ?? []).includes('Files');

  // Reset on a new preset, not on an edit: a parameter write replaces the
  // structure object, and resetting there would jump back to the first slot.
  const presetKey = `${structure.preset.setlist}:${structure.preset.slot}:${structure.preset.name}`;
  useEffect(() => {
    setSelected(firstSelection(processingChain(structure.chain)));
    setEditingSnapshot(null);
    setSnapshotMenu(null);
    setBlockMenu(null);
  }, [presetKey]);

  // Follow a block that was just moved. App bumps the token after every move,
  // so the destination is applied even when it matches the current selection.
  useEffect(() => {
    if (!focusBlock) {
      return;
    }
    if (focusBlock.index < 0 || focusBlock.index >= processing.length) {
      return;
    }
    setSelected(focusBlock.index);
  }, [focusBlock]);

  // The page owns copy/paste shortcuts, so it needs the current selection.
  useEffect(() => {
    onSelectionChange?.(selected);
  }, [selected, onSelectionChange]);

  const selectedEntry =
    selected === 'input'
      ? (structure.chain.find((entry) => entry.kind === 'input') ?? null)
      : selected === 'output'
        ? (structure.chain.find((entry) => entry.kind === 'output') ?? null)
        : (processing[selected] ?? null);

  // Categories already used by the *other* blocks: a preset has at most one
  // Amp, Cab, Vol, Wah, Send/Return and Looper.
  const usedModelCategories = useMemo(() => {
    const used = new Set<string>();
    const skip = selectedIndex(selected);
    for (const item of structure.chain) {
      if (item.kind !== 'block' && item.kind !== 'looper') {
        continue;
      }
      if (skip !== null && item.slot === skip + 1) {
        continue;
      }
      const category = modelById(item.modelId)?.category;
      if (category) {
        used.add(category);
      }
    }
    return used;
  }, [structure.chain, selected]);

  const assignments = new Map<number, string>();
  for (const fs of structure.footswitches) {
    // Key 8 of a switch target is the 1-based processing slot.
    assignments.set(fs.block - 1, fs.switch);
  }

  const slot = structure.preset.slot;
  const name = structure.preset.name || 'Active preset';
  const setlist =
    structure.preset.setlist === 0 || structure.preset.setlist === 1
      ? SETLISTS[structure.preset.setlist]
      : null;

  const snapshotIndex =
    structure.currentSnapshot !== null &&
    structure.currentSnapshot >= 0 &&
    structure.currentSnapshot < structure.snapshots.length
      ? structure.currentSnapshot
      : 0;
  const activeSnapshot = structure.snapshots[snapshotIndex] ?? null;
  // const activeLed = snapshotLedColor(activeSnapshot?.ledColor ?? 0);
  const snapshotEditable = Boolean(
    onRenameSnapshot || onSelectSnapshot || onSetSnapshotLedColor,
  );
  const menuSnapshot =
    snapshotMenu && structure.snapshots[snapshotMenu.index]
      ? structure.snapshots[snapshotMenu.index]
      : null;

  // Mobile long-press helpers
  const startLongPress = (index: number, event: React.TouchEvent) => {
    if (!snapshotEditable) return;
    const timer = window.setTimeout(() => {
      const touch = event.touches[0];
      setBlockMenu(null);
      setSnapshotMenu({ x: touch.clientX, y: touch.clientY, index });
    }, 500);
    setLongPressTimer(timer as unknown as number);
  };

  const cancelLongPress = () => {
    if (longPressTimer) {
      window.clearTimeout(longPressTimer);
      setLongPressTimer(null);
    }
  };

  // Base controller assignments and the values the active snapshot recalls for
  // the selected block. The inspector uses both to draw the camera toggle and
  // the bypass button.
  const blockIndex = selectedIndex(selected);
  const controllers = new Map<number, ControllerAssignment>();
  const snapshotValues = new Set<number>();
  if (blockIndex !== null) {
    for (const controller of structure.controllers) {
      if (controller.block === blockIndex) {
        controllers.set(controller.paramIndex, controller);
      }
    }
    for (const value of activeSnapshot?.controllers ?? []) {
      if (value.block === blockIndex) {
        snapshotValues.add(value.paramIndex);
      }
    }
  }

  // Bypass footswitch attached to the selected block (1-based slot in the
  // structure). Several blocks may share the same switch ("Merge").
  const footswitchGroup =
    blockIndex === null
      ? undefined
      : structure.footswitches.find((fs) => fs.block === blockIndex + 1)
          ?.group;

  /** Start editing a snapshot label inline (double-click on the chip). */
  function startSnapshotRename(index: number): void {
    if (!onRenameSnapshot) {
      return;
    }
    setSnapshotDraft(structure.snapshots[index]?.name ?? '');
    setEditingSnapshot(index);
  }

  /** Enter accepts; anything else cancels (blur keeps the old name). */
  function commitSnapshotRename(): void {
    if (editingSnapshot === null) {
      return;
    }
    const index = editingSnapshot;
    setEditingSnapshot(null);
    onRenameSnapshot?.(index, snapshotDraft.trim());
  }

  /** Right-click, long-press or the inspector ⋯ button all land here. */
  function openBlockMenu(index: number, x: number, y: number): void {
    setSelected(index);
    setSnapshotMenu(null);
    setBlockMenu({ x, y, index });
  }

  const menuEntry = blockMenu ? (processing[blockMenu.index] ?? null) : null;
  const menuEmpty =
    !menuEntry || menuEntry.kind === 'empty' || menuEntry.kind === 'unknown';
  const menuModel =
    menuEntry && (menuEntry.kind === 'block' || menuEntry.kind === 'looper')
      ? modelById(menuEntry.modelId)
      : null;
  const menuCopyable =
    menuEntry?.kind === 'block' || menuEntry?.kind === 'looper';
  const menuPasteable =
    menuEntry?.kind === 'block' ||
    menuEntry?.kind === 'looper' ||
    menuEntry?.kind === 'empty';
  // Input/output are fixed ends, so the outermost processing slots cannot move
  // further out.
  const atFirstSlot = blockMenu ? blockMenu.index <= 0 : true;
  const atLastSlot = blockMenu
    ? blockMenu.index >= processing.length - 1
    : true;
  const menuItems: PresetMenuEntry[] = blockMenu
    ? [
        {
          id: 'block-menu-copy',
          label: menuModel ? `Copy ${menuModel.display}` : 'Copy effect',
          hint: 'Ctrl+C',
          disabled: !onCopyBlock || !menuCopyable,
          onSelect: () => onCopyBlock?.(blockMenu.index),
        },
        {
          id: 'block-menu-paste',
          label: 'Paste effect',
          hint: 'Ctrl+V',
          disabled: !onPasteBlock || !canPasteBlock || !menuPasteable,
          onSelect: () => onPasteBlock?.(blockMenu.index),
        },
        // Reordering on the pedal (operation 21) crashed the pedal on
        // 2026-11-24. The official-editor capture now shows the offset-table
        // difference and the encoder reproduces both captured uploads byte
        // for byte, but nothing is sent until a dedicated hardware test on a
        // User slot backed up as .pgb; see
        // docs/development/manual-testing-todo.md — the live op-21 move. The entries stay
        // disabled instead of disappearing so the reason is visible.
        'separator',
        {
          id: 'block-menu-move-left',
          label: 'Move left',
          hint: canMoveLive ? undefined : 'Disabled: awaiting pedal test',
          disabled: !canMoveLive || menuEmpty || atFirstSlot,
          title: canMoveLive
            ? 'Move this effect one slot left on the pedal (op 21)'
            : 'Reordering the chain on the pedal (op 21) is disabled until a ' +
              'hardware test on a backed-up User slot. Enable the effect-',
          onSelect: () => onMoveBlock?.(blockMenu.index, blockMenu.index - 1),
        },
        {
          id: 'block-menu-move-right',
          label: 'Move right',
          hint: canMoveLive ? undefined : 'Disabled: awaiting pedal test',
          disabled: !canMoveLive || menuEmpty || atLastSlot,
          title: canMoveLive
            ? 'Move this effect one slot right on the pedal (op 21)'
            : 'Reordering the chain on the pedal (op 21) is disabled until a ' +
              'hardware test on a backed-up User slot. Enable the effect-',
          onSelect: () => onMoveBlock?.(blockMenu.index, blockMenu.index + 1),
        },
        ...(onSetBlockEnabled && menuEntry?.kind === 'block'
          ? ([
              'separator',
              {
                id: 'block-menu-bypass',
                label: menuEntry.enabled
                  ? `Bypass in snapshot ${snapshotIndex + 1}`
                  : `Enable in snapshot ${snapshotIndex + 1}`,
                hint: editable ? undefined : 'Offline copy',
                onSelect: () =>
                  onSetBlockEnabled(blockMenu.index, !menuEntry.enabled),
              },
            ] as PresetMenuEntry[])
          : []),
        ...(onRemoveBlock && menuCopyable
          ? ([
              'separator',
              {
                id: 'block-menu-remove',
                label: menuModel
                  ? `Remove ${menuModel.display}`
                  : 'Remove effect',
                disabled: menuEmpty,
                onSelect: () => onRemoveBlock(blockMenu.index),
              },
            ] as PresetMenuEntry[])
          : []),
      ]
    : [];

  return (
    <div
      className={`preset-view${dropState === 'over' ? ' is-drop-target' : ''}`}
      onDragEnter={(event) => {
        if (!onImportPgpFiles || !carriesFiles(event)) {
          return;
        }
        event.preventDefault();
        dragDepth.current += 1;
        setDropState((current) =>
          current === 'importing' ? current : 'over',
        );
      }}
      onDragOver={(event) => {
        if (!onImportPgpFiles || !carriesFiles(event)) {
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setDropState((current) =>
          current === 'importing' ? current : 'over',
        );
      }}
      onDragLeave={(event) => {
        if (!onImportPgpFiles || !carriesFiles(event)) {
          return;
        }
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) {
          setDropState((current) =>
            current === 'importing' ? current : 'idle',
          );
        }
      }}
      onDrop={(event) => {
        if (!onImportPgpFiles || !carriesFiles(event)) {
          return;
        }
        event.preventDefault();
        dragDepth.current = 0;
        const files = Array.from(event.dataTransfer.files ?? []);
        if (files.length === 0) {
          setDropState('idle');
          return;
        }
        setDropState('importing');
        void Promise.resolve(onImportPgpFiles(files)).finally(() =>
          setDropState('idle'),
        );
      }}
    >
      {dropState !== 'idle' && (
        <div className="preset-drop-overlay" role="status" aria-live="polite">
          <strong>
            {dropState === 'importing'
              ? 'Importing .pgp preset…'
              : 'Drop .pgp preset to replace the open preset'}
          </strong>
          <span>You will be asked to confirm before the slot is replaced.</span>
        </div>
      )}
      <div className="editor-toolbar">
        <div className="preset-title">
          <span className="preset-slot">{slot !== null ? slotLabel(slot) : '——'}</span>
          <span
            className={`preset-title-name${
              dirty || offline ? ' is-unsaved' : ''
            }`}
            title={
              offline
                ? 'Browser copy — not stored on the pedal yet'
                : dirty
                  ? 'Unsaved changes — press Save to write them to the pedal'
                  : 'Preset read from the pedal'
            }
          >
            {name}
          </span>
          <span
            className={[
              'readonly-chip',
              dirty ? 'is-dirty' : '',
              offline ? 'is-offline' : '',
              editable ? 'is-editable' : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            {dirty
              ? 'unsaved changes'
              : offline
                ? 'offline'
                : editable
                  ? 'draft'
                  : 'read-only'}
          </span>
          {onPresetMenu && (
            <button
              id="preset-more"
              type="button"
              className="preset-more"
              aria-label="Preset actions"
              aria-haspopup="menu"
              title="Preset actions: rename, copy, move, export"
              onClick={(event) => {
                event.stopPropagation();
                const rect = event.currentTarget.getBoundingClientRect();
                onPresetMenu(rect.left, rect.bottom + 4);
              }}
            >
              ⋯
            </button>
          )}
        </div>

        <div className="snapshot-row" aria-label="Snapshots">
          {structure.snapshots.slice(0, 4).map((snapshot, index) => {
            if (editingSnapshot === index) {
              return (
                <input
                  key={`edit-${index}`}
                  className="snapshot snapshot-input"
                  aria-label={`Snapshot ${index + 1} name`}
                  value={snapshotDraft}
                  maxLength={MAX_SNAPSHOT_NAME_LENGTH}
                  autoFocus
                  title={`Snapshot name — up to ${MAX_SNAPSHOT_NAME_LENGTH} characters, Enter to accept`}
                  onChange={(event) => {
                    const next = event.target.value
                      .replace(/[^\x20-\x7e]/g, '')
                      .slice(0, MAX_SNAPSHOT_NAME_LENGTH);
                    setSnapshotDraft(next);
                  }}
                  onBlur={() => setEditingSnapshot(null)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      commitSnapshotRename();
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      setEditingSnapshot(null);
                    }
                  }}
                  onClick={(event) => event.stopPropagation()}
                  onDoubleClick={(event) => event.stopPropagation()}
                />
              );
            }
            const fallback = `SNAPSHOT ${index + 1}`;
            const label = snapshot.name || fallback;
            const custom = label.toUpperCase() !== fallback;
            const editableSnapshot = Boolean(
              onSelectSnapshot || onRenameSnapshot,
            );
            const led = snapshotLedColor(snapshot.ledColor);
            return (
              <button
                key={index}
                type="button"
                className={`snapshot${snapshot.valid ? '' : ' is-empty'}${
                  structure.currentSnapshot === index ? ' is-active' : ''
                }`}
                disabled={!editableSnapshot}
                title={
                  editableSnapshot
                    ? `${label} — tap to select, double-tap to rename, long-press for actions`
                    : label
                }
                onClick={() => onSelectSnapshot?.(index)}
                onDoubleClick={() => startSnapshotRename(index)}
                onTouchStart={(e) => startLongPress(index, e)}
                onTouchEnd={cancelLongPress}
                onTouchCancel={cancelLongPress}
                onContextMenu={(event) => {
                  if (!snapshotEditable) {
                    return;
                  }
                  event.preventDefault();
                  event.stopPropagation();
                  setBlockMenu(null);
                  setSnapshotMenu({
                    x: event.clientX,
                    y: event.clientY,
                    index,
                  });
                }}
              >
                <span
                  className={['snapshot-led', snapshotLedSwatchClass(led)]
                    .filter(Boolean)
                    .join(' ')}
                  style={led.color ? { background: led.color } : undefined}
                  aria-hidden="true"
                />
                {custom ? (
                  <>
                    <span className="snapshot-number">{index + 1}</span>
                    <span className="snapshot-name">{label}</span>
                  </>
                ) : (
                  <span className="snapshot-name">{label}</span>
                )}
              </button>
            );
          })}
          {/* {onSetSnapshotLedColor && (
            <button
              type="button"
              className="snapshot-led-picker"
              title={`Footswitch LED colour of snapshot ${snapshotIndex + 1}`}
              onClick={() => {
                const color = prompt(
                  `LED colour for snapshot ${snapshotIndex + 1}`,
                  activeSnapshot?.ledColor !== undefined
                    ? String(activeSnapshot.ledColor)
                    : '0',
                );
                if (color !== null) {
                  const num = Number(color);
                  if (!Number.isNaN(num) && num >= 0 && num < SNAPSHOT_LED_COLORS.length) {
                    onSetSnapshotLedColor(snapshotIndex, num);
                  }
                }
              }}
            >
              <span
                className={`snapshot-led${activeLed.color ? '' : ' is-off'}`}
                style={
                  activeLed.color ? { background: activeLed.color } : undefined
                }
                aria-hidden="true"
              />
              <span>LED colour</span>
            </button>
          )} */}
        </div>

        <div className="toolbar-right">
          <span className="tempo" title="Preset tempo">
            ♩ {structure.tempo !== null ? formatTempo(structure.tempo) : '—'}
          </span>
          <div className="history-actions" role="group" aria-label="Edit history">
            <button
              id="undo-edit"
              type="button"
              className="toolbar-button"
              disabled={!canUndo || busy}
              title="Undo the last edit (Ctrl/Cmd+Z)"
              aria-label="Undo"
              onClick={onUndo}
            >
              ↶
            </button>
            <button
              id="redo-edit"
              type="button"
              className="toolbar-button"
              disabled={!canRedo || busy}
              title="Redo the last undone edit (Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y)"
              aria-label="Redo"
              onClick={onRedo}
            >
              ↷
            </button>
          </div>
          {onEditCopy && (
            <button
              id="edit-copy"
              type="button"
              className="toolbar-button"
              disabled={busy}
              title="Create an editable offline copy of this pedal preset (exports as .pgp, not written back to the pedal)"
              onClick={onEditCopy}
            >
              Edit copy
            </button>
          )}
          {/* <button
            id="rename-preset"
            type="button"
            className="toolbar-button"
            disabled={!canRename || busy}
            title={
              canRename
                ? 'Rename this preset (draft until you save or export)'
                : 'Open a preset to rename it'
            }
            onClick={onRename}
          >
            Rename…
          </button> */}
          <div className="preset-save-export">
            <button
              id="save-preset"
              type="button"
              className="toolbar-button is-primary save-button"
              disabled={!canSave}
              onClick={onSave}
              title={saveTitle}
              aria-label="Save"
            >
              <svg
                viewBox="0 0 16 16"
                width="15"
                height="15"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.4}
                strokeLinejoin="round"
                aria-hidden="true"
                focusable="false"
              >
                <path d="M2.6 2.6h7.9l2.9 2.9v7.9H2.6z" />
                <path d="M5.1 2.6v3.1h5.1V2.6" />
                <path d="M5.1 13.4v-3.2h5.8v3.2" />
              </svg>
            </button>
          </div>
        </div>
      </div>

      <div className="chain-panel">
        <SignalChain
          chain={structure.chain}
          assignments={assignments}
          selected={selected}
          onSelect={(selection) => {
            setSelected(selection);
            if (typeof selection === 'number') {
              onSelectBlock?.(selection);
            }
          }}
          onMoveBlock={onMoveBlock}
          onBlockMenu={
            onCopyBlock ||
            onPasteBlock ||
            onMoveBlock ||
            onSetBlockEnabled ||
            onRemoveBlock
              ? openBlockMenu
              : undefined
          }
        />
      </div>

      <BlockInspector
        entry={selectedEntry}
        index={selectedIndex(selected)}
        editable={editable}
        editHint={editHint}
        onEditParam={onEditParam}
        onSelectModel={
          onSelectModel
            ? (model) => onSelectModel(selectedIndex(selected), model)
            : undefined
        }
        usedModelCategories={usedModelCategories}
        snapshotIndex={snapshotIndex}
        controllers={controllers}
        snapshotValues={snapshotValues}
        footswitchGroup={footswitchGroup}
        onSetBypassSwitch={
          onSetBypassSwitch && blockIndex !== null
            ? (group) => onSetBypassSwitch(blockIndex, group)
            : undefined
        }
        onSetParamController={
          onSetParamController && blockIndex !== null
            ? (paramIndex, controller) =>
                onSetParamController(blockIndex, paramIndex, controller)
            : undefined
        }
        onSetParamRange={
          onSetParamRange && blockIndex !== null
            ? (paramIndex, controller, min, max) =>
                onSetParamRange(blockIndex, paramIndex, controller, min, max)
            : undefined
        }
        canAssignController={canAssignController}
        allowExpRange={allowExpRange}
        onSetInputType={onSetInputType}
        onSetBlockEnabled={
          onSetBlockEnabled && blockIndex !== null
            ? (enabled) => onSetBlockEnabled(blockIndex, enabled)
            : undefined
        }
        canSetBlockEnabled={canSetBlockEnabled}
        onOpenBlockMenu={
          onCopyBlock ||
            onPasteBlock ||
            onMoveBlock ||
            onSetBlockEnabled ||
            onRemoveBlock
            ? (x, y) => {
                if (blockIndex !== null) {
                  openBlockMenu(blockIndex, x, y);
                }
              }
            : undefined
        }
        onRemove={
          onRemoveBlock && blockIndex !== null
            ? () => onRemoveBlock(blockIndex)
            : undefined
        }
      />

      <div className="editor-foot">
        <span className="editor-source" title={source}>
          {source}
        </span>
        <span>
          {structure.product || 'product ?'} · {structure.firmware || 'firmware ?'}
          {setlist ? ` · active in ${setlist}` : ''}
        </span>
        <span className="assignment-strip">
          {structure.footswitches.map((fs, index) => {
            const target = processing[fs.block - 1];
            const targetName =
              target && (target.kind === 'block' || target.kind === 'looper')
                ? (modelById(target.modelId)?.display ?? 'block')
                : '—';
            return (
              <span
                key={`${fs.group}-${fs.block}-${index}`}
                className="assignment"
                style={{
                  borderColor: categoryColor(
                    target && (target.kind === 'block' || target.kind === 'looper')
                      ? (modelById(target.modelId)?.category ?? null)
                      : null,
                  ),
                }}
                title={fs.label || targetName}
              >
                {fs.switch} → {targetName}
              </span>
            );
          })}
        </span>
      </div>

      {blockMenu && (
        <PresetMenu
          x={blockMenu.x}
          y={blockMenu.y}
          items={menuItems}
          label="Effect actions"
          onClose={() => setBlockMenu(null)}
        />
      )}

      {snapshotMenu && menuSnapshot && (
        <SnapshotMenu
          x={snapshotMenu.x}
          y={snapshotMenu.y}
          index={snapshotMenu.index}
          snapshot={menuSnapshot}
          active={structure.currentSnapshot === snapshotMenu.index}
          onRename={() => startSnapshotRename(snapshotMenu.index)}
          onSelect={() => onSelectSnapshot?.(snapshotMenu.index)}
          onClearName={() => onRenameSnapshot?.(snapshotMenu.index, '')}
          onSetLedColor={(color) =>
            onSetSnapshotLedColor?.(snapshotMenu.index, color)
          }
          onClose={() => setSnapshotMenu(null)}
        />
      )}
    </div>
  );
}

function firstSelection(processing: ReturnType<typeof processingChain>): Selection {
  const index = processing.findIndex((entry) => entry.kind !== 'empty');
  return index >= 0 ? index : 0;
}

function selectedIndex(selection: Selection): number | null {
  return typeof selection === 'number' ? selection : null;
}

function formatTempo(tempo: number): string {
  return Number(tempo.toFixed(2)).toString();
}
