# Manual testing — untested & next

This is the **live list of tests that still need doing**. It only contains
work that is **untested** (or explicitly next) and each item says whether the
test step is done with the **official POD Go Edit app** or with **our Web UI**.

Completed work and setup steps are intentionally left out — see the
[platform support matrix](../architecture/platform-support-matrix.md) for what
has already been validated on hardware.

## How to read this

- **Source: official app** — reproduce with POD Go Edit, capture the USB frames
  with USBPcap, and note the exact frames/behaviour.
- **Source: our Web UI** — run the check in this app on a connected pedal, with
  a dedicated User slot backed up as `.pgb` first, and record the result.

A test is only "done" when: the command/result is reproducible, the return code
is expected, proof is archived, and discrepancies are documented rather than
worked around.

---

## 1. Live writes on our Web UI (pedal hardware)

Back up a dedicated User slot as `.pgb`, connect the pedal, read the active
preset, then verify each write leaves the editor and persists after **Save**
and recall.

- **Source: our Web UI.** Effect displacement (op 21) — **retest after the
  2026-12-01 fix.** Enable
  *Developer tools → Feature in Deployment → Effect displacement*, move an
  effect right/left, confirm `Live: moved block … with operation 21`, the pedal
  order, then Save and recall. Caveat: the official app's op-21 move is
  decoded but our live op-21 crashed the pedal on 2026-11-24; toggled off by
  default until this passes. The stream now drains the per-frame grants and
  keeps one cursor for the whole message (see §5).
- **Source: our Web UI.** Assign an effect bypass to a footswitch live
  (op 56) — the FS chip on a connected preset; verify the switch toggles the
  block and persists.
- **Source: our Web UI.** Assign an EXP/FS controller live (op 37) and remove
  it (op 36) on a connected preset; verify the pedal follows and Save persists.
- **Source: our Web UI.** Click an effect to switch the pedal's selected
  effect (op 78) — enable *Feature in Deployment → Select effect on click*.
- **Source: our Web UI.** Edit the **Input** stage live (op 30 on raw block 0):
  enable **Input Gate**, then **Threshold** and **Decay**. The 2026-12-01 pass
  showed every value at zero because the decoder read the wrong node; retest
  that the sliders now start at the preset values (§5).
- **Source: our Web UI.** Edit the **Output** stage live (op 30 on the last raw
  index): **Pan** (0.5 = centre) and **Level** (dB, 0 = unity). Same decoder
  fix as Input; retest.
- **Source: our Web UI.** Input-type selector (op 42 `{98, 51}`): switch the
  input stage between **Guitar / Wireless / Guitar + Wireless / USB 3/4** and
  confirm the pedal's input changes. The names now match the hardware mapping
  confirmed on 2026-12-01 (§5).
- **Source: our Web UI.** Model change (op 40): swap an amp live, no prompt.
- **Source: our Web UI.** Boost/bypass (op 41), effect delete (op 28/78),
  snapshots burn (ops 88/89/98/37) and live editor↔pedal sync — each with Save
  then recall.
- **Source: our Web UI.** Full backup + **restore** (op 5): a `.pgbak` read
  back and verified with the destination diff and final confirmation. Restore
  is destructive and not yet validated on hardware.

## 2. Protocol questions that only the official app can answer

Reproduce in **POD Go Edit**, capture the frames, and record the evidence.

- **Source: official app.** Bypass-footswitch **removal** — no captured write
  exists yet (op-31/33 are notifications; only op 56 assign is known).
- **Source: official app.** Op 40 (set_model), op 5 body copy, op 9/86/113 and
  the final op 254 traffic — semantics not yet confirmed.
- **Source: official app.** Clearing or purging a slot (no operation proven; a
  local move marks the source empty but the pedal retains it).

## 3. Not to force yet

- **Source: both.** Writing a preset body (op 5) beyond the restore stream and
  the tested copy/paste.
- **Source: both.** Direct rename of a non-active User slot (op 71 stores only
  the active preset's metadata).
- **Source: both.** Snapshots-controller **removal** (op-37 undo) — offline
  copy only until a capture exists.
- **Source: both.** `.pgb` setlist/backup export and `.hlx` conversion —
  not implemented.
- **Source: both.** Real-phone Android USB session, and desktop/Android native
  transports against a pedal (only fake-bridge tests so far).

## 4. Validation log

| Date       | OS      | Firmware | Test                                           | Source                | Result  | Proof                                        |
|------------|---------|----------|------------------------------------------------|-----------------------|---------|----------------------------------------------|
| aaaa-mm-jj |         |          |                                                | official app / Web UI |         |                                              |
| 2026-12-01 | windows | 2.50     | Effect displacement                            | Web UI                | Fail    | Not moved on pedal                           |
| 2026-12-01 | windows | 2.50     | Assign an effect bypass to a footswitch live   | Web UI                | Success | Set on pedal                                 |
| 2026-12-01 | windows | 2.50     | Assign an EXP/FS controller live               | Web UI                | Success | Set on pedal                                 |
| 2026-12-01 | windows | 2.50     | Remove effect bypass to a footswitch live      | Web UI                | Fail    | Not removed on pedal                         |
| 2026-12-01 | windows | 2.50     | Remove EXP/FS controller live                  | Web UI                | Fail    | Not removed on pedal                         |
| 2026-12-01 | windows | 2.50     | Click an effect to switch the pedal's selected | Web UI                | Success | switch on pedal                              |
| 2026-12-01 | windows | 2.50     | Edit input                                     | Web UI                | Fail    | all parameter is set to zero i can't move it |
| 2026-12-01 | windows | 2.50     | Edit output                                    | Web UI                | Fail    | all parameter is set to zero i can't move it |
| 2026-12-01 | windows | 2.50     | Input-type selector                            | Web UI                | Success | It works; labels were reversed, now fixed     |
| 2026-12-01 | windows | 2.50     | Model change                                   | Web UI                | Success | Change on pedal                              |
| 2026-12-01 | windows | 2.50     | Boost/bypass                                   | Web UI                | Success | Change on pedal                              |

## 5. Root causes found after the 2026-12-01 pass

These fixes are in the tree but still need the retests above on hardware.

- **Input/output parameters showed as zero.** `parse_chain_entry` read
  `payload[7]` as the values array, but `payload[7]` is the params map
  (`{2: total, 3: snapshotable, 4: values}`). The values are at
  `payload[7][4]`. The decoder now exposes the real values from the fixture:
  input `[gate, threshold, decay] = [false, -48, 0.5]` and output
  `[pan, gain] = [0.5, 0]`, so the inspectors load and the sliders can move.
- **Input-type labels were shifted.** Hardware confirmed the op-42 index
  mapping: `1 = Guitar`, `2 = Wireless`, `3 = Guitar + Wireless`,
  `4 = USB 3/4`. The selector now uses that order.
- **Effect displacement (op 21) was ignored by the pedal.** Two differences
  from the official upload were fixed in `ChainWriteFlow`:
  1. every frame now drains the pedal's flow-control grants and status before
     the next frame is sent; and
  2. all frames of one upload keep the **same cursor**, which advances by 17
     only once after the message completes. The old flow advanced the cursor
     as soon as it saw an in-stream status, so later frames carried a cursor
     the pedal did not expect.
- **Full `.pgbak` backup and restore** remain untested; nothing in this pass
  changes that path.
