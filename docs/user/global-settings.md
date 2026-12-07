# Global settings (offline, from a backup)

The **Global** button in the header edits the device-global settings stored
in an imported `.pgb` backup. This is a first, offline version: it changes the
backup copy in the browser tab, and **never writes the pedal**.

## Before you start

Global settings live outside the presets, in the backup's `GLOB` member. The
editor can only reach them through a backup that POD Go Edit exported:

1. In POD Go Edit, use **File → Create Backup** and save the `.pgb`.
2. In this app, open **Import/Export → Import** and choose that `.pgb`.
3. Open any preset from the backup. The **Global** button unlocks.

Without a backup the button stays disabled, because there is no global state to
read or write yet.

## What you can change

The dialog has two tabs: **Global EQ** and **Device**.

- **Global EQ active** — the bypass toggle.
- **Low / Mid / High** — Frequency (Hz), Gain (dB, ±12) and Q for the three
  parametric bands.
- **Shelving filters** — Low cut and High cut frequency.
- **Reset flat** — restores the observed flat defaults (gains at 0 dB, Q at
  0.707, 110 Hz / 2 kHz / 8 kHz, 19.9 Hz / 20.1 kHz cuts).
- **EXP 2 jack uses FS7/8** — the *EXP 2 - FS7/8* device setting.

The FS7/8 function, tempo recall mode and snapshot-edit options are not
editable yet: their numeric mapping still needs a protocol capture.

## Saving the change

**Apply** updates the backup copy in this tab. Then export it:
**Import/Export → Export → Backup (.pgb)**. Only `GLOB` and the preset slot you
have open are recompressed; impulse responses, `SLNM` and `UMDS` keep their
bytes, and `GLOB` keys the dialog does not edit (`DSP`, `Tuner`, the rest of
`System`) are preserved.

> **Check the export before relying on it.** A re-written `.pgb` has not been
> opened in POD Go Edit yet. Keep the original backup and confirm the official
> app still loads the exported file.

## Limits

- The pedal is not read or written: there is no Global EQ read/write frame in
  this app.
- The graph view and draggable band nodes of the official *Window → Global EQ*
  are not implemented; values are edited numerically.
- Numeric bounds in the sliders are UI guards, not protocol claims. Values
  outside the observed defaults are accepted.
