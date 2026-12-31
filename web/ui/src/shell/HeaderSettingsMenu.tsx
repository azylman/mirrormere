import { IconButton } from '@azylman/aerial-ui/icon-button';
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
  <svg
    className="header-settings-icon size-[22px] transition-transform duration-[220ms] ease-[cubic-bezier(0.4,0,0.2,1)] group-data-[open=true]:rotate-[30deg] motion-reduce:transition-none"
    width={22}
    height={22}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.9}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx={12} cy={12} r={3} />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </svg>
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
      <IconButton
        ref={triggerRef}
        id="header-settings-btn"
        type="button"
        variant="secondary"
        size="touch"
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
      </IconButton>
      {themeMode === 'manual' ? (
        <StatusDot
          tone="accent"
          size="xs"
          className="pointer-events-none absolute right-[5px] bottom-[5px]"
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
