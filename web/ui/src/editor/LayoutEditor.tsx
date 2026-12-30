import { Button } from '@azylman/aerial-ui/button';
import {
  useEffect,
  useRef,
  useState,
  ViewTransition,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { LayoutEditorWidget, LayoutEditorWidgetPlacement } from '../sse/types';
import { useDisplayStore } from '../store';
import { useLayoutEditorOpen } from '../store/hooks';
import { fetchLayoutEditor, resetLayoutEditor, saveLayoutEditor } from './api';
import {
  compactScreens,
  getOccupiedCellCount,
  getTotalScreens,
  moveOrSwapWidget,
  moveWidgetToScreen,
  resizeWidget,
  resolvePreviewOrigin,
  togglePinWidget,
} from './editorMath';

export interface LayoutEditorProps {
  fetchImpl?: typeof fetch | undefined;
}

function PinFilledIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="12"
      height="12"
      fill="currentColor"
      aria-hidden="true"
      className="ml-1 inline-block align-middle"
    >
      <path d="M16 12V4h1V2H7v2h1v8l-2 2v2h5.2v6h1.6v-6H18v-2l-2-2z" />
    </svg>
  );
}

function PinOutlineIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="ml-1 inline-block align-middle"
    >
      <path d="M16 12V4h1V2H7v2h1v8l-2 2v2h5.2v6h1.6v-6H18v-2l-2-2z" />
    </svg>
  );
}

export function LayoutEditor({ fetchImpl }: LayoutEditorProps = {}) {
  const isOpen = useLayoutEditorOpen();
  if (!isOpen) {
    return null;
  }
  return (
    <ViewTransition default="none">
      <LayoutEditorModal fetchImpl={fetchImpl} />
    </ViewTransition>
  );
}

function LayoutEditorModal({ fetchImpl }: LayoutEditorProps = {}) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [grid, setGrid] = useState<[number, number]>([6, 2]);
  const [widgets, setWidgets] = useState<LayoutEditorWidget[]>([]);
  const [activeScreen, setActiveScreen] = useState(0);
  const [, setHasOverride] = useState(false);

  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragGhost, setDragGhost] = useState<{
    origin: [number, number];
    dimensions: [number, number];
  } | null>(null);
  const [dragHoverScreen, setDragHoverScreen] = useState<number | null>(null);

  const gridRef = useRef<HTMLDivElement>(null);
  const dragStartRef = useRef<{
    pointerId: number;
    widgetId: string;
    origin: [number, number];
    dimensions: [number, number];
    grabOffset: [number, number];
  } | null>(null);

  useEffect(() => {
    let active = true;
    fetchLayoutEditor(fetchImpl)
      .then((data) => {
        if (!active) return;
        setGrid(data.grid);
        setWidgets(data.widgets);
        setHasOverride(data.has_override);
        setActiveScreen(0);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchImpl]);

  const [gridCols, gridRows] = grid;
  const totalCells = gridCols * gridRows;
  const occupied = getOccupiedCellCount(widgets, activeScreen, gridCols, gridRows);
  const totalScreens = getTotalScreens(widgets);
  const visibleWidgets = widgets.filter((w) => w.pinned || w.screen === activeScreen);

  const handleReset = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await resetLayoutEditor(fetchImpl);
      setWidgets(res.widgets);
      setHasOverride(res.has_override);
      setActiveScreen(0);
      await useDisplayStore.getState().loadScreens();
      useDisplayStore.getState().setLayoutEditorOpen(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const compacted = compactScreens(widgets);
      const placements: LayoutEditorWidgetPlacement[] = compacted.map((w) => ({
        widget_id: w.widget_id,
        screen: w.screen,
        origin: w.origin,
        dimensions: w.dimensions,
        pinned: w.pinned ? true : undefined,
      }));
      const res = await saveLayoutEditor(placements, fetchImpl);
      setWidgets(res.widgets);
      setHasOverride(res.has_override);
      await useDisplayStore.getState().loadScreens();
      useDisplayStore.getState().setLayoutEditorOpen(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePin = (widgetId: string) => {
    const nextWidgets = togglePinWidget(widgets, widgetId, gridCols, gridRows, activeScreen);
    setWidgets(nextWidgets);
    const maxScreen = Math.max(0, getTotalScreens(nextWidgets) - 1);
    if (activeScreen > maxScreen) {
      setActiveScreen(maxScreen);
    }
  };

  const handleResize = (widgetId: string, newDimensions: [number, number]) => {
    setWidgets((prev) => resizeWidget(prev, widgetId, newDimensions, gridCols, gridRows));
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>, widget: LayoutEditorWidget) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if ((e.target as HTMLElement).closest('button')) return;
    const currentTarget = e.currentTarget;
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- jsdom does not implement pointer capture
    if (currentTarget.setPointerCapture) {
      try {
        currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignored in non-supporting jsdom
      }
    }
    let grabOffset: [number, number] = [0, 0];
    if (gridRef.current) {
      const rect = gridRef.current.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const pointerCol = Math.floor(((e.clientX - rect.left) / rect.width) * gridCols);
        const pointerRow = Math.floor(((e.clientY - rect.top) / rect.height) * gridRows);
        grabOffset = [
          Math.max(0, Math.min(pointerCol - widget.origin[0], widget.dimensions[0] - 1)),
          Math.max(0, Math.min(pointerRow - widget.origin[1], widget.dimensions[1] - 1)),
        ];
      }
    }
    dragStartRef.current = {
      pointerId: e.pointerId,
      widgetId: widget.widget_id,
      origin: widget.origin,
      dimensions: widget.dimensions,
      grabOffset,
    };
    setDraggingId(widget.widget_id);
    setDragGhost({ origin: widget.origin, dimensions: widget.dimensions });
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragStartRef.current?.pointerId !== e.pointerId) return;

    if (typeof document !== 'undefined' && typeof document.elementFromPoint === 'function') {
      const dockPill = document
        .elementFromPoint(e.clientX, e.clientY)
        ?.closest('.layout-editor-screen-pill');
      if (dockPill) {
        const targetScreenIdx = Number(dockPill.getAttribute('data-screen-index'));
        setDragHoverScreen(Number.isNaN(targetScreenIdx) ? null : targetScreenIdx);
      } else {
        setDragHoverScreen(null);
      }
    }

    if (gridRef.current) {
      const rect = gridRef.current.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const pointerCol = Math.floor(((e.clientX - rect.left) / rect.width) * gridCols);
        const pointerRow = Math.floor(((e.clientY - rect.top) / rect.height) * gridRows);
        const [wCols, wRows] = dragStartRef.current.dimensions;
        const [offsetCol, offsetRow] = dragStartRef.current.grabOffset;
        const clampedCol = Math.max(0, Math.min(pointerCol - offsetCol, gridCols - wCols));
        const clampedRow = Math.max(0, Math.min(pointerRow - offsetRow, gridRows - wRows));
        const snappedOrigin = resolvePreviewOrigin(
          widgets,
          dragStartRef.current.widgetId,
          activeScreen,
          [clampedCol, clampedRow],
          gridCols,
          gridRows,
        );
        setDragGhost({ origin: snappedOrigin, dimensions: [wCols, wRows] });
      }
    }
  };

  const handlePointerEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragStartRef.current?.pointerId !== e.pointerId) return;
    const { widgetId } = dragStartRef.current;
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- jsdom does not implement pointer capture
    if (e.currentTarget.releasePointerCapture) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignored in non-supporting jsdom
      }
    }

    let droppedOnDock = false;
    if (typeof document !== 'undefined' && typeof document.elementFromPoint === 'function') {
      const dockPill = document
        .elementFromPoint(e.clientX, e.clientY)
        ?.closest('.layout-editor-screen-pill');
      if (dockPill) {
        const targetScreenIdx = Number(dockPill.getAttribute('data-screen-index'));
        if (!Number.isNaN(targetScreenIdx)) {
          droppedOnDock = true;
          const nextWidgets = moveWidgetToScreen(
            widgets,
            widgetId,
            targetScreenIdx,
            gridCols,
            gridRows,
          );
          const prevWidget = widgets.find((w) => w.widget_id === widgetId);
          const nextWidget = nextWidgets.find((w) => w.widget_id === widgetId);
          if (nextWidget && nextWidget !== prevWidget) {
            setWidgets(nextWidgets);
            setActiveScreen(nextWidget.screen);
          }
        }
      }
    }

    if (!droppedOnDock && dragGhost) {
      setWidgets((prev) =>
        moveOrSwapWidget(prev, widgetId, activeScreen, dragGhost.origin, gridCols, gridRows),
      );
    }

    dragStartRef.current = null;
    setDraggingId(null);
    setDragGhost(null);
    setDragHoverScreen(null);
  };

  const gridStyle: CSSProperties = {
    gridTemplateColumns: `repeat(${gridCols}, 1fr)`,
    gridTemplateRows: `repeat(${gridRows}, 1fr)`,
  };

  const slotKeys = Array.from({ length: totalCells }, (_, i) => {
    const col = i % gridCols;
    const row = Math.floor(i / gridCols);
    return { col, row };
  });

  return (
    <div className="layout-editor-overlay fixed inset-0 z-[1000] flex flex-col bg-canvas font-sans text-ink select-none" id="layout-editor-overlay" data-prevent-screen-swipe="true">
      <header className="header-zone layout-editor-toolbar flex shrink-0 items-center justify-between border-b-[1.5px] border-border bg-surface px-6 py-3 shadow-glass-sm">
        <div className="layout-editor-status flex items-center gap-2 font-sans text-[0.95rem] font-extrabold tracking-[0.02em] text-ink" data-testid="layout-editor-status">
          {occupied}/{totalCells} cells • Auto-spacer padded
        </div>
        {error && <div className="layout-editor-error rounded-full border-[1.5px] border-danger bg-danger-soft px-3 py-1 text-[0.8rem] font-bold text-danger">{error}</div>}
        <div className="layout-editor-actions flex gap-2.5">
          <Button
            variant="ghost"
            className="layout-editor-btn layout-editor-btn-reset h-auto cursor-pointer rounded-full border-[1.5px] border-danger bg-danger-soft px-[18px] py-2 font-sans text-[0.85rem] font-extrabold text-ink shadow-glass-sm touch-manipulation transition-[background-color,border-color,color,box-shadow,opacity,transform] duration-150 ease-out hover:bg-danger hover:text-canvas disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
            type="button"
            aria-label="Reset to Default"
            onClick={() => void handleReset()}
            disabled={saving || loading}
          >
            Reset to Default
          </Button>
          <Button
            variant="ghost"
            className="layout-editor-btn layout-editor-btn-cancel h-auto cursor-pointer rounded-full border-[1.5px] border-border bg-surface px-[18px] py-2 font-sans text-[0.85rem] font-extrabold text-ink shadow-glass-sm touch-manipulation transition-[background-color,border-color,color,box-shadow,opacity,transform] duration-150 ease-out hover:border-accent hover:text-ink disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
            type="button"
            aria-label="Cancel"
            onClick={() => { useDisplayStore.getState().setLayoutEditorOpen(false); }}
            disabled={saving}
          >
            Cancel
          </Button>
          <Button
            variant="ghost"
            className="layout-editor-btn layout-editor-btn-save h-auto cursor-pointer rounded-full border-[1.5px] border-accent-solid bg-accent-solid px-[18px] py-2 font-sans text-[0.85rem] font-extrabold text-accent-fg shadow-glass-sm touch-manipulation transition-[background-color,border-color,color,box-shadow,opacity,transform] duration-150 ease-out hover:-translate-y-px hover:bg-accent-solid-hover hover:text-accent-fg disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
            type="button"
            aria-label="Save Layout"
            onClick={() => void handleSave()}
            disabled={saving || loading}
          >
            {saving ? 'Saving...' : 'Save Layout'}
          </Button>
        </div>
      </header>

      <main className="layout-editor-canvas relative flex flex-1 items-stretch justify-center overflow-hidden p-3.5">
        {loading ? (
          <div className="layout-editor-loading m-auto font-sans text-[1.1rem] font-extrabold text-ink">Loading layout...</div>
        ) : (
          <div
            ref={gridRef}
            className="layout-editor-grid relative grid h-full w-full gap-3.5 rounded-3xl border-[1.5px] border-border bg-surface p-3.5 shadow-glass-sm"
            data-testid="layout-editor-grid"
            style={gridStyle}
          >
            {slotKeys.map(({ col, row }) => (
              <div
                key={`slot-${col}-${row}`}
                className="layout-editor-cell pointer-events-none rounded-[18px] border-[1.5px] border-dashed border-border bg-canvas"
                data-col={col}
                data-row={row}
                style={{
                  gridColumn: col + 1,
                  gridRow: row + 1,
                }}
              />
            ))}

            {dragGhost && draggingId && (
              <div
                className="layout-editor-ghost pointer-events-none z-[5] rounded-3xl border-2 border-dashed border-accent bg-accent-soft opacity-75 transition-[top,left,width,height] duration-[80ms] ease-out motion-reduce:transition-none"
                data-testid="layout-editor-ghost"
                style={{
                  gridColumn: `${dragGhost.origin[0] + 1} / span ${dragGhost.dimensions[0]}`,
                  gridRow: `${dragGhost.origin[1] + 1} / span ${dragGhost.dimensions[1]}`,
                }}
              />
            )}

            {visibleWidgets.map((w) => {
              const isDragging = draggingId === w.widget_id;
              return (
                <div
                  key={w.widget_id}
                  className={`widget-card layout-editor-card relative z-10 flex cursor-grab flex-col overflow-hidden rounded-xl border-[1.5px] bg-surface p-0 shadow-glass-sm touch-none transition-[box-shadow,border-color,transform] duration-150 ease-out hover:border-accent motion-reduce:transition-none ${w.pinned ? 'pinned border-warn' : 'border-border'} ${isDragging ? 'dragging cursor-grabbing opacity-55' : ''}`}
                  data-widget-id={w.widget_id}
                  data-widget-type={w.type}
                  style={{
                    gridColumn: `${w.origin[0] + 1} / span ${w.dimensions[0]}`,
                    gridRow: `${w.origin[1] + 1} / span ${w.dimensions[1]}`,
                    touchAction: 'none',
                  }}
                  onPointerDown={(e) => { handlePointerDown(e, w); }}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerEnd}
                  onPointerCancel={handlePointerEnd}
                >
                  <div className="layout-editor-card-header flex items-center gap-2 border-b-[1.5px] border-border bg-surface-elevated px-4 py-3">
                    <span className="layout-editor-card-title min-w-0 flex-1 overflow-hidden font-sans text-[0.9rem] font-extrabold text-ellipsis whitespace-nowrap text-ink">{w.widget_id}</span>
                    <span className="layout-editor-card-type rounded-full bg-accent-soft px-2 py-0.5 text-[0.68rem] font-extrabold tracking-[0.05em] text-ink-muted uppercase">{w.type}</span>
                    <Button
                      variant="ghost"
                      className={`layout-editor-pin-btn relative inline-flex h-auto min-h-0 min-w-12 cursor-pointer items-center justify-center rounded-full border-[1.5px] px-2.5 py-1 font-sans text-[0.7rem] font-extrabold whitespace-nowrap touch-manipulation transition-[background-color,border-color,color] duration-150 ease-out before:absolute before:top-1/2 before:left-1/2 before:h-full before:min-h-12 before:w-full before:min-w-12 before:-translate-x-1/2 before:-translate-y-1/2 before:content-[''] hover:border-accent hover:text-ink motion-reduce:transition-none ${w.pinned ? 'active border-warn bg-warn-soft text-ink' : 'border-border bg-surface text-ink'}`}
                      type="button"
                      aria-label={w.pinned ? 'Unpin Widget' : 'Pin Widget'}
                      title={w.pinned ? 'Unpin Widget' : 'Pin Widget'}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleTogglePin(w.widget_id);
                      }}
                    >
                      {w.pinned ? (
                        <>
                          Pinned <PinFilledIcon />
                        </>
                      ) : (
                        <>
                          Pin <PinOutlineIcon />
                        </>
                      )}
                    </Button>
                  </div>
                  <div className="layout-editor-card-body flex flex-1 items-center justify-center p-3">
                    <span className="layout-editor-card-dim font-sans text-[1.35rem] font-extrabold tracking-[0.04em] text-ink">
                      {w.dimensions[0]}×{w.dimensions[1]}
                    </span>
                  </div>
                  <div className="layout-editor-card-footer flex flex-wrap gap-1.5 gap-y-[22px] border-t-[1.5px] border-border bg-surface-elevated px-3.5 py-3">
                    {w.supported_dimensions.map(([cols, rows]) => {
                      const isActive = w.dimensions[0] === cols && w.dimensions[1] === rows;
                      return (
                        <Button
                          variant="ghost"
                          key={`${cols}x${rows}`}
                          className={`size-chip relative h-auto min-h-0 min-w-12 cursor-pointer rounded-full border-[1.5px] px-2.5 py-1 font-sans text-[0.72rem] font-extrabold touch-manipulation transition-[background-color,border-color,color,box-shadow] duration-150 ease-out before:absolute before:top-1/2 before:left-1/2 before:h-full before:min-h-12 before:w-full before:min-w-12 before:-translate-x-1/2 before:-translate-y-1/2 before:content-[''] motion-reduce:transition-none ${isActive ? 'active border-accent-solid bg-accent-solid text-accent-fg hover:bg-accent-solid hover:text-accent-fg' : 'border-border bg-surface text-ink hover:border-accent hover:bg-accent-soft hover:text-ink'}`}
                          type="button"
                          aria-label={`Resize to ${cols} by ${rows}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleResize(w.widget_id, [cols, rows]);
                          }}
                        >
                          {cols}×{rows}
                        </Button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      <footer className="layout-editor-dock flex shrink-0 items-center justify-center gap-2.5 border-t-[1.5px] border-border bg-surface px-6 py-3 shadow-glass-sm">
        {Array.from({ length: totalScreens }, (_, s) => (
          <Button
            variant="ghost"
            key={`dock-screen-${s}`}
            className={`layout-editor-screen-pill h-auto cursor-pointer rounded-full border-[1.5px] px-5 py-2 font-sans text-[0.85rem] font-extrabold shadow-glass-sm touch-manipulation transition-[background-color,border-color,color,box-shadow,transform] duration-200 ease-[cubic-bezier(0.4,0,0.2,1)] motion-reduce:transition-none ${activeScreen === s ? 'active border-accent-solid bg-accent-solid text-accent-fg hover:bg-accent-solid hover:text-accent-fg' : 'border-border bg-surface text-ink hover:border-accent hover:bg-accent-soft hover:text-ink'} ${dragHoverScreen === s ? 'dock-drop-hover scale-105 border-ok bg-ok-soft text-ink' : ''}`}
            type="button"
            data-screen-index={s}
            aria-label={`Screen ${s + 1}`}
            onClick={() => { setActiveScreen(s); }}
          >
            Screen {s + 1}
          </Button>
        ))}
        <Button
          variant="ghost"
          key="dock-screen-new"
          className={`layout-editor-screen-pill new-screen-pill h-auto cursor-pointer rounded-full border-[1.5px] border-dashed px-5 py-2 font-sans text-[0.85rem] font-extrabold shadow-glass-sm touch-manipulation transition-[background-color,border-color,color,box-shadow,transform] duration-200 ease-[cubic-bezier(0.4,0,0.2,1)] hover:border-accent hover:text-ink motion-reduce:transition-none ${dragHoverScreen === totalScreens ? 'dock-drop-hover scale-105 border-ok bg-ok-soft text-ink' : 'border-border bg-canvas text-ink-muted'}`}
          type="button"
          data-screen-index={totalScreens}
          aria-label="Add New Screen"
          onClick={() => { setActiveScreen(totalScreens); }}
        >
          + New Screen
        </Button>
      </footer>
    </div>
  );
}
