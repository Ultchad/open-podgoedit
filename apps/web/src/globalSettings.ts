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

/** Numeric Global EQ keys (everything except the bypass flag). */
export type GlobalEqNumberKey = {
  [K in keyof GlobalEqSettings]: GlobalEqSettings[K] extends number ? K : never;
}[keyof GlobalEqSettings];

/**
 * Op-25 field ids for each numeric Global EQ value.
 *
 * Captured from POD Go Edit 2.50 on 2026-12-08: the editor writes
 * `{118: field, 119: value}` and reads the same values back in op-77 key
 * `55`, in this order. `201`/`202` are returned by the pedal but were never
 * edited, so they stay unnamed.
 */
export const GLOBAL_EQ_FIELDS: readonly {
  key: GlobalEqNumberKey;
  field: number;
}[] = [
  { key: 'lowFreq', field: 190 },
  { key: 'lowQ', field: 191 },
  { key: 'lowGain', field: 192 },
  { key: 'midFreq', field: 193 },
  { key: 'midQ', field: 194 },
  { key: 'midGain', field: 195 },
  { key: 'highFreq', field: 196 },
  { key: 'highQ', field: 197 },
  { key: 'highGain', field: 198 },
  { key: 'lowCut', field: 199 },
  { key: 'highCut', field: 200 },
];

/** Op-25 field id of the Global EQ bypass flag (MessagePack bool). */
export const GLOBAL_EQ_ENABLE_FIELD = 203;

/**
 * Convert the op-77 readback to the dialog shape.
 *
 * `values` is key `55` in wire order (low freq, low Q, low gain, mid freq, mid
 * Q, mid gain, high freq, high Q, high gain, low cut, high cut, …).
 */
export function globalEqFromReadback(
  enable: boolean,
  values: readonly number[],
): GlobalEqSettings {
  // The pedal returns `f32`, so `0.707` comes back as `0.707000017…`. Round to
  // six significant digits: enough for every UI step, and short enough to show
  // in the number inputs.
  const round = (value: number): number => Number(value.toPrecision(6));
  return {
    enable,
    lowFreq: round(values[0]),
    lowQ: round(values[1]),
    lowGain: round(values[2]),
    midFreq: round(values[3]),
    midQ: round(values[4]),
    midGain: round(values[5]),
    highFreq: round(values[6]),
    highQ: round(values[7]),
    highGain: round(values[8]),
    lowCut: round(values[9]),
    highCut: round(values[10]),
  };
}

/** One op-25 write, ready for the USB layer. */
export interface GlobalEqWrite {
  field: number;
  value: number;
  /** True for the bypass flag, which travels as a MessagePack bool. */
  boolean?: boolean;
}

/**
 * Diff two Global EQ states into op-25 writes.
 *
 * Only changed values are sent, so opening the dialog with a backup or with
 * defaults can never overwrite the pedal's untouched bands. The float
 * comparison tolerates the `f32` rounding of a readback (`0.707` vs
 * `0.707000017…`).
 */
export function globalEqWrites(
  before: GlobalEqSettings,
  after: GlobalEqSettings,
): GlobalEqWrite[] {
  const writes: GlobalEqWrite[] = [];
  if (before.enable !== after.enable) {
    writes.push({
      field: GLOBAL_EQ_ENABLE_FIELD,
      value: after.enable ? 1 : 0,
      boolean: true,
    });
  }
  for (const { key, field } of GLOBAL_EQ_FIELDS) {
    const previous = before[key];
    const next = after[key];
    if (!Number.isFinite(next)) {
      continue;
    }
    const tolerance = Math.max(1e-6, Math.abs(previous) * 1e-6);
    if (Math.abs(previous - next) > tolerance) {
      writes.push({ field, value: next });
    }
  }
  return writes;
}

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
