import { Badge } from '@azylman/aerial-ui/badge';
import { Card } from '@azylman/aerial-ui/card';
import { Icon, MaskIcon } from '@azylman/aerial-ui/icon';
import { Popover } from '@azylman/aerial-ui/popover';
import { Toggle, ToggleGroup } from '@azylman/aerial-ui/toggle';
import type { RefObject } from 'react';
import themeAutoUrl from '../assets/icons/theme-auto.svg';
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

const SUN_ICON = <Icon name="sun" size={17} className="settings-option-icon" />;
const MOON_ICON = <Icon name="moon" size={17} className="settings-option-icon" />;
const AUTO_ICON = <MaskIcon src={themeAutoUrl} size={17} className="settings-option-icon" />;
const GRID_ICON = <Icon name="grid" size={20} strokeWidth={1.9} className="settings-action-icon" />;
const CHEVRON_ICON = (
  <span className="shrink-0 text-ink-muted inline-flex">
    <Icon name="chevron-right" size={18} strokeWidth={2.2} className="settings-action-chevron" />
  </span>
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
            data-motion="reduced"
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
                  size="md"
                  touchTarget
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
                    padding="none"
                    interactive
                    className="settings-action-btn w-full"
                    render={
                      <button
                        type="button"
                        aria-label="Edit Layout"
                        onClick={onOpenLayoutEditor}
                      />
                    }
                  >
                    <span className="flex w-full flex-row items-center justify-start gap-3 px-3 py-2.5">
                      <span className="settings-action-badge inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">{GRID_ICON}</span>
                      <span className="settings-action-copy flex min-w-0 flex-1 flex-col">
                        <span className="settings-action-title font-sans text-sm leading-tight font-extrabold">Edit Layout</span>
                        <span className="settings-action-subtitle text-xs leading-tight font-semibold text-ink-muted">Rearrange &amp; resize widgets</span>
                      </span>
                      {CHEVRON_ICON}
                    </span>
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
