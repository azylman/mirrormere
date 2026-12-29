import { Button } from '@azylman/aerial-ui/button';
import { Popover } from '@azylman/aerial-ui/popover';
import type { RefObject } from 'react';
import type { ThemeMode } from './theme';

export interface HeaderSettingsPopoverProps {
  anchorRef: RefObject<HTMLButtonElement | null>;
  open: boolean;
  openedByKeyboard: boolean;
  onOpenChange: (open: boolean) => void;
  override: ThemeMode | null;
  themeStatusText: string;
  allowLayoutEdit: boolean;
  onSelectTheme: (theme: ThemeMode) => void;
  onResetAuto: () => void;
  onOpenLayoutEditor: () => void;
}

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

const POPOVER_COLLISION_AVOIDANCE = {
  side: 'none',
  align: 'shift',
  fallbackAxisSide: 'none',
} as const;

export function HeaderSettingsPopover({
  anchorRef,
  open,
  openedByKeyboard,
  onOpenChange,
  override,
  themeStatusText,
  allowLayoutEdit,
  onSelectTheme,
  onResetAuto,
  onOpenLayoutEditor,
}: HeaderSettingsPopoverProps) {
  return (
    <Popover.Root
      animated={false}
      open={open}
      onOpenChange={(nextOpen, eventDetails) => {
        if (
          !nextOpen &&
          eventDetails.reason === 'outside-press' &&
          anchorRef.current &&
          eventDetails.event.target instanceof Node &&
          anchorRef.current.contains(eventDetails.event.target)
        ) {
          return;
        }
        onOpenChange(nextOpen);
      }}
    >
      <Popover.Portal>
        <Popover.Positioner
          anchor={anchorRef}
          className="header-settings-positioner"
          positionMethod="fixed"
          disableAnchorTracking
          collisionAvoidance={POPOVER_COLLISION_AVOIDANCE}
          align="end"
          side="bottom"
          sideOffset={10}
          collisionPadding={16}
        >
          <Popover.Popup
            id="header-settings-menu"
            className="header-settings-popover"
            aria-label="Display Settings"
            data-prevent-screen-swipe="true"
            initialFocus={openedByKeyboard}
            finalFocus={openedByKeyboard ? anchorRef : false}
          >
            <div className="settings-section">
              <div className="settings-section-header">
                <span className="settings-section-label">Theme</span>
                <span className="settings-section-badge" id="settings-theme-status">
                  {themeStatusText}
                </span>
              </div>
              <div className="settings-theme-segment" role="group" aria-label="Color Theme">
                <Button
                  variant="ghost"
                  id="settings-theme-day"
                  type="button"
                  className={`settings-theme-option${override === 'day' ? ' active' : ''}`}
                  aria-pressed={override === 'day'}
                  onClick={() => {
                    onSelectTheme('day');
                  }}
                >
                  {SUN_ICON}
                  <span>Day</span>
                </Button>
                <Button
                  variant="ghost"
                  id="settings-theme-night"
                  type="button"
                  className={`settings-theme-option${override === 'night' ? ' active' : ''}`}
                  aria-pressed={override === 'night'}
                  onClick={() => {
                    onSelectTheme('night');
                  }}
                >
                  {MOON_ICON}
                  <span>Night</span>
                </Button>
                <Button
                  variant="ghost"
                  id="settings-theme-auto"
                  type="button"
                  className={`settings-theme-option${override === null ? ' active' : ''}`}
                  aria-pressed={override === null}
                  onClick={onResetAuto}
                >
                  {AUTO_ICON}
                  <span>Auto</span>
                </Button>
              </div>
            </div>

            {allowLayoutEdit ? (
              <div className="settings-section settings-section-divider">
                <Button
                  variant="ghost"
                  id="header-layout-btn"
                  className="settings-action-btn"
                  type="button"
                  aria-label="Edit Layout"
                  onClick={onOpenLayoutEditor}
                >
                  <span className="settings-action-badge">{GRID_ICON}</span>
                  <span className="settings-action-copy">
                    <span className="settings-action-title">Edit Layout</span>
                    <span className="settings-action-subtitle">Rearrange &amp; resize widgets</span>
                  </span>
                  {CHEVRON_ICON}
                </Button>
              </div>
            ) : null}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
