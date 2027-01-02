import { Banner } from '@azylman/aerial-ui/banner';
import { Icon } from '@azylman/aerial-ui/icon';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useDocumentVisible } from '../../lifecycle/visibility';
import { useDisplayStore } from '../../store';
import { useWidget } from '../../store/hooks';
import type { WidgetComponentProps } from '../registry';
import { CalendarHeader } from './CalendarHeader';
import { CalendarMonthView } from './CalendarMonthView';
import { CalendarWeekView } from './CalendarWeekView';
import { LazyCalendarEventModalSlot } from './LazyCalendarEventModalSlot';
import {
  addDays,
  computeDayLayout,
  formatDayLabel,
  formatModalDateRange,
  formatMonthLabel,
  formatRangeLabel as formatWeekLabel,
  matchesMemberFilter,
  parseISODate,
  sliceWeekWindow,
  formatISODate as toISODate,
} from './dateUtils';
import type {
  FamilyDay,
  FamilyEvent,
  FamilyMember,
  FamilyMonthDay,
  FamilyMonthViewModel,
  FamilySpanEvent,
  FamilyViewModel,
  ViewMode,
} from './types';
import { useCalendarRangeData } from './useCalendarRangeData';
import { useInactivityReset } from './useInactivityReset';

const EMPTY_DAYS: FamilyDay[] = [];
const EMPTY_SPAN_EVENTS: FamilySpanEvent[] = [];

export type { CalendarGridViewModel } from './types';

function resolveDefaultView(
  config?: Record<string, unknown>,
  entryViewModel?: Record<string, unknown>,
): ViewMode {
  const rawDefault = (
    typeof config?.default_view === 'string'
      ? config.default_view
      : typeof entryViewModel?.active_view === 'string'
      ? entryViewModel.active_view
      : 'week'
  ).toLowerCase();
  return rawDefault === 'month'
    ? 'month'
    : rawDefault === 'day'
    ? 'day'
    : rawDefault === '5day'
    ? '5day'
    : 'week';
}

function resolveCalendarBaselines(
  entryViewModel?: Record<string, unknown>,
  data?: Record<string, unknown>,
  config?: Record<string, unknown>,
) {
  const vmToday = entryViewModel?.week as Record<string, unknown> | undefined;
  const vmMonth = entryViewModel?.month as Record<string, unknown> | undefined;
  const todayStr =
    typeof vmToday?.today === 'string'
      ? vmToday.today
      : typeof vmMonth?.today === 'string'
      ? vmMonth.today
      : typeof data?.today === 'string'
      ? data.today
      : toISODate(new Date());

  const baseDate = parseISODate(todayStr);

  const vmWeek = entryViewModel?.week as Record<string, unknown> | undefined;
  const baseWeekStart =
    typeof vmWeek?.range_start === 'string' ? parseISODate(vmWeek.range_start) : baseDate;

  const baseDays = (
    entryViewModel?.week as FamilyViewModel | undefined
  )?.days;
  const cfgDays = Number(config?.days);
  const weekStep =
    Array.isArray(baseDays) && baseDays.length > 0
      ? baseDays.length
      : Number.isFinite(cfgDays) && cfgDays > 0
      ? Math.round(cfgDays)
      : 7;

  return { baseDate, baseWeekStart, weekStep };
}

function computeMemberCssVars(
  weekVM?: FamilyViewModel,
  monthVM?: FamilyMonthViewModel,
): CSSProperties {
  const vars: Record<string, string> = {};
  const sharedColor = weekVM?.shared_color || monthVM?.shared_color;
  if (sharedColor) vars['--cf-shared'] = sharedColor;
  const members = weekVM?.members || monthVM?.members || [];
  members.forEach((m, i) => {
    if (m.color) vars[`--cf-member-${i}`] = m.color;
    if (m.text_color) vars[`--cf-member-${i}-text`] = m.text_color;
  });
  return vars;
}

function resolveRangeLabels(
  weekVM: FamilyViewModel | undefined,
  monthVM: FamilyMonthViewModel | undefined,
  currentWeekStart: Date | null,
  currentDate: Date,
) {
  let rangeLabelWeek = weekVM?.range_label || '';
  if (!rangeLabelWeek && currentWeekStart) {
    const daysLen = weekVM?.days?.length || 7;
    rangeLabelWeek = formatWeekLabel(currentWeekStart, addDays(currentWeekStart, daysLen - 1));
  }

  let rangeLabelMonth = monthVM?.month_label || '';
  if (!rangeLabelMonth) {
    rangeLabelMonth = formatMonthLabel(currentDate);
  }

  const rangeLabelDay = formatDayLabel(currentDate);
  return { rangeLabelWeek, rangeLabelMonth, rangeLabelDay };
}

function filterDaysByMember(
  rawDays: FamilyDay[],
  selectedMember: string | null,
  membersList: FamilyMember[],
): FamilyDay[] {
  if (!selectedMember) return rawDays;
  return rawDays.map((day) => ({
    ...day,
    events: day.events?.filter((ev) => matchesMemberFilter(ev, selectedMember, membersList)),
    early_events: day.early_events?.filter((ev) =>
      matchesMemberFilter(ev, selectedMember, membersList),
    ),
    late_events: day.late_events?.filter((ev) =>
      matchesMemberFilter(ev, selectedMember, membersList),
    ),
    all_day: day.all_day?.filter((ev) => matchesMemberFilter(ev, selectedMember, membersList)),
    meals: day.meals?.filter((ev) => matchesMemberFilter(ev, selectedMember, membersList)),
    timed: day.timed?.filter((ev) => matchesMemberFilter(ev, selectedMember, membersList)),
  }));
}

function filterMonthByMember(
  monthVM: FamilyMonthViewModel | undefined,
  selectedMember: string | null,
  membersList: FamilyMember[],
): FamilyMonthViewModel | undefined {
  if (!monthVM || !selectedMember) return monthVM;
  const filterDay = (day: FamilyMonthDay): FamilyMonthDay => {
    const filteredEvents = day.events
      ? day.events.filter((ev) => matchesMemberFilter(ev, selectedMember, membersList))
      : [];
    const filteredDots = day.dots
      ? day.dots.filter((dot) => dot.name === selectedMember)
      : undefined;
    return {
      ...day,
      dots: filteredDots,
      events: filteredEvents,
      events_count: filteredEvents.length,
      event_title: filteredEvents[0]?.title,
    };
  };

  return {
    ...monthVM,
    days: monthVM.days ? monthVM.days.map(filterDay) : undefined,
    weeks: monthVM.weeks
      ? monthVM.weeks.map((w) => ({
          ...w,
          days: w.days.map(filterDay),
        }))
      : undefined,
  };
}

function resolveModalDateLabel(ev: FamilyEvent, dateStr?: string, endDateStr?: string): string {
  const resolvedStart =
    dateStr ||
    (ev.start && /^\d{4}-\d{2}-\d{2}/.test(ev.start) ? ev.start.slice(0, 10) : undefined);
  const resolvedEnd =
    endDateStr || (ev.end && /^\d{4}-\d{2}-\d{2}/.test(ev.end) ? ev.end.slice(0, 10) : undefined);
  return formatModalDateRange(resolvedStart, resolvedEnd);
}

function resolveTodayColumn(config?: Record<string, unknown>): number | undefined {
  const raw = config?.today_column;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  const col = Math.floor(raw);
  return col >= 1 ? col : undefined;
}

function getZonedDateParts(date: Date, tz?: string) {
  if (tz) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
      }).formatToParts(date);
      const get = (t: string) => parseInt(parts.find((p) => p.type === t)?.value ?? '0', 10);
      return { y: get('year'), m: get('month'), d: get('day'), h: get('hour'), min: get('minute'), s: get('second') };
    } catch { /* fall back to browser local timezone */ }
  }
  return {
    y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate(),
    h: date.getHours(), min: date.getMinutes(), s: date.getSeconds(),
  };
}

function formatZonedISODate(date: Date, tz?: string): string {
  const { y, m, d } = getZonedDateParts(date, tz);
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function msUntilNextLocalMidnight(now: Date, tz?: string): number {
  const p = getZonedDateParts(now, tz);
  const offsetNow = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(now.getTime() / 1_000) * 1_000;
  const midnightUTC = Date.UTC(p.y, p.m - 1, p.d + 1, 0, 0, 1, 0);
  let target = midnightUTC - offsetNow;
  // Refine once so DST transitions between now and midnight hit 00:00:01 local time exactly.
  const tp = getZonedDateParts(new Date(target), tz);
  const offsetTarget = Date.UTC(tp.y, tp.m - 1, tp.d, tp.h, tp.min, tp.s) - target;
  if (offsetTarget !== offsetNow) target = midnightUTC - offsetTarget;
  return Math.max(1_000, target - now.getTime());
}

function resolveActiveViewData(
  activeView: ViewMode,
  hasRenderedWeek: boolean,
  weekVM: FamilyViewModel | undefined,
  monthVM: FamilyMonthViewModel | undefined,
  currentDateISO: string,
  todayColumn: number | undefined,
  selectedMember: string | null,
  members: FamilyMember[],
  rangeLabelWeek: string,
) {
  if (activeView === 'month') {
    return {
      daysToRender: hasRenderedWeek ? (weekVM?.days ?? EMPTY_DAYS) : EMPTY_DAYS,
      visibleAllDayEvents: hasRenderedWeek ? (weekVM?.all_day_events ?? EMPTY_SPAN_EVENTS) : EMPTY_SPAN_EVENTS,
      rangeLabel5Day: rangeLabelWeek,
      filteredMonthVM: filterMonthByMember(monthVM, selectedMember, members),
    };
  }
  const rawDaysToRender = sliceWeekWindow(weekVM?.days, activeView, currentDateISO, todayColumn);
  const firstWindowDay = rawDaysToRender[0];
  const lastWindowDay = rawDaysToRender[rawDaysToRender.length - 1];
  const rangeLabel5Day = firstWindowDay && lastWindowDay
    ? formatWeekLabel(parseISODate(firstWindowDay.date), parseISODate(lastWindowDay.date))
    : rangeLabelWeek;
  const rawAllDay = computeDayLayout(weekVM?.all_day_events, weekVM?.days, activeView, currentDateISO, todayColumn);
  return {
    daysToRender: filterDaysByMember(rawDaysToRender, selectedMember, members),
    visibleAllDayEvents: selectedMember ? rawAllDay.filter((ev) => matchesMemberFilter(ev, selectedMember, members)) : rawAllDay,
    rangeLabel5Day,
    filteredMonthVM: undefined,
  };
}

/**
 * Native React calendar grid and family planner widget.
 */
export function CalendarGridWidget({
  id,
}: WidgetComponentProps) {
  const entry = useWidget(id);
  const tz = useDisplayStore((s) => s.header.timezone);
  const isDocVisible = useDocumentVisible();
  const config = entry.meta?.config;
  const data = entry.data as Record<string, unknown> | undefined;
  const isError = entry.state === 'error';
  const entryVM = entry.viewModel;

  const defaultView = resolveDefaultView(config, entryVM);
  const todayColumn = resolveTodayColumn(config);
  const celebrateSpecialDays = config?.celebrate_special_days !== false;
  const eventFlair = config?.event_flair !== false;
  const birthdaysConfig = config?.birthdays;
  const specialDaysConfig = config?.special_days;

  const [activeView, setActiveView] = useState<ViewMode>(defaultView);
  const [hasRenderedWeek, setHasRenderedWeek] = useState(defaultView !== 'month');
  if (activeView !== 'month' && !hasRenderedWeek) setHasRenderedWeek(true);
  const [selectedMember, setSelectedMember] = useState<string | null>(null);
  const [activeModalEvent, setActiveModalEvent] = useState<FamilyEvent | null>(null);
  const [activeModalDateLabel, setActiveModalDateLabel] = useState<string>('');

  const { baseDate, baseWeekStart, weekStep } = resolveCalendarBaselines(entryVM, data, config);

  // Ref for user activity hook so range data callbacks can notify inactivity timer
  const activityCallbackRef = useRef<() => void>(() => { /* set once the activity handler is wired */ });

  const {
    currentViewModel,
    currentDate,
    currentWeekStart,
    pageOffset,
    syncMessage,
    pageNext,
    pagePrev,
    resetDate,
    handleViewSwitch,
    resetToBaseline,
    selectDayView,
  } = useCalendarRangeData({
    id,
    baseDate,
    baseWeekStart,
    weekStep,
    activeView,
    setActiveView,
    entryTimestamp: entry.timestamp,
    entryViewModel: entry.viewModel,
    cachedRangeStartConfig: config?.cached_range_start as string | undefined,
    cachedRangeEndConfig: config?.cached_range_end as string | undefined,
    dataCachedRangeStart: data?.cached_range_start as string | undefined,
    dataCachedRangeEnd: data?.cached_range_end as string | undefined,
    onActivity: () => { activityCallbackRef.current(); },
  });

  const handleInactivityReset = () => {
    setActiveModalEvent(null);
    setActiveModalDateLabel('');
    setSelectedMember(null);
    resetToBaseline(defaultView);
  };

  const isInteractive =
    Boolean(activeModalEvent) ||
    activeView !== defaultView ||
    pageOffset !== 0 ||
    Boolean(selectedMember);

  const { handleUserActivity } = useInactivityReset({
    isInteractive,
    onReset: handleInactivityReset,
  });

  useEffect(() => {
    activityCallbackRef.current = handleUserActivity;
  }, [handleUserActivity]);

  const handleSelectMember = (name: string) => {
    setSelectedMember((prev) => (prev === name ? null : name));
    handleUserActivity();
  };

  const openModal = (ev: FamilyEvent, dateStr?: string, endDateStr?: string) => {
    setActiveModalEvent(ev);
    setActiveModalDateLabel(resolveModalDateLabel(ev, dateStr, endDateStr));
    handleUserActivity();
  };

  const closeModal = () => {
    setActiveModalEvent(null);
    setActiveModalDateLabel('');
    handleUserActivity();
  };

  const weekVM = currentViewModel?.week as FamilyViewModel | undefined;
  const monthVM = currentViewModel?.month as FamilyMonthViewModel | undefined;
  const members = weekVM?.members || monthVM?.members || [];
  const renderedToday = weekVM?.today || toISODate(baseDate);
  const wasVisibleRef = useRef(isDocVisible);

  useEffect(() => {
    const restoredVisible = isDocVisible && !wasVisibleRef.current;
    wasVisibleRef.current = isDocVisible;
    if (!isDocVisible) return;

    const activeTz = tz || undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = (delay: number) => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(checkRollover, delay);
    };
    const checkRollover = () => {
      if (formatZonedISODate(new Date(), activeTz) > renderedToday) {
        useDisplayStore.getState().hydrateWidget(id, { fresh: true }).catch((err: unknown) => {
          console.warn(`[mirrormere] widget ${id} midnight rollover hydrate failed:`, err);
        });
        schedule(60_000);
        return;
      }
      schedule(msUntilNextLocalMidnight(new Date(), activeTz));
    };

    if (restoredVisible) checkRollover();
    else schedule(msUntilNextLocalMidnight(new Date(), activeTz));

    return () => {
      if (timer !== null) clearTimeout(timer);
    };
  }, [id, tz, isDocVisible, renderedToday]);

  const memberCssVars = computeMemberCssVars(weekVM, monthVM);
  const { rangeLabelWeek, rangeLabelMonth, rangeLabelDay } = resolveRangeLabels(
    weekVM,
    monthVM,
    currentWeekStart,
    currentDate,
  );
  const currentDateISO = toISODate(currentDate);
  const { daysToRender, visibleAllDayEvents, rangeLabel5Day, filteredMonthVM } = resolveActiveViewData(
    activeView, hasRenderedWeek, weekVM, monthVM, currentDateISO, todayColumn, selectedMember, members, rangeLabelWeek,
  );

  const customTitle =
    typeof config?.title === 'string' && config.title.trim() !== ''
      ? config.title.trim()
      : 'Calendar';

  return (
    <div
      className={`widget-calendar-grid widget-calendar-family cf-view-${activeView} flex flex-col flex-1 min-w-0 min-h-0 w-full h-full px-1.5 py-2 touch-pan-y`}
      role="region" aria-label={customTitle} data-widget-id={id}
      data-widget-type="calendar-grid"
      data-default-view={defaultView}
      data-active-view={activeView}
      data-current-date={currentDateISO}
      data-page-offset={String(pageOffset)}
      data-celebrate-special-days={String(celebrateSpecialDays)}
      data-event-flair={String(eventFlair)}
      style={memberCssVars}
      onPointerDown={handleUserActivity}
    >
      {isError && (
        <div className="mb-1.5 shrink-0">
          <Banner tone="danger" icon={<Icon name="warning" />} className="widget-error-banner">
            Widget Error
          </Banner>
        </div>
      )}

      <CalendarHeader
        customTitle={customTitle}
        activeView={activeView}
        pageOffset={pageOffset}
        rangeLabelWeek={rangeLabelWeek}
        rangeLabel5Day={rangeLabel5Day}
        rangeLabelMonth={rangeLabelMonth}
        rangeLabelDay={rangeLabelDay}
        syncMessage={syncMessage}
        members={members}
        selectedMember={selectedMember}
        onSelectMember={handleSelectMember}
        onPrev={pagePrev}
        onNext={pageNext}
        onResetDate={resetDate}
        onViewSwitch={handleViewSwitch}
      />

      <CalendarWeekView
        activeView={activeView}
        weekVM={weekVM}
        daysToRender={daysToRender}
        visibleAllDayEvents={visibleAllDayEvents}
        members={members}
        currentDateISO={currentDateISO}
        onOpenModal={openModal}
        onSelectDay={selectDayView}
        celebrateSpecialDays={celebrateSpecialDays}
        eventFlair={eventFlair}
        birthdays={birthdaysConfig}
        specialDays={specialDaysConfig}
      />

      <CalendarMonthView
        activeView={activeView}
        monthVM={filteredMonthVM}
        members={members}
        onOpenModal={(ev, date) => { openModal(ev, date); }}
        onSelectDay={selectDayView}
        celebrateSpecialDays={celebrateSpecialDays}
        birthdays={birthdaysConfig}
        specialDays={specialDaysConfig}
      />

      <LazyCalendarEventModalSlot
        event={activeModalEvent}
        dateLabel={activeModalDateLabel}
        onClose={closeModal}
        eventFlair={eventFlair}
      />
    </div>
  );
}
