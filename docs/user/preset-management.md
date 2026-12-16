# Preset management

> **Implementation status:** browsing, editing, bounded undo/redo, effect
> copy/paste and offline export are implemented. Pedal writes are opt-in and
> some paths remain unvalidated on hardware; see `docs/protocol/writes.md`.

## 1. Browsing

- **Factory** and **User** setlists each contain 128 slots.
- A slot is the position in the setlist (program change number).
- An index is the stable preset id; the two differ after reordering.
- The browser shows slot and name; dirty state is planned.
- **Search the setlist you are viewing.** The search box above the list filters
  the active tab only: **Factory** searches factory presets and **User**
  searches your User setlist. Matching is case-insensitive and covers preset
  names and slot labels (for example `01A`); each tab keeps its own query. The
  clear button or **Escape** restores the full list, and the count shows the
  matches out of 128.
- **Readable effect and amp names.** Chain tiles are wider and taller, with a
  larger label on a subtle dark backing, up to four lines instead of three.
  The full model name is also in the tile tooltip and on phone layouts the
  label grows again.
- On a phone the librarian is an off-canvas drawer: **Presets** in the header
  opens it, and picking a slot closes it.
- Right-click a block or a preset row for its actions menu. On touch, use a
  long-press; the inspector's **⋯** button opens the same effect menu.

## 2. Reading from the device

1. Connect and wait for **WASM ready** and an open device.
2. Read the Factory or User setlist; the app streams all 128 entries.
3. Click a preset in the librarian to open its full chain over WebUSB.
4. The click reads that slot's body; it does not recall the preset on the
   pedal. **Read active preset** remains the way to see what the pedal plays.

## 3. Editing offline

- Edits apply to a local copy first.
- A preset read from the pedal is edited as a pedal draft: a model change or a
  parameter change shows immediately and is applied by **Save** (op 40 for
  models, op 30 for parameters, then op 71 to store the preset).
- **Edit copy** builds an editable offline copy instead. The copy exports as
  `.pgp`; this build cannot write a preset body back to the pedal.
- **Factory presets offline.** The real fw 2.50 factory bodies are bundled, so
  clicking a factory slot offline opens that tone: the pedal's chain, models
  and parameters, ready to play and edit. The factory slot itself stays
  read-only; edits live in the open preset and export as `.pgp` (opening
  another slot discards them, as the notice says). The factory
  right-click/⋯ menu's **Copy to…** clones the bundled tone into the User
  library, where it can be saved as a browser copy and exported; the title's ⋯
  menu asks which User slot, the librarian uses the first free one, and both
  confirm before replacing an existing preset. A few slots (30D–32C) are empty
  on the pedal and stay empty here; **Import a .pgb…** is still offered for
  bringing in a backup. With the pedal connected, open the factory preset and
  use **Edit copy**.
- **Assign a controller to a parameter** (Snapshots, EXP 1/2, FS 1–8 or EXP
  Toe). On an offline copy or an imported preset the controller button next to
  a parameter name opens a menu with **None · Snapshots · EXP 1 · EXP 2 ·
  FS 1–FS 8 · EXP Toe**; picking one (or **None** to remove it) edits the JSON
  document and can be exported as `.pgp`. Assigning a parameter controller
  never touches the footswitch bypass map or the per-snapshot values. On a live
  preset the same menu writes to the pedal: op 37 assigns Snapshots/EXP/FS and
  op 36 removes the controller. Both are capture-backed but not yet
  hardware-validated. A new assignment starts with a full **0–100 %** sweep;
  see the next bullet to narrow or reverse it. The FS7/FS8 and EXP Toe
  controller numbers are inferred, so treat those choices as experimental.
  FS7/FS8 require *Global Settings >
  Switches/Pedals > EXP 2 FS7/8 = FS7/8*.
- **Set the Min/Max sweep.** Once a parameter follows FS 1–8, two compact
  **Min** and **Max** sliders appear under it (pilot's guide pp. 32–33). The
  values are *controller positions* in percent, not parameter units: **Min**
  is where the parameter lands with the switch off, **Max** with it on. A
  20 % Min and 75 % Max means each 1 % of control travel only moves the
  parameter through the middle part of its range. New assignments start at
  the full sweep, **Min 0 %** and **Max 100 %**. Drag a slider or focus it and
  use the arrow keys; **Home**/**End** jump to 0 and 100 %. Set **Min above
  Max** to reverse the sweep (a warning appears); the editor keeps the
  crossed values instead of sorting them. **Snapshots** has no sweep because
  each snapshot stores its own value, so the sliders disappear for it. Min/Max
  is editable on an offline copy (stored as `@min`/`@max` and exported as
  `.pgp`) and on a live preset, where it re-sends op 37 with keys `72`/`73`.
- **EXP 1/2 and EXP Toe sweeps are behind a Developer tools toggle.** Those
  same sliders stay hidden for the expression pedals and the toe switch until
  **Developer tools → EXP controller test** is ticked, and the editor refuses
  to write an EXP sweep while it is off. The choice is remembered in the
  browser. The gate exists because the live op-37 endpoints are not yet
  validated on hardware; footswitches always show Min/Max.

- **Assign an effect to a footswitch (bypass).** With a block selected, the
  **FS** chip in the inspector header opens **None · FS1–FS8 · EXP Toe**.
  Offline, choosing a switch edits the document (export as `.pgp`) so that
  stomping it toggles the block; several blocks may share one switch (the
  manual's "Merge") and clearing one leaves the others. The footer chips
  (`FS1 → Amp`) show the result. On a live preset, choosing a switch sends op 56
  and **None** sends the distinct op 57 with the block's current group. Both are
  capture-backed but not yet hardware-validated. On the wire the switch group
  is 0-based; a 2026-12-07 official-editor capture confirms `6`, `7` and `8`
  for **FS7**, **FS8** and **EXP Toe**. This is the bypass assignment, separate
  from a parameter's controller.
- The chain view lets you enable/disable and reorder blocks where supported.
- Parameter edits validate against the model definition's min/max.
- Undo/redo is local to the tab and keeps the **last 50 edits** for the loaded
  preset. `Ctrl/Cmd+Z` undoes, `Ctrl/Cmd+Shift+Z` or `Ctrl/Cmd+Y` redoes; the
  two arrows next to the tempo do the same. The history is cleared when another
  preset is opened, after a successful **Save** or **Export**, and when
  **Edit copy** creates a new document. It is not persisted across reloads.

## 4. Dirty state

A preset is **dirty** when local changes differ from the last read/saved
version. The app never marks a preset clean without a successful save or an
explicit discard.

Leaving a live preset with unsaved changes opens **These preset changes are
not saved** with three buttons: **Yes** stores the preset first (op 71), **No**
discards the live changes, and **Cancel** stays on the preset. The dialog is
also used before a recall or another slot load, so the choice is explicit.

## 5. Copy, paste, duplicate, move, delete

- **Copy an effect between presets:** select an amp or effect block, press
  `Ctrl/Cmd+C`, open another preset, select the destination slot and press
  `Ctrl/Cmd+V`. The in-tab effect clipboard carries the model and its parameter
  values; bypass and snapshot assignments stay with the destination block. On
  the active pedal preset, **Save** sends operation 40 and the copied parameter
  drafts (op 30); on an offline copy it edits the JSON document. Input, Output
  and empty slots cannot be the source, and the usual single-role rules
  (one Amp, Cab, Wah, … per preset) still apply.
- The **preset** clipboard (right-click **Copy** / **Paste**) is separate: it
  moves whole slots in the librarian, not blocks inside a preset.
- Duplicate creates a new local preset with a new id.
- Move changes slot order locally; synchronization is a separate, explicit step.
- **Delete an effect** removes an amp, effect or looper block, clearing the slot
  back to empty. Use the right-click **Remove** item, the **Delete**/`Backspace`
  key with a block selected, or the **None** category tab in the **Models**
  pane. On an offline copy it edits the JSON document (export as `.pgp` to keep
  it); on a connected pedal it removes the effect in the preset being played
  (operations 28 then 78) and **Save** stores the result. Input and Output are
  fixed stages and cannot be removed.

## 6. Comparing presets

The compare view shows only meaningful differences: model, enabled state,
parameter values, controller assignments and snapshots. Unknown fields are
listed as opaque differences, not hidden.

## 7. Synchronization

- **Device → app:** changes made on the pedal appear as events; the active
  preset refreshes.
- **App → device:** requires an explicit **Apply** action, a backup and
  confirmation.
- Conflicts (same field changed on both sides) prompt the user.

## 8. Safety rules

- Always export a backup before applying changes.
- Writing is disabled in the read-only milestone.
- Object-14 integrity is not yet understood; the app verifies by re-reading,
  not by recomputing a checksum.

## 9. Keyboard

Implemented in the web app:

| Action | Shortcut |
|---|---|
| Undo | `Ctrl/Cmd+Z` |
| Redo | `Ctrl/Cmd+Shift+Z` or `Ctrl/Cmd+Y` |
| Save | `Ctrl/Cmd+S` |
| Copy the selected effect | `Ctrl/Cmd+C` |
| Paste the copied effect | `Ctrl/Cmd+V` |
| Delete the selected effect | `Delete` or `Backspace` |

These shortcuts are ignored while a text field has focus, so typing and native
text editing keep working. Planned but not implemented: duplicate (`Ctrl/Cmd+D`)
and next/previous preset (`↓` / `↑`).
