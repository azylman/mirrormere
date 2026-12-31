import { Badge } from '@azylman/aerial-ui/badge';
import { Card } from '@azylman/aerial-ui/card';
import { Icon } from '@azylman/aerial-ui/icon';
import { IconBadge } from '@azylman/aerial-ui/icon-badge';
import { Text } from '@azylman/aerial-ui/text';
import { StatusDot } from '@azylman/aerial-ui/status-dot';
import { useEffect, useRef, useState } from 'react';
import { useIsCurrentPane } from '../../carousel/PaneContext';
import { useDocumentVisible } from '../../lifecycle/visibility';
import { useDisplayStore } from '../../store';
import {
  CalendarAllDayBand,
  CalendarDayEventCard,
  CalendarEdgeEventsBand,
  CalendarTimelineAxis,
  CalendarWeekMealRow,
  detectDaySpecialStatus,
} from './CalendarWeekBands';
import { computeNowIndicatorPct, resolveConfiguredSpecialDayLabel } from './dateUtils';
import type {
  CollapsedHoursGap,
  FamilyDay,
  FamilyEvent,
  FamilyMember,
  FamilySpanEvent,
  FamilyViewModel,
  ViewMode,
} from './types';

function inferTimeFormat(weekVM?: FamilyViewModel): string | undefined {
  if (weekVM?.time_format) return weekVM.time_format;
  if (
    weekVM?.timeline_markers?.some((m) => /\d[ap]m?$/i.test(m.label)) ||
    weekVM?.hour_markers?.some((m) => /\d[ap]m?$/i.test(m))
  ) {
    return '12h';
  }
  return undefined;
}

export interface CalendarWeekViewProps {
  activeView: ViewMode;
  weekVM?: FamilyViewModel | undefined;
  daysToRender: FamilyDay[];
  visibleAllDayEvents: FamilySpanEvent[];
  members: FamilyMember[];
  currentDateISO: string;
  onOpenModal: (ev: FamilyEvent, startDate?: string, endDate?: string) => void;
  onSelectDay?: (date: string) => void;
  celebrateSpecialDays?: boolean;
  eventFlair?: boolean;
  birthdays?: unknown;
  specialDays?: unknown;
}

export const NOW_INDICATOR_INTERVAL_MS = 300_000;

function CalendarNowIndicator({
  activeView,
  weekVM,
}: {
  activeView: ViewMode;
  weekVM?: FamilyViewModel | undefined;
}) {
  const tz = useDisplayStore((s) => s.header.timezone);
  const isDocVisible = useDocumentVisible();
  const isPaneActive = useIsCurrentPane();
  const [now, setNow] = useState(() => new Date());
  const lastUpdateRef = useRef(now.getTime());
  const isTimerActive = activeView !== 'month' && isDocVisible && isPaneActive;

  useEffect(() => {
    if (!isTimerActive) return;
    const remaining = Math.max(0, NOW_INDICATOR_INTERVAL_MS - (Date.now() - lastUpdateRef.current));
    let intervalTimer: ReturnType<typeof setInterval> | null = null;
    const tick = () => {
      lastUpdateRef.current = Date.now();
      setNow(new Date());
    };
    const syncTimer = setTimeout(() => {
      tick();
      intervalTimer = setInterval(tick, NOW_INDICATOR_INTERVAL_MS);
    }, remaining);
    return () => {
      clearTimeout(syncTimer);
      if (intervalTimer !== null) clearInterval(intervalTimer);
    };
  }, [isTimerActive]);

  const nowPct = computeNowIndicatorPct(weekVM, now, tz || undefined);
  if (nowPct === null) return null;

  return (
    <div
      className="cf-now-indicator absolute left-0 right-0 h-0.5 bg-danger z-15 pointer-events-none"
      aria-hidden="true"
      data-now-pct={nowPct.toFixed(1)}
      style={{ top: `${nowPct.toFixed(2)}%` }}
    >
      <StatusDot tone="danger" className="cf-now-dot absolute -left-1 -top-1" />
    </div>
  );
}

const SPECIAL_WASH_CLASS = {
  birthday: ' cf-special-birthday border-t-0 shadow-none',
  holiday: ' cf-special-holiday border-t-0 shadow-none',
} as const;

function resolveWeekDaySurfaceClass(isToday: boolean, specialStatus: 'birthday' | 'holiday' | null): string {
  const specialBgClass =
    specialStatus === 'birthday'
      ? ' bg-accent-soft'
      : specialStatus === 'holiday'
        ? ' bg-warn-soft'
        : '';
  if (isToday) {
    return `cf-today${specialBgClass || ' bg-accent-soft'} rounded-xl border-l-0`;
  }
  return `border-border border-l first:border-l-0${specialBgClass || ' bg-transparent'} rounded-none`;
}

export function CalendarWeekView({
  activeView,
  weekVM,
  daysToRender,
  visibleAllDayEvents,
  members,
  currentDateISO,
  onOpenModal,
  onSelectDay,
  celebrateSpecialDays = true,
  eventFlair = true,
  birthdays,
  specialDays,
}: CalendarWeekViewProps) {
  const hasTimelineMarkers = Boolean(
    weekVM?.timeline_markers?.length || weekVM?.hour_markers?.length
  );
  const inferredTimeFormat = inferTimeFormat(weekVM);
  const marginLeftClass = hasTimelineMarkers ? 'ml-13' : undefined;
  const weekGridColClass = hasTimelineMarkers ? 'col-start-2' : 'col-start-1';
  const collapsedGaps: CollapsedHoursGap[] = weekVM?.collapsed_gaps ?? [];
  const canSelectDay = activeView === 'week' || activeView === '5day';

  return (
    <div
      className={`cf-view-panel cf-view-week relative flex-1 min-h-0 flex-col${
        activeView !== 'month' ? ' flex' : ' hidden'
      }`}
    >
      {daysToRender.length > 0 && members.length > 0 ? (
        <>
          <CalendarAllDayBand
            activeView={activeView} weekVM={weekVM} daysToRender={daysToRender}
            visibleAllDayEvents={visibleAllDayEvents} currentDateISO={currentDateISO}
            marginLeftClass={marginLeftClass} onOpenModal={onOpenModal} eventFlair={eventFlair}
          />
          <CalendarEdgeEventsBand
            edge="early" daysToRender={daysToRender} inferredTimeFormat={inferredTimeFormat}
            marginLeftClass={marginLeftClass} onOpenModal={onOpenModal}
          />
          <div
            className="cf-week-body grid flex-1 min-h-0 gap-x-1 relative"
            style={{
              gridTemplateColumns: hasTimelineMarkers ? '3rem minmax(0, 1fr)' : 'minmax(0, 1fr)',
              gridTemplateRows: 'auto minmax(0, 1fr)',
            }}
          >
            {hasTimelineMarkers ? <CalendarTimelineAxis weekVM={weekVM} timeFormat={inferredTimeFormat} /> : null}
            <div
              className={`cf-week-grid row-start-1 row-span-2 ${weekGridColClass} grid grid-rows-subgrid gap-x-1 min-h-0`}
              style={{ gridTemplateColumns: `repeat(${daysToRender.length}, minmax(0, 1fr))` }}
            >
              {daysToRender.map((day) => {
                const dayAllEvents: FamilyEvent[] = [
                  ...(day.all_day || []),
                  ...(day.events || []),
                  ...(day.early_events || []),
                  ...(day.late_events || []),
                  ...(day.meals || []),
                  ...(visibleAllDayEvents.filter((s) => {
                    if (s.start && s.end && day.date) {
                      const sStart = s.start.slice(0, 10);
                      const sEnd = s.end.slice(0, 10);
                      return day.date >= sStart && day.date <= sEnd;
                    }
                    return false;
                  })),
                ];
                const configuredBdayLabel =
                  celebrateSpecialDays
                    ? resolveConfiguredSpecialDayLabel(day.date, birthdays, specialDays)
                    : null;
                const eventSpecialStatus =
                  celebrateSpecialDays
                    ? detectDaySpecialStatus(dayAllEvents, members)
                    : null;
                const specialStatus = configuredBdayLabel ? 'birthday' : eventSpecialStatus;
                const bdayPillText = day.special_label
                  ? `🎂 ${day.special_label}`
                  : configuredBdayLabel || '🎂 Family Bday';
                const specialClass = specialStatus ? SPECIAL_WASH_CLASS[specialStatus] : '';
                const daySurfaceClass = resolveWeekDaySurfaceClass(day.is_today, specialStatus);

                return (
                  <div
                    key={day.date}
                    className={`cf-day row-start-1 row-span-2 grid grid-cols-[minmax(0,1fr)] grid-rows-subgrid min-w-0 min-h-0 px-0.5 py-1 border-0 shadow-none overflow-hidden relative ${daySurfaceClass}${
                      day.is_weekend ? ' cf-weekend' : ''
                    }${specialClass}`}
                    data-date={day.date}
                    data-special-day={specialStatus || undefined}
                  >
                    {canSelectDay ? (
                      <Card
                        padding="none"
                        interactive
                        variant="recessed"
                        className={`cf-day-header relative z-2 box-border w-full text-center shrink-0${
                          day.is_today ? ' cf-day-header-today' : ''
                        }`}
                        render={
                          <button
                            type="button"
                            onClick={() => { if (day.date) onSelectDay?.(day.date); }}
                          />
                        }
                      >
                        <div className="flex min-h-[44px] w-full flex-col items-center pb-1.5">
                          <div
                            className={`cf-day-weekday text-xs font-extrabold uppercase tracking-wide${
                              day.is_today ? ' text-accent' : ' text-ink-muted'
                            }`}
                          >
                            {day.is_today ? 'Today' : day.weekday_abbr || ''}
                          </div>
                          <div
                            className={`cf-day-num text-lg font-black leading-none${
                              day.is_today ? ' text-accent' : ' text-ink'
                            }`}
                          >
                            {day.day_of_month}
                          </div>
                          {specialStatus === 'birthday' && (
                            <Badge tone="accent" size="sm" className="cf-special-pill cf-pill-birthday mt-0.5 pointer-events-none">
                              {bdayPillText}
                            </Badge>
                          )}
                          {specialStatus === 'holiday' && (
                            <Badge tone="warn" size="sm" className="cf-special-pill cf-pill-holiday mt-0.5 pointer-events-none">
                              ✨ Holiday
                            </Badge>
                          )}
                        </div>
                      </Card>
                    ) : (
                      <div
                        className={`cf-day-header min-h-[44px] h-auto relative z-2 box-border text-center pb-1.5 shrink-0 bg-transparent border-b${
                          day.is_today
                            ? ' border-accent-border rounded-none'
                            : ' border-border'
                        }`}
                      >
                        <div
                          className={`cf-day-weekday text-xs font-extrabold uppercase tracking-wide${
                            day.is_today ? ' text-accent' : ' text-ink-muted'
                          }`}
                        >
                          {day.is_today ? 'Today' : day.weekday_abbr || ''}
                        </div>
                        <div
                          className={`cf-day-num text-lg font-black leading-none${
                            day.is_today ? ' text-accent' : ' text-ink'
                          }`}
                        >
                          {day.day_of_month}
                        </div>
                        {specialStatus === 'birthday' && (
                          <Badge tone="accent" size="sm" className="cf-special-pill cf-pill-birthday mt-0.5 pointer-events-none">
                            {bdayPillText}
                          </Badge>
                        )}
                        {specialStatus === 'holiday' && (
                          <Badge tone="warn" size="sm" className="cf-special-pill cf-pill-holiday mt-0.5 pointer-events-none">
                            ✨ Holiday
                          </Badge>
                        )}
                      </div>
                    )}

                    <div className="cf-day-canvas relative min-h-0 mt-1.5">
                      {collapsedGaps.map((gap, gapIdx) => (
                        <div
                          key={`${gap.start_hour}-${gap.end_hour}-${gapIdx}`}
                          className="cf-collapsed-gap absolute left-0 right-0 bg-surface-muted border-y border-dashed border-border pointer-events-none select-none box-border overflow-hidden z-1 before:content-[''] before:absolute before:left-0 before:right-0 before:top-1/2 before:border-t before:border-dashed before:border-border before:pointer-events-none"
                          aria-hidden="true"
                          data-gap-start={gap.start_str || `${String(gap.start_hour).padStart(2, '0')}:00`}
                          data-gap-end={gap.end_str || `${String(gap.end_hour).padStart(2, '0')}:00`}
                          style={{ top: `${gap.top_pct}%`, height: `${gap.height_pct}%` }}
                        />
                      ))}
                      {day.is_today && (
                        <CalendarNowIndicator activeView={activeView} weekVM={weekVM} />
                      )}
                      {day.events?.map((ev) => (
                        <CalendarDayEventCard
                          key={ev.id} ev={ev} dayDate={day.date} members={members}
                          inferredTimeFormat={inferredTimeFormat} onOpenModal={onOpenModal}
                          eventFlair={eventFlair}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
            {collapsedGaps.length > 0 ? (
              <div
                className={`cf-collapsed-gap-overlay row-start-2 ${weekGridColClass} relative mt-1.5 mb-1 pointer-events-none select-none z-4`}
                aria-hidden="true"
              >
                {collapsedGaps.map((gap, gapIdx) => (
                  <div
                    key={`${gap.start_hour}-${gap.end_hour}-${gapIdx}`}
                    className="pointer-events-none absolute left-1/2 -translate-x-1/2 -translate-y-1/2"
                    style={{ top: `${gap.top_pct + gap.height_pct / 2}%` }}
                  >
                    <Badge
                      tone="neutral"
                      size="sm"
                      className="cf-collapsed-gap-label pointer-events-none"
                    >
                      {gap.label}
                    </Badge>
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          <CalendarEdgeEventsBand
            edge="late" daysToRender={daysToRender} inferredTimeFormat={inferredTimeFormat}
            marginLeftClass={marginLeftClass} onOpenModal={onOpenModal}
          />
          <CalendarWeekMealRow
            daysToRender={daysToRender}
            marginLeftClass={marginLeftClass}
            onOpenModal={onOpenModal}
          />
        </>
      ) : (
        <div className="cf-empty flex flex-col items-center justify-center flex-1 gap-2">
          <IconBadge tone="neutral" size="sm">
            <Icon name="calendar" size={16} />
          </IconBadge>
          <Text as="span" size="sm" tone="muted">No calendar data yet</Text>
        </div>
      )}
    </div>
  );
}
