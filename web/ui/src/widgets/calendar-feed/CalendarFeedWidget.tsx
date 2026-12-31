import { Badge } from '@azylman/aerial-ui/badge';
import { Banner } from '@azylman/aerial-ui/banner';
import { Card } from '@azylman/aerial-ui/card';
import { Heading } from '@azylman/aerial-ui/heading';
import { Icon, MaskIcon } from '@azylman/aerial-ui/icon';
import { IconBadge } from '@azylman/aerial-ui/icon-badge';
import { Separator } from '@azylman/aerial-ui/separator';
import { StatusDot } from '@azylman/aerial-ui/status-dot';
import { Text } from '@azylman/aerial-ui/text';
import mapPinUrl from '../../assets/icons/map-pin.svg';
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
        <Banner tone="danger" icon={<Icon name="warning" size={16} className="error-icon" />} className="widget-error-banner mb-1.5 shrink-0">
          Widget Error
        </Banner>
      )}

      <div className="calendar-feed-header flex items-center justify-between pb-3 mb-3.5 border-b border-border shrink-0">
        <div className="calendar-header-title-row flex items-center gap-2.5">
          <div className="calendar-header-icon-box w-auto h-auto rounded-none bg-transparent text-danger flex items-center justify-center shrink-0">
            <Icon name="calendar" size={19} className="calendar-header-icon" />
          </div>
          <Heading level={2} size="lg" className="calendar-header-title m-0">
            {customTitle || 'Upcoming'}
          </Heading>
        </div>

        {activeCalendars.length > 0 && (
          <Badge tone="neutral" size="md" className="calendar-header-chips gap-1.5">
            <div className="calendar-avatar-stack flex items-center mr-0.5">
              {activeCalendars.map((cal, idx) => (
                <StatusDot
                  key={idx}
                  tone="danger"
                  ring
                  {...(cal.color ? { color: cal.color } : {})}
                  aria-label={cal.name}
                  className="calendar-avatar-dot -ml-1 first:ml-0"
                  title={cal.name}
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
        <div className="calendar-feed-container calendar-agenda-container mask-b-from-90% mask-b-to-transparent flex flex-col flex-1 min-h-0 overflow-y-auto gap-2 pr-0 pb-5 touch-pan-y overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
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
                <Separator className="day-divider-line flex-1" />
              </div>
              <Card variant="recessed" padding="none" className="calendar-day-card">
                {group.events.map((ev, evIdx) => {
                  const evId = ev.id || `${ev.title}-${ev.start}-${evIdx}`;
                  const isAllDay = Boolean(ev.all_day || ev.allDay);
                  const calName = ev.calendar_name || ev.calendarName;
                  return (
                    <Card
                      key={evId}
                      variant="recessed"
                      padding="none"
                      interactive
                      render={
                        <button
                          type="button"
                          onClick={() => { handleActivateEvent(ev, evId, isAllDay, group.date); }}
                        />
                      }
                      className="calendar-event-item cf-event-clickable w-full touch-manipulation"
                      data-event-id={ev.id ?? ''}
                      data-event-start={ev.start}
                      data-event-end={ev.end ?? ''}
                      data-event-allday={isAllDay ? 'true' : 'false'}
                    >
                      <span className="flex w-full flex-row items-center gap-3 px-2.5 py-2">
                      <div className="w-13 shrink-0">
                      <Card variant="recessed" padding="none" className="event-time-col w-full items-center justify-center">
                        <div className="flex flex-col items-center justify-center px-1 py-1">
                          {isAllDay ? (
                            <Text as="span" size="xs" weight="bold" tone="danger" align="center" tabular className="event-time-chip event-time-allday">
                              All Day
                            </Text>
                          ) : (
                            <>
                              <Text as="span" size="xs" weight="bold" tone="danger" tabular className="event-time-val">
                                {formatTime('3:04', ev.start, tz)}
                              </Text>
                              <Text as="span" size="xs" weight="bold" tone="muted" uppercase className="event-time-ampm mt-px">
                                {formatTime('PM', ev.start, tz)}
                              </Text>
                            </>
                          )}
                        </div>
                      </Card>
                      </div>
                      <div className="event-details-col flex flex-col overflow-hidden flex-1 min-w-0">
                        <div className="event-title-row flex items-center gap-2 overflow-hidden">
                          <Text
                            as="span"
                            size="sm"
                            weight="bold"
                            truncate
                            className="event-title flex-1 min-w-0"
                            title={ev.title}
                          >
                            {ev.title}
                          </Text>
                        </div>
                        {ev.location && (
                          <div
                            className="event-location-row flex items-center gap-1 whitespace-nowrap overflow-hidden text-ellipsis mt-0.5"
                            title={ev.location}
                          >
                            <span className="inline-flex shrink-0 text-danger">
                              <MaskIcon src={mapPinUrl} size={12} className="event-location-icon" />
                            </span>
                            <Text as="span" size="xs" weight="semibold" tone="muted" truncate className="event-location-text">
                              {ev.location}
                            </Text>
                          </div>
                        )}
                      </div>
                      {calName && (
                        ev.color ? (
                          <span
                            className="event-calendar-pill cf-event-pill-colored inline-flex shrink-0 items-center rounded-full px-2 py-0.5 font-mono text-xs leading-4 font-medium whitespace-nowrap tabular-nums"
                            style={{ '--pill-color': ev.color } as CSSProperties}
                          >
                            <span className="font-bold tracking-normal">{calName}</span>
                          </span>
                        ) : (
                          <Badge
                            size="sm"
                            tone="accent"
                            className="event-calendar-pill whitespace-nowrap shrink-0"
                          >
                            <span className="font-bold tracking-normal">{calName}</span>
                          </Badge>
                        )
                      )}
                      <StatusDot
                        tone="danger"
                        {...(ev.color ? { color: ev.color } : {})}
                        className="event-accent-dot"
                      />
                      </span>
                    </Card>
                  );
                })}
              </Card>
            </div>
          ))}
        </div>
      ) : (
        <div className="calendar-empty flex flex-col items-center justify-center h-full text-center text-ink-muted p-6">
          <IconBadge tone="neutral" size="sm" className="empty-icon mb-2">
            <Icon name="calendar" size={16} />
          </IconBadge>
          <Text as="span" size="base" weight="bold" className="empty-title">
            All clear! Enjoy your day
          </Text>
          <Text as="span" size="sm" weight="semibold" tone="muted" className="empty-subtitle mt-1">
            No upcoming events on your agenda
          </Text>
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
