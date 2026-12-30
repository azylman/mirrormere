import { useEffect, useRef, useState, type CSSProperties } from 'react';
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
      className="cf-now-indicator absolute left-0 right-0 h-0.5 bg-danger z-[15] pointer-events-none"
      aria-hidden="true"
      data-now-pct={nowPct.toFixed(1)}
      style={{ top: `${nowPct.toFixed(2)}%` }}
    >
      <span className="cf-now-dot absolute -left-[3px] -top-[3px] w-2 h-2 rounded-full bg-danger" />
    </div>
  );
}

const SPECIAL_WASH_CLASS = {
  birthday: ' cf-special-birthday border-t-0 shadow-none bg-gradient-to-b from-pink-400/10 via-pink-400/[0.015] via-45% to-transparent',
  holiday: ' cf-special-holiday border-t-0 shadow-none bg-gradient-to-b from-amber-400/10 via-amber-400/[0.015] via-45% to-transparent',
} as const;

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
  const is12h = inferredTimeFormat?.toLowerCase() === '12h';
  const marginLeftClass = hasTimelineMarkers ? (is12h ? 'ml-8' : 'ml-[42px]') : undefined;
  const overlayLeftClass = hasTimelineMarkers ? (is12h ? 'left-8' : 'left-[42px]') : 'left-0';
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
          <div className="cf-week-body flex flex-1 min-h-0 gap-1 relative">
            {hasTimelineMarkers ? <CalendarTimelineAxis weekVM={weekVM} timeFormat={inferredTimeFormat} /> : null}
            <div
              className="cf-week-grid grid grid-cols-[repeat(var(--cf-cols),minmax(0,1fr))] gap-[3px] flex-1 min-h-0"
              style={{ '--cf-cols': daysToRender.length } as CSSProperties}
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
                const daySurfaceClass = day.is_today
                  ? 'cf-today bg-accent-soft rounded-[14px] border-l-0'
                  : 'border-l-[0.5px] border-l-ink/[0.07] dark:border-l-white/[0.07] first:border-l-0 bg-transparent rounded-none';

                return (
                  <div
                    key={day.date}
                    className={`cf-day flex flex-col min-w-0 min-h-0 px-0.5 py-1 border-0 shadow-none overflow-hidden relative ${daySurfaceClass}${
                      day.is_weekend ? ' cf-weekend' : ''
                    }${specialClass}`}
                    data-date={day.date}
                    data-special-day={specialStatus || undefined}
                  >
                    <div
                      className={`cf-day-header min-h-[44px] h-auto relative z-[2] box-border text-center pb-1.5 shrink-0 bg-transparent border-b${
                        day.is_today
                          ? ' border-accent/25 rounded-none'
                          : ' border-ink/[0.07] dark:border-white/[0.07]'
                      }${canSelectDay ? ' cursor-pointer' : ''}`}
                      role={canSelectDay ? 'button' : undefined}
                      tabIndex={canSelectDay ? 0 : undefined}
                      onClick={() => { if (canSelectDay && day.date) onSelectDay?.(day.date); }}
                      onKeyDown={(e) => {
                        if (canSelectDay && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          if (day.date) onSelectDay?.(day.date);
                        }
                      }}
                    >
                      <div
                        className={`cf-day-weekday text-[0.68rem] font-extrabold uppercase tracking-[0.04em]${
                          day.is_today ? ' text-accent' : ' text-ink-muted'
                        }`}
                      >
                        {day.is_today ? 'Today' : day.weekday_abbr || ''}
                      </div>
                      <div
                        className={`cf-day-num text-[1.15rem] font-black leading-[1.1]${
                          day.is_today ? ' text-accent' : ' text-ink'
                        }`}
                      >
                        {day.day_of_month}
                      </div>
                      {specialStatus === 'birthday' && (
                        <div className="cf-special-pill cf-pill-birthday inline-flex items-center justify-center gap-[3px] text-[0.55rem] font-semibold px-1.5 py-px rounded-full leading-[1.15] whitespace-nowrap tracking-[0.01em] mt-0.5 pointer-events-none box-border bg-pink-400/15 text-pink-700 dark:text-pink-300 border-0">
                          {bdayPillText}
                        </div>
                      )}
                      {specialStatus === 'holiday' && (
                        <div className="cf-special-pill cf-pill-holiday inline-flex items-center justify-center gap-[3px] text-[0.55rem] font-semibold px-1.5 py-px rounded-full leading-[1.15] whitespace-nowrap tracking-[0.01em] mt-0.5 pointer-events-none box-border bg-amber-500/15 text-amber-700 dark:text-amber-200 border-0">
                          ✨ Holiday
                        </div>
                      )}
                    </div>

                    <div className="cf-day-canvas flex-1 relative min-h-0 mt-1.5">
                      {collapsedGaps.map((gap, gapIdx) => (
                        <div
                          key={`${gap.start_hour}-${gap.end_hour}-${gapIdx}`}
                          className="cf-collapsed-gap absolute left-0 right-0 border-y border-dashed border-ink/[0.14] bg-[repeating-linear-gradient(-45deg,color-mix(in_srgb,var(--ae-ink)_4%,transparent),color-mix(in_srgb,var(--ae-ink)_4%,transparent)_3px,transparent_3px,transparent_6px)] pointer-events-none select-none box-border overflow-hidden z-[1] before:content-[''] before:absolute before:left-0 before:right-0 before:top-1/2 before:border-t-[1.5px] before:border-dashed before:border-ink/[0.35] before:pointer-events-none"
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
                className={`cf-collapsed-gap-overlay absolute ${overlayLeftClass} right-0 top-[54px] bottom-1 pointer-events-none select-none z-[4]`}
                aria-hidden="true"
              >
                {collapsedGaps.map((gap, gapIdx) => (
                  <span
                    key={`${gap.start_hour}-${gap.end_hour}-${gapIdx}`}
                    className="cf-collapsed-gap-label absolute left-1/2 -translate-x-1/2 -translate-y-1/2 px-2 py-0.5 rounded-full bg-surface border border-ink/[0.25] dark:border-white/[0.22] font-mono tabular-nums text-[0.56rem] font-bold text-ink-muted leading-none whitespace-nowrap tracking-[0.02em] pointer-events-none shadow-sm"
                    style={{ top: `${gap.top_pct + gap.height_pct / 2}%` }}
                  >
                    {gap.label}
                  </span>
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
        <div className="cf-empty flex items-center justify-center flex-1 text-ink-muted text-[0.9rem]">
          <span>No calendar data yet</span>
        </div>
      )}
    </div>
  );
}
