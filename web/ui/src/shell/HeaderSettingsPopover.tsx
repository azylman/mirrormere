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
    className="settings-option-icon size-[17px] shrink-0"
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
    className="settings-option-icon size-[17px] shrink-0"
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
    className="settings-option-icon size-[17px] shrink-0"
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
    className="settings-action-chevron shrink-0 text-ink-muted"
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
          className="header-settings-positioner z-[900] animate-none transition-none"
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
            className="header-settings-popover box-border flex w-[296px] max-w-[calc(100vw-32px)] flex-col gap-3 rounded-3xl border-[0.5px] border-glass-hairline bg-surface p-[14px] font-sans text-ink shadow-[var(--ae-glass-highlight),var(--ae-glass-shadow)] overscroll-contain [contain:layout_style] animate-none transition-none focus:outline-none data-[starting-style]:scale-100 data-[starting-style]:opacity-100 data-[ending-style]:scale-100 data-[ending-style]:opacity-100 dark:border-accent/25 dark:bg-surface-elevated motion-reduce:transition-none motion-reduce:animate-none"
            aria-label="Display Settings"
            data-prevent-screen-swipe="true"
            initialFocus={openedByKeyboard}
            finalFocus={openedByKeyboard ? anchorRef : false}
          >
            <div className="settings-section flex flex-col gap-2.5">
              <div className="settings-section-header flex items-center justify-between gap-2 px-0.5">
                <span className="settings-section-label font-sans text-[0.78rem] font-extrabold tracking-[0.05em] uppercase text-ink-muted">Theme</span>
                <span className="settings-section-badge rounded-full bg-canvas px-[9px] py-0.5 text-[0.74rem] font-bold text-ink-muted" id="settings-theme-status">
                  {themeStatusText}
                </span>
              </div>
              <div className="settings-theme-segment grid grid-cols-3 gap-1.5 rounded-full border border-border bg-canvas p-1" role="group" aria-label="Color Theme">
                <Button
                  variant="ghost"
                  id="settings-theme-day"
                  type="button"
                  className={`settings-theme-option inline-flex h-auto min-h-12 cursor-pointer items-center justify-center gap-1.5 rounded-full border-[1.5px] px-1.5 py-2 font-sans text-[0.82rem] font-extrabold touch-manipulation select-none transition-[background-color,color,border-color,transform] duration-150 ease-out active:scale-[0.96] focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none${override === 'day' ? ' active border-accent-solid bg-accent-solid text-accent-fg shadow-glass-sm hover:bg-accent-solid hover:text-accent-fg' : ' border-transparent bg-transparent text-ink hover:bg-accent-soft hover:text-ink'}`}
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
                  className={`settings-theme-option inline-flex h-auto min-h-12 cursor-pointer items-center justify-center gap-1.5 rounded-full border-[1.5px] px-1.5 py-2 font-sans text-[0.82rem] font-extrabold touch-manipulation select-none transition-[background-color,color,border-color,transform] duration-150 ease-out active:scale-[0.96] focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none${override === 'night' ? ' active border-accent-solid bg-accent-solid text-accent-fg shadow-glass-sm hover:bg-accent-solid hover:text-accent-fg' : ' border-transparent bg-transparent text-ink hover:bg-accent-soft hover:text-ink'}`}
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
                  className={`settings-theme-option inline-flex h-auto min-h-12 cursor-pointer items-center justify-center gap-1.5 rounded-full border-[1.5px] px-1.5 py-2 font-sans text-[0.82rem] font-extrabold touch-manipulation select-none transition-[background-color,color,border-color,transform] duration-150 ease-out active:scale-[0.96] focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none${override === null ? ' active border-accent-solid bg-accent-solid text-accent-fg shadow-glass-sm hover:bg-accent-solid hover:text-accent-fg' : ' border-transparent bg-transparent text-ink hover:bg-accent-soft hover:text-ink'}`}
                  aria-pressed={override === null}
                  onClick={onResetAuto}
                >
                  {AUTO_ICON}
                  <span>Auto</span>
                </Button>
              </div>
            </div>

            {allowLayoutEdit ? (
              <div className="settings-section settings-section-divider flex flex-col gap-2.5 border-t border-border pt-3">
                <Button
                  variant="ghost"
                  id="header-layout-btn"
                  className="settings-action-btn flex h-auto min-h-[52px] w-full cursor-pointer items-center justify-start gap-3 rounded-[14px] border-[1.5px] border-border bg-canvas px-3 py-2.5 text-left text-ink touch-manipulation select-none transition-[background-color,border-color,transform] duration-150 ease-out hover:border-accent hover:bg-accent-soft hover:text-ink active:scale-[0.98] focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none"
                  type="button"
                  aria-label="Edit Layout"
                  onClick={onOpenLayoutEditor}
                >
                  <span className="settings-action-badge inline-flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-accent-soft text-accent">{GRID_ICON}</span>
                  <span className="settings-action-copy flex min-w-0 flex-1 flex-col">
                    <span className="settings-action-title font-sans text-[0.9rem] leading-[1.2] font-extrabold">Edit Layout</span>
                    <span className="settings-action-subtitle text-[0.74rem] leading-[1.3] font-semibold text-ink-muted">Rearrange &amp; resize widgets</span>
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
