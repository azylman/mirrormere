import { Badge } from '@azylman/aerial-ui/badge';
import { Button } from '@azylman/aerial-ui/button';
import { Icon } from '@azylman/aerial-ui/icon';
import { IconBadge } from '@azylman/aerial-ui/icon-badge';
import { StatusDot } from '@azylman/aerial-ui/status-dot';
import { Text } from '@azylman/aerial-ui/text';
import { detectDaySpecialStatus } from './CalendarWeekBands';
import { formatFullDateLabel, resolveConfiguredSpecialDayLabel, stripMealiePrefix } from './dateUtils';
import type { FamilyEvent, FamilyMember, FamilyMonthViewModel, ViewMode } from './types';

export interface CalendarMonthViewProps {
  activeView: ViewMode;
  monthVM?: FamilyMonthViewModel | undefined;
  members: FamilyMember[];
  onOpenModal: (ev: FamilyEvent, date: string) => void;
  onSelectDay?: (date: string) => void;
  celebrateSpecialDays?: boolean;
  birthdays?: unknown;
  specialDays?: unknown;
}

const SPECIAL_MONTH_CLASS = {
  birthday: ' cf-special-birthday bg-accent-soft',
  holiday: ' cf-special-holiday bg-warn-soft',
} as const;

function buildMonthDayAriaLabel(
  day: { day_of_month: number; is_today: boolean; is_current_month: boolean; events?: FamilyEvent[] | undefined; events_count?: number },
  fullDateLabel: string,
  specialStatus: 'birthday' | 'holiday' | null,
  bdayPillText: string,
): string {
  const specialAriaText =
    specialStatus === 'birthday' ? bdayPillText : specialStatus === 'holiday' ? 'Holiday' : '';
  const eventCount = day.events?.length ?? day.events_count ?? 0;
  return [
    fullDateLabel,
    day.is_today ? 'Today' : '',
    !day.is_current_month ? 'adjacent month' : '',
    specialAriaText,
    eventCount > 0 ? `${eventCount} ${eventCount === 1 ? 'event' : 'events'}` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

function resolveMonthDaySpecial(
  day: { date: string; events?: FamilyEvent[] | undefined; event_title?: string | undefined; special_label?: string | undefined },
  members: FamilyMember[],
  celebrateSpecialDays: boolean,
  birthdays?: unknown,
  specialDays?: unknown,
) {
  if (!celebrateSpecialDays) {
    return { specialStatus: null, specialClass: '', bdayPillText: '' };
  }
  const dayEvents: FamilyEvent[] =
    day.events && day.events.length > 0
      ? day.events
      : day.event_title
      ? [{ id: day.date, title: day.event_title }]
      : [];
  const configuredBdayLabel = resolveConfiguredSpecialDayLabel(day.date, birthdays, specialDays);
  const eventSpecialStatus = detectDaySpecialStatus(dayEvents, members);
  const specialStatus = configuredBdayLabel ? 'birthday' : eventSpecialStatus;
  const bdayPillText = day.special_label
    ? `🎂 ${day.special_label}`
    : configuredBdayLabel || '🎂 Family Bday';
  const specialClass = specialStatus ? SPECIAL_MONTH_CLASS[specialStatus] : '';
  return { specialStatus, specialClass, bdayPillText };
}

export function CalendarMonthView({
  activeView,
  monthVM,
  members,
  onOpenModal,
  onSelectDay,
  celebrateSpecialDays = true,
  birthdays,
  specialDays,
}: CalendarMonthViewProps) {
  return (
    <div
      role="region"
      aria-label={monthVM?.month_label || 'Month calendar'}
      className={`cf-view-panel cf-view-month relative flex-1 min-w-0 min-h-0 flex-col${
        activeView === 'month' ? ' flex' : ' hidden'
      }`}
    >
      {monthVM?.days && members.length > 0 ? (
        <>
          <div className="cf-month-weekdays grid grid-cols-7 gap-1 pb-1 border-b border-border">
            {monthVM.weekday_headers?.map((header) => (
              <Text as="span" key={header} size="xs" weight="bold" tone="muted" align="center" className="cf-weekday-header">
                {header}
              </Text>
            ))}
          </div>

          <div className="cf-month-grid grid grid-cols-7 grid-rows-6 gap-1 flex-1 min-h-0 mt-1">
            {monthVM.days.map((day) => {
              const { specialStatus, specialClass, bdayPillText } = resolveMonthDaySpecial(
                day,
                members,
                celebrateSpecialDays,
                birthdays,
                specialDays,
              );
              const firstEvent = day.events?.[0];
              const isClickable = Boolean(firstEvent || day.event_title);
              const fullDateLabel = formatFullDateLabel(day.date) || `Day ${day.day_of_month}`;
              const dayHeaderAriaLabel = buildMonthDayAriaLabel(
                day,
                fullDateLabel,
                specialStatus,
                bdayPillText,
              );
              const openDayEvent = () => {
                if (firstEvent) {
                  onOpenModal(firstEvent, day.date);
                } else if (day.event_title) {
                  onOpenModal({ id: day.date, title: day.event_title }, day.date);
                }
              };
              return (
                <div
                  key={day.date}
                  className={`cf-month-day flex flex-col min-w-0 min-h-0 overflow-hidden relative rounded-lg border${
                    !day.is_current_month ? ' cf-other-month' : ''
                  }${day.is_today ? ' cf-today z-[var(--ae-z-sticky)] border-accent-border' : ' border-border'}${
                    day.is_weekend ? ' cf-weekend' : ''
                  }${!specialStatus ? (day.is_weekend || !day.is_current_month ? ' bg-surface-muted' : ' bg-surface') : ''}${
                    day.events_count && day.events_count > 0 ? ' cf-has-events' : ''
                  }${specialClass}`}
                  data-date={day.date}
                  data-special-day={specialStatus || undefined}
                  data-event-id={firstEvent?.id}
                  data-clickable={isClickable ? 'true' : undefined}
                >
                  {isClickable && (
                    <Button
                      type="button"
                      variant="ghost"
                      tabIndex={-1}
                      className="cf-month-day-trigger absolute inset-0 h-full w-full"
                      aria-label={`Open ${stripMealiePrefix(firstEvent?.title || day.event_title) || 'event'} on ${fullDateLabel}`}
                      onClick={openDayEvent}
                    />
                  )}
                  <div className="relative flex flex-col min-w-0 min-h-0 px-1 py-1 pointer-events-none">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={dayHeaderAriaLabel}
                      aria-current={day.is_today ? 'date' : undefined}
                      className="cf-month-day-header pointer-events-auto min-w-0 w-full justify-between overflow-hidden"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (day.date) onSelectDay?.(day.date);
                      }}
                    >
                      {day.is_today ? (
                        <Badge tone="accent" className="cf-day-num cf-today-num shrink-0">
                          {day.day_of_month}
                        </Badge>
                      ) : (
                        <Text
                          as="span"
                          size="xs"
                          weight="bold"
                          tone={day.is_current_month ? 'default' : 'muted'}
                          className="cf-day-num shrink-0"
                        >
                          {day.day_of_month}
                        </Text>
                      )}
                      {specialStatus === 'birthday' && (
                        <Badge
                          tone="accent"
                          className="cf-special-pill cf-pill-birthday pointer-events-none min-w-0 overflow-hidden"
                        >
                          <span className="truncate">{bdayPillText}</span>
                        </Badge>
                      )}
                      {specialStatus === 'holiday' && (
                        <Badge
                          tone="warn"
                          className="cf-special-pill cf-pill-holiday pointer-events-none min-w-0 overflow-hidden"
                        >
                          <span className="truncate">✨ Holiday</span>
                        </Badge>
                      )}
                    </Button>

                    {day.dots && day.dots.length > 0 && (
                      <div className="cf-month-dots flex flex-wrap gap-1 items-center mt-0.5">
                        {day.dots.map((dot, dIdx) => {
                          const dotColor = dot.is_shared
                            ? monthVM.shared_color
                            : (dot.color || members[dot.member_index]?.color);
                          const statusDot = (
                            <StatusDot
                              key={dot.pattern === 'outline' ? undefined : dIdx}
                              tone={dot.is_shared ? 'accent' : 'danger'}
                              aria-label={dot.name}
                              {...(dotColor ? { color: dotColor } : {})}
                              className={`cf-month-dot cf-pattern-${dot.pattern || 'solid'} ${
                                dot.is_shared ? 'cf-dot-shared' : `cf-member-${dot.member_index}`
                              }`}
                              title={dot.name}
                            />
                          );
                          if (dot.pattern === 'outline') {
                            return (
                              <span
                                key={dIdx}
                                className="inline-flex rounded-full outline-2 outline-dashed outline-ink outline-offset-1"
                              >
                                {statusDot}
                              </span>
                            );
                          }
                          return statusDot;
                        })}
                      </div>
                    )}

                    {day.event_title ? (
                      day.events && day.events.length > 0 ? (
                        <>
                          {day.events.slice(0, 2).map((ev) => (
                            <Button
                              key={ev.id}
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-label={`${stripMealiePrefix(ev.title)}, ${fullDateLabel}`}
                              className="cf-month-event-title cf-event-clickable pointer-events-auto min-w-0 max-w-full w-full justify-start overflow-hidden"
                              data-event-id={ev.id}
                              title={ev.title}
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenModal(ev, day.date);
                              }}
                            >
                              <Text as="span" size="xs" tone="muted" truncate className="min-w-0">
                                {stripMealiePrefix(ev.title)}
                              </Text>
                            </Button>
                          ))}
                          {day.events.length > 2 && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-label={`View ${day.events.length - 2} more events on ${fullDateLabel}`}
                              className="cf-month-more pointer-events-auto min-w-0 max-w-full w-full justify-start"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (day.date) onSelectDay?.(day.date);
                              }}
                            >
                              <Text as="span" size="xs" tone="muted">
                                +{day.events.length - 2} more
                              </Text>
                            </Button>
                          )}
                        </>
                      ) : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={`${stripMealiePrefix(day.event_title)}, ${fullDateLabel}`}
                          className="cf-month-event-title cf-event-clickable pointer-events-auto min-w-0 max-w-full w-full justify-start overflow-hidden"
                          title={day.event_title}
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenModal({ id: day.date, title: day.event_title ?? '' }, day.date);
                          }}
                        >
                          <Text as="span" size="xs" tone="muted" truncate className="min-w-0">
                            {stripMealiePrefix(day.event_title)}
                          </Text>
                        </Button>
                      )
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <div className="cf-empty cf-month-empty flex flex-col items-center justify-center flex-1 gap-2">
          <IconBadge tone="neutral" size="sm">
            <Icon name="calendar" size={16} />
          </IconBadge>
          <Text as="span" size="sm" tone="muted">No calendar data yet</Text>
        </div>
      )}
    </div>
  );
}
