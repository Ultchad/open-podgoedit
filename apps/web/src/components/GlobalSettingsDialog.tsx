// Global settings window.
//
// The official editor edits these in *Window → Global EQ* and *Preferences →
// Device Settings*. The Global EQ is read from a connected pedal (operation
// 77) and written back one changed value at a time (operation 25); the rest of
// the document comes from the `GLOB` member of an imported `.pgb`, so the
// device settings tab stays an offline, backup-only editor.

import { useEffect, useState } from 'react';

import {
  DEFAULT_GLOBAL_EQ,
  readGlobalSettings,
  writeGlobalSettings,
  type GlobalEqNumberKey,
  type GlobalEqSettings,
  type GlobalSettings,
} from '../globalSettings';
import { useDialog } from '../useDialog';

interface Props {
  open: boolean;
  /** `GLOB` document of the imported backup, or `null` when none is loaded. */
  globals: Record<string, unknown> | null;
  /** Global EQ read from the connected pedal (op 77), when available. */
  liveEq?: GlobalEqSettings | null;
  /** True while the pedal read is in flight. */
  liveBusy?: boolean;
  onClose: () => void;
  /** Receives the merged document; the page keeps it for the `.pgb` export. */
  onApply: (globals: Record<string, unknown>) => void;
}

type NumberKey = GlobalEqNumberKey;

interface Band {
  label: string;
  prefix: string;
  freq: NumberKey;
  gain: NumberKey;
  q: NumberKey;
}

const BANDS: readonly Band[] = [
  {
    label: 'Low',
    prefix: 'low',
    freq: 'lowFreq',
    gain: 'lowGain',
    q: 'lowQ',
  },
  {
    label: 'Mid',
    prefix: 'mid',
    freq: 'midFreq',
    gain: 'midGain',
    q: 'midQ',
  },
  {
    label: 'High',
    prefix: 'high',
    freq: 'highFreq',
    gain: 'highGain',
    q: 'highQ',
  },
];

/** Backup values, overridden by the pedal read when one is available. */
function initialDraft(
  globals: Record<string, unknown> | null,
  liveEq: GlobalEqSettings | null,
): GlobalSettings {
  const settings = readGlobalSettings(globals);
  return liveEq ? { ...settings, eq: { ...liveEq } } : settings;
}

export default function GlobalSettingsDialog({
  open,
  globals,
  liveEq = null,
  liveBusy = false,
  onClose,
  onApply,
}: Props) {
  const { dialogRef, onBackdropClick } = useDialog(open, onClose);
  const [draft, setDraft] = useState<GlobalSettings>(() =>
    initialDraft(globals, liveEq),
  );
  const [tab, setTab] = useState<'eq' | 'device'>('eq');

  useEffect(() => {
    if (open) {
      setDraft(initialDraft(globals, liveEq));
      setTab('eq');
    }
  }, [open, globals, liveEq]);

  if (!open) {
    return null;
  }

  function setNumber(key: NumberKey, raw: string): void {
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      return;
    }
    setDraft((current) => ({
      ...current,
      eq: { ...current.eq, [key]: value },
    }));
  }

  return (
    <div className="modal-backdrop" onClick={onBackdropClick}>
      <div
        ref={dialogRef}
        className="modal global-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="global-dialog-title"
        tabIndex={-1}
      >
        <div className="modal-head">
          <h2 id="global-dialog-title">Global settings</h2>
          <button
            type="button"
            className="modal-close"
            aria-label="Close global settings"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <p className="modal-hint">
          {liveBusy ? (
            'Reading the Global EQ from the connected pedal…'
          ) : liveEq ? (
            <>
              Read from the connected pedal. <strong>Apply</strong> sends only
              the values you change (operation 25); the other bands stay as
              they are on the pedal.
            </>
          ) : (
            <>
              From the imported <code>.pgb</code> backup.{' '}
              <strong>Apply</strong> updates this tab's backup copy; export{' '}
              <strong>Backup (.pgb)</strong> to keep it. The pedal is not
              written.
            </>
          )}
        </p>

        <div className="global-tabs" role="tablist" aria-label="Global tabs">
          <button
            id="global-tab-eq"
            type="button"
            role="tab"
            aria-selected={tab === 'eq'}
            aria-controls="global-panel-eq"
            className={tab === 'eq' ? 'is-active' : ''}
            onClick={() => setTab('eq')}
          >
            Global EQ
          </button>
          <button
            id="global-tab-device"
            type="button"
            role="tab"
            aria-selected={tab === 'device'}
            aria-controls="global-panel-device"
            className={tab === 'device' ? 'is-active' : ''}
            disabled={globals === null}
            title={
              globals === null
                ? 'Import a .pgb backup to edit device settings'
                : undefined
            }
            onClick={() => setTab('device')}
          >
            Device
          </button>
        </div>

        <section
          id="global-panel-eq"
          className="global-section"
          role="tabpanel"
          aria-labelledby="global-tab-eq"
          hidden={tab !== 'eq'}
        >
          <div className="global-section-head">
            <button
              id="global-eq-reset"
              type="button"
              className="notice-action"
              onClick={() =>
                setDraft((current) => ({
                  ...current,
                  eq: { ...DEFAULT_GLOBAL_EQ },
                }))
              }
            >
              Reset flat
            </button>
          </div>
          <label className="global-toggle">
            <input
              id="global-eq-enable"
              type="checkbox"
              checked={draft.eq.enable}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  eq: { ...current.eq, enable: event.target.checked },
                }))
              }
            />
            <span>Global EQ active</span>
          </label>

          {BANDS.map((band) => (
            <fieldset className="global-band" key={band.prefix}>
              <legend>{band.label}</legend>
              <div className="global-fields">
                <label htmlFor={`global-eq-${band.prefix}-freq`}>
                  Frequency (Hz)
                  <input
                    id={`global-eq-${band.prefix}-freq`}
                    type="number"
                    min="20"
                    max="20000"
                    step="any"
                    value={draft.eq[band.freq]}
                    onChange={(event) =>
                      setNumber(band.freq, event.target.value)
                    }
                  />
                </label>
                <label htmlFor={`global-eq-${band.prefix}-gain`}>
                  Gain (dB)
                  <input
                    id={`global-eq-${band.prefix}-gain`}
                    type="number"
                    min="-12"
                    max="12"
                    step="any"
                    value={draft.eq[band.gain]}
                    onChange={(event) =>
                      setNumber(band.gain, event.target.value)
                    }
                  />
                </label>
                <label htmlFor={`global-eq-${band.prefix}-q`}>
                  Q
                  <input
                    id={`global-eq-${band.prefix}-q`}
                    type="number"
                    min="0.1"
                    max="10"
                    step="any"
                    value={draft.eq[band.q]}
                    onChange={(event) => setNumber(band.q, event.target.value)}
                  />
                </label>
              </div>
            </fieldset>
          ))}

          <fieldset className="global-band">
            <legend>Shelving filters</legend>
            <div className="global-fields">
              <label htmlFor="global-eq-low-cut">
                Low cut (Hz)
                <input
                  id="global-eq-low-cut"
                  type="number"
                  min="19.9"
                  max="2000"
                  step="any"
                  value={draft.eq.lowCut}
                  onChange={(event) => setNumber('lowCut', event.target.value)}
                />
              </label>
              <label htmlFor="global-eq-high-cut">
                High cut (Hz)
                <input
                  id="global-eq-high-cut"
                  type="number"
                  min="1000"
                  max="20100"
                  step="any"
                  value={draft.eq.highCut}
                  onChange={(event) => setNumber('highCut', event.target.value)}
                />
              </label>
            </div>
          </fieldset>
        </section>

        <section
          id="global-panel-device"
          className="global-section"
          role="tabpanel"
          aria-labelledby="global-tab-device"
          hidden={tab !== 'device'}
        >
          <label className="global-toggle">
            <input
              id="global-exp2-fs78"
              type="checkbox"
              checked={draft.exp2Fs78}
              disabled={globals === null}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  exp2Fs78: event.target.checked,
                }))
              }
            />
            <span>
              EXP 2 jack uses FS7/8 footswitches instead of a second expression
              pedal
            </span>
          </label>
          <p className="global-note">
            {globals === null
              ? 'Import a .pgb backup to read and edit device settings; the Global EQ above is read live from the pedal.'
              : 'FS7/8 function, tempo recall and snapshot-edit options are read but not editable yet: their value mapping still needs a protocol capture.'}
          </p>
        </section>

        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button
            id="global-apply"
            type="button"
            className="save-confirm"
            disabled={liveBusy}
            onClick={() => onApply(writeGlobalSettings(globals ?? {}, draft))}
          >
            Apply
          </button>
        </div>
      </div>
    </div>
  );
}
