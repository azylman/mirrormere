import './HeaderSettingsMenu.css';
import { useEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { fetchLayoutEditor } from '../editor/api';
import { useDisplayStore } from '../store';
import { useTheme } from './theme';

export interface HeaderSettingsMenuProps {
  fetchImpl?: typeof fetch;
}

interface MenuPosition {
  top: number;
  right: number;
}

const DEFAULT_MENU_POS: MenuPosition = { top: 108, right: 24 };

const GEAR_ICON = (
  <svg
    className="header-settings-icon"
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

const SUN_ICON = (
  <svg
    className="settings-option-icon"
    width={18}
    height={18}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx={12} cy={12} r={4.5} />
    <line x1={12} y1={2} x2={12} y2={4} />
    <line x1={12} y1={20} x2={12} y2={22} />
    <line x1={4.93} y1={4.93} x2={6.34} y2={6.34} />
    <line x1={17.66} y1={17.66} x2={19.07} y2={19.07} />
    <line x1={2} y1={12} x2={4} y2={12} />
    <line x1={20} y1={12} x2={22} y2={12} />
    <line x1={4.93} y1={19.07} x2={6.34} y2={17.66} />
    <line x1={17.66} y1={6.34} x2={19.07} y2={4.93} />
  </svg>
);

const MOON_ICON = (
  <svg
    className="settings-option-icon"
    width={18}
    height={18}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
  </svg>
);

const AUTO_ICON = (
  <svg
    className="settings-option-icon"
    width={18}
    height={18}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx={12} cy={12} r={9} />
    <path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor" stroke="none" />
  </svg>
);

const GRID_ICON = (
  <svg
    className="settings-action-icon"
    width={20}
    height={20}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.9}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x={3} y={3} width={7} height={7} rx={1.5} />
    <rect x={14} y={3} width={7} height={7} rx={1.5} />
    <rect x={3} y={14} width={7} height={7} rx={1.5} />
    <rect x={14} y={14} width={7} height={7} rx={1.5} />
  </svg>
);

const CHEVRON_ICON = (
  <svg
    className="settings-action-chevron"
    width={18}
    height={18}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2.2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polyline points="9 18 15 12 9 6" />
  </svg>
);

function computeMenuPosition(trigger: HTMLButtonElement | null): MenuPosition {
  if (!trigger || typeof window === 'undefined') {
    return DEFAULT_MENU_POS;
  }
  const rect = trigger.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    return DEFAULT_MENU_POS;
  }
  const headerBottom = trigger.closest('.header-zone')?.getBoundingClientRect().bottom ?? 0;
  return {
    top: Math.round(Math.max(rect.bottom + 12, headerBottom + 10)),
    right: Math.max(16, Math.round(window.innerWidth - rect.right)),
  };
}

export function HeaderSettingsMenu({ fetchImpl }: HeaderSettingsMenuProps = {}) {
  const { activeTheme, serverTheme, override, setManualTheme, resetToAuto } = useTheme();
  const [open, setOpen] = useState(false);
  const [allowLayoutEdit, setAllowLayoutEdit] = useState(false);
  const [menuPos, setMenuPos] = useState<MenuPosition>(DEFAULT_MENU_POS);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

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

  useEffect(() => {
    if (!open || typeof document === 'undefined') {
      return;
    }

    const handlePointerDown = (event: PointerEvent | MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    const handleResize = () => {
      setMenuPos(computeMenuPosition(triggerRef.current));
    };

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleResize);
    };
  }, [open]);

  const handleToggleMenu = (e: ReactMouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        setMenuPos(computeMenuPosition(triggerRef.current));
      }
      return next;
    });
  };

  const handleOpenLayoutEditor = () => {
    setOpen(false);
    useDisplayStore.getState().setLayoutEditorOpen(true);
  };

  const themeMode = override ? 'manual' : 'auto';
  const themeStatusText = override
    ? (override === 'night' ? 'Night' : 'Day')
    : `Auto · ${serverTheme === 'night' ? 'Night' : 'Day'}`;

  const popover = open ? (
    <div
      ref={menuRef}
      id="header-settings-menu"
      className="header-settings-popover"
      role="dialog"
      aria-label="Display Settings"
      data-prevent-screen-swipe="true"
      style={{ top: `${menuPos.top}px`, right: `${menuPos.right}px` }}
    >
      <div className="settings-section">
        <div className="settings-section-header">
          <span className="settings-section-label">Theme</span>
          <span className="settings-section-badge" id="settings-theme-status">
            {themeStatusText}
          </span>
        </div>
        <div className="settings-theme-segment" role="group" aria-label="Color Theme">
          <button
            id="settings-theme-day"
            type="button"
            className={`settings-theme-option${override === 'day' ? ' active' : ''}`}
            aria-pressed={override === 'day'}
            onClick={() => {
              setManualTheme('day');
            }}
          >
            {SUN_ICON}
            <span>Day</span>
          </button>
          <button
            id="settings-theme-night"
            type="button"
            className={`settings-theme-option${override === 'night' ? ' active' : ''}`}
            aria-pressed={override === 'night'}
            onClick={() => {
              setManualTheme('night');
            }}
          >
            {MOON_ICON}
            <span>Night</span>
          </button>
          <button
            id="settings-theme-auto"
            type="button"
            className={`settings-theme-option${override === null ? ' active' : ''}`}
            aria-pressed={override === null}
            onClick={() => {
              resetToAuto();
            }}
          >
            {AUTO_ICON}
            <span>Auto</span>
          </button>
        </div>
      </div>

      {allowLayoutEdit ? (
        <div className="settings-section settings-section-divider">
          <button
            id="header-layout-btn"
            className="settings-action-btn"
            type="button"
            aria-label="Edit Layout"
            onClick={handleOpenLayoutEditor}
          >
            <span className="settings-action-badge">{GRID_ICON}</span>
            <span className="settings-action-copy">
              <span className="settings-action-title">Edit Layout</span>
              <span className="settings-action-subtitle">Rearrange &amp; resize widgets</span>
            </span>
            {CHEVRON_ICON}
          </button>
        </div>
      ) : null}
    </div>
  ) : null;

  return (
    <div className="header-settings" id="header-settings">
      <button
        ref={triggerRef}
        id="header-settings-btn"
        className="header-settings-btn"
        type="button"
        aria-label="Display Settings"
        title="Display Settings"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? 'header-settings-menu' : undefined}
        data-open={open ? 'true' : 'false'}
        data-theme={activeTheme}
        data-theme-mode={themeMode}
        onClick={handleToggleMenu}
      >
        {GEAR_ICON}
      </button>
      {popover && typeof document !== 'undefined' ? createPortal(popover, document.body) : null}
    </div>
  );
}
