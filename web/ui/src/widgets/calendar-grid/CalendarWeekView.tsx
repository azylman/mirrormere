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

function measureDayEventFit(evEl: HTMLElement): boolean {
  const titleEl = evEl.querySelector<HTMLElement>('.cf-event-title');
  if (!titleEl) return true;

  if (typeof evEl.clientHeight !== 'number' || evEl.clientHeight <= 0) {
    return true;
  }

  const locationEl = evEl.querySelector<HTMLElement>('.cf-event-location');
  if (locationEl) {
    const titleH = typeof titleEl.offsetHeight === 'number' ? titleEl.offsetHeight : 0;
    const locH = typeof locationEl.offsetHeight === 'number' ? locationEl.offsetHeight : 0;
    if (titleH > 0 && locH > 0 && titleH + locH + 2 > evEl.clientHeight) {
      return false;
    }
    if (typeof evEl.scrollHeight === 'number' && evEl.scrollHeight > evEl.clientHeight + 1) {
      return false;
    }
    return true;
  }

  if (typeof evEl.scrollHeight === 'number' && evEl.scrollHeight > evEl.clientHeight + 1) {
    return false;
  }

  return true;
}

/**
 * Two-phase ResizeObserver helper for fitting day column events without layout thrashing.
 * Phase 1 clears .cf-event-compact across all columns; Phase 2 reads all geometries into a
 * plain array; Phase 3 applies .cf-event-compact in one write pass.
 */
function batchFitDayColumns(columns: Iterable<HTMLElement>): void {
  const allEvents: HTMLElement[] = [];
  for (const columnEl of columns) {
    const dayEvents = columnEl.querySelectorAll<HTMLElement>('.cf-day-event');
    for (const evEl of dayEvents) allEvents.push(evEl);
  }
  if (allEvents.length === 0) return;

  for (const evEl of allEvents) {
    if (evEl.classList.contains('cf-event-compact')) evEl.classList.remove('cf-event-compact');
  }

  const measurements: { el: HTMLElement; fits: boolean }[] = [];
  for (const evEl of allEvents) {
    if (!evEl.querySelector('.cf-event-title')) continue;
    measurements.push({ el: evEl, fits: measureDayEventFit(evEl) });
  }

  for (const { el, fits } of measurements) {
    if (fits) el.classList.remove('cf-event-compact');
    else el.classList.add('cf-event-compact');
  }
}

export function batchFitDayColumnEvents(columnEl: HTMLElement): void {
  batchFitDayColumns([columnEl]);
}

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
  const tz = useDisplayStore((s) => s.header.timezone);
  const isDocVisible = useDocumentVisible();
  const isPaneActive = useIsCurrentPane();
  const [now, setNow] = useState(() => new Date());

  const hasToday = daysToRender.some((d) => d.is_today);
  const isTimerActive = activeView !== 'month' && isDocVisible && isPaneActive && hasToday;
  const [prevTimerActive, setPrevTimerActive] = useState(isTimerActive);
  if (isTimerActive !== prevTimerActive) {
    setPrevTimerActive(isTimerActive);
    if (isTimerActive) {
      setNow(new Date());
    }
  }

  useEffect(() => {
    if (!isTimerActive) return;
    const timer = setInterval(() => {
      setNow(new Date());
    }, 60_000);
    return () => { clearInterval(timer); };
  }, [isTimerActive]);

  const nowPct = computeNowIndicatorPct(weekVM, now, tz || undefined);

  const canvasRefs = useRef<Map<string, HTMLElement>>(new Map());
  const registerDayCanvas = (date: string, el: HTMLElement | null) => {
    if (el) {
      canvasRefs.current.set(date, el);
    } else {
      canvasRefs.current.delete(date);
    }
  };

  const lastFitRef = useRef<{ weekVM?: FamilyViewModel | undefined; daysToRender: FamilyDay[] } | null>(null);

  useEffect(() => {
    if (activeView === 'month') return;

    let rafId: number | null = null;
    const scheduleFit = () => {
      if (rafId !== null) return;
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(() => {
          rafId = null;
          batchFitDayColumns(canvasRefs.current.values());
        });
      } else {
        batchFitDayColumns(canvasRefs.current.values());
      }
    };

    const prev = lastFitRef.current;
    const needsFit = !prev || prev.weekVM !== weekVM || prev.daysToRender !== daysToRender;
    lastFitRef.current = { weekVM, daysToRender };
    if (needsFit) {
      scheduleFit();
    }

    if (typeof ResizeObserver === 'undefined') {
      return () => {
        if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      };
    }

    const ro = new ResizeObserver(() => { scheduleFit(); });
    canvasRefs.current.forEach((canvasEl) => {
      ro.observe(canvasEl);
    });
    return () => {
      ro.disconnect();
      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
    };
  }, [weekVM, activeView, daysToRender]);

  const hasTimelineMarkers = Boolean(
    weekVM?.timeline_markers?.length || weekVM?.hour_markers?.length
  );
  const inferredTimeFormat = inferTimeFormat(weekVM);
  const is12h = inferredTimeFormat?.toLowerCase() === '12h';
  const marginLeft = hasTimelineMarkers ? (is12h ? '32px' : '42px') : undefined;
  const collapsedGaps: CollapsedHoursGap[] = weekVM?.collapsed_gaps ?? [];
  const canSelectDay = activeView === 'week' || activeView === '5day';

  return (
    <div
      className="cf-view-panel cf-view-week"
      style={{ display: activeView !== 'month' ? 'flex' : 'none', flex: 1, minHeight: 0, flexDirection: 'column' }}
    >
      {daysToRender.length > 0 && members.length > 0 ? (
        <>
          <CalendarAllDayBand
            activeView={activeView} weekVM={weekVM} daysToRender={daysToRender}
            visibleAllDayEvents={visibleAllDayEvents} currentDateISO={currentDateISO}
            marginLeft={marginLeft} onOpenModal={onOpenModal} eventFlair={eventFlair}
          />
          <CalendarEdgeEventsBand
            edge="early" daysToRender={daysToRender} inferredTimeFormat={inferredTimeFormat}
            marginLeft={marginLeft} onOpenModal={onOpenModal}
          />
          <div className="cf-week-body" style={{ display: 'flex', flex: 1, minHeight: 0, gap: '4px', position: 'relative' }}>
            {hasTimelineMarkers ? <CalendarTimelineAxis weekVM={weekVM} timeFormat={inferredTimeFormat} /> : null}
            <div
              className="cf-week-grid"
              style={{ display: 'grid', gridTemplateColumns: `repeat(${daysToRender.length}, 1fr)`, gap: '3px', flex: 1, minHeight: 0 }}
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
                const specialClass = specialStatus === 'birthday' ? ' cf-special-birthday' : specialStatus === 'holiday' ? ' cf-special-holiday' : '';
                const dayBg = day.is_today ? 'var(--mm-cal-today-bg, var(--mm-lavender-light, #f3effe))'
                  : day.is_weekend ? 'var(--mm-cal-weekend-bg, rgba(90, 60, 30, 0.02))'
                  : 'var(--mm-cal-day-bg, rgba(90, 60, 30, 0.03))';
                const dayBorder = day.is_today
                  ? '1px solid var(--mm-cal-today-border, var(--mm-lavender, #8b60ed))'
                  : '1px solid var(--mm-card-border, rgba(90, 60, 30, 0.08))';
                return (
                  <div
                    key={day.date}
                    className={`cf-day${day.is_today ? ' cf-today' : ''}${day.is_weekend ? ' cf-weekend' : ''}${specialClass}`}
                    data-date={day.date}
                    data-special-day={specialStatus || undefined}
                    style={{
                      display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0,
                      borderRadius: '14px', padding: '4px 2px', background: dayBg, border: dayBorder,
                      overflow: 'hidden', position: 'relative',
                    }}
                  >
                    <div
                      className="cf-day-header"
                      role={canSelectDay ? 'button' : undefined}
                      tabIndex={canSelectDay ? 0 : undefined}
                      onClick={() => { if (canSelectDay && day.date) onSelectDay?.(day.date); }}
                      onKeyDown={(e) => {
                        if (canSelectDay && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          if (day.date) onSelectDay?.(day.date);
                        }
                      }}
                      style={{
                        minHeight: '44px', height: 'auto', boxSizing: 'border-box', textAlign: 'center', paddingBottom: '6px',
                        borderBottom: day.is_today
                          ? '1px solid var(--mm-cal-today-header-border, rgba(139, 96, 237, 0.25))'
                          : '1px solid var(--mm-divider, rgba(90, 60, 30, 0.07))',
                        flexShrink: 0, background: 'transparent', cursor: canSelectDay ? 'pointer' : undefined,
                      }}
                    >
                      <div
                        className="cf-day-weekday"
                        style={{
                          fontSize: '0.68rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.04em',
                          color: day.is_today ? 'var(--mm-cal-today-text, var(--mm-lavender, #8b60ed))' : 'var(--mm-text-dim, #8b819f)',
                        }}
                      >
                        {day.is_today ? 'Today' : day.weekday_abbr || ''}
                      </div>
                      <div
                        className="cf-day-num"
                        style={{
                          fontSize: '1.15rem', fontWeight: 900, lineHeight: 1.1,
                          color: day.is_today ? 'var(--mm-cal-today-text, var(--mm-lavender, #8b60ed))' : 'var(--mm-text-title, #2a2338)',
                        }}
                      >
                        {day.day_of_month}
                      </div>
                      {specialStatus === 'birthday' && (
                        <div className="cf-special-pill cf-pill-birthday">{bdayPillText}</div>
                      )}
                      {specialStatus === 'holiday' && (
                        <div className="cf-special-pill cf-pill-holiday">✨ Holiday</div>
                      )}
                    </div>

                    <div
                      className="cf-day-canvas"
                      ref={(el) => { registerDayCanvas(day.date, el); }}
                      style={{ flex: 1, position: 'relative', minHeight: 0, marginTop: '6px' }}
                    >
                      {collapsedGaps.map((gap, gapIdx) => (
                        <div
                          key={`${gap.start_hour}-${gap.end_hour}-${gapIdx}`}
                          className="cf-collapsed-gap" aria-hidden="true"
                          data-gap-start={gap.start_str || `${String(gap.start_hour).padStart(2, '0')}:00`}
                          data-gap-end={gap.end_str || `${String(gap.end_hour).padStart(2, '0')}:00`}
                          style={{ position: 'absolute', left: 0, right: 0, top: `${gap.top_pct}%`, height: `${gap.height_pct}%` }}
                        />
                      ))}
                      {day.is_today && nowPct !== null && (
                        <div
                          className="cf-now-indicator" aria-hidden="true" data-now-pct={nowPct.toFixed(1)}
                          style={{
                            position: 'absolute', left: 0, right: 0, top: `${nowPct.toFixed(2)}%`,
                            height: '2px', background: 'var(--mm-coral, #ff6f59)', zIndex: 15, pointerEvents: 'none',
                          }}
                        >
                          <span
                            className="cf-now-dot"
                            style={{
                              position: 'absolute', left: '-3px', top: '-3px',
                              width: '8px', height: '8px', borderRadius: '50%', background: 'var(--mm-coral, #ff6f59)',
                            }}
                          />
                        </div>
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
                className="cf-collapsed-gap-overlay"
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: marginLeft ?? '0px',
                  right: 0,
                  top: '54px',
                  bottom: '4px',
                  pointerEvents: 'none',
                  zIndex: 4,
                }}
              >
                {collapsedGaps.map((gap, gapIdx) => (
                  <span
                    key={`${gap.start_hour}-${gap.end_hour}-${gapIdx}`}
                    className="cf-collapsed-gap-label"
                    style={{
                      position: 'absolute',
                      left: '50%',
                      top: `${gap.top_pct + gap.height_pct / 2}%`,
                      transform: 'translate(-50%, -50%)',
                    }}
                  >
                    {gap.label}
                  </span>
                ))}
              </div>
            ) : null}
          </div>

          <CalendarEdgeEventsBand
            edge="late" daysToRender={daysToRender} inferredTimeFormat={inferredTimeFormat}
            marginLeft={marginLeft} onOpenModal={onOpenModal}
          />
          <CalendarWeekMealRow
            daysToRender={daysToRender}
            marginLeft={marginLeft}
            onOpenModal={onOpenModal}
          />
        </>
      ) : (
        <div
          className="cf-empty"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 1, color: 'var(--mm-text-dim)', fontSize: '0.9rem' }}
        >
          <span>No calendar data yet</span>
        </div>
      )}
    </div>
  );
}
