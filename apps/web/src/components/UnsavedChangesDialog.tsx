// Confirmation shown before leaving a live preset with unsaved changes.
//
// The pedal already plays the edits, but operation 71 is what stores them in
// the slot. Switching presets would lose them, so the user gets three explicit
// choices: save first (Yes), discard them (No), or stay (Cancel). This replaces
// the old `window.prompt`, which asked the user to type a word and could not
// offer real buttons on every platform.

import { useDialog } from '../useDialog';

interface Props {
  open: boolean;
  /** False when the active preset has no User slot to store into. */
  canStore: boolean;
  onSave: () => void;
  onDiscard: () => void;
  onCancel: () => void;
}

export default function UnsavedChangesDialog({
  open,
  canStore,
  onSave,
  onDiscard,
  onCancel,
}: Props) {
  const { dialogRef, onBackdropClick } = useDialog(open, onCancel);

  if (!open) {
    return null;
  }

  return (
    <div className="modal-backdrop" onClick={onBackdropClick}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="modal unsaved-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="unsaved-dialog-title"
        aria-describedby="unsaved-dialog-hint"
      >
        <div className="modal-head">
          <h2 id="unsaved-dialog-title">These preset changes are not saved</h2>
          <button
            type="button"
            className="modal-close"
            onClick={onCancel}
            aria-label="Cancel and stay on this preset"
          >
            ×
          </button>
        </div>

        <p className="modal-hint" id="unsaved-dialog-hint">
          The changes are live on the pedal but are not stored in its slot.
          Switching to another preset would lose them.
          {canStore
            ? ' Yes stores the current preset first; No discards the changes; Cancel stays here.'
            : ' This preset has no User slot to store into, so only No or Cancel is available.'}
        </p>

        <div className="modal-actions">
          <button
            id="unsaved-cancel"
            type="button"
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            id="unsaved-no"
            type="button"
            className="is-danger"
            onClick={onDiscard}
          >
            No
          </button>
          <button
            id="unsaved-yes"
            type="button"
            className="save-confirm"
            disabled={!canStore}
            title={
              canStore
                ? 'Store the current preset, then continue'
                : 'No User slot is available to store this preset'
            }
            onClick={onSave}
          >
            Yes
          </button>
        </div>
      </div>
    </div>
  );
}
