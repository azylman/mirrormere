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
  const specialClass =
    specialStatus === 'birthday'
      ? ' cf-special-birthday'
      : specialStatus === 'holiday'
      ? ' cf-special-holiday'
      : '';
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
      className="cf-view-panel cf-view-month"
      style={{ display: activeView === 'month' ? 'flex' : 'none' }}
    >
      {monthVM?.days && members.length > 0 ? (
        <>
          <div className="cf-month-weekdays">
            {monthVM.weekday_headers?.map((header) => (
              <span key={header} className="cf-weekday-header">
                {header}
              </span>
            ))}
          </div>

          <div className="cf-month-grid">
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
                className={`cf-month-day${!day.is_current_month ? ' cf-other-month' : ''}${
                  day.is_today ? ' cf-today' : ''
                }${day.is_weekend ? ' cf-weekend' : ''}${
                  day.events_count && day.events_count > 0 ? ' cf-has-events' : ''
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
                  className="cf-month-day-header"
                  role="button"
                  tabIndex={0}
                  {...daySelectHandlers(day.date, onSelectDay)}
                >
                  <span className={`cf-day-num${day.is_today ? ' cf-today-num' : ''}`}>
                    {day.day_of_month}
                  </span>
                  {specialStatus === 'birthday' && (
                    <span className="cf-special-pill cf-pill-birthday">{bdayPillText}</span>
                  )}
                  {specialStatus === 'holiday' && (
                    <span className="cf-special-pill cf-pill-holiday">✨ Holiday</span>
                  )}
                </div>

                {day.dots && day.dots.length > 0 && (
                  <div className="cf-month-dots">
                    {day.dots.map((dot, dIdx) => (
                      <span
                        key={dIdx}
                        className={`cf-month-dot cf-pattern-${dot.pattern || 'solid'}${
                          dot.is_shared ? ' cf-dot-shared' : ` cf-member-${dot.member_index}`
                        }`}
                        title={dot.name}
                        style={{
                          background: dot.is_shared
                            ? 'var(--mm-cf-shared, #3D405B)'
                            : `var(--mm-member-${dot.member_index}, ${dot.color})`,
                        }}
                      />
                    ))}
                  </div>
                )}

                {day.event_title ? (
                  day.events && day.events.length > 0 ? (
                    <>
                      {day.events.slice(0, 2).map((ev) => (
                        <div
                          key={ev.id}
                          className="cf-month-event-title cf-event-clickable"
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
                          className="cf-month-more"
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
                      className="cf-month-event-title cf-event-clickable"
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
        <div className="cf-empty cf-month-empty">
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
