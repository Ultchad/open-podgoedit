# Open POD Go Edit

[![CI](https://github.com/Ultchad/open-podgoedit/actions/workflows/ci.yml/badge.svg)](https://github.com/Ultchad/open-podgoedit/actions/workflows/ci.yml)
[![CodeQL](https://github.com/Ultchad/open-podgoedit/actions/workflows/github-code-scanning/codeql/badge.svg)](https://github.com/Ultchad/open-podgoedit/actions/workflows/github-code-scanning/codeql)
[![Deploy web UI to GitHub Pages](https://github.com/Ultchad/open-podgoedit/actions/workflows/pages.yml/badge.svg)](https://github.com/Ultchad/open-podgoedit/actions/workflows/pages.yml)
[![Release](https://github.com/Ultchad/open-podgoedit/actions/workflows/release.yml/badge.svg)](https://github.com/Ultchad/open-podgoedit/actions/workflows/release.yml)
[![Dependabot Updates](https://github.com/Ultchad/open-podgoedit/actions/workflows/dependabot/dependabot-updates/badge.svg)](https://github.com/Ultchad/open-podgoedit/actions/workflows/dependabot/dependabot-updates)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**▶ Try it now: [https://ultchad.github.io/open-podgoedit/](https://ultchad.github.io/open-podgoedit/)**

An **unofficial**, open-source editor and preset manager for the **Line 6
POD Go** — a full-featured editor that runs in your browser, works offline, and
connects to the pedal over USB. It is a clean-room, interoperability project,
inspired by [openpodgo](https://github.com/agarat/openpodgo).

> **Not affiliated with Line 6 or Yamaha Guitar Group.** "Line 6", "POD Go",
> "POD Go Edit" and "Helix" are trademarks of their respective owners, used
> only to describe interoperability. See [NOTICE](NOTICE) and
> [legal notes](docs/reverse-engineering/legal-notes.md).

## What you can do

- **Manage your presets** in a familiar Factory/User librarian — search the
  active setlist, browse, open, rename, copy, move, import (including dropping
  a `.pgp` onto the editor) and export, all without touching a pedal.
- **Edit chains and sounds** — swap or delete effects, tweak parameters, edit
  the Input (input gate/threshold/decay + input type) and Output (pan/level)
  stages, and organise snapshots.
- **Work offline** or **live**: with a pedal connected, every edit is sent
  immediately; **Save** stores the preset in its slot. Offline, you keep an
  editable copy and export a `.pgp`.
- **Import / export** POD Go Edit's own files — `.pgp` presets and `.pgb`
  backups — and export a **Playlist** (your chosen WebUI User presets as one
  `.zip` of `.pgp` files), a **full `.pgbak` backup**, or the **User library**
  from a connected pedal.
- **No account, no cloud, no telemetry.** Everything stays in your browser tab;
  imported files are never uploaded.

## Install it as an app

The editor is an installable **PWA** — pin it like a native app, with its own
icon, and it starts fully **offline** from its precache.

- **Chrome / Edge (Chromium)** — open the editor and use the install button in
  the address bar (or **Install / Install app** in the browser menu). A page
  **Install** button also appears when supported.
- **Pedal connection needs Chromium** — WebUSB is the only way the browser can
  talk to the pedal. Safari and Firefox can open (and install) the offline
  editor but **cannot** reach the pedal.
- **iPhone / iPad** — Safari can open the offline page, but there is no native
  iOS app and no pedal connection on iOS.
- **Android** — for pedal use, install the [APK](https://github.com/Ultchad/open-podgoedit/releases)
  (a WebView shell with USB Host support) rather than the PWA.

## Connecting your pedal

1. Connect the POD Go with a **USB data** cable.
2. Close POD Go Edit and any other USB client.
3. In Chrome/Edge, click **Connect**, pick the POD Go, then **Read User**,
   **Read Factory** or **Read active preset**. Reads never change the pedal.
4. Once connected, edits are sent as you make them; **Save** stores the active
   preset. See [device connection](docs/user/device-connection.md) for details
   and troubleshooting.

> **Keep a backup.** Every edit to a connected pedal is written immediately.
> Before making changes, export a full backup from POD Go Edit, or export a
> `.pgb`/`.pgbak` from this app. See
> [import & export](docs/user/import-export.md).

## Status & safety

- Parameter writes (op 30) and WebUSB reads are **validated on a POD Go
  Wireless (firmware 2.50)**.
- Many features (live editing, model changes, Save/rename, snapshots, export
  scopes, input/output editing) are implemented and covered by automatic tests,
  but a few hardware writes are still being validated. A **"Feature in
  Deployment"** panel in the app's Developer tools (off by default) exposes
  the still-unvetted live writes for testing.
- Restore (`restore .pgbak`) is **destructive** and not yet validated on
  hardware.

**Use at your own risk.** The software is provided "as is", without warranty.
The author is not responsible for damage to your pedal, firmware, presets or
any other data.

## Known issues

This list is updated with each release; see the [changelog](CHANGELOG.md) for
what changed. "Awaiting hardware confirmation" means the fix is in the source
and covered by automatic tests, but has not yet been verified on a POD Go.

**Awaiting hardware confirmation**

- The **bypass** switch menu can assign a block to **FS1–FS8** and **EXP Toe**.
  A 2026-12-07 capture confirms the wire groups `6`, `7` and `8` for FS7, FS8
  and EXP Toe. The separate **parameter-controller** menu also lists EXP Toe
  and FS1–FS8, but those controller numbers are still inferred, not captured,
  so parameter assignments to FS7/FS8/EXP Toe are experimental. FS7/FS8 also
  require *Global Settings > Switches/Pedals > EXP 2 FS7/8 = FS7/8*.
- EXP 1/EXP 2 assignments are sent with **min 0 % / max 100 %** instead of
  inheriting the previous controller's endpoints.
- A preset read now carries each controller's target block, so bypass and
  parameter footswitch assignments appear when the preset loads.
- **Move left** keeps the moved effect selected, so a second move goes exactly
  one slot further instead of acting on the slot it came from.
- Leaving a live preset with unsaved changes asks **Yes / No / Cancel** instead
  of a typed prompt.

**Still limited or unvalidated**

- Live chain reorder (operation 21) stays behind **Developer tools → Feature in
  Deployment** until it is tested on a backed-up User slot.
- Restoring a full `.pgbak` is destructive and not yet validated on hardware.
- Live bypass/controller writes, model swaps, Save and the Global EQ writes are
  capture-backed but not all hardware-validated; the app warns before writing.

### Not yet implemented from the official editor

Compared with *POD Go Edit 2.50* (see the
[roadmap](docs/roadmap.md#official-pod-go-edit-250-features-not-yet-implemented)
for page references and status):

- **Global EQ** — **Global** reads the pedal's 5-band EQ (op 77) and **Apply**
  sends only the values you change (op 25), one command each; offline it also
  edits `GLOB.EQ` of an imported `.pgb` and the backup export writes it back.
  Capture-backed but not yet hardware-validated, and the official *Window →
  Global EQ* still has draggable band nodes and a graph this build lacks.
- **Preferences and device settings** — the EXP 2 / FS7-8 jack mode is
  editable in the same offline dialog; the FS7/8 function, tempo recall and
  snapshot-edit options still need a protocol capture.
- **IR library** — importing, exporting, renaming and copying IRs into the
  pedal's 128 slots. Backups keep IR members untouched, but they cannot be
  added or changed here.
- **Tempo editing** — tap tempo, numeric entry and the *Per Snapshot / Per
  Preset / Global* recall mode; the app shows the preset tempo read-only.
- **User Model Defaults** — saving a model's tweaked settings as its default
  and restoring the factory default.
- **Cut Block** and **Copy/Paste Snapshot**.
- **Marketplace, Line 6 account and the integrated updater** — deliberately
  out of scope, as are multi-device windows (one pedal per tab).

## Documentation

**Users**
- [Connect and read your pedal](docs/user/device-connection.md)
- [Import & export presets and backups](docs/user/import-export.md)
- [Global EQ and device settings](docs/user/global-settings.md)
- [Manage presets](docs/user/preset-management.md)
- [Troubleshooting](docs/user/troubleshooting.md)

**Developers**
- [Build, CLI, WASM, Docker, CI](docs/development/technical-guide.md)
- [Development setup](docs/development/setup.md)
- [Android build & USB bridge](docs/development/android.md)
- [Desktop (Tauri) shell](docs/development/desktop.md)
- Hardware test list: local `docs/development/manual-testing-todo.md` (not in the repository)

**Project**
- [Roadmap & exit criteria](docs/roadmap.md)
- [Protocol specification](docs/reverse-engineering/protocol-specification.md)
- [Platform support matrix](docs/architecture/platform-support-matrix.md)

## License

MIT. See [LICENSE](LICENSE).