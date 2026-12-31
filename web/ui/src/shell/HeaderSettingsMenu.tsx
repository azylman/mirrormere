import { Icon } from '@azylman/aerial-ui/icon';
import { Button } from '@azylman/aerial-ui/button';
import { StatusDot } from '@azylman/aerial-ui/status-dot';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { fetchLayoutEditor } from '../editor/api';
import { useDisplayStore } from '../store';
import { useLayoutEditorOpen } from '../store/hooks';
import { ChunkErrorBoundary } from './ChunkErrorBoundary';
import { useTheme } from './theme';

const loadHeaderSettingsPopover = () => import('./HeaderSettingsPopover');

function createLazyPopover() {
  return lazy(() =>
    loadHeaderSettingsPopover().then((mod) => ({ default: mod.HeaderSettingsPopover })),
  );
}

export interface HeaderSettingsMenuProps {
  fetchImpl?: typeof fetch;
}

const GEAR_ICON = (
  <span className="inline-flex transition-transform duration-200 ease-in-out group-data-[open=true]:rotate-30 motion-reduce:transition-none">
    <Icon
      name="settings"
      size={22}
      strokeWidth={1.9}
      className="header-settings-icon"
    />
  </span>
);

export function HeaderSettingsMenu({ fetchImpl }: HeaderSettingsMenuProps = {}) {
  const { activeTheme, serverTheme, override, setManualTheme, resetToAuto } = useTheme();
  const isLayoutEditorOpen = useLayoutEditorOpen();
  const [open, setOpen] = useState(false);
  const [openedByKeyboard, setOpenedByKeyboard] = useState(false);
  const [popoverLoaded, setPopoverLoaded] = useState(false);
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [PopoverComponent, setPopoverComponent] = useState(() => createLazyPopover());
  const [allowLayoutEdit, setAllowLayoutEdit] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const lastInputWasKeyboardRef = useRef(false);

  const [prevLayoutEditorOpen, setPrevLayoutEditorOpen] = useState(isLayoutEditorOpen);
  if (isLayoutEditorOpen !== prevLayoutEditorOpen) {
    setPrevLayoutEditorOpen(isLayoutEditorOpen);
    if (isLayoutEditorOpen) {
      setOpen(false);
      setPopoverLoaded(false);
    }
  }

  useEffect(() => {
    let active = true;
    fetchLayoutEditor(fetchImpl)
      .then((res) => {
        if (active) {
          setAllowLayoutEdit(res.allow_layout_edit);
        }
      })
      .catch((err: unknown) => {
        console.warn('[MirrormereDisplay] fetch layout editor failed:', err);
        if (active) {
          setAllowLayoutEdit(false);
        }
      });
    return () => {
      active = false;
    };
  }, [fetchImpl]);

  const preloadPopover = () => {
    loadHeaderSettingsPopover().catch(() => {
      // Errors are handled and retried by ChunkErrorBoundary when the user opens the menu.
    });
  };

  const handlePopoverError = () => {
    setOpen(false);
    setPopoverLoaded(false);
    setPopoverComponent(() => createLazyPopover());
    setRetryAttempt((n) => n + 1);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen && !openedByKeyboard) {
      setPopoverLoaded(false);
    }
  };

  const handleOpenLayoutEditor = () => {
    setOpen(false);
    setPopoverLoaded(false);
    useDisplayStore.getState().setLayoutEditorOpen(true);
  };

  const menuOpen = open && !isLayoutEditorOpen;
  const themeMode = override ? 'manual' : 'auto';
  const themeStatusText = override
    ? (override === 'night' ? 'Night' : 'Day')
    : `Auto · ${serverTheme === 'night' ? 'Night' : 'Day'}`;

  return (
    <div className="header-settings relative inline-flex items-center" id="header-settings">
      <Button
        ref={triggerRef}
        id="header-settings-btn"
        type="button"
        variant="secondary"
        size="md"
        iconOnly
        touchTarget
        className="header-settings-btn group relative"
        aria-label="Display Settings"
        aria-haspopup="dialog"
        aria-expanded={menuOpen}
        aria-controls={menuOpen ? 'header-settings-menu' : undefined}
        title="Display Settings"
        data-open={menuOpen ? 'true' : 'false'}
        data-theme={activeTheme}
        data-theme-mode={themeMode}
        onPointerEnter={preloadPopover}
        onPointerDown={() => {
          lastInputWasKeyboardRef.current = false;
          preloadPopover();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            lastInputWasKeyboardRef.current = true;
          }
        }}
        onFocus={preloadPopover}
        onClick={(e) => {
          e.stopPropagation();
          const byKeyboard = lastInputWasKeyboardRef.current;
          lastInputWasKeyboardRef.current = false;
          const nextOpen = !menuOpen;
          setOpenedByKeyboard(byKeyboard);
          setOpen(nextOpen);
          setPopoverLoaded(nextOpen || byKeyboard);
        }}
      >
        {GEAR_ICON}
      </Button>
      {themeMode === 'manual' ? (
        <StatusDot
          tone="accent"
          className="pointer-events-none absolute right-1 bottom-1"
        />
      ) : null}
      {popoverLoaded && !isLayoutEditorOpen ? (
        <ChunkErrorBoundary
          label="header-settings-popover"
          fallback={null}
          resetKey={retryAttempt}
          onError={handlePopoverError}
        >
          <Suspense fallback={null}>
            <PopoverComponent
              anchorRef={triggerRef}
              open={menuOpen}
              openedByKeyboard={openedByKeyboard}
              onOpenChange={handleOpenChange}
              override={override}
              themeStatusText={themeStatusText}
              allowLayoutEdit={allowLayoutEdit}
              onSelectTheme={setManualTheme}
              onResetAuto={resetToAuto}
              onOpenLayoutEditor={handleOpenLayoutEditor}
            />
          </Suspense>
        </ChunkErrorBoundary>
      ) : null}
    </div>
  );
}
