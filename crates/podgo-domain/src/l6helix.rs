//! The `l6-helix` preset container and a typed view over its body.
//!
//! Wire shape (confirmed by `fixtures/spec02_obj22_blob.bin`):
//!
//! ```text
//! a9 "l6-helix\0"    MessagePack fixstr(9)
//! da 00 30           str16, 48-byte offset table
//! <48 bytes>         offset table
//! <msgpack map>      preset body
//! ```
//!
//! The offset table is preserved verbatim. Its exact semantics are not fully
//! understood (see `docs/reverse-engineering/unknowns-and-hypotheses.md`), so
//! this crate never recomputes it.
//!
//! Body key constants mirror the evidence in
//! `reverse/openpodgo/src/openpodgo/l6helix.py` and
//! `docs/reverse-engineering/protocol-specification.md`.

use crate::error::DomainError;
use crate::msgpack::{self, Value};

/// Container magic, including the trailing NUL.
pub const MAGIC: &[u8; 9] = b"l6-helix\0";

/// Observed offset-table length.
pub const OFFSET_TABLE_LEN: usize = 48;

/// Top-level keys recorded by the offset table, in table order.
///
/// The order is the one POD Go Edit emits, not the wire order of the body.
pub const BLOB_TABLE_KEYS: [u64; 9] = [0, 1, 3, 4, 2, 5, 6, 7, 10];

/// Top-level body key: DSP0 chain (`{21: index, 22: entries}`).
pub const BODY_DSP0: u64 = 0;
/// Top-level body key: footswitch assignments (not decoded).
pub const BODY_FOOTSWITCH: u64 = 3;
/// Top-level body key: controller assignments (not decoded).
pub const BODY_CONTROLLER: u64 = 4;
/// Top-level body key: globals (`{16: tempo, ...}`).
pub const BODY_GLOBAL: u64 = 5;
/// Top-level body key: metadata (`{35: version, 36: product, 37: firmware}`).
pub const BODY_META: u64 = 7;
/// Top-level body key: snapshots (`{6: current, 10: [4 snapshots]}`).
pub const BODY_SNAPSHOTS: u64 = 10;

/// Metadata: product id string.
pub const META_PRODUCT: u64 = 36;
/// Metadata: firmware/build string.
pub const META_FIRMWARE: u64 = 37;

/// DSP0: chain entries.
pub const DSP_CHAIN: u64 = 22;
/// Chain entry: class.
pub const ENTRY_CLASS: u64 = 19;
/// Chain entry: payload.
pub const ENTRY_PAYLOAD: u64 = 20;

/// Chain class: input.
pub const CLASS_INPUT: u64 = 0;
/// Chain class: output.
pub const CLASS_OUTPUT: u64 = 1;
/// Chain class: processing block.
pub const CLASS_BLOCK: u64 = 6;
/// Chain class: looper.
pub const CLASS_LOOPER: u64 = 7;
/// Chain class: empty slot.
pub const CLASS_EMPTY: u64 = 8;

/// Block payload: category.
pub const BLK_CATEGORY: u64 = 9;
/// Block payload: enabled.
pub const BLK_ENABLED: u64 = 10;
/// Block payload: params (`{2: total, 3: snapshotable, 4: values}`).
pub const BLK_PARAMS: u64 = 11;
/// Block payload: model node (`{23: no_snapshot_bypass, 25: model id}`).
pub const BLK_MODEL: u64 = 24;
/// Model node: model id.
pub const MODEL_ID: u64 = 25;
/// Model node: no-snapshot-bypass flag.
pub const MODEL_NO_SNAPSHOT_BYPASS: u64 = 23;
/// Params: values array.
pub const PARAMS_VALUES: u64 = 4;
/// Input/output params live at key 7 of the payload.
pub const IO_PARAMS: u64 = 7;
/// Input stage setting (`@input` in the vendor JSON) at key 5.
///
/// The value is the discrete input type: `1` Guitar, `2` Wireless,
/// `3` Guitar + Wireless, `4` USB 3/4 (confirmed on hardware 2026-12-01).
pub const IO_INPUT_SETTING: u64 = 5;
/// Looper model id lives at key 8.
pub const LOOPER_MODEL_ID: u64 = 8;

/// Snapshot: valid flag.
pub const SNAP_VALID: u64 = 0;
/// Snapshot: enable list (`[[?, bool], ...]`).
pub const SNAP_ENABLES: u64 = 3;
/// Snapshot: name.
pub const SNAP_NAME: u64 = 4;
/// Snapshot: tempo.
pub const SNAP_TEMPO: u64 = 5;
/// Snapshots: current index.
pub const SNAPS_CURRENT: u64 = 6;
/// Snapshots: list.
pub const SNAPS_LIST: u64 = 10;

/// Global: tempo.
pub const GLOBAL_TEMPO: u64 = 16;

/// Footswitch node: groups per switch (`[[entry, ...], ...]`).
pub const FS_GROUPS: u64 = 8;
/// Footswitch entry: order within the group.
pub const FS_ORDER: u64 = 10;
/// Footswitch entry: assignment (`{5: label, 7: enabled, 8: block}`).
pub const FS_TARGET: u64 = 11;
/// Footswitch target: custom label.
pub const FST_LABEL: u64 = 5;
/// Footswitch target: enabled flag.
pub const FST_ENABLED: u64 = 7;
/// Footswitch target: 1-based block slot.
pub const FST_BLOCK: u64 = 8;

/// Controller entry: assignment definition.
pub const CTL_DEF: u64 = 1;
/// Controller definition: `@controller` number.
pub const CTLD_NUM: u64 = 0;
/// Controller definition: parameter index.
pub const CTLD_PARAM: u64 = 4;
/// Controller definition: target block's raw chain index.
///
/// `podgo-move-effect_2.pcapng` (2026-11-30) shows this key change from `2` to
/// `3` when the target block moves from raw slot 2 to 3, so the move has to
/// remap it with the chain.
pub const CTLD_TARGET: u64 = 5;
/// Controller definition: minimum value.
pub const CTLD_MIN: u64 = 2;
/// Controller definition: maximum value.
pub const CTLD_MAX: u64 = 3;

/// Number of footswitch groups addressable by the expression-pedal toe switch.
pub const FS_GROUP_EXP_TOE: usize = 8;

/// Byte offsets (body-relative) of the top-level keys in the packed body.
///
/// Mirrors the encoder: the map header is one byte for the nine-key bodies the
/// pedal sends, then each key and value is packed in insertion order with the
/// same width classes the body already stores.
fn top_level_key_offsets(body: &Value) -> Result<Vec<(u64, usize)>, DomainError> {
    let Value::Map { entries, .. } = body else {
        return Err(DomainError::InvalidContainer(
            "preset body is not a MessagePack map",
        ));
    };
    let mut pos = match entries.len() {
        0..=15 => 1,
        16..=65535 => 3,
        _ => 5,
    };
    let mut offsets = Vec::with_capacity(entries.len());
    for (key, value) in entries {
        let numeric = key.as_u64().ok_or(DomainError::InvalidContainer(
            "preset body has a non-numeric top-level key",
        ))?;
        offsets.push((numeric, pos));
        pos += msgpack::encode(key)?.len();
        pos += msgpack::encode(value)?.len();
    }
    Ok(offsets)
}

/// Apply a move to one positional list, shifting the entries between the two
/// indices exactly like the official editor does.
fn move_in_place<T>(items: &mut Vec<T>, from: usize, to: usize) -> bool {
    if from == to || from >= items.len() || to >= items.len() {
        return false;
    }
    let item = items.remove(from);
    items.insert(to, item);
    true
}

/// Map one raw chain index through a move `from -> to`.
#[must_use]
pub fn remap_chain_index(index: u64, from: u64, to: u64) -> u64 {
    if index == from {
        to
    } else if from < index && index <= to {
        index - 1
    } else if to <= index && index < from {
        index + 1
    } else {
        index
    }
}

/// Move one processing block in an `l6-helix` body and repack it for op 21.
///
/// `from` and `to` are **raw** chain indices: index `0` is the input stage and
/// the last entry is the output stage, so a ten-slot preset uses `1..=10`.
///
/// The official editor uploads the whole chain after a drag. Comparing the two
/// op-21 bodies in `podgo-move-effect.pcapng` with the object-22 body read
/// before the drag shows that the move touches exactly these places:
///
/// - the chain array (`body[0][22]`) is reordered;
/// - every snapshot's enable list (`body[10][10][*][3]`) is reordered;
/// - footswitch targets (`body[3][8][*][*][11][8]`) are remapped;
/// - `body[6][98]` becomes the destination slot;
/// - `body[12]` is present as 128 NUL bytes in both op-21 bodies.
///
/// Everything else, including unknown fields, keeps its bytes.
///
/// # Errors
///
/// Returns [`DomainError::InvalidContainer`] when the container has no chain,
/// the indices are out of range or either index is the input/output stage.
pub fn move_chain_entry(blob: &[u8], from: usize, to: usize) -> Result<Vec<u8>, DomainError> {
    let mut container = Container::parse(blob)?;
    let body = container.body_mut();
    let Value::Map { entries, .. } = body else {
        return Err(DomainError::InvalidContainer("preset body is not a map"));
    };

    let dsp = entries
        .iter_mut()
        .find(|(key, _)| key.as_u64() == Some(BODY_DSP0))
        .map(|(_, value)| value)
        .ok_or(DomainError::InvalidContainer("preset has no DSP0 node"))?;
    let Value::Map {
        entries: dsp_entries,
        ..
    } = dsp
    else {
        return Err(DomainError::InvalidContainer("DSP0 is not a map"));
    };
    let chain = dsp_entries
        .iter_mut()
        .find(|(key, _)| key.as_u64() == Some(DSP_CHAIN))
        .map(|(_, value)| value)
        .ok_or(DomainError::InvalidContainer("preset has no chain"))?;
    let Value::Array {
        items: chain_items, ..
    } = chain
    else {
        return Err(DomainError::InvalidContainer("chain is not an array"));
    };
    if from >= chain_items.len() || to >= chain_items.len() {
        return Err(DomainError::InvalidContainer("chain index out of range"));
    }
    let raw_class =
        |index: usize, items: &[Value]| items[index].get_u64(ENTRY_CLASS).and_then(Value::as_u64);
    for index in [from, to] {
        match raw_class(index, chain_items) {
            Some(CLASS_INPUT | CLASS_OUTPUT) => {
                return Err(DomainError::InvalidContainer(
                    "the input and output stages cannot be moved",
                ));
            }
            Some(_) => {}
            None => {
                return Err(DomainError::InvalidContainer("chain entry has no class"));
            }
        }
    }
    move_in_place(chain_items, from, to);

    // Snapshot enable lists use the same raw indices.
    if let Some((
        _,
        Value::Map {
            entries: snap_entries,
            ..
        },
    )) = entries
        .iter_mut()
        .find(|(key, _)| key.as_u64() == Some(BODY_SNAPSHOTS))
    {
        if let Some((_, Value::Array { items: snaps, .. })) = snap_entries
            .iter_mut()
            .find(|(key, _)| key.as_u64() == Some(SNAPS_LIST))
        {
            for snapshot in snaps.iter_mut() {
                let Value::Map {
                    entries: s_entries, ..
                } = snapshot
                else {
                    continue;
                };
                let Some((_, Value::Array { items, .. })) = s_entries
                    .iter_mut()
                    .find(|(key, _)| key.as_u64() == Some(SNAP_ENABLES))
                else {
                    continue;
                };
                move_in_place(items, from, to);
            }
        }
    }

    // Footswitch assignments store the target block index; remap, don't reorder.
    let footswitch = entries
        .iter_mut()
        .find(|(key, _)| key.as_u64() == Some(BODY_FOOTSWITCH))
        .map(|(_, node)| node);
    if let Some(Value::Map {
        entries: fs_entries,
        ..
    }) = footswitch
    {
        let groups = fs_entries
            .iter_mut()
            .find(|(key, _)| key.as_u64() == Some(FS_GROUPS))
            .map(|(_, node)| node);
        if let Some(Value::Array { items: groups, .. }) = groups {
            for group in groups.iter_mut() {
                let Value::Array {
                    items: switches, ..
                } = group
                else {
                    continue;
                };
                for assignment in switches.iter_mut() {
                    let Value::Map {
                        entries: a_entries, ..
                    } = assignment
                    else {
                        continue;
                    };
                    let target = a_entries
                        .iter_mut()
                        .find(|(key, _)| key.as_u64() == Some(FS_TARGET))
                        .map(|(_, node)| node);
                    let Some(Value::Map {
                        entries: t_entries, ..
                    }) = target
                    else {
                        continue;
                    };
                    let block = t_entries
                        .iter_mut()
                        .find(|(key, _)| key.as_u64() == Some(FST_BLOCK))
                        .map(|(_, node)| node);
                    if let Some(node) = block {
                        if let Some(value) = node.as_u64() {
                            *node = Value::uint(remap_chain_index(value, from as u64, to as u64));
                        }
                    }
                }
            }
        }
    }

    // Controller definitions (`body[4][slot][*][1]`) carry the target block's
    // raw chain index in inner key 5. `podgo-move-effect_2.pcapng` (2026-11-30)
    // shows that key change from 2 to 3 when the target block moves from raw
    // slot 2 to 3, so it is remapped with the chain, not left behind.
    let controllers = entries
        .iter_mut()
        .find(|(key, _)| key.as_u64() == Some(BODY_CONTROLLER))
        .map(|(_, node)| node);
    if let Some(Value::Array { items: slots, .. }) = controllers {
        for slot in slots.iter_mut() {
            let Value::Array { items, .. } = slot else {
                continue;
            };
            for controller in items.iter_mut() {
                let Value::Map {
                    entries: c_entries, ..
                } = controller
                else {
                    continue;
                };
                let def = c_entries
                    .iter_mut()
                    .find(|(key, _)| key.as_u64() == Some(CTL_DEF))
                    .map(|(_, node)| node);
                let Some(Value::Map {
                    entries: d_entries, ..
                }) = def
                else {
                    continue;
                };
                if let Some((_, target)) = d_entries
                    .iter_mut()
                    .find(|(key, _)| key.as_u64() == Some(CTLD_TARGET))
                {
                    if let Some(value) = target.as_u64() {
                        *target = Value::uint(remap_chain_index(value, from as u64, to as u64));
                    }
                }
            }
        }
    }

    // `body[6][98]` tracks the selected block; the official editor points it at
    // the moved block's new slot.
    let selection = entries
        .iter_mut()
        .find(|(key, _)| key.as_u64() == Some(6))
        .map(|(_, node)| node);
    if let Some(Value::Map {
        entries: sel_entries,
        ..
    }) = selection
    {
        if let Some((_, slot)) = sel_entries
            .iter_mut()
            .find(|(key, _)| key.as_u64() == Some(98))
        {
            *slot = Value::uint(to as u64);
        }
    }

    // Both captured op-21 bodies carry a 128-NUL scratch list under key 12.
    if !entries.iter().any(|(key, _)| key.as_u64() == Some(12)) {
        let scratch = (0..128)
            .map(|_| Value::str_bytes(vec![0]))
            .collect::<Vec<_>>();
        entries.push((Value::uint(12), Value::array(scratch)));
    }

    container.to_bytes_recomputed()
}

/// A parsed `l6-helix` container that preserves every original byte.
#[derive(Debug, Clone, PartialEq)]
pub struct Container {
    magic: Vec<u8>,
    offset_table: Vec<u8>,
    body: Value,
    trailing: Vec<u8>,
}

impl Container {
    /// Parse a container from raw bytes.
    ///
    /// # Errors
    ///
    /// Returns [`DomainError::InvalidContainer`] if the magic or offset-table
    /// header is wrong, and [`DomainError::UnexpectedEof`] if the input is
    /// truncated.
    pub fn parse(bytes: &[u8]) -> Result<Self, DomainError> {
        if bytes.len() < 10 {
            return Err(DomainError::UnexpectedEof {
                offset: 0,
                needed: 10,
            });
        }
        if bytes[0] != 0xa9 || &bytes[1..10] != MAGIC {
            return Err(DomainError::InvalidContainer(
                "expected MessagePack fixstr(9) \"l6-helix\\0\" magic",
            ));
        }

        let mut pos = 10;
        if bytes.len() < pos + 3 {
            return Err(DomainError::UnexpectedEof {
                offset: pos,
                needed: 3,
            });
        }
        if bytes[pos] != 0xda {
            return Err(DomainError::InvalidContainer(
                "expected str16 header for the offset table",
            ));
        }
        let table_len = usize::from(u16::from_be_bytes([bytes[pos + 1], bytes[pos + 2]]));
        pos += 3;
        let table_end = pos
            .checked_add(table_len)
            .ok_or(DomainError::LengthOverflow)?;
        if bytes.len() < table_end {
            return Err(DomainError::UnexpectedEof {
                offset: pos,
                needed: table_len,
            });
        }
        let offset_table = bytes[pos..table_end].to_vec();
        pos = table_end;

        let (body, used) = msgpack::decode_prefix(&bytes[pos..])?;
        let trailing = bytes[pos + used..].to_vec();

        Ok(Self {
            magic: bytes[1..10].to_vec(),
            offset_table,
            body,
            trailing,
        })
    }

    /// Parse a container and return it with a typed preset view.
    ///
    /// # Errors
    ///
    /// Returns any error from [`Container::parse`].
    pub fn parse_preset(bytes: &[u8]) -> Result<Preset, DomainError> {
        let container = Self::parse(bytes)?;
        Ok(Preset::from_container(container))
    }

    /// Re-encode the container.
    ///
    /// # Errors
    ///
    /// Returns [`DomainError::LengthOverflow`] if the offset table exceeds the
    /// `u16` length field, or a MessagePack encoding error.
    pub fn to_bytes(&self) -> Result<Vec<u8>, DomainError> {
        let table_len =
            u16::try_from(self.offset_table.len()).map_err(|_| DomainError::LengthOverflow)?;
        let mut out = Vec::new();
        out.push(0xa9);
        out.extend_from_slice(&self.magic);
        out.push(0xda);
        out.extend_from_slice(&table_len.to_be_bytes());
        out.extend_from_slice(&self.offset_table);
        msgpack::encode_into(&self.body, &mut out)?;
        out.extend_from_slice(&self.trailing);
        Ok(out)
    }

    /// Borrow the decoded body.
    #[must_use]
    pub fn body(&self) -> &Value {
        &self.body
    }

    /// Mutably borrow the decoded body.
    ///
    /// Mutating the body invalidates the offset table, which is retained
    /// verbatim. Callers must treat the result as "edited" and must not assume
    /// the table still matches the body.
    pub fn body_mut(&mut self) -> &mut Value {
        &mut self.body
    }

    /// Re-encode the container with a freshly computed offset table.
    ///
    /// [`Container::to_bytes`] keeps the original table, which is only correct
    /// while the body's byte layout is unchanged. Editing the body changes the
    /// offsets of later top-level keys, so edited containers must be encoded
    /// with this method instead.
    ///
    /// The table rule is the one observed in every captured container and in
    /// the two op-21 chain uploads (`podgo-move-effect.pcapng`):
    ///
    /// ```text
    /// [body_start, off(0), off(1), off(3), off(4), off(2), off(5), off(6),
    ///  off(7), off(10), blob_end, blob_end]
    /// ```
    ///
    /// where each `off(k)` is the absolute byte offset of the top-level key
    /// entry in the packed body (key byte first), and `body_start` is the byte
    /// after the 61-byte magic+table prefix.
    ///
    /// # Errors
    ///
    /// Returns a MessagePack error if the body cannot be encoded, or
    /// [`DomainError::LengthOverflow`] if the table length overflows.
    pub fn to_bytes_recomputed(&self) -> Result<Vec<u8>, DomainError> {
        let body_bytes = msgpack::encode(&self.body)?;
        let body_start = 10 + 3 + OFFSET_TABLE_LEN;
        let blob_end = body_start
            .checked_add(body_bytes.len())
            .ok_or(DomainError::LengthOverflow)?;
        let offsets = top_level_key_offsets(&self.body)?;
        let mut table = Vec::with_capacity(OFFSET_TABLE_LEN);
        table.extend_from_slice(
            &u32::try_from(body_start)
                .map_err(|_| DomainError::LengthOverflow)?
                .to_le_bytes(),
        );
        for key in BLOB_TABLE_KEYS {
            let offset = offsets
                .iter()
                .find(|(k, _)| *k == key)
                .map(|(_, offset)| body_start + offset)
                .unwrap_or(blob_end);
            table.extend_from_slice(
                &u32::try_from(offset)
                    .map_err(|_| DomainError::LengthOverflow)?
                    .to_le_bytes(),
            );
        }
        // The last two entries point at the end of the *tracked* body. The
        // official op-21 uploads (`podgo-move-effect.pcapng`, both bodies)
        // append the synthetic 128-NUL scratch list under key 12 **after**
        // computing the table, so their end pointers stop where key 12
        // starts, 260 bytes before the physical end. Pointing past the
        // scratch list is the one structural difference between this
        // encoder and the captured editor; match the capture.
        let table_end = offsets
            .iter()
            .find(|(key, _)| *key == 12)
            .map_or(blob_end, |(_, offset)| body_start + offset);
        table.extend_from_slice(
            &u32::try_from(table_end)
                .map_err(|_| DomainError::LengthOverflow)?
                .to_le_bytes(),
        );
        table.extend_from_slice(
            &u32::try_from(table_end)
                .map_err(|_| DomainError::LengthOverflow)?
                .to_le_bytes(),
        );

        let mut out = Vec::with_capacity(body_start + body_bytes.len());
        out.push(0xa9);
        out.extend_from_slice(&self.magic);
        out.push(0xda);
        out.extend_from_slice(
            &u16::try_from(table.len())
                .map_err(|_| DomainError::LengthOverflow)?
                .to_be_bytes(),
        );
        out.extend_from_slice(&table);
        out.extend_from_slice(&body_bytes);
        Ok(out)
    }

    /// Raw offset table.
    #[must_use]
    pub fn offset_table(&self) -> &[u8] {
        &self.offset_table
    }

    /// Bytes that followed the body in the original input.
    #[must_use]
    pub fn trailing(&self) -> &[u8] {
        &self.trailing
    }
}

/// A typed view over a preset body.
#[derive(Debug, Clone, PartialEq)]
pub struct Preset {
    /// Product id string (metadata key 36), NUL-trimmed.
    pub product: String,
    /// Firmware/build string (metadata key 37), NUL-trimmed.
    pub firmware: String,
    /// Global tempo, if present.
    pub tempo: Option<f64>,
    /// Current snapshot index, if present.
    pub current_snapshot: Option<u64>,
    /// Snapshots in order.
    pub snapshots: Vec<Snapshot>,
    /// Signal chain entries.
    pub chain: Vec<ChainEntry>,
    /// Footswitch bypass assignments.
    pub footswitches: Vec<FootswitchAssignment>,
    /// Controller (expression pedal) assignments.
    pub controllers: Vec<ControllerAssignment>,
    /// The original container, including unknown fields.
    pub container: Container,
}

/// A footswitch bypass assignment (`body[3][8]`).
#[derive(Debug, Clone, PartialEq)]
pub struct FootswitchAssignment {
    /// Group index: `0..=7` is `FS1..FS8`, `8` is the expression toe switch.
    pub group: u8,
    /// 1-based block slot the switch toggles (key 8 of the target).
    pub block: u64,
    /// Custom label stored with the assignment, NUL-trimmed.
    pub label: String,
    /// Whether the assignment is active.
    pub enabled: bool,
}

impl FootswitchAssignment {
    /// Switch name as shown by the pedal and POD Go Edit (`FS1`…`FS8`,
    /// `EXP Toe`).
    #[must_use]
    pub fn switch_name(&self) -> String {
        if usize::from(self.group) == FS_GROUP_EXP_TOE {
            "EXP Toe".to_owned()
        } else {
            format!("FS{}", self.group + 1)
        }
    }
}

/// A controller assignment (`body[4]`).
///
/// Inner key 5 used to be treated as opaque: the reference implementation bound
/// controller 1 to the wah block and controller 2 to the volume block by role.
/// `podgo-move-effect_2.pcapng` (2026-11-30) resolves it: when the official
/// editor moves the target block, key 5 changes with it, so it is the target
/// block's raw chain index.
#[derive(Debug, Clone, PartialEq)]
pub struct ControllerAssignment {
    /// `@controller` number (1 = EXP 1, 2 = EXP 2 in every observed preset).
    pub controller: u64,
    /// Raw chain index of the target block (inner key 5).
    pub target: u64,
    /// Parameter index inside the target block.
    pub param_index: u64,
    /// Lower bound of the pedal sweep.
    pub min: f64,
    /// Upper bound of the pedal sweep.
    pub max: f64,
}

/// One entry in the signal chain.
#[derive(Debug, Clone, PartialEq)]
pub enum ChainEntry {
    /// Input stage.
    Input {
        /// Discrete input type (`1` Guitar … `4` USB 3/4), when present.
        input_type: Option<u64>,
        /// Positional parameter values.
        params: Vec<Value>,
    },
    /// Output stage.
    Output {
        /// Positional parameter values.
        params: Vec<Value>,
    },
    /// A processing block.
    Block(Block),
    /// The looper.
    Looper {
        /// Model id, if present.
        model_id: Option<u32>,
        /// Whether the looper is enabled.
        enabled: bool,
        /// Positional parameter values.
        params: Vec<Value>,
    },
    /// An empty slot.
    Empty,
    /// A class this crate does not model yet.
    Unknown {
        /// Raw class value.
        class: u64,
    },
}

/// A processing block.
#[derive(Debug, Clone, PartialEq)]
pub struct Block {
    /// On-wire model id (key 25).
    pub model_id: u32,
    /// On-wire category (key 9).
    pub category: Option<u64>,
    /// Enabled/bypass state (key 10).
    pub enabled: bool,
    /// No-snapshot-bypass flag (key 23 of the model node).
    pub no_snapshot_bypass: bool,
    /// Positional parameter values (key 4 of the params node).
    pub params: Vec<Value>,
}

/// A snapshot.
#[derive(Debug, Clone, PartialEq)]
pub struct Snapshot {
    /// Snapshot name.
    pub name: String,
    /// Validity flag.
    pub valid: bool,
    /// Tempo.
    pub tempo: Option<f64>,
    /// Per-slot enable flags.
    pub enables: Vec<bool>,
}

impl Preset {
    /// Build a typed view over a parsed container.
    ///
    /// Missing or malformed optional fields become `None`/empty rather than
    /// failing, because firmware may omit them. Structural container errors are
    /// still reported by [`Container::parse`].
    #[must_use]
    pub fn from_container(container: Container) -> Self {
        let body = container.body();

        let meta = body.get_u64(BODY_META);
        let product = meta
            .and_then(|m| m.get_u64(META_PRODUCT))
            .and_then(Value::as_str)
            .map(trim_nul)
            .unwrap_or_default();
        let firmware = meta
            .and_then(|m| m.get_u64(META_FIRMWARE))
            .and_then(Value::as_str)
            .map(trim_nul)
            .unwrap_or_default();

        let tempo = body
            .get_u64(BODY_GLOBAL)
            .and_then(|g| g.get_u64(GLOBAL_TEMPO))
            .and_then(Value::as_f64);

        let snap_node = body.get_u64(BODY_SNAPSHOTS);
        let current_snapshot = snap_node
            .and_then(|s| s.get_u64(SNAPS_CURRENT))
            .and_then(Value::as_u64);
        let snapshots = snap_node
            .and_then(|s| s.get_u64(SNAPS_LIST))
            .and_then(Value::as_array)
            .map(|list| list.iter().filter_map(parse_snapshot).collect())
            .unwrap_or_default();

        let chain = body
            .get_u64(BODY_DSP0)
            .and_then(|d| d.get_u64(DSP_CHAIN))
            .and_then(Value::as_array)
            .map(|entries| entries.iter().filter_map(parse_chain_entry).collect())
            .unwrap_or_default();

        let footswitches = parse_footswitches(body.get_u64(BODY_FOOTSWITCH));
        let controllers = parse_controllers(body.get_u64(BODY_CONTROLLER));

        Self {
            product,
            firmware,
            tempo,
            current_snapshot,
            snapshots,
            chain,
            footswitches,
            controllers,
            container,
        }
    }

    /// Borrow the underlying container body.
    #[must_use]
    pub fn body(&self) -> &Value {
        self.container.body()
    }
}

fn parse_chain_entry(entry: &Value) -> Option<ChainEntry> {
    let class = entry.get_u64(ENTRY_CLASS)?.as_u64()?;
    let payload = entry.get_u64(ENTRY_PAYLOAD);

    // Input/output params are a params map (`{2: total, 3: snapshotable,
    // 4: values}`) just like a block, so the values live two keys deep.
    let io_params = || {
        payload
            .and_then(|p| p.get_u64(IO_PARAMS))
            .and_then(|p| p.get_u64(PARAMS_VALUES))
            .and_then(Value::as_array)
            .map(<[Value]>::to_vec)
            .unwrap_or_default()
    };

    match class {
        CLASS_INPUT => Some(ChainEntry::Input {
            input_type: payload
                .and_then(|p| p.get_u64(IO_INPUT_SETTING))
                .and_then(Value::as_u64),
            params: io_params(),
        }),
        CLASS_OUTPUT => Some(ChainEntry::Output {
            params: io_params(),
        }),
        CLASS_BLOCK => {
            let payload = payload?;
            let model_node = payload.get_u64(BLK_MODEL)?;
            let model_id = u32::try_from(model_node.get_u64(MODEL_ID)?.as_u64()?).ok()?;
            let enabled = payload
                .get_u64(BLK_ENABLED)
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let no_snapshot_bypass = model_node
                .get_u64(MODEL_NO_SNAPSHOT_BYPASS)
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let category = payload.get_u64(BLK_CATEGORY).and_then(Value::as_u64);
            let params = payload
                .get_u64(BLK_PARAMS)
                .and_then(|p| p.get_u64(PARAMS_VALUES))
                .and_then(Value::as_array)
                .map(<[Value]>::to_vec)
                .unwrap_or_default();
            Some(ChainEntry::Block(Block {
                model_id,
                category,
                enabled,
                no_snapshot_bypass,
                params,
            }))
        }
        CLASS_LOOPER => {
            let payload = payload?;
            let model_id = payload
                .get_u64(LOOPER_MODEL_ID)
                .and_then(Value::as_u64)
                .and_then(|v| u32::try_from(v).ok());
            let enabled = payload
                .get_u64(BLK_ENABLED)
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let params = payload
                .get_u64(IO_PARAMS)
                .and_then(Value::as_array)
                .map(<[Value]>::to_vec)
                .unwrap_or_default();
            Some(ChainEntry::Looper {
                model_id,
                enabled,
                params,
            })
        }
        CLASS_EMPTY => Some(ChainEntry::Empty),
        other => Some(ChainEntry::Unknown { class: other }),
    }
}

fn parse_footswitches(node: Option<&Value>) -> Vec<FootswitchAssignment> {
    let groups = node
        .and_then(|fs| fs.get_u64(FS_GROUPS))
        .and_then(Value::as_array)
        .unwrap_or_default();

    let mut out = Vec::new();
    for (group, entries) in groups.iter().enumerate() {
        let Ok(group) = u8::try_from(group) else {
            break;
        };
        let Some(entries) = entries.as_array() else {
            continue;
        };
        for entry in entries {
            let Some(target) = entry.get_u64(FS_TARGET) else {
                continue;
            };
            let Some(block) = target.get_u64(FST_BLOCK).and_then(Value::as_u64) else {
                continue;
            };
            let label = target
                .get_u64(FST_LABEL)
                .and_then(Value::as_str)
                .map(trim_nul)
                .unwrap_or_default();
            let enabled = target
                .get_u64(FST_ENABLED)
                .and_then(Value::as_bool)
                .unwrap_or(false);
            out.push(FootswitchAssignment {
                group,
                block,
                label,
                enabled,
            });
        }
    }
    out
}

fn parse_controllers(node: Option<&Value>) -> Vec<ControllerAssignment> {
    let Some(list) = node.and_then(Value::as_array) else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for entries in list {
        // Each list item is either nil or a list of controller definitions.
        let Some(entries) = entries.as_array() else {
            continue;
        };
        for entry in entries {
            let Some(def) = entry.get_u64(CTL_DEF) else {
                continue;
            };
            let (Some(controller), Some(param_index)) = (
                def.get_u64(CTLD_NUM).and_then(Value::as_u64),
                def.get_u64(CTLD_PARAM).and_then(Value::as_u64),
            ) else {
                continue;
            };
            let target = def
                .get_u64(CTLD_TARGET)
                .and_then(Value::as_u64)
                .unwrap_or(0);
            out.push(ControllerAssignment {
                controller,
                target,
                param_index,
                min: def.get_u64(CTLD_MIN).and_then(Value::as_f64).unwrap_or(0.0),
                max: def.get_u64(CTLD_MAX).and_then(Value::as_f64).unwrap_or(1.0),
            });
        }
    }
    out
}

fn parse_snapshot(value: &Value) -> Option<Snapshot> {
    let name = value
        .get_u64(SNAP_NAME)
        .and_then(Value::as_str)
        .map(trim_nul)
        .unwrap_or_default();
    let valid = value
        .get_u64(SNAP_VALID)
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let tempo = value.get_u64(SNAP_TEMPO).and_then(Value::as_f64);
    let enables = value
        .get_u64(SNAP_ENABLES)
        .and_then(Value::as_array)
        .map(|pairs| {
            pairs
                .iter()
                .filter_map(|pair| pair.as_array()?.get(1)?.as_bool())
                .collect()
        })
        .unwrap_or_default();
    Some(Snapshot {
        name,
        valid,
        tempo,
        enables,
    })
}

fn trim_nul(value: &str) -> String {
    value.split('\0').next().unwrap_or_default().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIXTURE: &[u8] = include_bytes!("../../../fixtures/spec02_obj22_blob.bin");

    #[test]
    fn fixture_round_trips_byte_identically() {
        let container = Container::parse(FIXTURE).expect("fixture parses");
        assert_eq!(container.to_bytes().unwrap(), FIXTURE);
    }

    #[test]
    fn recomputed_table_reproduces_the_captured_container() {
        let container = Container::parse(FIXTURE).expect("fixture parses");
        assert_eq!(container.to_bytes_recomputed().unwrap(), FIXTURE);
    }

    /// First of two op-21 uploads from `podgo-move-effect.pcapng` (official
    /// editor, fw 2.50). It carries the synthetic 128-NUL scratch list under
    /// key 12 and its offset table stops at that key, not at the physical end.
    const CAPTURED_OP21: &[u8] = include_bytes!("../../../fixtures/op21_move_capture_fw250.bin");

    /// Second op-21 upload from the same capture: the same preset after the
    /// editor moved raw slot 4 to raw slot 10.
    const CAPTURED_OP21_SECOND: &[u8] =
        include_bytes!("../../../fixtures/op21_move_capture_fw250_second.bin");

    #[test]
    fn recomputed_table_reproduces_the_captured_op21_body() {
        let container = Container::parse(CAPTURED_OP21).expect("captured body parses");
        assert_eq!(container.to_bytes_recomputed().unwrap(), CAPTURED_OP21);

        // The last two table entries are the start of key 12, which is 260 B
        // before the end of the capture (the scratch list itself).
        let table_len = usize::from(u16::from_be_bytes([CAPTURED_OP21[11], CAPTURED_OP21[12]]));
        let table_end = 13 + table_len;
        let last = u32::from_le_bytes(
            CAPTURED_OP21[table_end - 8..table_end - 4]
                .try_into()
                .unwrap(),
        );
        assert!(usize::try_from(last).unwrap() < CAPTURED_OP21.len());
        assert_eq!(
            usize::try_from(last).unwrap(),
            CAPTURED_OP21.len() - 260,
            "the captured table ends where key 12 starts"
        );
    }

    /// The two captured op-21 uploads are the same preset before and after one
    /// move: the official editor moved raw slot 4 to raw slot 10. Replaying
    /// that move on the first body must reproduce the second byte for byte,
    /// and the inverse move must return to the first. This covers the whole
    /// container, not only the chain array: the offset table, the per-snapshot
    /// enables, the footswitch targets and `body[6][98]` all have to match.
    #[test]
    fn move_chain_entry_reproduces_both_captured_op21_uploads() {
        assert_eq!(
            move_chain_entry(CAPTURED_OP21, 4, 10).unwrap(),
            CAPTURED_OP21_SECOND
        );
        assert_eq!(
            move_chain_entry(CAPTURED_OP21_SECOND, 10, 4).unwrap(),
            CAPTURED_OP21
        );
    }

    /// Four consecutive op-21 uploads from `podgo-move-effect_2.pcapng`
    /// (official editor, fw 2.50, 2026-11-30). The same preset is moved three
    /// times: raw slot 5 → 4, then 4 → 9, then 9 → 2. The last move is the one
    /// that pins down the controller definition's inner key 5 as the target
    /// block's raw chain index: the official body changes it from 2 to 3 while
    /// moving the block to raw slot 2.
    const CAPTURED_OP21_2_A: &[u8] = include_bytes!("../../../fixtures/op21_move_capture_2_a.bin");
    const CAPTURED_OP21_2_B: &[u8] = include_bytes!("../../../fixtures/op21_move_capture_2_b.bin");
    const CAPTURED_OP21_2_C: &[u8] = include_bytes!("../../../fixtures/op21_move_capture_2_c.bin");
    const CAPTURED_OP21_2_D: &[u8] = include_bytes!("../../../fixtures/op21_move_capture_2_d.bin");

    #[test]
    fn move_chain_entry_reproduces_the_second_capture_uploads() {
        assert_eq!(
            move_chain_entry(CAPTURED_OP21_2_A, 5, 4).unwrap(),
            CAPTURED_OP21_2_B
        );
        assert_eq!(
            move_chain_entry(CAPTURED_OP21_2_B, 4, 9).unwrap(),
            CAPTURED_OP21_2_C
        );
        assert_eq!(
            move_chain_entry(CAPTURED_OP21_2_C, 9, 2).unwrap(),
            CAPTURED_OP21_2_D
        );
        assert_eq!(
            move_chain_entry(CAPTURED_OP21_2_B, 4, 5).unwrap(),
            CAPTURED_OP21_2_A
        );
    }

    #[test]
    fn move_chain_entry_remaps_the_controller_target() {
        let before = Container::parse_preset(CAPTURED_OP21_2_C).unwrap();
        let moved = move_chain_entry(CAPTURED_OP21_2_C, 9, 2).unwrap();
        let after = Container::parse_preset(&moved).unwrap();
        let targets = |preset: &Preset| -> Vec<u64> {
            preset
                .controllers
                .iter()
                .map(|controller| controller.target)
                .collect()
        };
        assert_eq!(targets(&before), vec![2, 1]);
        // The official body changes key 5 from 2 to 3; the other controller
        // already targets raw slot 1, which a move to slot 2 does not shift.
        assert_eq!(targets(&after), vec![3, 1]);
        assert_eq!(targets(&after), remap_targets(&before, 9, 2));
    }

    fn remap_targets(preset: &Preset, from: u64, to: u64) -> Vec<u64> {
        preset
            .controllers
            .iter()
            .map(|controller| remap_chain_index(controller.target, from, to))
            .collect()
    }

    #[test]
    fn move_chain_entry_reorders_the_chain_and_remaps_references() {
        let preset = Container::parse_preset(FIXTURE).unwrap();
        let before: Vec<u64> = preset
            .chain
            .iter()
            .map(|entry| match entry {
                ChainEntry::Block(block) => u64::from(block.model_id),
                _ => 0,
            })
            .collect();
        // Move raw slot 3 to raw slot 5 (the fixture has a block in 3).
        let moved = move_chain_entry(FIXTURE, 3, 5).expect("move applies");
        let after = Container::parse_preset(&moved).unwrap();
        let models: Vec<u64> = after
            .chain
            .iter()
            .map(|entry| match entry {
                ChainEntry::Block(block) => u64::from(block.model_id),
                _ => 0,
            })
            .collect();
        assert_eq!(models[3], before[4]);
        assert_eq!(models[4], before[5]);
        assert_eq!(models[5], before[3]);
        assert_eq!(after.chain.len(), preset.chain.len());
        // Every footswitch target now points at an existing block and the
        // remapped values follow the same splice rule.
        let expected: Vec<u64> = preset
            .footswitches
            .iter()
            .map(|fs| remap_chain_index(fs.block, 3, 5))
            .collect();
        let actual: Vec<u64> = after.footswitches.iter().map(|fs| fs.block).collect();
        assert_eq!(actual, expected);
    }

    #[test]
    fn move_chain_entry_refuses_the_input_and_output_stages() {
        let preset = Container::parse_preset(FIXTURE).unwrap();
        let output = preset.chain.len() - 1;
        assert!(move_chain_entry(FIXTURE, 0, 3).is_err());
        assert!(move_chain_entry(FIXTURE, 3, output).is_err());
        assert!(move_chain_entry(FIXTURE, 3, 99).is_err());
    }

    #[test]
    fn fixture_typed_view_matches_observed_values() {
        let preset = Container::parse_preset(FIXTURE).expect("preset parses");
        assert_eq!(preset.product, "P34");
        assert_eq!(preset.firmware, "v2.00-5-g665e64e");
        assert_eq!(preset.chain.len(), 12);
    }

    #[test]
    fn fixture_decodes_input_and_output_params() {
        let preset = Container::parse_preset(FIXTURE).expect("preset parses");
        let (input_type, input) = preset
            .chain
            .iter()
            .find_map(|entry| match entry {
                ChainEntry::Input { input_type, params } => Some((input_type, params)),
                _ => None,
            })
            .expect("input stage");
        // The fixture stores Guitar (index 1) in the input stage's key 5.
        assert_eq!(*input_type, Some(1));
        // Observed in the fixture: gate off, threshold -48 dB, decay 0.5 s.
        assert_eq!(input.len(), 3);
        assert_eq!(input[0].as_bool(), Some(false));
        assert_eq!(input[1].as_f64(), Some(-48.0));
        assert_eq!(input[2].as_f64(), Some(0.5));

        let output = preset
            .chain
            .iter()
            .find_map(|entry| match entry {
                ChainEntry::Output { params } => Some(params),
                _ => None,
            })
            .expect("output stage");
        // Observed in the fixture: pan centre, level unity (a linear 0.5).
        assert_eq!(output.len(), 2);
        assert_eq!(output[0].as_f64(), Some(0.5));
        assert_eq!(output[1].as_f64(), Some(0.0));
    }

    #[test]
    fn fixture_contains_expected_chain_classes() {
        let preset = Container::parse_preset(FIXTURE).unwrap();
        let mut input = 0;
        let mut output = 0;
        let mut blocks = 0;
        let mut empty = 0;
        for entry in &preset.chain {
            match entry {
                ChainEntry::Input { .. } => input += 1,
                ChainEntry::Output { .. } => output += 1,
                ChainEntry::Block(_) => blocks += 1,
                ChainEntry::Empty => empty += 1,
                ChainEntry::Looper { .. } | ChainEntry::Unknown { .. } => {}
            }
        }
        // Observed in the fixture: input, nine processing blocks, one empty
        // slot and output (twelve entries total).
        assert_eq!((input, blocks, empty, output), (1, 9, 1, 1));
    }

    #[test]
    fn fixture_decodes_footswitch_assignments() {
        let preset = Container::parse_preset(FIXTURE).unwrap();
        let labels: Vec<(String, u64)> = preset
            .footswitches
            .iter()
            .map(|fs| (fs.switch_name(), fs.block))
            .collect();
        // Observed in the fixture: FS1 -> EQ, FS2 -> FX loop, FS4/FS5/FS6 ->
        // drive/autofilter/growler, and the expression toe switch on the wah
        // and volume blocks.
        assert_eq!(
            labels,
            vec![
                ("FS1".to_owned(), 8),
                ("FS2".to_owned(), 5),
                ("FS4".to_owned(), 3),
                ("FS5".to_owned(), 4),
                ("FS6".to_owned(), 9),
                ("EXP Toe".to_owned(), 2),
                ("EXP Toe".to_owned(), 1),
            ]
        );
        let wah = &preset.footswitches[5];
        assert_eq!(wah.label, "Conductor");
        assert!(!wah.enabled);
        let volume = &preset.footswitches[6];
        assert_eq!(volume.label, "Volume Pedal");
        assert!(volume.enabled);
    }

    #[test]
    fn fixture_decodes_controller_assignments() {
        let preset = Container::parse_preset(FIXTURE).unwrap();
        assert_eq!(preset.controllers.len(), 2);
        // Controller 1 (EXP 1) sweeps parameter 4 (Pedal) on raw block 2;
        // controller 2 does the same on raw block 1 (the volume block).
        assert_eq!(preset.controllers[0].controller, 1);
        assert_eq!(preset.controllers[0].target, 2);
        assert_eq!(preset.controllers[0].param_index, 0);
        assert_eq!(
            (preset.controllers[0].min, preset.controllers[0].max),
            (0.0, 1.0)
        );
        assert_eq!(preset.controllers[1].controller, 2);
        assert_eq!(preset.controllers[1].target, 1);
    }

    #[test]
    fn missing_assignment_nodes_decode_as_empty() {
        let container = Container::parse(FIXTURE).unwrap();
        let entries = container
            .body()
            .as_map()
            .unwrap()
            .iter()
            .filter(|(key, _)| {
                key.as_u64() != Some(BODY_FOOTSWITCH) && key.as_u64() != Some(BODY_CONTROLLER)
            })
            .cloned()
            .collect();
        let preset = Preset::from_container(Container {
            magic: MAGIC.to_vec(),
            offset_table: Vec::new(),
            body: Value::map(entries),
            trailing: Vec::new(),
        });
        assert!(preset.footswitches.is_empty());
        assert!(preset.controllers.is_empty());
    }

    #[test]
    fn rejects_bad_magic() {
        let mut bytes = FIXTURE.to_vec();
        bytes[2] = b'X';
        assert!(matches!(
            Container::parse(&bytes),
            Err(DomainError::InvalidContainer(_))
        ));
    }

    #[test]
    fn rejects_truncated_table() {
        assert!(matches!(
            Container::parse(&FIXTURE[..40]),
            Err(DomainError::UnexpectedEof { .. })
        ));
    }

    #[test]
    fn preserves_trailing_bytes() {
        let mut bytes = FIXTURE.to_vec();
        bytes.extend_from_slice(&[0xde, 0xad]);
        let container = Container::parse(&bytes).unwrap();
        assert_eq!(container.trailing(), &[0xde, 0xad]);
        assert_eq!(container.to_bytes().unwrap(), bytes);
    }
}
