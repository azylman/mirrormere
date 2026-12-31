import { Badge } from '@azylman/aerial-ui/badge';
import { Banner } from '@azylman/aerial-ui/banner';
import { Card } from '@azylman/aerial-ui/card';
import { StatusDot } from '@azylman/aerial-ui/status-dot';
import {
  useState,
  type CSSProperties,
} from 'react';
import { useDisplayStore } from '../../store';
import { useWidget } from '../../store/hooks';
import type { WidgetComponentProps } from '../registry';
import {
  calendarFeedActiveCalendars,
  calendarFeedDayGroups,
  formatDate,
  formatTime,
  type CalendarFeedEvent,
} from '../format';
import { formatModalDateRange } from '../calendar-grid/dateUtils';
import { LazyCalendarEventModalSlot } from '../calendar-grid/LazyCalendarEventModalSlot';
import { useInactivityReset } from '../calendar-grid/useInactivityReset';
import type { FamilyEvent } from '../calendar-grid/types';

/**
 * Native React widget component for upcoming calendar feed agendas.
 * Ports widgets/calendar-feed/views/widget.html.
 */
export function CalendarFeedWidget({
  id,
}: WidgetComponentProps) {
  const entry = useWidget(id);
  const config = entry.meta?.config;
  const data = entry.data;
  const isError = entry.state === 'error';

  const storeTimezone = useDisplayStore((s) => s.header.timezone);
  const configTimezone =
    typeof config?.timezone === 'string' && config.timezone.trim() !== ''
      ? config.timezone.trim()
      : undefined;
  const tz = configTimezone || storeTimezone || undefined;

  const customTitle =
    typeof config?.title === 'string' && config.title.trim() !== ''
      ? config.title.trim()
      : '';

  const activeCalendars = calendarFeedActiveCalendars(config);
  const isHydrated =
    Array.isArray(data) ||
    (Boolean(data) &&
      typeof data === 'object' &&
      (Array.isArray((data as Record<string, unknown>).events) ||
        Array.isArray((data as Record<string, unknown>).Events)));

  const entryTimestamp = entry.timestamp;
  const groups = (() => {
    if (!isHydrated) return [];
    let refTime: Date | undefined;
    if (entryTimestamp) {
      const parsed = new Date(entryTimestamp);
      if (!isNaN(parsed.getTime())) {
        refTime = parsed;
      }
    }
    return calendarFeedDayGroups(data, refTime, tz);
  })();

  const [activeModalEvent, setActiveModalEvent] = useState<FamilyEvent | null>(
    null
  );
  const [activeModalDateLabel, setActiveModalDateLabel] = useState<string>('');

  const handleInactivityReset = () => {
    setActiveModalEvent(null);
    setActiveModalDateLabel('');
  };

  const { handleUserActivity } = useInactivityReset({
    isInteractive: Boolean(activeModalEvent),
    onReset: handleInactivityReset,
  });

  const closeModal = () => {
    setActiveModalEvent(null);
    setActiveModalDateLabel('');
    handleUserActivity();
  };

  const handleActivateEvent = (
    ev: CalendarFeedEvent,
    evId: string,
    isAllDay: boolean,
    groupDate: string
  ) => {
    const calName = ev.calendar_name || ev.calendarName;
    const familyEvent: FamilyEvent = {
      id: evId,
      title: ev.title,
      all_day: isAllDay,
      location: ev.location ? ev.location : undefined,
      description:
        typeof ev.description === 'string' ? ev.description : undefined,
      color: ev.color ? ev.color : undefined,
      owners: calName ? [calName] : undefined,
      start: !isAllDay
        ? formatTime('3:04 PM', ev.start, tz) || ev.start
        : undefined,
      end:
        !isAllDay && ev.end
          ? formatTime('3:04 PM', ev.end, tz) || ev.end
          : undefined,
    };

    const startDate = groupDate || formatDate('2006-01-02', ev.start, tz);
    const endDate = ev.end
      ? formatDate('2006-01-02', ev.end, tz)
      : undefined;

    setActiveModalEvent(familyEvent);
    setActiveModalDateLabel(formatModalDateRange(startDate, endDate));
    handleUserActivity();
  };

  return (
    <div className="widget-calendar widget-calendar-feed flex flex-col flex-1 min-h-0 w-full h-full relative overflow-hidden p-0 bg-transparent border-0 shadow-none box-border">
      {isError && (
        <Banner tone="danger" size="sm" icon={<span className="error-icon">⚠</span>} className="widget-error-banner mb-[6px] shrink-0">
          Widget Error
        </Banner>
      )}

      <div className="calendar-feed-header flex items-center justify-between pb-3 mb-3.5 border-b border-border shrink-0">
        <div className="calendar-header-title-row flex items-center gap-2.5">
          <div className="calendar-header-icon-box w-auto h-auto rounded-none bg-transparent text-danger flex items-center justify-center shrink-0">
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="calendar-header-icon w-[19px] h-[19px]"
            >
              <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
              <line x1="16" y1="2" x2="16" y2="6" />
              <line x1="8" y1="2" x2="8" y2="6" />
              <line x1="3" y1="10" x2="21" y2="10" />
            </svg>
          </div>
          <h2 className="calendar-header-title text-lg font-[650] text-ink m-0 tracking-tight">
            {customTitle || 'Upcoming'}
          </h2>
        </div>

        {activeCalendars.length > 0 && (
          <Badge tone="neutral" size="md" className="calendar-header-chips gap-1.5">
            <div className="calendar-avatar-stack flex items-center mr-0.5">
              {activeCalendars.map((cal, idx) => (
                <StatusDot
                  key={idx}
                  size="sm"
                  tone="neutral"
                  ring
                  {...(cal.color ? { color: cal.color } : {})}
                  aria-label={cal.name}
                  className="calendar-avatar-dot cf-dot-fill -ml-1 first:ml-0"
                  title={cal.name}
                  style={cal.color ? ({ '--cf-dot-color': cal.color } as CSSProperties) : undefined}
                />
              ))}
            </div>
            <span className="calendar-count-badge text-xs font-bold text-ink">
              {activeCalendars.length}{' '}
              {activeCalendars.length === 1 ? 'Calendar' : 'Calendars'}
            </span>
          </Badge>
        )}
      </div>

      {!isHydrated ? (
        <div className="calendar-loading">
          <span>Loading calendar feed...</span>
        </div>
      ) : groups.length > 0 ? (
        <div className="calendar-feed-container calendar-agenda-container cf-scroll-mask flex flex-col flex-1 min-h-0 overflow-y-auto gap-2 pr-0 pb-[18px] touch-pan-y overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {groups.map((group) => (
            <div className="calendar-day-group flex flex-col gap-1.5" key={group.date}>
              <div className="calendar-day-divider flex items-center gap-2.5 pt-1.5 pb-0.5 mt-1 first:mt-0 first:pt-0">
                <Badge
                  tone={
                    group.rel === 'Today'
                      ? 'danger'
                      : group.rel === 'Tomorrow'
                        ? 'accent'
                        : 'neutral'
                  }
                  size="sm"
                  className={`day-pill-badge whitespace-nowrap shrink-0 ${
                    group.rel === 'Today'
                      ? 'day-pill-today'
                      : group.rel === 'Tomorrow'
                        ? 'day-pill-tomorrow'
                        : 'day-pill-future'
                  }`}
                >
                  <span className="uppercase tracking-wide font-extrabold">
                    {group.rel === 'Today'
                      ? `TODAY • ${formatDate('Jan 2', group.start, tz)}`
                      : group.rel === 'Tomorrow'
                        ? `TOMORROW • ${formatDate('Jan 2', group.start, tz)}`
                        : formatDate('Monday • Jan 2', group.start, tz)}
                  </span>
                </Badge>
                <div className="day-divider-line flex-1 h-px bg-border" />
              </div>
              <Card variant="inset" padding="none" className="calendar-day-card">
                {group.events.map((ev, evIdx) => {
                  const evId = ev.id || `${ev.title}-${ev.start}-${evIdx}`;
                  const isAllDay = Boolean(ev.all_day || ev.allDay);
                  const calName = ev.calendar_name || ev.calendarName;
                  return (
                    <Card
                      key={evId}
                      variant="inset"
                      padding="xs"
                      interactive
                      render={
                        <button
                          type="button"
                          onClick={() => { handleActivateEvent(ev, evId, isAllDay, group.date); }}
                        />
                      }
                      className="calendar-event-item cf-event-clickable flex-row items-center gap-3 w-full touch-manipulation transition-[background-color] duration-150 ease-out active:brightness-125"
                      data-event-id={ev.id ?? ''}
                      data-event-start={ev.start}
                      data-event-end={ev.end ?? ''}
                      data-event-allday={isAllDay ? 'true' : 'false'}
                    >
                      <Card variant="recessed" padding="none" className="event-time-col w-[52px] min-w-[52px] items-center justify-center shrink-0">
                        <div className="flex flex-col items-center justify-center py-[3px]">
                          {isAllDay ? (
                            <span className="event-time-chip event-time-allday text-xs font-extrabold text-danger leading-tight text-center px-1 py-0.5 tabular-nums">
                              All Day
                            </span>
                          ) : (
                            <>
                              <span className="event-time-val text-xs font-black text-danger leading-none tracking-tight tabular-nums">
                                {formatTime('3:04', ev.start, tz)}
                              </span>
                              <span className="event-time-ampm text-xs font-extrabold text-ink-muted uppercase leading-none mt-px">
                                {formatTime('PM', ev.start, tz)}
                              </span>
                            </>
                          )}
                        </div>
                      </Card>
                      <div className="event-details-col flex flex-col overflow-hidden flex-1 min-w-0">
                        <div className="event-title-row flex items-center gap-2 overflow-hidden">
                          <span
                            className="event-title text-sm font-bold text-ink whitespace-nowrap overflow-hidden text-ellipsis flex-1 min-w-0"
                            title={ev.title}
                          >
                            {ev.title}
                          </span>
                        </div>
                        {ev.location && (
                          <div
                            className="event-location-row flex items-center gap-1 text-xs font-semibold text-ink-muted whitespace-nowrap overflow-hidden text-ellipsis mt-0.5"
                            title={ev.location}
                          >
                            <svg
                              width="12"
                              height="12"
                              viewBox="0 0 24 24"
                              fill="none"
                              className="event-location-icon shrink-0 text-danger"
                              aria-hidden="true"
                            >
                              <path
                                d="M12 2C7.8 2 4.5 5.3 4.5 9.5C4.5 14.8 12 22 12 22C12 22 19.5 14.8 19.5 9.5C19.5 5.3 16.2 2 12 2Z"
                                fill="currentColor"
                              />
                              <circle cx="12" cy="9.5" r="3.2" className="fill-surface" />
                            </svg>
                            <span className="event-location-text whitespace-nowrap overflow-hidden text-ellipsis text-ink-muted">
                              {ev.location}
                            </span>
                          </div>
                        )}
                      </div>
                      {calName && (
                        <Badge
                          size="xs"
                          tone={ev.color ? 'neutral' : 'accent'}
                          className={`event-calendar-pill whitespace-nowrap shrink-0${ev.color ? ' cf-event-pill-colored' : ''}`}
                          style={
                            ev.color
                              ? ({ '--pill-color': ev.color } as CSSProperties)
                              : undefined
                          }
                        >
                          <span className="font-bold tracking-normal">{calName}</span>
                        </Badge>
                      )}
                      <StatusDot
                        size="xs"
                        tone={ev.color ? 'neutral' : 'danger'}
                        {...(ev.color ? { color: ev.color } : {})}
                        className={`event-accent-dot${ev.color ? ' cf-dot-fill' : ''}`}
                        style={
                          ev.color
                            ? ({ '--cf-dot-color': ev.color } as CSSProperties)
                            : undefined
                        }
                      />
                    </Card>
                  );
                })}
              </Card>
            </div>
          ))}
        </div>
      ) : (
        <div className="calendar-empty flex flex-col items-center justify-center h-full text-center text-ink-muted p-6">
          <span className="empty-icon text-4xl mb-2">
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
              <line x1="16" y1="2" x2="16" y2="6" />
              <line x1="8" y1="2" x2="8" y2="6" />
              <line x1="3" y1="10" x2="21" y2="10" />
              <path d="m9 16 2 2 4-4" />
            </svg>
          </span>
          <span className="empty-title text-base font-extrabold text-ink">
            All clear! Enjoy your day ✨
          </span>
          <span className="empty-subtitle text-sm font-semibold text-ink-muted mt-1">
            No upcoming events on your agenda
          </span>
        </div>
      )}

      <LazyCalendarEventModalSlot
        event={activeModalEvent}
        dateLabel={activeModalDateLabel}
        onClose={closeModal}
      />
    </div>
  );
}
