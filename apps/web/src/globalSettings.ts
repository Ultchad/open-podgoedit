// Device-global settings read from an imported `.pgb` backup.
//
// POD Go Edit keeps these outside the presets, in the `GLOB` member of the
// backup container (`DSP`, `EQ`, `System`, `Tuner`). The web app cannot read or
// write globals over USB yet, so this is deliberately an offline, backup-only
// editor: the values are merged back into the JSON document that
// `serializePgb` writes, and every key this build does not understand is kept.
//
// The Global EQ keys and the flat defaults below were observed in a real
// fw 2.50 backup. The sliders' numeric bounds are a UI convenience, not a
// protocol claim.

export interface GlobalEqSettings {
  enable: boolean;
  lowCut: number;
  lowFreq: number;
  lowGain: number;
  lowQ: number;
  midFreq: number;
  midGain: number;
  midQ: number;
  highFreq: number;
  highGain: number;
  highQ: number;
  highCut: number;
}

/** Flat Global EQ: the state *Reset* restores in the official window. */
export const DEFAULT_GLOBAL_EQ: GlobalEqSettings = {
  enable: true,
  lowCut: 19.9,
  lowFreq: 110,
  lowGain: 0,
  lowQ: 0.707,
  midFreq: 2000,
  midGain: 0,
  midQ: 0.707,
  highFreq: 8000,
  highGain: 0,
  highQ: 0.707,
  highCut: 20100,
};

export interface GlobalSettings {
  eq: GlobalEqSettings;
  /** `System.PodGoExp2FSAssign`: the EXP 2 jack acts as FS7/8 switches. */
  exp2Fs78: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** Read the editable subset of a backup's globals, with flat defaults. */
export function readGlobalSettings(
  globals: Record<string, unknown> | null | undefined,
): GlobalSettings {
  const eq = asRecord(globals?.EQ) ?? {};
  const system = asRecord(globals?.System) ?? {};
  return {
    eq: {
      enable: booleanOr(eq.Enable, DEFAULT_GLOBAL_EQ.enable),
      lowCut: numberOr(eq.LowCut, DEFAULT_GLOBAL_EQ.lowCut),
      lowFreq: numberOr(eq.LowFreq, DEFAULT_GLOBAL_EQ.lowFreq),
      lowGain: numberOr(eq.LowGain, DEFAULT_GLOBAL_EQ.lowGain),
      lowQ: numberOr(eq.LowQ, DEFAULT_GLOBAL_EQ.lowQ),
      midFreq: numberOr(eq.MidFreq, DEFAULT_GLOBAL_EQ.midFreq),
      midGain: numberOr(eq.MidGain, DEFAULT_GLOBAL_EQ.midGain),
      midQ: numberOr(eq.MidQ, DEFAULT_GLOBAL_EQ.midQ),
      highFreq: numberOr(eq.HighFreq, DEFAULT_GLOBAL_EQ.highFreq),
      highGain: numberOr(eq.HighGain, DEFAULT_GLOBAL_EQ.highGain),
      highQ: numberOr(eq.HighQ, DEFAULT_GLOBAL_EQ.highQ),
      highCut: numberOr(eq.HighCut, DEFAULT_GLOBAL_EQ.highCut),
    },
    exp2Fs78: booleanOr(system.PodGoExp2FSAssign, false),
  };
}

/**
 * Merge the draft back into a globals document.
 *
 * Both `EQ` and `System` are spread over their previous contents so keys the
 * editor does not show (DSP, Tuner, the rest of System) survive untouched.
 */
export function writeGlobalSettings(
  globals: Record<string, unknown>,
  settings: GlobalSettings,
): Record<string, unknown> {
  const eq = asRecord(globals.EQ) ?? {};
  const system = asRecord(globals.System) ?? {};
  const { eq: draft } = settings;
  return {
    ...globals,
    EQ: {
      ...eq,
      Enable: draft.enable,
      LowCut: draft.lowCut,
      LowFreq: draft.lowFreq,
      LowGain: draft.lowGain,
      LowQ: draft.lowQ,
      MidFreq: draft.midFreq,
      MidGain: draft.midGain,
      MidQ: draft.midQ,
      HighFreq: draft.highFreq,
      HighGain: draft.highGain,
      HighQ: draft.highQ,
      HighCut: draft.highCut,
    },
    System: {
      ...system,
      PodGoExp2FSAssign: settings.exp2Fs78,
    },
  };
}
