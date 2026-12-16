// Librarian: setlist tabs and the preset list, in the official POD Go Edit
// style (`01A  Name`).
//
// The list works in both modes:
// - offline, User slots open the in-page copy (or create a new preset);
// - connected, slots read their body over WebUSB without recalling it.
//
// Every slot has a right-click menu (or long-press on touch); "Move preset…"
// in that menu swaps with another slot, so no drag gesture is needed. On a
// phone the whole librarian is an off-canvas drawer, opened from the header.

import { Fragment, useEffect, useRef, useState } from 'react';

import { slotLabel } from '../catalog';
import type { SetlistEntry } from '../types';
import { useLongPress } from '../useLongPress';

export interface PresetListProps {
  setlists: Record<0 | 1, SetlistEntry[] | null>;
  /** Setlist tab currently shown. */
  activeSetlist: 0 | 1;
  /** Setlist holding the preset loaded on the pedal or in the editor. */
  loadedSetlist: 0 | 1 | null;
  /** Position of the preset loaded on the pedal or in the editor. */
  loadedSlot: number | null;
  /** True when the pedal is connected and idle. */
  canRead: boolean;
  /**
   * `setlist:slot` keys whose body exists only in the browser (offline copy
   * or unsaved draft). Their name is italic, like an unsaved document.
   */
  browserSlots: ReadonlySet<string>;
  onSetlist: (kind: 0 | 1) => void;
  /** Open one slot (read from the pedal or open the local copy). */
  onOpenSlot: (kind: 0 | 1, entry: SetlistEntry) => void;
  /** Right-click or long-press on a slot. */
  onContextMenu: (
    kind: 0 | 1,
    entry: SetlistEntry,
    x: number,
    y: number,
  ) => void;
  /** Move (swap) one User slot onto another. */
  onMoveSlot: (fromSlot: number, toSlot: number) => void;
  /** Drawer state on a phone (ignored on wider layouts). */
  open?: boolean;
  /** Close the phone drawer. */
  onClose?: () => void;
  /** Desktop rail state: the list is folded away, leaving a slim column. */
  collapsed?: boolean;
  /** Fold or unfold the desktop librarian. */
  onToggleCollapsed?: () => void;
}

const NAMES: Record<0 | 1, string> = { 0: 'Factory', 1: 'User' };

export default function PresetList({
  setlists,
  activeSetlist,
  loadedSetlist,
  loadedSlot,
  canRead,
  browserSlots,
  onSetlist,
  onOpenSlot,
  onContextMenu,
  onMoveSlot,
  open = false,
  onClose,
  collapsed = false,
  onToggleCollapsed,
}: PresetListProps) {
  const entries = setlists[activeSetlist];
  const user = activeSetlist === 1;
  // A separate query per setlist: searching Factory never leaks into User and
  // switching tabs keeps the search scoped to the list on screen.
  const [queries, setQueries] = useState<Record<0 | 1, string>>({
    0: '',
    1: '',
  });
  const query = queries[activeSetlist];
  const trimmedQuery = query.trim();
  const normalizedQuery = trimmedQuery.toLowerCase();
  const visibleEntries = entries
    ? entries.filter((entry) => {
        if (!normalizedQuery) {
          return true;
        }
        return (
          (entry.name ?? '').toLowerCase().includes(normalizedQuery) ||
          slotLabel(entry.slot).toLowerCase().includes(normalizedQuery)
        );
      })
    : null;

  function setQuery(next: string): void {
    setQueries((current) => ({ ...current, [activeSetlist]: next }));
  }

  const listRef = useRef<HTMLDivElement>(null);

  // When the active preset changes (e.g. right after the pedal connects, or
  // the user loads a preset), bring it into view and centre it in the list so
  // the currently-loaded name is never hidden behind the edge of the drawer.
  useEffect(() => {
    const container = listRef.current;
    if (
      !container ||
      loadedSetlist !== activeSetlist ||
      loadedSlot === null ||
      normalizedQuery
    ) {
      return;
    }
    const active = container.querySelector<HTMLElement>(
      `[data-slot="${loadedSlot}"]`,
    );
    if (!active) {
      return;
    }
    // Measure in viewport coordinates so we are independent of where the
    // list's offset-parent is: the row's position inside the visible strip is
    // `activeRect.top - containerRect.top` (negative once scrolled past it).
    const containerRect = container.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    const rowInViewport = activeRect.top - containerRect.top;
    const contentCenter =
      container.scrollTop + rowInViewport + activeRect.height / 2;
    // Desired scrollTop so the row sits in the middle of the visible area.
    const target = contentCenter - container.clientHeight / 2;
    // Never scroll past the ends: a row near the top clamps to the top edge
    // (can't be centred), and a row near the bottom stops at the last line.
    const maxScroll = container.scrollHeight - container.clientHeight;
    const clamped = Math.max(0, Math.min(target, Math.max(0, maxScroll)));
    container.scrollTo({ top: clamped, behavior: 'smooth' });
  }, [activeSetlist, loadedSetlist, loadedSlot, normalizedQuery]);

  return (
    <aside
      className={`librarian${open ? ' is-open' : ''}${
        collapsed ? ' is-collapsed' : ''
      }`}
      id="preset-librarian"
      aria-label="Preset librarian"
    >
      <div className="librarian-head">
        <h2>Presets</h2>
        <span className="librarian-count">
          {entries
            ? normalizedQuery
              ? `${visibleEntries?.length ?? 0}/${entries.length}`
              : `${entries.filter((entry) => entry.name).length}/${entries.length}`
            : '—'}
        </span>
        {onToggleCollapsed && (
          <button
            type="button"
            className="librarian-collapse"
            id="librarian-collapse"
            aria-label={
              collapsed ? 'Expand preset list' : 'Collapse preset list'
            }
            aria-expanded={!collapsed}
            aria-controls="preset-list-body"
            title={collapsed ? 'Expand preset list' : 'Collapse preset list'}
            onClick={onToggleCollapsed}
          >
            {collapsed ? '›' : '‹'}
          </button>
        )}
        {onClose && (
          <button
            type="button"
            className="librarian-close"
            aria-label="Close preset list"
            onClick={onClose}
          >
            ×
          </button>
        )}
      </div>

      <div className="librarian-body" id="preset-list-body">
        <div className="setlist-tabs" role="tablist" aria-label="Setlists">
          {([0, 1] as const).map((kind) => (
            <button
              type="button"
              key={kind}
              role="tab"
              aria-selected={activeSetlist === kind}
              className={activeSetlist === kind ? 'is-active' : ''}
              onClick={() => onSetlist(kind)}
            >
              {NAMES[kind]}
              {setlists[kind] ? (
                <span className="tab-count">{setlists[kind]?.length}</span>
              ) : null}
            </button>
          ))}
        </div>

        <div className="preset-search">
          <label className="visually-hidden" htmlFor="preset-search-input">
            Search {NAMES[activeSetlist]} presets
          </label>
          <input
            id="preset-search-input"
            type="search"
            value={query}
            placeholder={`Search ${NAMES[activeSetlist]} presets`}
            aria-label={`Search ${NAMES[activeSetlist]} presets`}
            autoComplete="off"
            spellCheck={false}
            disabled={entries === null}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query) {
                event.preventDefault();
                setQuery('');
              }
            }}
          />
          {query ? (
            <button
              id="preset-search-clear"
              type="button"
              className="preset-search-clear"
              aria-label="Clear preset search"
              title="Clear search"
              onClick={() => {
                setQuery('');
                document.getElementById('preset-search-input')?.focus();
              }}
            >
              ×
            </button>
          ) : null}
        </div>

        {entries === null || visibleEntries === null ? (
          <p className="librarian-empty">
            {NAMES[activeSetlist]} setlist not loaded yet.
            <br />
            Offline mode fills it on load; connect the pedal to read the real
            one.
          </p>
        ) : visibleEntries.length === 0 ? (
          <p className="librarian-empty" id="preset-search-empty">
            No {NAMES[activeSetlist]} presets match “{trimmedQuery}”.
          </p>
        ) : (
          <div
            ref={listRef}
            className="preset-list"
            role="listbox"
            aria-label={`${NAMES[activeSetlist]} presets`}
          >
            {visibleEntries.map((entry, position) => {
              const loaded =
                loadedSetlist === activeSetlist && entry.slot === loadedSlot;
              // A subtle rule between banks (01A…01D | 02A…): the pedal groups
              // four slots per bank, so the list mirrors that rhythm.
              const newBank = position > 0 && entry.slot % 4 === 0;
              return (
                <Fragment key={entry.slot}>
                  {newBank && (
                    <div className="preset-bank-divider" aria-hidden="true" />
                  )}
                  <PresetRow
                    kind={activeSetlist}
                    entry={entry}
                    loaded={loaded}
                    user={user}
                    canRead={canRead}
                    browser={browserSlots.has(
                      `${activeSetlist}:${entry.slot}`,
                    )}
                    onOpen={() => onOpenSlot(activeSetlist, entry)}
                    onMenu={(x, y) =>
                      onContextMenu(activeSetlist, entry, x, y)
                    }
                    onMoveSlot={onMoveSlot}
                  />
                </Fragment>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}

function PresetRow({
  kind,
  entry,
  loaded,
  user,
  canRead,
  browser,
  onOpen,
  onMenu,
  onMoveSlot,
}: {
  kind: 0 | 1;
  entry: SetlistEntry;
  loaded: boolean;
  user: boolean;
  canRead: boolean;
  browser: boolean;
  onOpen: () => void;
  onMenu: (x: number, y: number) => void;
  onMoveSlot: (fromSlot: number, toSlot: number) => void;
}) {
  const empty = !entry.name;
  const { longPressHandlers, consumeClick } = useLongPress(onMenu);

  return (
    <button
      type="button"
      role="option"
      data-slot={entry.slot}
      data-setlist={kind}
      aria-selected={loaded}
      className={[
        'preset-item',
        loaded ? 'is-loaded' : '',
        empty ? 'is-empty' : '',
        browser ? 'is-browser' : '',
        // Factory rows open from the bundled bodies; only empty slots are
        // inert offline.
        !user && !canRead && empty ? 'is-offline' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      onClick={() => {
        if (consumeClick()) {
          return;
        }
        onOpen();
      }}
      {...longPressHandlers}
      onDragStart={(event) => {
        if (!user || empty) {
          event.preventDefault();
          return;
        }
        event.dataTransfer.setData(
          'application/x-podgo-slot',
          String(entry.slot),
        );
        event.dataTransfer.effectAllowed = 'move';
      }}
      onDragOver={(event) => {
        if (user) {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
        }
      }}
      onDrop={(event) => {
        if (!user) {
          return;
        }
        const raw = event.dataTransfer.getData('application/x-podgo-slot');
        event.preventDefault();
        const from = Number(raw);
        if (Number.isInteger(from) && from !== entry.slot) {
          onMoveSlot(from, entry.slot);
        }
      }}
      title={
        empty
          ? user
            ? 'Empty User slot — click to start a new preset'
            : 'Empty factory slot'
          : user
            ? `${slotLabel(entry.slot)} ${entry.name}${
                browser ? ' (browser copy, not on the pedal)' : ''
              } — drag to move, right-click or long-press for actions`
            : canRead
              ? `Read ${slotLabel(entry.slot)} from the pedal`
              : `Open factory ${slotLabel(entry.slot)} — bundled preset, ` +
                'edits export as .pgp'
      }
    >
      <span className="preset-slot">{slotLabel(entry.slot)}</span>
      <span className="preset-name">
        {entry.name || (user ? 'Empty' : '—')}
      </span>
    </button>
  );
}
