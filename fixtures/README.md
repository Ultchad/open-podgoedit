# Fixtures

Legally obtained sample data used by tests and by the offline web app.

| File | Origin | Contents | Redistribution |
|---|---|---|---|
| `spec02_obj22_blob.bin` | `openpodgo` MIT test fixtures | `l6-helix` active preset blob | Present in the MIT reference project |
| `spec02_obj22_input_wireless.bin` | Derived from `spec02_obj22_blob.bin` (this project) | Same preset with input type set to `2` (Wireless), to test that the selector reads the pedal's value | Contains only numeric fields; no personal data |
| `spec02_a.pgp` | `openpodgo` MIT test fixtures | Official-format `.pgp` export | Present in the MIT reference project |
| `spec02_obj14.bin` | `openpodgo` MIT test fixtures | Object-14 seal table | Present in the MIT reference project |
| `user_setlist.bin` | `openpodgo` MIT test fixtures | 128-entry user setlist stream | Present in the MIT reference project |
| `factory_setlist_fw250.bin` | WebUSB capture, POD Go Wireless, firmware 2.50 (this project) | Factory setlist stream, 128 entries, 3668 B; includes the 8-byte data header | Contains only Line 6 factory preset names; no personal data |
| `factory_presets_fw250.pgb` | Factory setlist export read with the official POD Go Edit (fw 2.50, POD Go Wireless), packed by `apps/web/scripts/build-factory-bodies.mjs` | 128 fw 2.50 factory bodies, zlib + base64, 120 presets and 8 empty slots (119–126); no preset names beyond the factory set | Line 6 factory content, bundled read-only for offline browsing; see `docs/reference/factory-presets.md` |
| `events_fw250.bin` | Derived from `reverse/exports/podgo-connect.pcapng` (official editor, fw 2.50) | 14 notification frames as `u16 LE length` + frame | Numeric MessagePack payloads only; no presets or personal data |
| `op21_move_capture_fw250.bin` | Body of the first op-21 upload in `reverse/exports/podgo-move-effect.pcapng` (official editor, fw 2.50, 2026-11-24) | 3883-byte `l6-helix` container with the synthetic 128-NUL `body[12]` and the captured offset table | Contains only numeric fields and the factory snapshot labels `SNAPSHOT 1`…`SNAPSHOT 4`; the preset names in the capture are not part of the body |
| `events_actions_fw250.bin` | Derived from `reverse/exports/podgo-events.pcapng` (official editor, fw 2.50, guided actions) | 18 frames, one per opcode and payload shape (1, 4, 8, 20, 21, 22×2, 30, 31, 33, 34, 39, 40, 41, 42, 46, 49×2) | Numeric MessagePack payloads only. Opcode 6 is excluded because its only frame carries a personal preset name |

## Rules

1. Fixtures must contain no personal data and must be legally redistributable,
   unless covered by the documented factory-preset exception below.
2. Never add Line 6 firmware, fonts, images, manuals, application binaries or
   user-created presets. The factory preset bodies are the one documented
   exception (`factory_presets_fw250.pgb`, see
   `docs/reference/factory-presets.md`): read-only stock tones, never written
   back to a pedal.
3. If a fixture contains user-created preset names, confirm permission before
   publishing it.
4. Prefer synthetic fixtures for new tests; use real captures only when their
   provenance is clear.

## Captures (not fixtures)

`reverse/exports/` holds working captures used for analysis; it is not part of
the published fixture set.

| Capture | Origin | Use |
|---|---|---|
| `podgo-catalog.pcapng` | USBPcap, POD Go Edit 2.50, 2026-11-12 | setlist reads + drive/bypass/assignment actions |
| `podgo-full-backup.pcapng` | USBPcap, POD Go Edit 2.50, 2026-11-12 | 134 preset reads; validates the model catalog |

Both contain only factory preset bodies and numeric event payloads. The
generated `apps/web/src/catalog/catalog.json` contains no preset content: it is
an id → name → range table derived from the MIT `openpodgo` data.

## Provenance note

These files were copied from `reverse/openpodgo/tests/fixtures/`, an MIT-licensed
community project. Protocol facts are used for interoperability; the preset
contents remain the work of their authors. The model/parameter catalog follows
the same rule: factual identifiers, names and ranges only, no vendor artwork or
code (`docs/protocol/model-catalog.md`).
