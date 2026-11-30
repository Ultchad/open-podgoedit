// The factory default preset ("New Preset") that the pedal and POD Go Edit
// create, reproduced from the observed structure of the official v2.50 export
// (see `docs/reverse-engineering/analysis-log.md`, 2026-11-30). This is the
// same chain POD Go Edit ships: Volume -> Fassel -> FX Loop -> US Double Nrm
// -> 2x12 Double C12N -> Parametric, with EXP2 on the volume and EXP1 on the
// wah, and the four stock bypass footswitch/EXP assignments.
//
// Nothing here is copied from a vendor asset file: the model names, parameter
// names and values are factual data already carried by this project's catalog,
// and the JSON document shape is the documented `L6Preset` v6 schema
// (`docs/protocol/presets.md` §5). The block layout and values were read off
// the factory default so "New Preset" matches what a physical POD Go produces.
//
// A preset read from a `.pgp` or from the pedal keeps every unknown field. This
// template only has to be valid enough for POD Go Edit and for the page's own
// reader; the body-write path to the pedal remains unimplemented.

import { presetFromDocument } from './podgoEdit';
import type { EditPreset } from './podgoEdit';

/** The 12 processing slots of a factory preset, by raw chain index. */
const EMPTY_POSITIONS = [2, 3, 8, 9];

/** Per-snapshot enable flags, in the raw block order 0..9 (snapshot 0 is the
 * only valid one and reflects the current bypass state). */
const SNAPSHOT_BLOCKS: Record<string, Record<string, boolean>> = {
  snapshot0: {
    block0: true,
    block1: false,
    block2: true,
    block3: true,
    block4: false,
    block5: true,
    block6: true,
    block7: false,
    block8: true,
    block9: true,
  },
  snapshot1: {
    block0: true,
    block1: true,
    block2: true,
    block3: true,
    block4: true,
    block5: true,
    block6: true,
    block7: true,
    block8: true,
    block9: true,
  },
};

/** The per-snapshot controller pedal values (EXP2/EXP1 on block0/block1). */
const SNAPSHOT_PEDALS = [
  { block: 'block0', value: 1.0 },
  { block: 'block1', value: 1.0 },
];

/** Build the JSON document POD Go Edit writes for the factory default. */
export function createDefaultPresetDocument(
  name = 'New Preset',
): Record<string, unknown> {
  const dsp0: Record<string, unknown> = {
    input: {
      '@input': 3,
      '@model': 'P34_AppDSPFlowInput',
      decay: 0.5,
      noiseGate: false,
      threshold: -48.0,
    },
    block0: {
      '@enabled': true,
      '@model': 'HD2_VolPanVolStereo',
      '@no_snapshot_bypass': false,
      '@position': 0,
      '@type': 0,
      Pedal: 1.0,
      VolumeTaper: false,
    },
    block1: {
      '@enabled': false,
      '@model': 'HD2_WahFasselStereo',
      '@no_snapshot_bypass': false,
      '@position': 1,
      '@type': 0,
      FcHigh: 2155.0,
      FcLow: 455.0,
      Level: 0.0,
      Mix: 1.0,
      Pedal: 1.0,
    },
    block2: { '@position': 2 },
    block3: { '@position': 3 },
    block4: {
      '@enabled': false,
      '@model': 'HD2_FXLoopMono1',
      '@no_snapshot_bypass': false,
      '@position': 4,
      '@trails': false,
      '@type': 5,
      Mix: 1.0,
      Return: 0.0,
      Send: 0.0,
    },
    block5: {
      '@enabled': true,
      '@model': 'HD2_AmpUSDoubleNrm',
      '@no_snapshot_bypass': false,
      '@position': 5,
      '@type': 1,
      Bass: 0.44,
      Bias: 0.6,
      BiasX: 0.5,
      ChVol: 0.85,
      Drive: 0.45,
      Hum: 0.5,
      Master: 1.0,
      Mid: 0.52,
      Presence: 0.1,
      Ripple: 0.5,
      Sag: 0.5,
      Treble: 0.57,
    },
    block6: {
      '@enabled': true,
      '@model': 'HD2_Cab2x12DoubleC12N',
      '@no_snapshot_bypass': false,
      '@position': 6,
      '@type': 2,
      Distance: 3.0,
      EarlyReflections: 0.0,
      HighCut: 8000.0,
      Level: 0.0,
      LowCut: 80.0,
    },
    block7: {
      '@enabled': false,
      '@model': 'HD2_EQ_STATIC_ParametricStereo',
      '@no_snapshot_bypass': false,
      '@position': 7,
      '@type': 0,
      HighCut: 20100.0,
      HighFreq: 8000.0,
      HighGain: 0.0,
      HighQ: 0.707,
      Level: 0.0,
      LowCut: 19.9,
      LowFreq: 110.0,
      LowGain: 0.0,
      LowQ: 0.707,
      MidFreq: 2000.0,
      MidGain: 0.0,
      MidQ: 0.707,
    },
    output: {
      '@model': 'P34_AppDSPFlowOutput',
      '@output': 1,
      gain: 0.0,
      pan: 0.5,
    },
  };

  for (const position of EMPTY_POSITIONS) {
    dsp0[`block${position}`] = { '@position': position };
  }

  const snapshots: Record<string, unknown> = {};
  for (let index = 0; index < 4; index += 1) {
    const valid = index === 0;
    const blocks = valid
      ? SNAPSHOT_BLOCKS.snapshot0
      : SNAPSHOT_BLOCKS.snapshot1;
    const controllers: Record<string, unknown> = { dsp0: {} };
    const controllerMap = controllers.dsp0 as Record<string, unknown>;
    for (const { block, value } of SNAPSHOT_PEDALS) {
      controllerMap[block] = {
        Pedal: { '@fs_enabled': false, '@value': valid ? 1.0 : value },
      };
    }
    snapshots[`snapshot${index}`] = {
      '@ledcolor': 0,
      '@name': `SNAPSHOT ${index + 1}`,
      '@pedalstate': 2,
      '@tempo': 120.0,
      '@valid': valid,
      blocks: { dsp0: { ...blocks } },
      controllers,
    };
  }

  return {
    data: {
      device: 2162696,
      device_version: 0x02500000,
      meta: {
        application: 'Open POD Go Edit',
        appversion: 0x02500000,
        build_sha: 'offline',
        name,
      },
      tone: {
        controller: {
          dsp0: {
            block0: { Pedal: { '@controller': 2, '@max': 1.0, '@min': 0.0 } },
            block1: { Pedal: { '@controller': 1, '@max': 1.0, '@min': 0.0 } },
          },
        },
        dsp0,
        dsp1: {},
        footswitch: {
          dsp0: {
            block0: {
              '@fs_enabled': true,
              '@fs_index': 9,
              '@fs_label': 'Volume Pedal',
              '@fs_ledcolor': 65408,
              '@fs_momentary': false,
            },
            block1: {
              '@fs_enabled': false,
              '@fs_index': 9,
              '@fs_label': 'Fassel',
              '@fs_ledcolor': 196619,
              '@fs_momentary': false,
              '@fs_primary': true,
            },
            block4: {
              '@fs_enabled': false,
              '@fs_index': 2,
              '@fs_label': 'Mono FX Loop',
              '@fs_ledcolor': 462860,
              '@fs_momentary': false,
              '@fs_primary': true,
            },
            block7: {
              '@fs_enabled': false,
              '@fs_index': 1,
              '@fs_label': 'Parametric',
              '@fs_ledcolor': 527360,
              '@fs_momentary': false,
              '@fs_primary': true,
            },
          },
        },
        global: {
          '@current_snapshot': 0,
          '@cursor_group': 'block5',
          '@model': '@global_params',
          '@pedalstate': 2,
          '@tempo': 120.0,
        },
        ...snapshots,
      },
    },
    meta: { original: 0, pbn: 0, premium: 0 },
    schema: 'L6Preset',
    version: 6,
  };
}

/** The default preset as an editable preset (used to seed the User list). */
export function createDefaultPreset(name = 'New Preset'): EditPreset {
  return presetFromDocument(createDefaultPresetDocument(name), 1, 0);
}