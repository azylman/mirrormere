import { Badge } from '@azylman/aerial-ui/badge';
import { Button } from '@azylman/aerial-ui/button';
import { Card } from '@azylman/aerial-ui/card';
import { Heading } from '@azylman/aerial-ui/heading';
import { Icon } from '@azylman/aerial-ui/icon';
import { StatusDot } from '@azylman/aerial-ui/status-dot';
import { Tabs } from '@azylman/aerial-ui/tabs';
import { Text } from '@azylman/aerial-ui/text';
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
    <div className="cf-header flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1.5 min-w-0 w-full pb-1.5 mb-1.5 border-b border-border">
      <div className="cf-header-left flex flex-wrap items-center gap-1 min-w-0">
        <Text as="span" tone="accent" className="cf-title-badge inline-flex items-center justify-center shrink-0">
          <Icon name="calendar" size={18} />
        </Text>

        <Heading level={2} size="md" truncate className="cf-title min-w-0">
          {customTitle}
        </Heading>

        <Card
          variant="recessed"
          padding="none"
          className="cf-date-row cf-date-pill inline-flex flex-row items-center gap-0.5 min-w-0 max-w-full shrink-0 overflow-visible"
        >
          <Button
            type="button"
            variant="ghost"
            size="sm"
            iconOnly
            touchTarget
            className="cf-nav-btn cf-prev-btn"
            aria-label="Previous date range"
            title="Previous"
            onClick={onPrev}
          >
            <Icon name="chevron-left" size={13} />
          </Button>
          <div className="cf-subtitle flex items-center px-0.5 whitespace-nowrap">
            <Text
              as="span"
              size="xs"
              weight="bold"
              className={`cf-range-label cf-label-5day${
                activeView === '5day' ? '' : ' hidden'
              }`}
            >
              {rangeLabel5Day ?? rangeLabelWeek}
            </Text>
            <Text
              as="span"
              size="xs"
              weight="bold"
              className={`cf-range-label cf-label-week${
                activeView === 'week' ? '' : ' hidden'
              }`}
            >
              {rangeLabelWeek}
            </Text>
            <Text
              as="span"
              size="xs"
              weight="bold"
              className={`cf-range-label cf-label-month${
                activeView === 'month' ? '' : ' hidden'
              }`}
            >
              {rangeLabelMonth}
            </Text>
            <Text
              as="span"
              size="xs"
              weight="bold"
              className={`cf-range-label cf-label-day${
                activeView === 'day' ? '' : ' hidden'
              }`}
            >
              {rangeLabelDay}
            </Text>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            iconOnly
            touchTarget
            className="cf-nav-btn cf-next-btn"
            aria-label="Next date range"
            title="Next"
            onClick={onNext}
          >
            <Icon name="chevron-right" size={13} />
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            touchTarget
            aria-label="Return to today"
            className={`cf-today-badge ml-1${pageOffset !== 0 ? '' : ' hidden'}`}
            title="Return to today"
            onClick={onResetDate}
          >
            TODAY
          </Button>
        </Card>

        {syncMessage && (
          <Badge
            tone="accent"
            className="cf-sync-indicator"
            role="status"
            aria-live="polite"
          >
            {syncMessage}
          </Badge>
        )}
      </div>

      <div className="cf-header-right flex flex-wrap items-center gap-1 ml-auto min-w-0 max-w-full">
        {members.length > 0 && (
          <div role="group" aria-label="Filter by family member" className="cf-legend flex items-center gap-0.5 flex-wrap min-w-0">
            {members.map((m, i) => {
              const isSelected = selectedMember === m.name;
              const isDimmed = Boolean(selectedMember && selectedMember !== m.name);
              return (
                <Toggle
                  type="button"
                  key={m.name || i}
                  variant="segmented"
                  size="sm"
                  touchTarget
                  data-member={m.name}
                  aria-label={m.name ? `Filter by ${m.name}` : 'Filter by family member'}
                  pressed={isSelected}
                  onPressedChange={() => onSelectMember?.(m.name)}
                  className={`cf-member-chip cf-pattern-${m.pattern || 'solid'}${
                    isSelected ? ' active' : ''
                  }${isDimmed ? ' dimmed' : ''}`}
                  title={m.name}
                >
                  <span className={`inline-flex items-center gap-1.5${isDimmed ? ' opacity-50' : ''}`}>
                    <StatusDot
                      className="cf-member-dot"
                      color={m.color}
                    />
                    <Text as="span" size="xs" weight="bold" className="cf-member-name">
                      {m.name}
                    </Text>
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
