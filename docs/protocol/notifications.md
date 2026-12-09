# Notifications

## 1. Channel

Events arrive on the event channel from `0x03F0 → 0x1002`. The device has no
interrupt endpoint, so the host first polls on the reverse addresses
(`0x1002 → 0x03F0`) with `cmd=0x10`.

### Opening and polling

Before the first poll the host opens the channel with three request/response
exchanges (`EVENT_HANDSHAKE`, `EVENT_OPEN`, `EVENT_CHUNK`). The event sequence
then starts at `0x04` and the cursor rests at `0x1009`.

A poll sends `cmd=0x10` at the current cursor with a 200 ms read timeout. If the
response is a `cmd=0x04` data frame from `0x03F0`, the host:

1. decodes the notification,
2. advances the cursor by `8 + declared body length`,
3. sends a `cmd=0x08` acknowledgement with the new cursor,
4. reads again.

Capture detail: the host's cursor field and the device's echo are different
domains. Polls start at `0x1009` and carry the host cursor; every device reply
echoes `0x0209` regardless of the host value, so that echo must be ignored.
The advance is confirmed: after two events of 13 and 17 body bytes the host
acknowledged with `0x1009 + (8+13) + (8+17) = 0x1037`, and the next poll reused
`0x1037`. One acknowledgement may also cover a burst of frames; interleaving
one ack per frame (as the Rust session does) is equivalent and was validated by
the reference implementation.

This repeats until a keepalive, a non-event frame or a timeout, so a burst of
events from one knob turn is drained without loss. The Rust implementation
(`Session::open_event_channel`, `Session::poll_events`) follows this model and
returns every event in the burst.

## 2. Body

```text
{105: opcode, 106: data}
```

## 3. Framing

Every notification in the two fw 2.50 captures (`podgo-connect.pcapng`, 14
events; `podgo-events.pcapng`, 277 decoded events from 278 event-channel data
frames) uses the same framed shape:

```text
offset 0   16-byte vendor header   (src 0x03F0, dst 0x1002, cmd 0x04)
offset 16  00 00 04 00             subheader type: event data
offset 20  u32 LE body length      exact MessagePack length
offset 24  MessagePack body        {105: opcode, 106: data}
after body zero padding            to a 4-byte boundary (0-3 bytes)
```

The header length field at bytes 0-1 is `16 + body length`; it does not count
the 8-byte subheader. The device's own cursor echo sits at bytes 12-15 and is
not to be copied into the host cursor (see below).

The "raw window at offset 16" shape does **not** appear in this capture, and no
other event body offset was needed. The Rust decoder still tries the framed
shape first and falls back to the raw body for robustness, but the fallback is
legacy recovery, not an expected variant.

Confidence: confirmed for fw 2.50 (14 events, two preset-change bursts).

## 4. Opcodes

Derived from `podgo-events.pcapng` (POD Go Edit 2.50, fw 2.50): the eleven
guided actions were performed in order, giving 15 bursts, 278 event-channel
data frames and 277 decodable notifications. `tools/podgo-capture.py map`
reproduces the per-burst histograms below. Opcodes 0–49 are covered; nothing
above 49 was observed.

| Op | Name | Payload (key 106) | Evidence |
|---|---|---|---|
| `1` | request status | `{102: id, 103: 0, 104: null}` | one frame (id 1005); distinct from `20` in shape only |
| `4` | preset active | `{107: setlist, 108: slot}` | after every preset change, no save involved |
| `6` | preset name | `{107, 108, 109: name}` | one frame, after a preset change in the editor |
| `8` | preset loaded | `{107: setlist, 108: slot}` | first event of every preset change |
| `20` | response mirror | `{102: id, 103: 0, 104: null}` | after editor requests; ids 1009, 1024, 1025 |
| `21` | chain changed | `null` | end of an editor edit burst |
| `22` | scalar field | `{118: field, 119: value}` | field 16 = tempo BPM, 28 = slot, 124 = 1/2 state, 190–203 = Global EQ (see writes.md §2.10) |
| `30` | set parameter | `{98: block, 119: value, 26, 28, 29}` | knob turns; one frame per step |
| `31` | footswitch assign | `{98: block, 70: group, 79}` | editor bypass assign; group is 0-based |
| `33` | footswitch unassign | `{98: block, 70: group}` | editor unassign or moving a block off its old switch |
| `34` | controller assign | `{74: controller, 71: param, 98, 72, 73}` | editor controller assign; `74: 11` is the Snapshots controller (2026-11-24 assignment capture) |
| `39` | bypass (legacy) | `{98: block, 26: 0}` | once per preset change |
| `40` | model changed | `{91: model id}` | footswitch transition |
| `41` | footswitch state | `{70: footswitch, 63: bool, 66: value}` | same burst as `40` |
| `42` | snapshot | `{92: index}` | snapshot change; also the ack of op 88 |
| `43` | snapshot name | `{92: index, 109: "<name>\0"}` | editor snapshot rename (op 89) |
| `46` | snapshot state | `{92: index}` | follows `42`, both after op 88 and on a pedal snapshot change |
| `48` | snapshot LED colour | `{92: index, 66: palette}` | editor snapshot colour (op 98) |
| `49` | absolute bypass | `{98: block, 59: enabled}` | footswitch; also `null` during snapshots |

`31`/`33` key `70` uses the same **0-based** group as op 56/57: `0`–`7` are
FS1–FS8 and `8` is the EXP toe switch. The 2026-12-07 capture
`podgo-webui-a9-p1.pcapng` moved one block through groups `6`, `7` and `8`
(FS7, FS8, EXP Toe); moving off a switch produced the op-33 notification for
the old group before the op-31 notification for the new one.

`49` is the pedal's echo of the block's enabled flag: `false` means the effect
is bypassed. A `set_bypass` write (operation 41, see
[writes.md](writes.md) §2.5a) carries the same `{98, 59}` pair and produces
this notification a few milliseconds later. Bypass writes made by the editor
therefore show up twice in the log: the write echo, then the notification.

Envelope: ops `4`, `8`, `22`, `30`, `39` and `49` wrap their data as
`{82, 68, 121, 106: {...}}`; the others carry the map directly.

Note on opcode `22`: it is a scalar-field event, not a setlist event. Field
`16` is tempo and field `28` is the active slot; both were observed in the
preset-change bursts. Setlist *content* is not delivered as a notification on
any capture; it is read as operation `1` on the read channel (see
[presets.md](presets.md) §8). No opcode `29` appears in the four captures
examined (`podgo-connect`, `podgo-events`, `podgo-catalog`,
`podgo-full-backup`), so none is claimed here.

Bursts observed, in capture order:

| # | Action | Opcodes |
|---|---|---|
| 1 | editor connect | (one undecodable status frame) |
| 2 | preset change on the pedal | `8`, `22`×3, `39`, `4` |
| 3 | preset change in the editor | `20`, `8`, `22`×3, `39`, `4` |
| 4–5 | knob on the pedal | `30`×13 |
| 6 | footswitch bypass | `49`×4 |
| 7 | expression pedal + toe switch | `30`×191, `40`×2, `41`×2, `49`×2, `22`×2 |
| 8 | snapshot change | `42`×3, `46`×3, `49`×3 (null) |
| 9 | tap tempo | `22`×6 (field 16) |
| 10–11 | editor bypass assign (same burst twice) | `34`×3, `20`, `22`, `39`, `31`×3, `21` |
| 12 | editor unassign | `33`×2, `31`×2 |
| 13 | pedal bypass | `39` |
| 14 | editor controller change | `34` |
| 15 | preset change | `6`, `8`, `1`, `22`×2, `39`, `4` |

Confidence: C for the opcode↔action mapping on fw 2.50; the semantics of `1`,
`20`, `40`, `41` and the field ids inside `34` remain H.

## 5. Page behaviour (live sync)

The web editor opens the event channel after the connect-time reads and polls
it in the background (`apps/web/src/usb/events.ts`,
`App.startLiveSync`). Every data frame is acknowledged before the next poll,
so a burst is drained without loss and the cursor stays in step.

| Op | Page action |
|---|---|
| `30` | write the parameter value into the active preset view |
| `49` | write the block's enabled flag into the active preset view |
| `42`, `46` | select the snapshot, then re-read the active preset |
| `4`, `8` | detect a preset change, then re-read the active preset |
| `6` | update the preset name in the view and the User setlist |
| `22` | update tempo when field `16` is present |
| `43`, `48` | update the snapshot name / LED colour |

Snapshot changes replace several parameter values at once, and the device
structure does not carry per-snapshot values (only name/valid/tempo), so
`42`/`46` and preset changes schedule a debounced re-read of object 22. The
same re-read is scheduled after the page itself recalls a snapshot with
operation 88. The re-read is skipped while an offline copy is open, because
replacing its structure would discard the draft.

One burst produces one re-read: a 300 ms debounce coalesces the `8`, `22`,
`39`, `4` sequence that follows a preset change.

## 6. Conflict handling

The pedal is the authority while live sync is on: an incoming event for a
block/parameter replaces the page value, including a value the page was
editing. There is no confirmation pop-up (user request: only Save and the
leaving-preset prompt are dialogs). The page marks the preset as having
unsaved changes when *it* writes live, and the pedal's own edits do not dirty
the page because they are already active on the pedal.

## 7. Failure behaviour

- Malformed frame: decoded event is `null`, the frame is acknowledged and the
  poll continues.
- Probe failure: the page polls once right after the handshake (400 ms). A
  pedal that does not answer that poll logs
  `WARNING live sync unavailable`, live sync stays off, and **Read active
  preset** remains the manual fallback. This is what the Android/Tauri bridges
  do in the browser tests (they carry one reply per request), so their
  behaviour is unchanged by live sync.
- Poll failure after a working start: logged once, retried after one second.
- Handshake failure: same warning, and no polling starts.
- Poll or read error: logged, then retried after one second until disconnect.
- Disconnect: the poll loop stops before the device handle is closed.
