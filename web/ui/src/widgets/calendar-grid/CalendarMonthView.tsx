import { Badge } from '@azylman/aerial-ui/badge';
import { Button } from '@azylman/aerial-ui/button';
import { Card } from '@azylman/aerial-ui/card';
import { StatusDot } from '@azylman/aerial-ui/status-dot';
import type { CSSProperties } from 'react';
import { detectDaySpecialStatus } from './CalendarWeekBands';
import { resolveConfiguredSpecialDayLabel, stripMealiePrefix } from './dateUtils';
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
  birthday: ' cf-special-birthday cf-special-wash-birthday',
  holiday: ' cf-special-holiday cf-special-wash-holiday',
} as const;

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

function dotPatternClass(pattern?: string): string {
  if (pattern === 'dots') {
    return 'cf-pattern-dots-surface';
  }
  if (pattern === 'outline') {
    return 'cf-pattern-outline-surface';
  }
  return '';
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
      className={`cf-view-panel cf-view-month relative flex-1 min-h-0 flex-col${
        activeView === 'month' ? ' flex' : ' hidden'
      }`}
    >
      {monthVM?.days && members.length > 0 ? (
        <>
          <div className="cf-month-weekdays grid grid-cols-7 gap-1 pb-1 border-b border-border text-center text-xs font-bold text-ink-muted">
            {monthVM.weekday_headers?.map((header) => (
              <span key={header} className="cf-weekday-header">
                {header}
              </span>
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
              const openDayEvent = () => {
                if (firstEvent) {
                  onOpenModal(firstEvent, day.date);
                } else if (day.event_title) {
                  onOpenModal({ id: day.date, title: day.event_title }, day.date);
                }
              };
              return (
                <Card
                  key={day.date}
                  variant="inset"
                  padding="none"
                  tone={day.is_today ? 'accent' : 'default'}
                  className={`cf-month-day cf-month-day-surface flex flex-col min-w-0 min-h-0 overflow-hidden relative${
                    !day.is_current_month ? ' cf-other-month' : ''
                  }${day.is_today ? ' cf-today z-[2]' : ''}${
                    day.is_weekend ? ' cf-weekend cf-month-day-weekend' : ''
                  }${day.events_count && day.events_count > 0 ? ' cf-has-events' : ''}${specialClass}`}
                  data-date={day.date}
                  data-special-day={specialStatus || undefined}
                  data-event-id={firstEvent?.id}
                  data-clickable={isClickable ? 'true' : undefined}
                >
                  {isClickable && (
                    <Card
                      padding="none"
                      interactive
                      className="cf-month-day-trigger absolute inset-0"
                      render={
                        <button
                          type="button"
                          aria-label={firstEvent?.title || day.event_title || day.date}
                          onClick={openDayEvent}
                        />
                      }
                    />
                  )}
                  <div className={`relative z-[1] flex flex-col min-w-0 min-h-0 px-1 py-[3px] pointer-events-none${!day.is_current_month ? ' opacity-40' : ''}`}>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="cf-month-day-header pointer-events-auto w-full justify-between"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (day.date) onSelectDay?.(day.date);
                      }}
                    >
                      {day.is_today ? (
                        <Badge tone="accent" size="xs" className="cf-day-num cf-today-num">
                          {day.day_of_month}
                        </Badge>
                      ) : (
                        <span className="cf-day-num text-ink text-xs font-bold leading-tight">
                          {day.day_of_month}
                        </span>
                      )}
                      {specialStatus === 'birthday' && (
                        <Badge
                          tone="accent"
                          size="xs"
                          className="cf-special-pill cf-pill-birthday pointer-events-none"
                        >
                          {bdayPillText}
                        </Badge>
                      )}
                      {specialStatus === 'holiday' && (
                        <Badge
                          tone="warn"
                          size="xs"
                          className="cf-special-pill cf-pill-holiday pointer-events-none"
                        >
                          ✨ Holiday
                        </Badge>
                      )}
                    </Button>

                    {day.dots && day.dots.length > 0 && (
                      <div className="cf-month-dots flex flex-wrap gap-[3px] items-center mt-0.5">
                        {day.dots.map((dot, dIdx) => {
                          const dotColor = dot.is_shared
                            ? monthVM.shared_color
                            : (dot.color || members[dot.member_index]?.color);
                          return (
                            <StatusDot
                              key={dIdx}
                              size="xs"
                              {...(dotColor ? { color: dotColor } : {})}
                              className={`cf-month-dot cf-pattern-${dot.pattern || 'solid'} ${dotPatternClass(dot.pattern)} ${
                                dot.is_shared ? 'cf-dot-shared-fill cf-dot-shared' : `cf-dot-fill cf-member-${dot.member_index}`
                              }`}
                              title={dot.name}
                              style={dotColor ? ({ '--cf-dot-color': dotColor } as CSSProperties) : undefined}
                            />
                          );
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
                              size="xs"
                              className="cf-month-event-title cf-event-clickable pointer-events-auto w-full justify-start overflow-hidden"
                              data-event-id={ev.id}
                              title={ev.title}
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenModal(ev, day.date);
                              }}
                            >
                              <span className="min-w-0 truncate text-xs text-ink-muted leading-tight">
                                {stripMealiePrefix(ev.title)}
                              </span>
                            </Button>
                          ))}
                          {day.events.length > 2 && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              className="cf-month-more pointer-events-auto w-full justify-start"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (day.date) onSelectDay?.(day.date);
                              }}
                            >
                              <span className="text-xs text-ink-muted leading-none">
                                +{day.events.length - 2} more
                              </span>
                            </Button>
                          )}
                        </>
                      ) : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          className="cf-month-event-title cf-event-clickable pointer-events-auto w-full justify-start overflow-hidden"
                          title={day.event_title}
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenModal({ id: day.date, title: day.event_title ?? '' }, day.date);
                          }}
                        >
                          <span className="min-w-0 truncate text-xs text-ink-muted leading-tight">
                            {stripMealiePrefix(day.event_title)}
                          </span>
                        </Button>
                      )
                    ) : null}
                  </div>
                </Card>
              );
            })}
          </div>
        </>
      ) : (
        <div className="cf-empty cf-month-empty flex items-center justify-center flex-1 text-ink-muted text-sm">
          <span>No calendar data yet</span>
        </div>
      )}
    </div>
  );
}
