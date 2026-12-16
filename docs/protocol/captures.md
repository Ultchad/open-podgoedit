# Capture catalogue

Every protocol claim in this repository points at a file here. Files live in
`reverse/captures/` (newest) and `reverse/exports/` (older), both gitignored
because they may contain personal preset names; derived fixtures live in
`fixtures/`.

| File | Taken | Content | Used by |
|---|---|---|---|
| `podgo-connect.pcapng` | | enumeration, read handshake, objects 4/8/20/22/39 | read path |
| `podgo-catalog.pcapng` | | model catalog reads | catalog |
| `podgo-events.pcapng` | | 11 guided pedal actions, opcodes 0–49 | notifications.md |
| `podgo-full-backup.pcapng` | | full device backup | backup |
| `podgo-backup-restore.pcapng` | | 157 op-5 restore messages | writes.md §2.6 |
| `podgo-preset-save.pcapng` | 2026-11-13 | op-71 save frame | writes.md §2.5 |
| `podgo-bypass-and-remove-effect.pcapng` | | op 20/28/41/78 | writes.md §2.5a |
| `podgo-move-preset.pcapng` | | preset move between slots | librarian |
| `podgo-move-effect.pcapng` | | two op-21 chain uploads after drags | writes.md §2.5d |
| `podgo-snapshots.pcapng` | 2026-11-24 | snapshot 2→1, parameter→snapshots, rename, LED colour, save | writes.md §2.5c |
| `podgo-webui-a9-p1.pcapng` | 2026-12-07 | block bypass moved to FS7, FS8 then EXP Toe (op 56 groups 6/7/8, op-33 queries 7/8/9) | writes.md, presets.md, notifications.md |
| `podgo-webui-a11-p0.pcapng` | 2026-12-08 | Global EQ: bypass On/Off/On, two edits per band, 6 op-77 reads | writes.md §2.10 |

## `podgo-webui-a11-p0.pcapng` (2026-12-08)

POD Go Edit 2.50 with a POD Go Wireless on fw 2.50, same capture setup as the
other WebUI sessions. The capture starts mid-session (no handshake) and covers
only the Global EQ window: bypass On, Off, On, then two edits per band.

| Transactions | Command | Content |
|---|---|---|
| 1094–1096 | op 25 | bypass field `203`: `true`, `false`, `true` |
| 1097–1109 | op 25 | field `199` (low cut), 13 frequency values |
| 1110 | op 77 | read: flat defaults |
| 1111–1122 | op 25 | low band: `190` (frequency) then `192` (gain), 6 pairs |
| 1123 | op 77 | read |
| 1124–1137 | op 25 | mid band: `193` (frequency) then `195` (gain), 7 pairs |
| 1138 | op 77 | read |
| 1139–1147 | op 25 | high band: `196` (frequency) then `198` (gain), 5 pairs |
| 1148 | op 77 | read |
| 1149–1157 | op 25 | field `200` (high cut), 9 frequency values |
| 1158–1159 | op 77 | two reads in a row |

Each op-25 write answers status `0` and is echoed by an op-22 notification
(`{82: 0, 68: 9, 121: 25, 106: {118: field, 119: value}}`). The frequency
value of a band uses command byte `0x04`, the gain that follows it uses
`0x0c`; every other op-25 frame uses `0x04`.

All six op-77 answers are byte-identical and return the flat EQ: LowFreq 110,
LowQ 0.707, LowGain 0, MidFreq 2000, MidQ 0.707, MidGain 0, HighFreq 8000,
HighQ 0.707, HighGain 0, LowCut 19.9, HighCut 20100, Enable true. The two
backups taken around the session (`POD Go Wireless Backup 2026-12-08.pgb` and
`…_after.pgb`) have the same flat `GLOB.EQ`, so none of the edits were stored.
Q (fields `191`, `194`, `197`) and fields `201`/`202` were read but never
written. See writes.md §2.10.

## `podgo-webui-a9-p1.pcapng` (2026-12-07)

Official POD Go Edit, POD Go fw 2.50, one block moved between bypass switches.
The editor sends an op-56 assign and then an op-33 group query; the pedal
answers with op-31 (new group) and op-33 (old group) notifications.

| Transaction | Direction | Command | Notification |
|---|---|---|---|
| 1022 | H→D | op 56 `{98: 2, 102: 6}` (FS7) | op 31 `{98: 2, 70: 6, 79: true}` |
| 1023 | H→D | op 33 `{102: 7}` | — |
| 1024 | H→D | op 56 `{98: 2, 102: 7}` (FS8) | op 33 `{98: 2, 70: 6}`, then op 31 `{98: 2, 70: 7, 79: true}` |
| 1025 | H→D | op 33 `{102: 8}` | — |
| 1026 | H→D | op 56 `{98: 2, 102: 8}` (EXP Toe) | op 33 `{98: 2, 70: 7}`, then op 31 `{98: 2, 70: 8, 79: true}` |
| 1027 | H→D | op 33 `{102: 9}` | — |

This capture covers **bypass** assignment only: it has no op-37 write and no
op-34 notification, so it does not confirm the parameter-controller numbers
for FS7/FS8/EXP Toe.

## `podgo-snapshots.pcapng` (2026-11-24)

POD Go Edit 2.50 with a POD Go on fw 2.50, captured on Windows 11 with
USBPcap (`Dumpcap`), bus 2, device 4, endpoints `0x01` (out) and `0x81` (in).
The session follows this order:

| Transaction | Direction | Command | Status |
|---|---|---|---|
| 1006 | H→D | op 88 `{92: 0}` (snapshot 1) | 0, then `105:42`, `105:22`, `105:46` |
| 1008 | H→D | op 37 `{98: 3, 29: true, 26: 0, 28: 0, 74: 11, 71: 0}` | 0, then `105:34` ×2 |
| 1010–1012 | H→D | op 30 on block 3, `Drive` 0.20 → 0.30 → 0.34 | 0 |
| 1013 | H→D | op 89 `{92: 0, 109: "test1\0"}` | 0, `105:43` |
| 1014 | H→D | op 98 `{92: 0, 66: 3}` | 0, `105:48` |
| 1015 | H→D | op 88 `{92: 1}` (snapshot 2) | 0, `105:42`, `105:49` (null), `105:46` |
| 1017 | H→D | op 71 `{107: 1, 108: 36, 109: "Preset Test3\0"}` | 0, `105:5`, `105:6` |
| 1018 | H→D | op 78 `{98: 6}` | 0 |
| 1019–1020 | H→D | op 37 then op 36 on block 6, `Drive` | 0 |
| 1021 | H→D | op 71 save again | 0 |

Re-read it with the helper scripts described in
`docs/development/manual-testing-todo.md` (§4.3 — capture required): USBPcap writes a
pcapng file, and this project has no `tshark` dependency (the Rust reader and
the small
Python decoder both work offline).
