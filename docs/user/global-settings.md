# Global settings

The **Global** button in the header opens the device-global settings: the
5-band **Global EQ** and, when a backup is loaded, the **Device** tab.

## With a pedal connected

Click **Global**. The editor reads the pedal's whole Global EQ (protocol
operation 77) and fills the dialog from it, so what you see is what the pedal
is running. The status line under the title says *Read from the connected
pedal*.

- **Global EQ active** — the bypass toggle.
- **Low / Mid / High** — Frequency (Hz), Gain (dB, ±12) and Q for the three
  parametric bands.
- **Shelving filters** — Low cut and High cut frequency.
- **Reset flat** — restores the flat defaults (gains at 0 dB, Q at 0.707,
  110 Hz / 2 kHz / 8 kHz, 19.9 Hz / 20.1 kHz cuts).

**Apply** sends only the values you changed, one protocol command per value
(operation 25). Untouched bands are never re-sent, so the pedal keeps its other
settings. The change is immediate and **not stored in the backup**: open the
dialog again and it reads the pedal anew.

If the read fails (pedal busy, timeout), the dialog falls back to the backup
values or the flat defaults and **Apply does not write**; close and reopen the
dialog to retry.

## Without a pedal, from a backup

Global settings live outside the presets, in the backup's `GLOB` member, so
offline they can only be reached through a `.pgb` backup that POD Go Edit
exported:

1. In POD Go Edit, use **File → Create Backup** and save the `.pgb`.
2. In this app, open **Import/Export → Import** and choose that `.pgb`.
3. Open any preset from the backup. The **Global** button unlocks.

Without a pedal and without a backup the button stays disabled.

In this mode **Apply** updates the backup copy in this tab. Then export it:
**Import/Export → Export → Backup (.pgb)**. Only `GLOB` and the preset slot you
have open are recompressed; impulse responses, `SLNM` and `UMDS` keep their
bytes, and `GLOB` keys the dialog does not edit (`DSP`, `Tuner`, the rest of
`System`) are preserved.

The **Device** tab is backup-only: it edits the *EXP 2 jack uses FS7/8*
setting from `GLOB.System`. The FS7/8 function, tempo recall mode and
snapshot-edit options are not editable yet: their numeric mapping still needs a
protocol capture.

> **Check the export before relying on it.** A re-written `.pgb` has not been
> opened in POD Go Edit yet. Keep the original backup and confirm the official
> app still loads the exported file.

## Limits

- The live Global EQ path (operations 25 and 77) is reproduced from a
  POD Go Edit capture but has **not been validated on hardware from this
  build** yet. It edits the pedal's running state; the capture also shows the
  official editor does not store it in the backup.
- The graph view and draggable band nodes of the official *Window → Global EQ*
  are not implemented; values are edited numerically.
- Numeric bounds in the inputs are UI guards, not protocol claims.
