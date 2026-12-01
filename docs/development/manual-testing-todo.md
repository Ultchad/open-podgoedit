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

- **Source: our Web UI.** Effect displacement (op 21). Enable
  *Developer tools → Feature in Deployment → Effect displacement*, move an
  effect right/left, confirm `Live: moved block … with operation 21`, the pedal
  order, then Save and recall. Caveat: the official app's op-21 move is
  decoded but our live op-21 crashed the pedal on 2026-11-24; toggled off by
  default until this passes.
- **Source: our Web UI.** Assign an effect bypass to a footswitch live
  (op 56) — the FS chip on a connected preset; verify the switch toggles the
  block and persists.
- **Source: our Web UI.** Assign an EXP/FS controller live (op 37) and remove
  it (op 36) on a connected preset; verify the pedal follows and Save persists.
- **Source: our Web UI.** Click an effect to switch the pedal's selected
  effect (op 78) — enable *Feature in Deployment → Select effect on click*.
- **Source: our Web UI.** Edit the **Input** stage live (op 30 on raw block 0):
  enable **Input Gate**, then **Threshold** and **Decay**.
- **Source: our Web UI.** Edit the **Output** stage live (op 30 on the last raw
  index): **Pan** (0.5 = centre) and **Level** (dB, 0 = unity).
- **Source: our Web UI.** Input-type selector (op 42 `{98, 51}`): switch the
  input stage between Guitar+Wireless / Guitar / Wireless / USB 3/4 and confirm
  the pedal's input changes.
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
- **Source: official app.** The exact **input-type index ↔ label** mapping for
  op 42 (`1` Guitar+Wireless, `2` Guitar, `4` Wireless, `3` USB 3/4 are
  inferred from the click order).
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

| Date       | OS | Firmware | Test | Source                    | Result | Proof |
|------------|----|----------|------|---------------------------|--------|-------|
| aaaa-mm-jj |    |          |      | official app / our Web UI |        |       |
