import { AppHeader } from '@azylman/aerial-ui/app-header';
import { Badge } from '@azylman/aerial-ui/badge';
import { Button } from '@azylman/aerial-ui/button';
import { Card } from '@azylman/aerial-ui/card';
import { Dialog } from '@azylman/aerial-ui/dialog';
import { MaskIcon } from '@azylman/aerial-ui/icon';
import { Toggle } from '@azylman/aerial-ui/toggle';
import pinFilledUrl from '../assets/icons/pin-filled.svg';
import pinOutlineUrl from '../assets/icons/pin-outline.svg';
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
  return <MaskIcon src={pinFilledUrl} size={12} className="ml-1 inline-block align-middle" />;
}

function PinOutlineIcon() {
  return <MaskIcon src={pinOutlineUrl} size={12} className="ml-1 inline-block align-middle" />;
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
    <Dialog.Root
      animated={false}
      open
      onOpenChange={(open) => {
        if (!open) {
          useDisplayStore.getState().setLayoutEditorOpen(false);
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop />
        <Dialog.Popup
          size="fullscreen"
          flush
          id="layout-editor-overlay"
          className="layout-editor-overlay flex flex-col select-none"
          data-prevent-screen-swipe="true"
          aria-label="Layout Editor"
        >
          <AppHeader variant="bar" sticky={false} className="header-zone layout-editor-toolbar">
            <div className="flex w-full items-center justify-between gap-2">
              <div className="layout-editor-status flex items-center gap-2 font-sans text-base font-extrabold tracking-wide text-ink" data-testid="layout-editor-status">
                {occupied}/{totalCells} cells • Auto-spacer padded
              </div>
              {error && <div className="layout-editor-error rounded-full border border-danger bg-danger-soft px-3 py-1 text-sm font-bold text-danger">{error}</div>}
              <div className="layout-editor-actions flex gap-2.5">
                <Button
                  variant="danger"
                  size="md"
                  className="layout-editor-btn layout-editor-btn-reset"
                  type="button"
                  aria-label="Reset to Default"
                  onClick={() => void handleReset()}
                  disabled={saving || loading}
                >
                  Reset to Default
                </Button>
                <Button
                  variant="secondary"
                  size="md"
                  className="layout-editor-btn layout-editor-btn-cancel"
                  type="button"
                  aria-label="Cancel"
                  onClick={() => { useDisplayStore.getState().setLayoutEditorOpen(false); }}
                  disabled={saving}
                >
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="md"
                  className="layout-editor-btn layout-editor-btn-save"
                  type="button"
                  aria-label="Save Layout"
                  onClick={() => void handleSave()}
                  disabled={saving || loading}
                >
                  {saving ? 'Saving...' : 'Save Layout'}
                </Button>
              </div>
            </div>
          </AppHeader>

      <main className="layout-editor-canvas relative flex flex-1 items-stretch justify-center overflow-hidden p-3.5">
        {loading ? (
          <div className="layout-editor-loading m-auto font-sans text-lg font-extrabold text-ink">Loading layout...</div>
        ) : (
          <Card
            ref={gridRef}
            padding="sm"
            elevation="sm"
            className="layout-editor-grid relative grid h-full w-full gap-3.5"
            data-testid="layout-editor-grid"
            style={gridStyle}
          >
            {slotKeys.map(({ col, row }) => (
              <div
                key={`slot-${col}-${row}`}
                className="layout-editor-cell pointer-events-none rounded-xl border border-dashed border-border bg-canvas"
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
                className="layout-editor-ghost pointer-events-none z-[5] rounded-xl border-2 border-dashed border-accent bg-accent-soft opacity-75 transition-[top,left,width,height] duration-[80ms] ease-out motion-reduce:transition-none"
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
                <Card
                  key={w.widget_id}
                  padding="none"
                  elevation="sm"
                  tone={w.pinned ? 'warn' : 'default'}
                  className={`widget-card layout-editor-card relative z-10 flex cursor-grab flex-col overflow-hidden touch-none transition-[box-shadow,border-color,transform] duration-150 ease-out motion-reduce:transition-none ${w.pinned ? 'pinned' : ''} ${isDragging ? 'dragging cursor-grabbing' : ''}`}
                  data-widget-id={w.widget_id}
                  data-widget-type={w.type}
                  style={{
                    gridColumn: `${w.origin[0] + 1} / span ${w.dimensions[0]}`,
                    gridRow: `${w.origin[1] + 1} / span ${w.dimensions[1]}`,
                  }}
                  onPointerDown={(e) => { handlePointerDown(e, w); }}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerEnd}
                  onPointerCancel={handlePointerEnd}
                >
                  <div className={isDragging ? 'flex min-h-0 flex-1 flex-col opacity-55' : 'flex min-h-0 flex-1 flex-col'}>
                  <div className="layout-editor-card-header flex items-center gap-2 border-b border-border bg-surface-elevated px-4 py-3">
                    <span className="layout-editor-card-title min-w-0 flex-1 overflow-hidden font-sans text-sm font-extrabold text-ellipsis whitespace-nowrap text-ink">{w.widget_id}</span>
                    <Badge tone="accent" size="xs" className="layout-editor-card-type">{w.type}</Badge>
                    <Toggle
                      variant="pill" size="xs" touchTarget pressed={w.pinned}
                      className={`layout-editor-pin-btn${w.pinned ? ' active' : ''}`}
                      type="button" aria-label={w.pinned ? 'Unpin Widget' : 'Pin Widget'} title={w.pinned ? 'Unpin Widget' : 'Pin Widget'}
                      onClick={(e) => { e.stopPropagation(); handleTogglePin(w.widget_id); }}
                    >
                      {w.pinned ? (<>Pinned <PinFilledIcon /></>) : (<>Pin <PinOutlineIcon /></>)}
                    </Toggle>
                  </div>
                  <div className="layout-editor-card-body flex flex-1 items-center justify-center p-3">
                    <span className="layout-editor-card-dim font-sans text-xl font-extrabold tracking-wide text-ink">
                      {w.dimensions[0]}×{w.dimensions[1]}
                    </span>
                  </div>
                  <div className="layout-editor-card-footer flex flex-wrap gap-1.5 gap-y-[22px] border-t border-border bg-surface-elevated px-3.5 py-3">
                    {w.supported_dimensions.map(([cols, rows]) => {
                      const isActive = w.dimensions[0] === cols && w.dimensions[1] === rows;
                      return (
                        <Toggle
                          key={`${cols}x${rows}`} variant="pill" size="xs" touchTarget pressed={isActive}
                          className={`layout-editor-size-chip${isActive ? ' active' : ''}`}
                          type="button" aria-label={`Resize to ${cols} by ${rows}`}
                          onClick={(e) => { e.stopPropagation(); handleResize(w.widget_id, [cols, rows]); }}
                        >
                          {cols}×{rows}
                        </Toggle>
                      );
                    })}
                  </div>
                  </div>
                </Card>
              );
            })}
          </Card>
        )}
      </main>

      <footer className="layout-editor-dock flex shrink-0 items-center justify-center gap-2.5 border-t border-border bg-surface px-6 py-3 shadow-sm">
        {Array.from({ length: totalScreens }, (_, s) => (
          <span key={`dock-screen-${s}`} className={dragHoverScreen === s ? 'rounded-full ring-2 ring-ok ring-offset-2 ring-offset-surface' : undefined}>
            <Button
              variant={activeScreen === s ? 'primary' : 'secondary'}
              size="sm"
              className={`layout-editor-screen-pill${activeScreen === s ? ' active' : ''}${dragHoverScreen === s ? ' dock-drop-hover scale-105' : ''}`}
              type="button"
              data-screen-index={s}
              aria-label={`Screen ${s + 1}`}
              onClick={() => { setActiveScreen(s); }}
            >
              Screen {s + 1}
            </Button>
          </span>
        ))}
        <span key="dock-screen-new" className={dragHoverScreen === totalScreens ? 'rounded-full ring-2 ring-ok ring-offset-2 ring-offset-surface' : undefined}>
          <Button
            variant="ghost"
            size="sm"
            className={`layout-editor-screen-pill new-screen-pill${dragHoverScreen === totalScreens ? ' dock-drop-hover scale-105' : ''}`}
            type="button"
            data-screen-index={totalScreens}
            aria-label="Add New Screen"
            onClick={() => { setActiveScreen(totalScreens); }}
          >
            + New Screen
          </Button>
        </span>
      </footer>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
