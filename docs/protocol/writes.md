# Writing to the pedal

This page documents the writes this build performs:

- **`set_param` (operation 30)** — one continuous effect parameter on the
  preset the pedal currently has active. Hardware-validated on a POD Go
  Wireless (fw 2.50) since 2026-11-13, see §2.0.
- **`save_preset` (operation 71)** — store the active preset (its current
  sound, including parameters set with op 30) under a User slot and name. The
  command carries only the destination and the name: the pedal commits its own
  edit buffer, so no body upload is needed. Implemented and unit-tested
  against the editor frame captured on 2026-11-13, see §2.5.
- **`set_model` (operation 40)** — load a catalog model into one chain slot;
  the pedal creates the block with its own defaults. Implemented from the MIT
  reference's annotated capture, **not hardware-validated**, see §2.9.
- **Snapshots (operations 88, 89, 98, 37)** — recall one of the four
  snapshots, rename it, set its LED colour and assign a parameter to the
  Snapshots controller. Captured from POD Go Edit on 2026-11-24, see §2.5c.
- **Bypass assign (operation 56), bypass removal (operation 57) and controller
  removal (operation 36) — new.**
  `encode_bypass_assign` moves a block onto a footswitch/expression group
  (`{98, 102}`) and `encode_bypass_remove` clears it with the same body under a
  distinct opcode, 57. Both are reproduced from captures:
  `podgo-assign-footswitch.pcapng` (2026-11-30) for the assign and
  `podgo-official-app-a1-p1.pcapng` (2026-12-04) for the removal.
  `encode_controller_remove` undoes a parameter's controller
  (`{98, 29, 26, 28}`), reproduced from the 2026-11-30 capture. Op 37 also
  gained `encode_param_controller`, so FS/EXP controller numbers
  (`74: 1/2/3–10/12`, `11` = Snapshots) are expressible alongside Snapshots.
  EXP and footswitch assignments also send `72: 0.0` / `73: 1.0`, pinning the
  sweep to 0–100 % (the captured Snapshots frame omits them and keeps its
  original shape). The four are unit-tested against the captured bodies but
  are **itm — not yet hardware-validated** from this build. The captured
  sequence is: an **op-33 group query** (`{102: index}`) reads which blocks sit
  on a switch; the editor then sends **op 56** (`{98 block, 102 group}`) to
  assign, and the pedal confirms with an **op-31 notification**
  (`{98, 70: group, 79}`) — `70` matches op 56's 0-based `102`, so op 56 is the
  actual assign write. The 2026-12-07 capture `podgo-webui-a9-p1.pcapng` moves
  block 2 through groups `6`, `7` and `8`, i.e. **FS7**, **FS8** and **EXP
  Toe**, and follows each assign with an op-33 query for `group + 1` (`7`, `8`,
  `9`): the query's `102` is the 1-based `@fs_index`, not the same value as
  op 56. Removing the assignment is **not** op 56 with a "None" group: the
  official editor sends a separate **op 57** (`{98 block, 102 group}`) with the
  group the block currently uses, and the pedal confirms with an **op-33
  notification** (`{98, 70: group}`). Op 36 and the op-33 query use command
  byte `0x0c` instead of the usual `0x04`; every op-36 frame in
  `podgo-assign-footswitch.pcapng` and `podgo-snapshots.pcapng` does, as do the
  op-33 queries in both footswitch captures. Sending `0x04` was the 2026-12-01
  failure (pedal acknowledged but kept the controller), so the encoder now
  emits `0x0c` and is awaiting a hardware retest. Live **assign** (op 56), live
  **removal** (op 57) and controller **remove** (op 36) are enabled but flagged
  as unvalidated pending a pedal pass.
- **Block focus (operation 78) and input/output parameters — new evidence.**
  `podgo-input-parameter.pcapng` and `podgo-output-parameter.pcapng`
  (2026-11-30) show the official editor sending **op 78 `{98: block}`** to
  focus a block or an I/O stage (echoed as op 39), and editing I/O parameters
  with op 30: input block **0** (`28:0` input-gate bool, `28:1` threshold,
  `28:2` decay), output block **11** (`28:0` pan 0–1/0.5 centre, `28:1` level in
  dB). `encode_block_focus` (op 78, same body as the remove commit) is added so
  clicking an effect can select it on the pedal. The input-type menu is a
  separate **op 42 `{98: 0, 51: int}`** (echoed as op 27), now encoded by
  `encode_input_type`; the same value is stored in the preset body as
  `body[0][22][0][20][5]` (`@input` in the vendor JSON), which is where the
  editor reads the selector's initial value. Hardware confirmed the mapping on
  2026-12-01: `1 = Guitar`, `2 = Wireless`, `3 = Guitar + Wireless`,
  `4 = USB 3/4`, and on 2026-12-03 that the selector opens on the body's stored
  value instead of a hardcoded default. The output stage's Pan is displayed as
  the pedal's `Left 100 … Center … Right 100` scale while the wire value stays
  `0..1` (`0.5` centre); the conversion is host-side only and was also confirmed
  on 2026-12-03. Op 78 click-to-focus is still awaiting a hardware retest.
- **Full backup and restore (`.pgbak` + operation 5)** — read both setlists
  and every non-empty slot into a self-checking container, then stream the raw
  bodies back. The restore frame layout comes from
  `reverse/exports/podgo-backup-restore.pcapng`, but no restore from this build
  has been applied to a pedal yet, see §2.6 and §2.7.
- **Global EQ (operations 25 and 77)** — read the device-global 5-band EQ and
  write one changed scalar at a time. Captured from POD Go Edit 2.50 on
  2026-12-08 (`podgo-webui-a11-p0.pcapng`), see §2.10.

All three paths leave the read-only milestone and are gated so that they can
never run by accident.

Confidence labels follow the project convention (`C` = capture or
hardware-validated reference, `H` = hypothesis, `S` = strongly supported but
not independently reproduced).

## 1. What is implemented, and what is not

| Operation | Status | Notes |
|---|---|---|
| `set_param` (30), continuous effect parameter | Implemented, gated | Edits the active preset in RAM |
| `set_param` on input/output | Implemented, gated | Op 30 on raw block `0` (input) and the last raw index (output); capture-backed (2026-11-30), not hardware-validated |
| `set_param` on the looper | Not implemented | Same op, but the looper's raw index and parameter order are not verified |
| `set_model` / model swap (40) | Implemented, gated | Adds or replaces the model in one slot; layout from the reference capture, **not hardware-validated** |
| `save_preset` (71) | Implemented, gated | Stores the active preset (current sound) under a User slot; captured from the editor |
| `recall_preset` (20) | Implemented, gated | Loads a stored slot into the edit buffer, like turning the pedal's knob; answered by status **1** |
| `set_bypass` (41) | Implemented, gated | `{98: raw block, 59: enabled}`, status **0**, echoed by op 49 |
| Parameter controller assign (37) / remove (36) | Implemented, gated | `{98, 29, 26, 28, 74, 71}` assigns EXP/FS/Snapshots; EXP/FS also send `72: 0.0, 73: 1.0` for the 0–100 % sweep, and editing Min/Max re-sends op 37 with new `72`/`73` (endpoints **not capture-confirmed**); op 36 removes it with command byte `0x0c`; capture-backed, **not hardware-validated**; FS7/FS8/EXP Toe controller numbers (`9`/`10`/`12`) remain inferred |
| Bypass footswitch assign (56) / remove (57) | Implemented, gated | `{98: raw block, 102: 0-based group}` (`0–7` = FS1–FS8, `8` = EXP Toe); FS7/FS8/toe confirmed by `podgo-webui-a9-p1.pcapng` (2026-12-07); removal is a distinct op 57 from `podgo-official-app-a1-p1.pcapng` (2026-12-04), confirmed by op 31/33 notifications; **not hardware-validated** |
| `remove_effect` (28, then 78) | Implemented, gated | The official editor sends the pair a few seconds apart; the page chains them |
| Whole-chain write (op 21) | Implemented, gated | Streams the complete `l6-helix` container; status **1**, **not hardware-validated** |
| Preset move (chain reorder) | **Disabled in the UI** | The 2026-11-24 op-21 upload crashed the pedal; the encoder now matches the captured offset table, but nothing is sent until a dedicated validation |
| Snapshot recall (88) | Implemented, gated | `{92: index}`, status **0**, confirmed by `105:42`/`105:46` |
| Snapshot rename (89) | Implemented, gated | `{92: index, 109: name}`, status **0**, `105:43` |
| Snapshot LED colour (98) | Implemented, gated | `{92: index, 66: palette}`, status **0**, `105:48` |
| Parameter → Snapshots (37) | Implemented, gated | `{98, 29: true, 26: 0, 28, 74: 11, 71}`, status **0**, `105:34` ×2; op 36 removes it (shared with EXP/FS) |
| Preset copy/move between slots | Not implemented | When the active preset is the source, op 71 stores it under the destination; a stored body is not re-targeted |
| Preset restore (op 5, streamed) | Implemented, gated | Op 5 only; **not hardware-validated** |
| Restore op 9 / 86 / 113 and the final op 254 | **Not implemented** | Semantics unresolved; not needed for a replay of the captured op-5 stream |
| Global EQ read (77) | Implemented, gated | `{102, 100: 77, 101: {}}`, answered by `{102, 103: 0, 104: {63: enable, 55: [13 numbers]}}`; captured 2026-12-08, **not hardware-validated** |
| Global EQ write (25) | Implemented, gated | `{102, 100: 25, 101: {118: field, 119: value}}`, one scalar per command; capture-backed, **not hardware-validated** |

`set_param` changes the preset in RAM only. Recalling another preset,
switching snapshots that restore the parameter, or powering the pedal off
discards the change unless it is followed by `save_preset`. The Save button
sends op 71 for the active preset's own User slot, so one confirmation stores
the preset. A full restore replaces preset bodies on the pedal and also
survives a reboot.

## 1.1 Live editing: the pedal hears it, Save stores it

This mirrors the official editor and is what the page does when writing is
armed and the editor shows the pedal's active preset:

- parameter edits send op 30 as they happen (coalesced per parameter, one
  write at a time);
- a model swap sends op 40, a bypass tap sends op 41, "Remove effect" sends
  op 28 then 78, and a reorder uploads the whole chain with op 21;
- opening another slot from the librarian sends op 20 (recall), so the pedal
  plays that preset, then re-reads objects 23 and 22;
- **Save** only sends op 71. It does not re-send any of the edits, because the
  pedal is already running them.

Nothing is sent while no pedal is connected. With a pedal connected, every
edit above is live and Save stores it.

Actions that own the channel for several seconds (recall, chain upload,
removal) set the page's `writing` flag; Save, move and remove refuse to
interleave with them. Live edits are applied optimistically to the view and
reported in the diagnostics log as live, not stored.

## 2. Write channel

| Field | Value | Confidence |
|---|---|---|
| Source / destination | `0x1080 → 0x03ED` | C |
| Response pair | `0x03ED → 0x1080` | C |
| Vendor interface | 0, bulk OUT `0x01`, bulk IN `0x81` | C |
| Body offset | 24 (framed: `00/01 00 06 00` + u16 length at 20–21) | C |
| Command subheader | `01 00 06 00` | C (reference) |
| Header byte 0 | `16 + body length` | C |
| Header byte 3 | `0x18` | C |
| Header byte 11 | `0x04` | C |

### 2.0 Hardware validation (2026-11-13)

First successful write on a **POD Go Wireless** (`0x424b`), firmware 2.50,
POD Go Edit closed, preset "New Preset", amp **US Double Nrm**:

```text
[15:55:35.920] Writing US Double Nrm · Drive = 9.0 (block 6, param 0, raw 0.9000)…
[15:55:36.375] Write accepted after 1 attempt(s); frame
  27 00 00 18 80 10 ed 03 00 05 00 04 5b 10 00 00
  01 00 06 00 17 00 00 00
  83 66 cd 07 d1 64 1e 65 85 62 06 1d c3 1a 00 1c 00 77 ca 3f 66 66 66 00
```

- The pedal applied the change (read back on the unit and with **Read active
  preset**: `0.9`).
- The frame matches `encode_set_param(block, param, value, transaction, 5,
  cursor)` byte for byte: op `1e` (30) at offset 30, `98: 06`, `29: c3`,
  `26: 00`, `28: 00`, `119: ca 3f 66 66 66` (`0.9f`), cursor `0x105b`
  (`0x1009` + 17 from object 76).
- The log also showed the **first write handshake being ignored** after a read
  session (same symptom as the read channel). The driver now replays the four
  handshake packets in place before restarting the whole flow.

Confidence after this run: **C** for the channel, handshake, cursor and the
`set_param` payload keys on fw 2.50; still `S` for other firmware versions and
for the input/output/looper stages.

### 2.1 Handshake

Four packets, each followed by one response:

| # | Packet | Response | Role |
|---|---|---|---|
| 1 | `0c 00 00 28 80 10 ed 03 …` | bare ack | handshake |
| 2 | `11 00 00 18 … 06 00 00 00` | bare ack | session open |
| 3 | `08 00 00 18 … 09 10 00 00` | bare ack | chunk grant, cursor `0x1009` |
| 4 | `19 00 00 18 … {102:1000, 100:76, 101:{}}` | framed object-76 status | open object 76 |

The stream cursor after the handshake is `0x1009` plus the advance of object
76's response (`8 + u16 body length` for a framed body, `0` for a bare ack,
`len - 16` for a raw window). The first application sequence number is `0x05`.

The pedal ignores the first write handshake right after a read session
(observed on hardware, 2026-11-13), so the page replays the four packets in
place up to five times with exponential backoff (300 ms, 600 ms, 1.2 s, 2.4 s)
before restarting the whole flow.

### 2.2 `set_param` body

```text
{102: <transaction>, 100: 30, 101: {98: <block>, 29: true, 26: 0,
                                     28: <param>, 119: <f32 value>}}
```

| Key | Meaning | Confidence |
|---|---|---|
| `102` | transaction id, echoed in the status body | C |
| `100` | operation `30` | C |
| `101.98` | **raw** chain index: input is `0`, so a processing slot `n` is usually `n + 1` | C (reference, hardware-validated) |
| `101.29` | `true` (constant) | C |
| `101.26` | `0` — must stay `0` | C (reference: the index here yields status `255`) |
| `101.28` | parameter index (catalog position) | C (reference, hardware-validated) |
| `101.119` | value as MessagePack `f32` (`ca`, big-endian) | C (reference) |

Key order matters: `102`, `100`, `101`; inside `101`: `98`, `29`, `26`, `28`,
`119`.

### 2.3 Golden vector

Block 6, parameter 3, value `0.5`, transaction 1000, sequence 5, cursor
`0x203f`:

```text
27 00 00 18 80 10 ed 03 00 05 00 04 3f 20 00 00
01 00 06 00 17 00 00 00
83 66 cd 03 e8 64 1e 65 85 62 06 1d c3 1a 00 1c 03 77 ca 3f 00 00 00
00
```

This vector was originally derived from the reference builder. It is now
confirmed: the hardware frame in §2.0 and ten editor-sent op-30 frames in
`podgo-preset-save.pcapng` all match the encoder's shape. The assertion lives
in `crates/podgo-protocol/src/write.rs`
(`set_param_frame_matches_the_golden_vector`).

### 2.4 Status

The device answers the command with one or more bare acknowledgements (16
bytes) and then a framed echo:

```text
{102: <transaction>, 103: <status>, 104: nil}
```

`103 == 0` means the pedal applied the change; `255` (with an optional `111`
error code) means it rejected it, typically because the cursor was out of step
or the parameter index was sent in key `26`.

Two commands answer with status **1** instead: recall (op 20) and the chain
upload (op 21). The flows accept `0` for recall as well, so a firmware that
answers differently is not treated as a rejection.

**The cursor advances by the framed status footprint** (`8 + status body
length`), not by the command footprint. A `set_param` echo carries the
parameter (23-byte body, +31) while op 28/41/71 echoes are 9 bytes (+17), and
the pedal uses the echoed length for the next command. The frame is built at
the cursor the handshake left behind; only the status moves it.

### 2.5 `save_preset` (operation 71)

#### 2.5.1 Capture evidence

`reverse/exports/podgo-preset-save.pcapng` (SHA-256 `50b02ded…d01946`,
POD Go Edit, fw 2.50) contains exactly one op-71 request:

```text
2a 00 00 18 80 10 ed 03 00 3e 00 04 e8 1f 00 00
01 00 06 00 1a 00 00 00
83 66 cd 03 f8 64 47 65 83 6b 01 6c 24 6d ab 4e 65 77 20 50 72 65 73 65 74 00
00 00
```

Decoded body:

```text
{102: 1016, 100: 71, 101: {107: 1, 108: 36, 109: "New Preset\0"}}
```

- transaction `1016`; sequence `0x3e`; cursor `0x1fe8` (the save arrived after
  a long editor session, not right after the handshake);
- destination setlist `1` (User), slot `36`;
- name `New Preset` with the trailing NUL the pedal stores;
- header byte 0 `0x2a` = 16 + 26-byte body; two padding bytes after the body.

The command carries **no preset body**: no object-14 read and no upload
appear anywhere in the save capture. The pedal stores its own edit buffer, so
parameters already applied with op 30 are written to flash by this one
command, and saving stays independent of the object-14 seal that still blocks
whole-chain writes.

The response is the usual framed status `{102: 1016, 103: 0, 104: nil}` with
`62 06 1d` padding, and the event channel reports
`{105: 6, 106: {107: 1, 108: 36, 109: "New Preset\0"}}`.

#### 2.5.2 Body and encoder

```text
{102: <transaction>, 100: 71, 101: {107: <setlist>, 108: <slot>,
                                     109: "<name>\0"}}
```

Key order matters: `102`, `100`, `101`; inside `101`: `107`, `108`, `109`.
Names are 1..=16 printable ASCII bytes; `encode_save_preset` appends the NUL
and rejects anything else. The frame builder is shared with `set_param`, so
the header, subheader, cursor and padding rules are identical.

Golden vector (the captured frame, asserted by
`save_preset_frame_matches_the_captured_editor_frame`):

```text
2a 00 00 18 80 10 ed 03 00 3e 00 04 e8 1f 00 00
01 00 06 00 1a 00 00 00
83 66 cd 03 f8 64 47 65 83 6b 01 6c 24 6d ab 4e 65 77 20 50 72 65 73 65 74 00
00 00
```

#### 2.5.3 Runtime safety

The UI restricts the destination to the **User** setlist. Before op 71 is
sent, the page:

1. applies the pending model (op 40) and parameter (op 30) drafts to the
   pedal's edit buffer, exactly like a save, so the copy matches the screen;
2. reads the destination slot over the read channel (operation 4 with
   `{107: 1, 108: slot, 101: 2}`), keeping the byte-exact body in memory;
3. computes its SHA-256 digest and downloads it as
   `podgo-user-<slot>-backup.bin`;
4. displays the digest and requires the user to tick an acknowledgement. A
   free slot (read answers `key 104 is not a blob: nil`) is recorded as an
   empty destination: there is no body to preserve, but the acknowledgement
   is still required.

The **Copy to…** action on the preset the editor has active skips the body
stream and reuses the same op-71 command with the destination slot and the
source name, after applying drafts. It is the copy path that does not depend
on operation 5.

After the pedal answers status `0`, the page re-reads the User setlist and
checks that the destination slot now reads the requested name. A mismatch is
reported in the diagnostics log without pretending the write failed. Operation
71 carries no body, so the copy path cannot compare the destination sound; the
page says so and asks the user to recall the slot.

### 2.5a `recall_preset` (20), `set_bypass` (41), `remove_effect` (28, 78)

Captured from POD Go Edit in
`reverse/exports/podgo-bypass-and-remove-effect.pcapng`:

```text
recall:  {102: tx, 100: 20, 101: {107: setlist, 108: slot}}        -> status 1
bypass:  {102: tx, 100: 41, 101: {98: raw block, 59: enabled}}     -> status 0
remove:  {102: tx, 100: 28, 101: {98: raw block}}                  -> status 0
         {102: tx, 100: 78, 101: {98: raw block}}                  -> status 0
```

`59` is the block's **enabled** flag: `false` bypasses the effect, and the
pedal echoes the same boolean in its op-49 notification. The remove pair
shares one write session; the official editor sends op 28, waits for the
status, then op 78 with the same block. The page chains the two commands from
one flow, so the cursor advance (+17) follows the first status.

`107` is `0` for Factory and `1` for User. Recall does not store anything: it
loads the slot into the edit buffer, exactly like turning the pedal's own knob.
Factory slots recall the same way.

### 2.5c Snapshots: recall (88), rename (89), LED colour (98), assignment (37)

Captured from POD Go Edit in `reverse/exports/podgo-snapshots.pcapng`
(2026-11-24): switch from snapshot 2 to 1, assign a distortion parameter to the
Snapshots controller, rename snapshot 1, change its LED colour, then save. All
four commands share the usual write channel and answer status **0**:

```text
recall:  {102: tx, 100: 88, 101: {92: index}}                    -> status 0
rename:  {102: tx, 100: 89, 101: {92: index, 109: "<name>\0"}}    -> status 0
colour:  {102: tx, 100: 98, 101: {92: index, 66: palette}}        -> status 0
assign:  {102: tx, 100: 37, 101: {98: block, 29: true, 26: 0,
                                  28: param, 74: 11, 71: param}}  -> status 0
```

The pedal confirms each one on the event channel:

| Command | Event | Payload |
|---|---|---|
| 88 | `105:42` then `105:46` | `{92: index}` (a `105:22` tempo reply may come in between) |
| 89 | `105:43` | `{92: index, 109: "<name>\0"}` |
| 98 | `105:48` | `{92: index, 66: palette}` |
| 37 | `105:34` ×2 | `{74: 11, 71: param, 65: 0, 98: block, 26: 0, 28: param, 29: true, 72: 0, 73: 1, 59: true}` |

Notes:

- `92` is the snapshot index, `0`…`3`.
- `66` is the same palette index the `.pgp` document stores as `@ledcolor`
  (`0` Auto … `11` Off).
- The name is a printable string plus one NUL, like a preset name, but the
  pedal's screen accepts at most **10** characters; the encoder enforces that.
- **Controller number:** key `74` is `11` when the editor assigns the
  Snapshots controller, and the pedal echoes `{0: 11, 5: <block>}`. POD Go
  `.pgp` fixtures also store `11`, so the document layer keeps `11` too.
  (The wider Helix family uses `10`; POD Go does not, and `10` is the inferred
  FS8 controller number here.) EXP 1/2 use `1`/`2`; the inferred footswitch
  numbers are `3`–`10` for FS1–FS8 and `12` for the EXP Toe switch.
- EXP and footswitch assignments also carry `72: 0.0` and `73: 1.0` (the
  controller minimum and maximum), so a new assignment sweeps the full 0–100 %
  instead of keeping the previous controller's endpoints. The captured
  Snapshots frame omits `72`/`73`; the pedal echoes the same defaults in its
  op-34 notification, so the encoder leaves that shape unchanged.
- **Min/Max sweep.** Keys `72`/`73` are controller *positions* in `0.0`–`1.0`
  (0–100 %), not parameter units: `72` is the parameter position with the
  controller at minimum (heel, switch off) and `73` at maximum (toe, switch
  on). Pulling Min above Max reverses the sweep; the guide (pp. 32–33) treats
  that as a feature, so the encoder stores the pair as given. The page writes
  them by re-sending op 37 with the current controller and the new `72`/`73`,
  which is the same frame the editor uses for assignment (only the two values
  change). The frame shape is capture-backed, but **no capture shows the
  official editor editing Min/Max**, so the endpoint write is
  **not hardware-validated**. Snapshots drops `72`/`73`, matching the captured
  frame. Offline, the same values are the `@min`/`@max` of
  `tone.controller.dsp0.blockN.param`.
- Assignment is a parameter edit on the active preset: op 37 stores the
  current value as snapshot 1's value and the parameter then follows snapshots.
  No capture shows the *removal* direction (`29: false`) on op 37; removal is
  the separate **op 36** (`{98, 29, 26, 28}`, command byte `0x0c`), which the
  page sends live for Snapshots/EXP/FS.
- The recall is confirmed by a `105:42`/`105:46` burst; the page echoes the new
  index locally and leaves the state to the pedal, which is the only source of
  truth for per-snapshot bypass and values.
- Rename, colour and assignment change the edit buffer only. They reach the
  setlist when the page saves with op 71: the pedal writes its edit buffer,
  and the saved snapshot state includes the new label, palette and assignment.
  Recalling does **not** need a save; the selected snapshot is part of that
  edit buffer, so a later op 71 stores it as the state a fresh recall starts
  from.

### 2.5d Chain upload (operation 21)

Captured in `reverse/exports/podgo-move-effect.pcapng`. The body is
`{102: tx, 100: 21, 101: {110: <l6-helix blob>}}` and is **streamed** on the
write channel:

| Frame | Body after the 16-byte header | Cursor |
|---|---|---|
| first | `01 00 06 00` + u32 MessagePack length + up to 488 bytes | starts at the object-76 cursor |
| continuations | up to 496 raw bytes, zero-padded to 4 | unchanged until the status |
| status (`{102, 103: 1, 104: nil}`) | — | +17 |

The header length field is `frame length - 8` on every frame, and outgoing
packets are padded to 512 bytes. The official editor flushes 512-byte windows
(a 496-byte frame plus a 16-byte continuation), but the device reassembles by
the declared length, so the 488/496 split above is equivalent.

Two details of the capture matter for the pedal applying the upload:

- **Every frame is followed by a read.** The pedal grants flow-control credits
  per frame (`cmd 0x08`) and sends the framed `{102, 103}` status somewhere in
  the stream. Not draining those responses leaves the write channel out of
  sync and the upload is silently ignored even though every byte was sent.
- **All frames share one cursor.** The cursor stays at the message-start value
  for the whole upload and advances by 17 only once, after the message
  completes (`0x1f19` for both uploads in `podgo-move-effect.pcapng`, then
  `0x1f2a` for the following message). Advancing it after each in-stream
  status gives later frames a cursor the pedal does not expect.

A read that times out between frames does **not** abort the upload; only a
stream that was fully sent without ever producing the status fails. That keeps
an early abort from triggering a fresh handshake while the pedal is still
mid-stream.

Reordering is the only way to change the chain order. The editor re-reads
object 22 first (a stale copy would undo live parameter edits), then the Rust
domain layer (`crates/podgo-domain/src/l6helix.rs`) applies the same edits the
official editor performs:

1. splice the 12-entry chain array in `body[0][22]` (input and output stay
   first and last);
2. splice the per-snapshot enable lists in `body[10][10][*][3]`;
3. remap footswitch targets in `body[3][8][*][*][11][8]`;
4. set `body[6][98]` to the destination raw index;
5. re-encode with the captured offset table
   `[body_start, off(0), off(1), off(3), off(4), off(2), off(5), off(6),
   off(7), off(10), table_end, table_end]`.

Every other member is copied verbatim, so unknown fields survive. The two
captured uploads are the same preset before and after one move (raw slot 4 to
raw slot 10); replaying that move on the first body reproduces the second byte
for byte, and the inverse move returns to the first
(`fixtures/op21_move_capture_fw250.bin` and
`fixtures/op21_move_capture_fw250_second.bin`). The captured editor appends a
synthetic 128-NUL scratch list under key 12 **after** computing the table, so
the last two table entries point at the start of key 12, 260 bytes before the
physical end; the encoder matches that (`table_end`), which was the one
structural difference that preceded the 2026-11-24 crash. Send status `1` only
advances the cursor; the page re-reads the preset afterwards, so a pedal that
rejects the chain is reported instead of assumed.

The UI still keeps **Move left / Move right** disabled: the encoder now
matches both captures, but no frame from this build has been sent to a pedal.
Re-enable only after a dedicated hardware test on a User slot backed up as
`.pgb` (see `docs/development/manual-testing-todo.md` — live op-21 move).

### 2.6 Backup (`.pgbak`)

The backup is produced entirely on the host. The page reads the setlists with
`ReadFlow`, then reads the selected slots that have a name with
`PresetFlow::for_slot` (operation 4, `{107: setlist, 108: slot, 101: 2}`) and
feeds the raw key-104 `l6-helix` body, unchanged, to `BackupBuilder`. No preset
is decoded or re-encoded, so a body restored later is byte-identical to the one
read.

A full backup covers both setlists; a partial backup can cover one setlist or
an arbitrary set of slots. Both produce the same versioned container, so the
restore flow streams either one unchanged.

The container is versioned and self-checking
(`crates/podgo-domain/src/backup.rs`):

```text
0..8    magic "PODGOBK\0"
8..10   format version (u16 LE, currently 1)
10..12  flags (u16 LE, must be 0)
12..16  entry count (u32 LE)
16..18  product length (u16 LE)
18..20  firmware length (u16 LE)
20..24  total file length (u32 LE)
24..64  reserved zeros
...     product bytes, firmware bytes
...     entries, sorted by (setlist, slot)
last 32 SHA-256 of every preceding byte
```

```text
entry: setlist u8 | slot u8 | name length u8 | flags u8
       blob length u32 LE | name bytes | blob bytes | SHA-256(blob) (32 bytes)
```

`verify_backup` in the Rust core rejects a wrong magic or version, a
truncated entry, an out-of-range setlist/slot, a duplicate slot, a per-entry
digest mismatch or a whole-file digest mismatch. The page calls it again on the
bytes it just encoded, and on any file the user selects for a restore.

Backup fails closed: a truncated setlist, a truncated preset or any error other
than "empty slot" aborts the file. Slots whose setlist name is empty, or whose
read answers `key 104 is not a blob: nil`, are reported as skipped instead.
The file is downloaded as `podgo-full-backup-<timestamp>.pgbak` or
`podgo-selected-backup-<timestamp>.pgbak`; its SHA-256 is shown in the restore
dialog as the last safety copy. Taking one is recommended but never a
precondition for a write.

`subset_backup` in the WASM crate (over the Rust domain `Backup`) re-encodes a
selection of entries from a verified file with the same product/firmware
header. The restore dialog uses it when the user unchecks entries, so only the
checked bodies are streamed; the whole-file digest is recomputed for the
subset.

### 2.7 Restore (operation 5, streamed)

#### 2.7.1 Capture evidence

`reverse/exports/podgo-backup-restore.pcapng` contains **157** op-5 messages
(117 Factory and 40 User). Every message is sent on the **read** channel
(`0x1001 → 0x03EF`), `cmd = 0x04`. The first message starts at transaction
1579, setlist 0 / slot 0, with a 4171-byte body, sequence 146 and cursor
`0x52fd`:

```text
f8 01 00 18 01 10 ef 03 00 92 00 04 fd 52 00 00
01 00 02 00 4b 10 00 00 83 66 cd 06 d3 64 05 65 86 …
```

Framing recovered from the 157 messages:

| Item | Value | Confidence |
|---|---|---|
| Subheader of the first frame | `01 00 02 00` | C |
| Declared body length | `u32` LE at offset 20 | C |
| First-frame data | offset 24, at most 488 bytes | C |
| Continuation data | offset 16, at most 496 bytes | C |
| Header `u16` (bytes 0..2) | `16 + data` (first), `8 + data` (continuation) | C |
| Padding | zeros to a 4-byte frame boundary | C |
| Body transaction | `cd` (u16) when below 65536 | C |
| Key `110` marker | MessagePack `str` (`da`/`db`), never `bin` | C |
| Stream status | `{102: tx, 103: 1, 104: nil}` after **every** frame | C |
| Cursor after a status | previous + 17 (`8 + 9`) | C |
| Next message cursor | the cursor reached after the last status | C |

The pedal acknowledges **each USB packet**, not a fixed byte window. In the
capture the statuses follow 488, 917, 1313, 1706, 2124, … body bytes, i.e. once
per 512-byte transfer. The encoder therefore marks every frame as a window end,
waits for status 1 after each one, and advances the cursor by 17 each time
(`0x52fd → 0x530e → …`). An earlier build waited for a single 1536-byte window;
the pedal's per-packet statuses were then consumed as bare acks and the next
frame was never granted, which is what produced *"the pedal did not
acknowledge the restore stream window"*.

The first op-5 frame after the preamble uses sequence 6 and cursor `0x101a`;
the five preamble packets are `READ_SEQUENCE` (the op-254 packet at `0x1009`
is `SESSION_OPEN_2`).

The capture also contains a 16-byte `cmd = 0x08` host acknowledgement after each
status. This build does **not** send those acknowledgements and advances the
sequence by the frame count alone. This is a known fidelity gap, not a
validated requirement.

#### 2.7.2 Body and encoder

```text
{102: <transaction>, 100: 5,
 101: {107: <setlist>, 108: <slot>, 123: false, 124: false, 125: 0,
       110: "<raw l6-helix body>"}}
```

Key order matters: `102`, `100`, `101`; inside `101`: `107`, `108`, `123`,
`124`, `125`, `110`. The raw body is stored as a MessagePack `str`; the device
does not accept a `bin` marker in key `110`. `encode_restore_preset` rejects a
setlist above 1, a slot above 127, an empty body and a body above the 64 KiB
stream limit. `encode_restore_stream` performs the framing, padding, per-frame
status wait and cursor advance described above.

The restore sends **operation 5 only**. The operation-9 message, the
operation-86 blob, the 570 operation-113 requests and the final operation-254
message in the same capture are not replayed; their semantics remain
unresolved.

#### 2.7.3 Runtime safety

Restore is destructive and has **one** gate on top of the session arm switch:

1. the `device-write` feature must be compiled in and the user must have armed
   writes for the session;
2. the selected entries are encoded as a subset `.pgbak` in Rust
   (`subset_backup`), then verified; its digest and a per-setlist destination
   diff (slots replaced, slots filled, slots left untouched) are shown next to
   the write button;
3. the user clicks **Restore N preset(s)**, where `N` is the number of checked
   entries, then accepts the single `window.confirm` that names that count and
   the subset digest.

A backup is offered in the same dialog as a safety copy, but it is **not**
required and never blocks. The backup can be full or partial; a partial backup
is not a substitute for a full one. There is no typed word and no
acknowledgement checkbox.

After the last message, the page re-reads both setlists and compares every
backup entry's slot name with what the pedal reports. Mismatches are logged as
warnings; they do not claim the restore failed. A successful restore clears the
last session backup shown in the dialog, because the pedal no longer matches
its pre-restore state. A failed restore is reported with the message from the
failed window or preamble; because earlier messages may already have been
applied, the pedal may hold a partially restored set.

**No restore from this build has been applied to hardware.** Validate it first
on a pedal whose full backup has been downloaded and checked, following
`docs/development/manual-testing-todo.md`.

### 2.8 Library actions: copy, paste, move, rename

The toolbar's **Actions…** dialog separates the in-page model from the pedal:

- **Copy** keeps the loaded raw `l6-helix` body and its setlist/slot/name in an
  in-memory clipboard. Nothing is sent.
- **Paste** and **Move** update the in-memory setlist model, and a pending
  marker records the edit. **Rename** in this dialog updates the model name the
  same way. Pending edits exist only in the page: a later setlist read, reload
  or written operation replaces them.
- **Write paste to pedal** builds a **one-entry `.pgbak`** with `BackupBuilder`
  (product/firmware from the loaded preset) and replays it with `RestoreFlow`,
  i.e. the same operation-5 stream as a full restore. Only the User setlist is
  accepted; a destination backup is optional.
- **Write rename to pedal** uses operation 71, which stores the **active
  preset's** metadata. It is offered only when the editor shows the active
  preset and the slot is in the User setlist.
- **Copy to…** writes one User slot: the active preset goes through operation
  71 (after pending drafts), any other slot is streamed with operation 5 and
  read back for a byte comparison. The source slot is always kept.

#### Direct rename (header menu and librarian)

The header menu's **Rename…** and a User slot's **Rename…** write to the pedal
when it is connected and no offline copy is open. There is no confirmation
dialog; the only prompt is the name itself.

- **Active User preset**: operation 71 runs immediately. This stores the edit
  buffer, so it also makes the visible name survive a preset switch without
  pressing Save.
- **Any other User slot**: the page first offers the leave-preset
  `save`/`no`/`Cancel` prompt if the pedal has unsaved edits, then recalls the
  target (op 20), stores the name with op 71 (the target is active now), recalls
  the previous preset back (op 20) and re-reads the active preset. Finally it
  reads the User setlist and logs whether the slot shows the new name. This is
  the only rename path that moves the pedal's active preset; it is disabled
  while an offline document is open.
- **Offline copy**: the rename stays in the page and marks the slot dirty.

Limits, stated in the dialog:

- There is **no evidenced delete/clear operation**. A move copies the body to
  the destination and leaves the source on the pedal; only the local model
  clears it.
- Operation 5 may store the body without updating the setlist name (the name
  appears to travel in operation 9, which this build does not send). After a
  write the page re-reads the User setlist, then (for **Copy to…**, **Paste**
  and **Move**) re-reads the destination body and compares it with the source
  so the log states whether the copy landed. Name and body mismatches are
  reported as warnings, never as success.
- No write path here is hardware-validated in this build; all are `ITM`.
- Recall (op 20), bypass (op 41), the remove pair (28/78) and the chain upload
  (op 21) come from captures of the official editor (§2.5a, §2.5d) but have
  not been replayed from this build on hardware.

### 2.9 `set_model` (operation 40)

#### 2.9.1 Evidence

This repository has **no capture of an op-40 request**. The layout comes from
the MIT-licensed `openpodgo` reference, which annotates it from
`change-pedal-from-app.pcapng` packet 35 and reports that the pedal loads the
model with its defaults and then reports them on the event channel:

```text
{102: <transaction>, 100: 40, 101: {98: <raw block>,
                                    100: {23: <no_snapshot_bypass>,
                                          25: <wire_id>, 26: -1}}}
```

- `98` is the **raw** chain index in `DSP_CHAIN`, exactly like `set_param`
  (input = 0), so processing slot `i` is `i + 1`.
- `100` inside `101` is the model node, the same shape as the `l6-helix`
  block model (`25` = on-wire id, `23` = `@no_snapshot_bypass`, `26` = `-1`).
- The reference's capture used block 5 and wire id 433
  (`HD2_DistDeezOneVintageMono`).

Status: **`ITM`** — the encoder and its tests are offline only; no frame from
this build has been sent to a pedal yet.

#### 2.9.2 Interaction with op 30 and op 71

Parameters are not part of op 40: the pedal creates the block with its own
defaults. The page therefore:

1. updates the in-memory chain (catalog defaults, existing bypass flags) and
   drops the old model's parameter drafts and controller/snapshot overrides
   for that slot;
2. when writing is armed, sends op 40 immediately, then any queued op-30
   parameter drafts; Save then runs op 71.
   With writing off, the op 40 lands at Save, before the parameter drafts.

An **empty slot** is the least proven case: op 40 is expected to create the
block, but nothing here has seen it on hardware. If the pedal rejects it, the
page reports the status in the log and as a notice. Structural writes that
reorder the chain use op 21 (§2.5d).

### 2.10 Global EQ (operations 25 and 77)

#### 2.10.1 Evidence

`podgo-webui-a11-p0.pcapng` (2026-12-08) records POD Go Edit 2.50 editing the
Global EQ: **43 op-25 writes**, **6 op-77 reads**, and 60 op-22 notifications
(`{82: 0, 68: 9, 121: 25, 106: {118: field, 119: value}}`) that echo each
scalar. The session starts mid-stream, so there is no handshake in the file.

Read request and answer:

```text
{102: <txn>, 100: 77, 101: {}}
{102: <txn>, 103: 0, 104: {63: <enable>, 55: [<13 numbers>]}}
```

`55` is in wire order, and index `n` corresponds to field `190 + n` for the
first eleven entries:

| Index | Field | Meaning |
|---|---|---|
| 0 | 190 | Low band frequency (Hz) |
| 1 | 191 | Low band Q |
| 2 | 192 | Low band gain (dB) |
| 3 | 193 | Mid band frequency (Hz) |
| 4 | 194 | Mid band Q |
| 5 | 195 | Mid band gain (dB) |
| 6 | 196 | High band frequency (Hz) |
| 7 | 197 | High band Q |
| 8 | 198 | High band gain (dB) |
| 9 | 199 | Low cut (Hz) |
| 10 | 200 | High cut (Hz) |
| 11 | 201 | returned, never edited in the capture |
| 12 | 202 | returned, never edited in the capture |

`63` is the bypass flag: `true` = active. Writing a scalar uses the same
envelope as the other commands:

```text
{102: <txn>, 100: 25, 101: {118: <field>, 119: <value>}}
```

`119` is a MessagePack `f32` (`ca`) for frequencies, gains and Q, and a
`bool` (`c3`/`c2`) for field `203`. The capture shows field `203` toggled
On → Off → On before the band edits, and each band edited twice (low cut
frequency; low/mid/high frequency and gain). Q was read but never written.

Two command bytes appear: `0x04` on the first value of a compound edit and
`0x0c` on the second (for example frequency then gain). Both are accepted and
the pedal echoes the same value either way, so this build always sends `0x04`
with **one value per command**.

Golden vectors from the capture (the first is the bypass On, the second a low
cut drag):

```text
1e0000188010ed03004d00047b440000010006000e0000008366cd04466419658276cccb77c30000
220000188010ed03005c0004ae44000001000600120000008366cd04496419658276ccc777ca41aff68e0000
190000188010ed03007700048b45000001000600090000008366cd0456644d6580000000
```

The cursor advances by the framed response footprint (`8 + body length`, as
for every other command), so an op-25 command advances by 17 and the op-77
answer by 82.

#### 2.10.2 Page behaviour

- Opening the Global window with a pedal connected reads the whole EQ (op 77)
  and seeds the dialog from the pedal, not from the imported backup. The live
  poll is paused for the read, like a manual preset read.
- **Apply** diffs the draft against the last successful read and sends only
  the changed scalars with op 25, one command each, in field order. Untouched
  bands are never re-sent, so a stale or default draft cannot overwrite the
  pedal.
- Live writes require a successful read: with no readback, Apply only updates
  the offline backup copy (when one is imported).
- Offline (no pedal, imported `.pgb`), the dialog keeps working on the backup's
  `GLOB.EQ` exactly as before.

Status: **ITM** — the encoders match the captured editor frames byte for byte,
but no frame from this build has been sent to a pedal yet.

## 3. Runtime gates
A write is sent only when **both** of these hold:

1. the `device-write` Cargo feature is enabled (the WASM crate enables it; the
   core crates do not);
2. the page is connected to a pedal.

The earlier **Enable device writes** arm and the per-action `window.confirm`
prompts were removed on request (ADR-0007 is superseded on that point). An
edit reaches the pedal as soon as it is made, exactly like the official
editor. Nothing is ever sent while no pedal is connected.

Only two prompts remain in the page:

1. **Save** (button or Ctrl+S) — one confirmation, then op 71;
2. leaving a preset whose live changes are not stored yet — a
   save / don't save / cancel choice. "Save" runs op 71 for the current preset
   before the op-20 recall of the new one.

`save_preset` adds two more gates: the destination is limited to the **User**
setlist, and the slot must have been read in the same dialog with its SHA-256
digest displayed and downloaded. That per-slot backup is part of the save
command's own contract (op 71 defines the destination), not a session-wide
precondition.

`restore` keeps its own checks: the file is verified in Rust and the
destination diff is shown before the button enables. It does not read the
active preset and is not limited to the User setlist. It does **not** require a
fresh session backup, a typed word or an acknowledgement checkbox.

The byte-exact copy of the preset read from the pedal stays in memory, so
**Download .bin** still produces the pre-write backup. The structure shown in
the editor is updated optimistically after the pedal accepts the change; the
backup is not rewritten. A successful parameter write, save or restore clears
the last full backup shown in the dialog, because it no longer describes the
pedal.

## 4. Evidence and open questions

- The `set_param` payload keys and the cursor rules come from the reference
  implementation (`reverse/openpodgo`, MIT), which states that they were
  verified on hardware. The 2026-11-13 run confirmed them on fw 2.50
  (amp Drive `0.9` applied and read back). No capture of an editor-sent
  `set_param` frame exists yet, so the comparison with POD Go Edit is still
  open.
- The op-30 *notification* (`{98, 119, …}` on the event channel) is captured
  (fw 2.50), which confirms that the pedal reports the same keys after a
  change.
- `set_model` (op 40) has no capture in this repository. Its layout is the
  reference's annotated frame only (`ITM`), and it is the youngest write path
  here: neither a filled slot nor an empty one has been confirmed on
  hardware.
- `save_preset` is stronger: its frame is taken from an editor capture, and
  the destination, name and status/event sequence match byte for byte. It is
  not yet hardware-validated from this build.
- Restore uses the op-5 framing recovered from
  `reverse/exports/podgo-backup-restore.pcapng` (157 messages). The frame
  layout, key order, padding, window status and cursor advance are `C` on that
  capture. Applying a restore from this build is **not** hardware-validated:
  the pedal may reject a window, and a mid-stream failure leaves earlier
  presets written. Validate on a backed-up pedal before relying on it.
- Op 86 (`{110: <215-byte blob>}`), op 9 (key `113`), op 113 and the final
  op 254 remain unexplained. They are not sent by the restore, so their
  absence is the main fidelity risk for a full device-to-device replay.
- The capture's 16-byte `cmd = 0x08` host acknowledgements after window
  statuses are not reproduced; the sequence numbers of later messages differ
  by one per window as a result. The device accepted the capture's stream, but
  whether it requires the acknowledgements is unknown.
- `podgo-webui-a9-p1.pcapng` (2026-12-07) confirms the **bypass** group
  mapping for FS7/FS8/EXP Toe (op 56 groups `6`/`7`/`8`) but contains no op-37
  frame and no op-34 notification. The parameter-controller numbers for those
  three switches therefore remain inferred (`3`–`10` = FS1–FS8, `12` = EXP
  Toe); assigning **Bypass > Switch** is not the same action as assigning a
  **Controller**.
- Input/output stages, the looper, model swaps, bypass and whole-chain writes
  are not covered; do not extend the write path to them without new evidence.
- A failed write is logged with the full frame so a capture can be compared
  byte for byte.

## 5. Tests

| Layer | Test |
|---|---|
| Frame builders | `cargo test -p podgo-protocol --features device-write` (`set_param`, captured op-20/op-28/op-41/op-71 golden frames, the captured op-88/op-89/op-98/op-37 golden frames, the op-21 stream, op-254 and op-5 golden/stream vectors, name validation, op-40 structure) |
| Container | `cargo test -p podgo-domain` (`backup::tests`: round trip, digests, duplicates, tamper, out-of-range entries) |
| Flow state machine | `apps/web/wasm` `write::tests` (handshake, bare acks, status, rejection, save body, model body, recall status 1, bypass body, the op-28→78 chain with its status advance, the four snapshot commands with their captured fields, and the op-21 stream with its single status) and `backup::tests` (builder round trip, tamper rejection, preamble, window status, cursor advance, timeout) |
| Chain reorder | `cargo test -p podgo-domain` (`l6helix::tests`: `move_chain_entry` splices the chain, snapshot enables and footswitch targets, keeps unknown bytes, re-encodes with the captured offset table, and reproduces the captured op-21 body byte for byte — the first op-21 upload from `podgo-move-effect.pcapng`, `fixtures/op21_move_capture_fw250.bin`) |
| Browser | `apps/web/tests/usb.spec.ts` → "batch-saves parameter drafts with Ctrl+S after arming" (op 30 live, then op 71), "keeps the write arm when switching presets" and "reads a stored slot without recalling when writing is off" (op 20), "sends op 41 when bypass is tapped on a connected preset", "removes an effect with operations 28 and 78 from the block menu", "keeps the pedal move disabled after the 2026-11-24 crash" (op 21 sends nothing), "saves the active preset after backing up the destination slot", the phone-viewport "drafts a model change and saves it with op 40" / "adds an effect to an empty slot and sends op 40 there", and "backs up every slot and restores the streamed file" (fake WebUSB device records the op-30/op-40/op-71 frames, serves both setlists, acknowledges every restore frame and records the completed op-5 messages). Snapshot commands are recorded on `window.__podgoSnapshots` by the fake pedal and exercised by the manual checklist until a browser spec covers them |
| Hardware | Manual checklist in `docs/development/manual-testing-todo.md` (all writes; restore is still unvalidated) |
