# Import and export

> **Implementation status:** the web app imports `.pgp` presets and `.pgb`
> backups, exports `.pgp`/`.pgb` offline, and backs up or restores the pedal as
> `.pgbak`. `.hlx` import and JSON → `l6-helix` conversion are planned; see the
> [roadmap](../roadmap.md).

## 1. Supported formats

| Format | Extension | Direction | Notes |
|---|---|---|---|
| POD Go preset | `.pgp` | import/export | JSON, schema `L6Preset` |
| POD Go backup | `.pgb` | import/export | `AF6L` + zlib streams |
| Editor backup | `.pgbak` | export/restore | Raw `l6-helix` bodies + SHA-256 |
| Helix preset | `.hlx` | planned | JSON authoring format |
| Raw device blob | `.bin` | import (advanced) | `l6-helix` MessagePack |

## 2. Importing a preset

1. Choose **Import/Export**.
2. Select a `.pgp` preset or a `.pgb` backup.
3. The app validates the schema, version and size.
4. Review the summary (name, model count, warnings).
5. Choose a destination User slot or keep it local.

You can also **drag a `.pgp` file directly onto the preset view** (the editor
area). While dragging a file the drop veil says so; on drop only one `.pgp` at a
time is accepted and the extension is checked before the file is read. The app
then parses and validates the JSON as a single POD Go preset (a `.pgb` backup
renamed to `.pgp`, malformed JSON or a file without `data.tone` is rejected
with an error and the library is left unchanged). A valid preset asks for
confirmation, then replaces the preset currently open in the editor (dropping
while User 01A is open replaces 01A) as an offline copy; declining leaves the
slot unchanged and the pedal is never written. Dropping while a read-only
Factory preset is open is rejected with an error. For `.pgb` backups and
choosing a specific slot, use the dialog above.

A `.pgb` backup also lets you choose which parts to bring in: Factory presets,
User presets, impulse responses and globals. Unticking a setlist hides it from
the slot browser. **Import N preset(s)** adds the ticked presets of the checked
setlists to the offline library — leave every slot ticked for all of them, or
tick only the specific presets you want. User presets keep their slot when it
is free; Factory presets and occupied slots go to the first empty User slots,
and nothing already in the library is overwritten. IRs have no editor here and
are only kept for re-export.

Warnings are shown for unknown models, out-of-range parameters and unknown
fields. Unknown fields are preserved even when not displayed.

## 3. Exporting a preset

1. Select a preset.
2. Right-click it (or open the **⋯** menu next to the preset name) and choose
   **Export .pgp** (portable). Developer tools has **Download preset** for the
   raw blob; to rebuild the `.pgb` backup the preset came from, open
   **Import/Export** → **Export** and choose the **Backup (.pgb)** scope.
3. The browser downloads the file; nothing is uploaded.

## 4. Backups

Full and User-library `.pgbak` backups are exported from the general
**Import/Export** dialog (Export tab), not the preset menu. The same tab offers
the **Backup (.pgb)** scope, which rebuilds the imported `.pgb` with the open
preset's slot updated (enabled only when the preset was opened from a `.pgb`).

- **Full backup (`.pgbak`):** both setlists, every non-empty slot, raw bodies.
- **Partial backup (`.pgbak`):** one setlist or a chosen set of slots.
- **Backup file import/export (`.pgb`):** the vendor container. On export you
  choose which parts to keep — Factory setlist, User setlist, impulse responses
  and globals — and tick exactly the preset slots you want; unticked members
  and presets are dropped, every member you keep is copied byte for byte. The
  `SLNM` name table and unknown members are always kept so the file stays
  readable. Ticking a single User preset also lets you download it as a `.pgp`.
- **Restore:** checked entries from a `.pgbak` are streamed with operation 5;
  unchecked entries and slots absent from the file are left untouched.
- Backups are never uploaded anywhere.

## 5. Validation rules

- Maximum file size (configurable, default 64 MB).
- Maximum preset count.
- Schema marker and version checked.
- Parameter ranges checked against the model catalog.
- Path traversal rejected; filenames sanitized.
- Truncated or malformed files are rejected with a precise error.

## 6. Round-trip guarantees

- Importing and re-exporting an unmodified preset preserves all known and
  unknown fields.
- String/binary distinctions and map order are preserved for device blobs.
- `.pgp` export is semantically equivalent; byte equality is not guaranteed
  because JSON formatting may differ.

## 7. Compatibility notes

- `.pgp` `device` and `appversion` values are compatibility fields, not
  protocol truth.
- `.pgb` stream order is identified by content; do not assume fixed indices.
- Firmware-specific fields are preserved verbatim.

## 8. Privacy

Preset names and metadata may contain personal information. Review files before
sharing them in issues or pull requests.
