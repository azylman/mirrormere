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
  birthday: ' cf-special-birthday border-t-0 shadow-none bg-gradient-to-b from-accent/10 via-accent/[0.015] via-45% to-transparent',
  holiday: ' cf-special-holiday border-t-0 shadow-none bg-gradient-to-b from-warn/10 via-warn/[0.015] via-45% to-transparent',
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
    return 'bg-[radial-gradient(rgb(var(--ae-dark-ink-rgb)/0.25)_1.5px,rgb(var(--ae-dark-ink-rgb)/0)_1.5px)] bg-[length:6px_6px]';
  }
  if (pattern === 'outline') {
    return 'border-2 border-dashed border-[rgb(var(--ae-dark-ink-rgb)/0.7)] shadow-[inset_0_0_0_1px_rgb(var(--ae-dark-canvas-rgb)/0.4)]';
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
          <div className="cf-month-weekdays grid grid-cols-7 gap-1 pb-1 border-b border-ink/[0.08] dark:border-border text-center text-[0.70rem] font-bold text-ink-muted">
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
              const isClickable = Boolean((day.events && day.events.length > 0) || day.event_title);
              return (
              <div
                key={day.date}
                className={`cf-month-day flex flex-col min-w-0 min-h-0 px-1 py-[3px] rounded-md bg-[rgb(var(--ae-dark-ink-rgb)/0.04)] border border-[rgb(var(--ae-dark-ink-rgb)/0.05)] overflow-hidden relative${
                  !day.is_current_month ? ' cf-other-month opacity-[0.38]' : ''
                }${day.is_today ? ' cf-today outline outline-1 outline-accent z-[2]' : ''}${
                  day.is_weekend ? ' cf-weekend bg-[rgb(var(--ae-dark-ink-rgb)/0.02)]' : ''
                }${day.events_count && day.events_count > 0 ? ' cf-has-events' : ''}${
                  isClickable ? ' cursor-pointer' : ''
                }${specialClass}`}
                data-date={day.date}
                data-special-day={specialStatus || undefined}
                data-event-id={day.events?.[0]?.id}
                data-clickable={isClickable ? 'true' : undefined}
                onClick={() => {
                  const firstEvent = day.events?.[0];
                  if (firstEvent) {
                    onOpenModal(firstEvent, day.date);
                  } else if (day.event_title) {
                    onOpenModal({ id: day.date, title: day.event_title }, day.date);
                  }
                }}
              >
                <div
                  className="cf-month-day-header flex items-center justify-between text-[0.68rem] font-bold leading-[1.2] cursor-pointer"
                  role="button"
                  tabIndex={0}
                  {...daySelectHandlers(day.date, onSelectDay)}
                >
                  <span
                    className={`cf-day-num${
                      day.is_today
                        ? ' cf-today-num bg-accent-solid text-accent-fg rounded-full w-4 h-4 inline-flex items-center justify-center text-[0.60rem] font-extrabold'
                        : ' text-ink'
                    }`}
                  >
                    {day.day_of_month}
                  </span>
                  {specialStatus === 'birthday' && (
                    <span className="cf-special-pill cf-pill-birthday inline-flex items-center justify-center gap-[3px] text-[0.55rem] font-semibold px-1.5 py-px rounded-full leading-[1.15] whitespace-nowrap tracking-[0.01em] mt-0.5 pointer-events-none box-border bg-accent-soft text-accent border-0">
                      {bdayPillText}
                    </span>
                  )}
                  {specialStatus === 'holiday' && (
                    <span className="cf-special-pill cf-pill-holiday inline-flex items-center justify-center gap-[3px] text-[0.55rem] font-semibold px-1.5 py-px rounded-full leading-[1.15] whitespace-nowrap tracking-[0.01em] mt-0.5 pointer-events-none box-border bg-warn-soft text-warn border-0">
                      ✨ Holiday
                    </span>
                  )}
                </div>

                {day.dots && day.dots.length > 0 && (
                  <div className="cf-month-dots flex flex-wrap gap-[3px] items-center mt-0.5">
                    {day.dots.map((dot, dIdx) => {
                      const dotColor = dot.is_shared
                        ? 'var(--cf-shared, var(--ae-accent))'
                        : `var(--cf-member-${dot.member_index}, ${dot.color})`;
                      return (
                        <span
                          key={dIdx}
                          className={`cf-month-dot cf-pattern-${dot.pattern || 'solid'} ${dotPatternClass(dot.pattern)} inline-block w-1.5 h-1.5 rounded-full shrink-0 bg-[var(--cf-dot-color)]${
                            dot.is_shared ? ' cf-dot-shared' : ` cf-member-${dot.member_index}`
                          }`}
                          title={dot.name}
                          style={{ '--cf-dot-color': dotColor } as CSSProperties}
                        />
                      );
                    })}
                  </div>
                )}

                {day.event_title ? (
                  day.events && day.events.length > 0 ? (
                    <>
                      {day.events.slice(0, 2).map((ev) => (
                        <div
                          key={ev.id}
                          className="cf-month-event-title cf-event-clickable text-[0.60rem] text-ink-muted overflow-hidden text-ellipsis whitespace-nowrap mt-0.5 leading-[1.2] cursor-pointer touch-manipulation active:brightness-125"
                          data-event-id={ev.id}
                          title={ev.title}
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenModal(ev, day.date);
                          }}
                        >
                          {stripMealiePrefix(ev.title)}
                        </div>
                      ))}
                      {day.events.length > 2 && (
                        <div
                          className="cf-month-more text-[0.55rem] text-ink-muted leading-[1.1] mt-px cursor-pointer"
                          role="button"
                          tabIndex={0}
                          {...daySelectHandlers(day.date, onSelectDay)}
                        >
                          +{day.events.length - 2} more
                        </div>
                      )}
                    </>
                  ) : (
                    <div
                      className="cf-month-event-title cf-event-clickable text-[0.60rem] text-ink-muted overflow-hidden text-ellipsis whitespace-nowrap mt-0.5 leading-[1.2] cursor-pointer touch-manipulation active:brightness-125"
                      title={day.event_title}
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenModal({ id: day.date, title: day.event_title ?? '' }, day.date);
                      }}
                    >
                      {stripMealiePrefix(day.event_title)}
                    </div>
                  )
                ) : null}
              </div>
            );
          })}
          </div>
        </>
      ) : (
        <div className="cf-empty cf-month-empty flex items-center justify-center flex-1 text-ink-muted text-[0.9rem]">
          <span>No calendar data yet</span>
        </div>
      )}
    </div>
  );
}

function daySelectHandlers(date: string | undefined, onSelectDay?: (date: string) => void) {
  const select = () => {
    if (date) onSelectDay?.(date);
  };
  return {
    onClick: (e: React.MouseEvent) => {
      e.stopPropagation();
      select();
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        select();
      }
    },
  };
}
