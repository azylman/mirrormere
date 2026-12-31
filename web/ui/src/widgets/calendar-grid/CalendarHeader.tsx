import { Badge } from '@azylman/aerial-ui/badge';
import { Button } from '@azylman/aerial-ui/button';
import { Card } from '@azylman/aerial-ui/card';
import { IconButton } from '@azylman/aerial-ui/icon-button';
import { StatusDot } from '@azylman/aerial-ui/status-dot';
import { Tabs } from '@azylman/aerial-ui/tabs';
import { Toggle } from '@azylman/aerial-ui/toggle';
import type { FamilyMember, ViewMode } from './types';

export interface CalendarHeaderProps {
  customTitle: string;
  activeView: ViewMode;
  pageOffset: number;
  rangeLabelWeek: string;
  rangeLabel5Day?: string;
  rangeLabelMonth: string;
  rangeLabelDay: string;
  syncMessage: string | null;
  members: FamilyMember[];
  selectedMember?: string | null;
  onSelectMember?: (name: string) => void;
  onPrev: () => void;
  onNext: () => void;
  onResetDate: () => void;
  onViewSwitch: (view: ViewMode) => void;
}

const VIEW_TABS: readonly { view: ViewMode; label: string }[] = [
  { view: '5day', label: '5-Day' },
  { view: 'week', label: 'Week' },
  { view: 'month', label: 'Month' },
];

// @azylman/aerial-ui Button does not expose a touchTarget prop in 0.1.47.
const BUTTON_TOUCH_TARGET_CLS = 'mm-touch-target-hit';

export function CalendarHeader({
  customTitle,
  activeView,
  pageOffset,
  rangeLabelWeek,
  rangeLabel5Day,
  rangeLabelMonth,
  rangeLabelDay,
  syncMessage,
  members,
  selectedMember,
  onSelectMember,
  onPrev,
  onNext,
  onResetDate,
  onViewSwitch,
}: CalendarHeaderProps) {
  return (
    <div className="cf-header flex flex-wrap items-center justify-between gap-x-2 gap-y-2 w-full pb-2 mb-2 border-b border-border">
      <div className="cf-header-left flex flex-wrap items-center gap-1.5 min-w-0">
        <div className="cf-title-badge bg-transparent border-0 shadow-none w-auto h-auto p-0 rounded-lg text-accent flex items-center justify-center shrink-0">
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
            <line x1="16" y1="2" x2="16" y2="6" />
            <line x1="8" y1="2" x2="8" y2="6" />
            <line x1="3" y1="10" x2="21" y2="10" />
          </svg>
        </div>

        <h2 className="cf-title m-0 text-lg font-[650] tracking-tight text-ink leading-none shrink-0">
          {customTitle}
        </h2>

        <Card
          variant="inset"
          padding="none"
          className="cf-date-row cf-date-pill inline-flex flex-row items-center gap-0.5 shrink-0 overflow-visible"
        >
          <IconButton
            type="button"
            variant="ghost"
            size="xs"
            touchTarget
            className="cf-nav-btn cf-prev-btn"
            aria-label="Previous date range"
            title="Previous"
            onClick={onPrev}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </IconButton>
          <div className="cf-subtitle flex items-center px-1 text-sm font-bold text-ink whitespace-nowrap">
            <span
              className={`cf-range-label cf-label-5day font-bold${
                activeView === '5day' ? '' : ' hidden'
              }`}
            >
              {rangeLabel5Day ?? rangeLabelWeek}
            </span>
            <span
              className={`cf-range-label cf-label-week font-bold${
                activeView === 'week' ? '' : ' hidden'
              }`}
            >
              {rangeLabelWeek}
            </span>
            <span
              className={`cf-range-label cf-label-month font-bold${
                activeView === 'month' ? '' : ' hidden'
              }`}
            >
              {rangeLabelMonth}
            </span>
            <span
              className={`cf-range-label cf-label-day font-bold${
                activeView === 'day' ? '' : ' hidden'
              }`}
            >
              {rangeLabelDay}
            </span>
          </div>
          <IconButton
            type="button"
            variant="ghost"
            size="xs"
            touchTarget
            className="cf-nav-btn cf-next-btn"
            aria-label="Next date range"
            title="Next"
            onClick={onNext}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </IconButton>
          <Button
            type="button"
            variant="primary"
            size="xs"
            className={`cf-today-badge ml-1 ${BUTTON_TOUCH_TARGET_CLS}${pageOffset !== 0 ? '' : ' hidden'}`}
            title="Return to today"
            onClick={onResetDate}
          >
            TODAY
          </Button>
        </Card>

        {syncMessage && (
          <Badge
            tone="accent"
            size="xs"
            className="cf-sync-indicator"
            role="status"
            aria-live="polite"
          >
            {syncMessage}
          </Badge>
        )}
      </div>

      <div className="cf-header-right flex flex-wrap items-center gap-2 ml-auto shrink-0">
        {members.length > 0 && (
          <div className="cf-legend flex items-center gap-1 flex-wrap">
            {members.map((m, i) => {
              const isSelected = selectedMember === m.name;
              const isDimmed = Boolean(selectedMember && selectedMember !== m.name);
              return (
                <Toggle
                  type="button"
                  key={m.name || i}
                  variant="ghost"
                  size="xs"
                  touchTarget
                  data-member={m.name}
                  pressed={isSelected}
                  onClick={() => onSelectMember?.(m.name)}
                  className={`cf-member-chip cf-pattern-${m.pattern || 'solid'}${
                    isSelected ? ' active' : ''
                  }${isDimmed ? ' dimmed' : ''}`}
                  title={m.name}
                >
                  <span className={`inline-flex items-center gap-[5px]${isDimmed ? ' opacity-45' : ' opacity-100'}`}>
                    <StatusDot
                      className="cf-member-dot"
                      size="xs"
                      color={m.color}
                    />
                    <span className="cf-member-name text-xs font-bold text-ink leading-none">
                      {m.name}
                    </span>
                  </span>
                </Toggle>
              );
            })}
          </div>
        )}

        <Tabs.Root
          value={activeView}
          size="sm"
          onValueChange={(value: unknown) => {
            if (value === '5day' || value === 'week' || value === 'month' || value === 'day') {
              onViewSwitch(value);
            }
          }}
        >
          <Tabs.List
            className="cf-view-switcher"
            aria-label="Calendar view"
            activateOnFocus
          >
            <Tabs.Indicator />
            {VIEW_TABS.map(({ view, label }) => (
              <Tabs.Tab
                key={view}
                value={view}
                className={`cf-view-btn${activeView === view ? ' active' : ' cf-view-btn-idle'}`}
                data-view={view}
              >
                {label}
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs.Root>
      </div>
    </div>
  );
}
