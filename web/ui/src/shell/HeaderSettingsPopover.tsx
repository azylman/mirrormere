import { Badge } from '@azylman/aerial-ui/badge';
import { Card } from '@azylman/aerial-ui/card';
import { Popover } from '@azylman/aerial-ui/popover';
import { Toggle, ToggleGroup } from '@azylman/aerial-ui/toggle';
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
            className="header-settings-popover flex w-[296px] max-w-[calc(100vw-32px)] flex-col"
            aria-label="Display Settings"
            data-prevent-screen-swipe="true"
            initialFocus={openedByKeyboard}
            finalFocus={openedByKeyboard ? anchorRef : false}
          >
            <div className="flex flex-col gap-3 p-[14px] font-sans text-ink [contain:layout_style]">
              <div className="settings-section flex flex-col gap-2.5">
                <div className="settings-section-header flex items-center justify-between gap-2 px-0.5">
                  <span className="settings-section-label font-sans text-xs font-extrabold tracking-wider uppercase text-ink-muted">Theme</span>
                  <Badge tone="neutral" size="sm" className="settings-section-badge" id="settings-theme-status">
                    {themeStatusText}
                  </Badge>
                </div>
                <ToggleGroup
                  variant="segmented"
                  size="touch"
                  className="settings-theme-segment grid w-full grid-cols-3"
                  aria-label="Color Theme"
                  value={[override ?? 'auto']}
                >
                  <Toggle
                    id="settings-theme-day"
                    type="button"
                    value="day"
                    pressed={override === 'day'}
                    className={`settings-theme-option${override === 'day' ? ' active' : ''}`}
                    onClick={() => {
                      onSelectTheme('day');
                    }}
                  >
                    {SUN_ICON}
                    <span>Day</span>
                  </Toggle>
                  <Toggle
                    id="settings-theme-night"
                    type="button"
                    value="night"
                    pressed={override === 'night'}
                    className={`settings-theme-option${override === 'night' ? ' active' : ''}`}
                    onClick={() => {
                      onSelectTheme('night');
                    }}
                  >
                    {MOON_ICON}
                    <span>Night</span>
                  </Toggle>
                  <Toggle
                    id="settings-theme-auto"
                    type="button"
                    value="auto"
                    pressed={override === null}
                    className={`settings-theme-option${override === null ? ' active' : ''}`}
                    onClick={onResetAuto}
                  >
                    {AUTO_ICON}
                    <span>Auto</span>
                  </Toggle>
                </ToggleGroup>
              </div>

              {allowLayoutEdit ? (
                <div className="settings-section settings-section-divider flex flex-col gap-2.5 border-t border-border pt-3">
                  <Card
                    id="header-layout-btn"
                    variant="recessed"
                    padding="xs"
                    interactive
                    className="settings-action-btn w-full flex-row items-center justify-start gap-3"
                    render={
                      <button
                        type="button"
                        aria-label="Edit Layout"
                        onClick={onOpenLayoutEditor}
                      />
                    }
                  >
                    <span className="settings-action-badge inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">{GRID_ICON}</span>
                    <span className="settings-action-copy flex min-w-0 flex-1 flex-col">
                      <span className="settings-action-title font-sans text-sm leading-tight font-extrabold">Edit Layout</span>
                      <span className="settings-action-subtitle text-xs leading-tight font-semibold text-ink-muted">Rearrange &amp; resize widgets</span>
                    </span>
                    {CHEVRON_ICON}
                  </Card>
                </div>
              ) : null}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
