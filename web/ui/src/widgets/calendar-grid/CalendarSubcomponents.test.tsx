import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useDisplayStore } from '../../store';
import { CalendarEventModal } from './CalendarEventModal';
import { CalendarHeader } from './CalendarHeader';
import { CalendarMonthView } from './CalendarMonthView';
import { CalendarAllDayBand, detectDaySpecialStatus, detectEventFlair, renderEventFlairWatermark } from './CalendarWeekBands';
import { CalendarWeekView } from './CalendarWeekView';
import { formatISODate as toISODate } from './dateUtils';
import { useCalendarRangeData } from './useCalendarRangeData';
import { useInactivityReset } from './useInactivityReset';
import { stubResizeObserver } from '../../test-utils/resizeObserver';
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
import { itemAt } from '../../test-utils/lookup';

const members: FamilyMember[] = [
  { name: 'Alpha', initial: 'A', color: '#ff6f59', text_color: '#ffffff', pattern: 'solid' },
  { name: 'Sam', initial: 'S', color: '#8b60ed', text_color: '#ffffff', pattern: 'dots' },
];

const makeDay = (date: string, overrides: Partial<FamilyDay> = {}): FamilyDay => ({
  date,
  day_of_month: Number(date.slice(8, 10)),
  is_today: date === '2026-10-27',
  is_weekend: false,
  events: [],
  ...overrides,
});

const makeMonthVM = (days: FamilyMonthDay[], overrides: Partial<FamilyMonthViewModel> = {}): FamilyMonthViewModel => ({
  month_label: 'October 2026',
  month_name: 'October',
  year: 2026,
  month: 10,
  range_start: '2026-10-01',
  range_end: '2026-10-31',
  today: '2026-10-27',
  weekday_headers: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  days,
  ...overrides,
});

const makeHeaderProps = (overrides: Partial<React.ComponentProps<typeof CalendarHeader>> = {}): React.ComponentProps<typeof CalendarHeader> => ({
  customTitle: 'Family Calendar',
  activeView: 'week',
  pageOffset: 0,
  rangeLabelWeek: 'Oct 25 – 31, 2026',
  rangeLabelMonth: 'October 2026',
  rangeLabelDay: 'Tuesday, Oct 27',
  syncMessage: null,
  members,
  onPrev: vi.fn(),
  onNext: vi.fn(),
  onResetDate: vi.fn(),
  onViewSwitch: vi.fn(),
  ...overrides,
});

function setupRangeHook(
  initialView: ViewMode,
  extra: Partial<Parameters<typeof useCalendarRangeData>[0]> = {},
) {
  let activeView = initialView;
  const setActiveView: React.Dispatch<React.SetStateAction<ViewMode>> = (action) => {
    activeView = typeof action === 'function' ? action(activeView) : action;
  };
  const hook = renderHook(
    (props: { activeView: ViewMode }) =>
      useCalendarRangeData({
        id: 'test-cal',
        baseDate: new Date(2026, 9, 27, 10, 0, 0),
        baseWeekStart: new Date(2026, 9, 25, 0, 0, 0),
        weekStep: 7,
        activeView: props.activeView,
        setActiveView,
        ...extra,
      }),
    { initialProps: { activeView: initialView } },
  );
  return { ...hook, getActiveView: () => activeView };
}

describe('CalendarEventModal', () => {
  it('returns null when event is null', () => {
    const { container } = render(<CalendarEventModal event={null} dateLabel="Today" onClose={vi.fn()} />);
    expect(container.firstChild).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes on Escape, close button, and backdrop click without closing on popup click', () => {
    const onClose = vi.fn();
    const props = { event: { id: 'ev-1', title: 'Coffee' } as FamilyEvent, dateLabel: 'Oct 27', onClose };
    const { rerender } = render(<CalendarEventModal {...props} />);
    const dialog = screen.getByRole('dialog', { name: 'Coffee' });
    expect(dialog.getAttribute('data-prevent-screen-swipe')).toBe('true');
    expect(dialog.getAttribute('data-motion')).toBe('reduced');

    rerender(<CalendarEventModal {...props} dateLabel="Oct 28" />);
    fireEvent.pointerDown(dialog);
    fireEvent.click(dialog);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    const backdrop = document.body.querySelector('.cf-modal-backdrop')!;
    fireEvent.pointerDown(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it.each([
    { id: 'mealie-1', title: '🍽️ Pasta Carbonara', location: '/hearth-api/mealie/image/carbonara.jpg', wantSrc: '/hearth-api/mealie/image/carbonara.jpg', wantDescLen: undefined },
    { id: 'mealie-2', title: 'Salmon Bowl', location: 'Kitchen', image_url: '/api/media/recipes/salmon/images/min-original.webp', description: 'B'.repeat(320), wantSrc: '/api/media/recipes/salmon/images/min-original.webp', wantDescLen: 320 },
    { id: 'mealie-3', title: 'Tacos', location: 'data:image/webp;base64,UklGRg==', wantSrc: 'data:image/webp;base64,UklGRg==', wantDescLen: undefined },
  ])('renders Mealie hero image for $id and suppresses location pin', ({ wantSrc, wantDescLen, ...event }) => {
    render(<CalendarEventModal event={event} dateLabel="Oct 27" onClose={vi.fn()} />);
    expect(document.body.querySelector('img')?.getAttribute('src')).toBe(wantSrc);
    expect(document.body.querySelector('.cf-modal-location')).toBeNull();
    if (wantDescLen !== undefined) {
      expect(document.body.querySelector('.cf-modal-description')?.textContent.length).toBe(wantDescLen);
    }
  });

  it('renders standard locations, owner chips with patterns, Mealie emoji stripping, and description truncation', () => {
    const { rerender } = render(
      <CalendarEventModal event={{ id: 'loc-1', title: 'Doctor Appointment', location: 'Medical Center Suite 400' }} dateLabel="Oct 27" onClose={vi.fn()} />,
    );
    expect(document.body.querySelector('.cf-modal-location')?.textContent).toContain('Medical Center Suite 400');
    expect(document.body.querySelector('.cf-modal-popup img:not(.cf-modal-flair-banner img)')).toBeNull();

    rerender(
      <CalendarEventModal
        event={{ id: 'chip-1', title: 'Family Dinner', owners: ['Alpha', 'Sam', 'Kai'], initials: ['A', 'S', 'K'], colors: ['#ff6f59', '#8b60ed', '#10b981'], patterns: ['solid', 'striped', 'outline'] }}
        dateLabel="Oct 27"
        onClose={vi.fn()}
      />,
    );
    const chips = document.body.querySelectorAll('.cf-modal-owner-chip');
    expect(chips).toHaveLength(3);
    expect(itemAt(chips, 0).classList.contains('cf-pattern-solid')).toBe(true);
    expect(itemAt(chips, 0).getAttribute('data-tone')).toBe('neutral');
    expect(itemAt(chips, 1).classList.contains('cf-pattern-striped')).toBe(true);
    expect(itemAt(chips, 2).classList.contains('cf-pattern-outline')).toBe(true);
    expect(itemAt(chips, 2).parentElement?.classList.contains('outline-dashed')).toBe(true);
    expect(Array.from(document.body.querySelectorAll('.cf-modal-owner-badge')).map((el) => el.textContent)).toEqual(['A', 'S', 'K']);

    rerender(
      <CalendarEventModal
        event={{ id: 'm-desc', title: '🍽️ Stew', location: '/hearth-api/mealie/image/stew.jpg', description: '🍽️ '.repeat(5) + 'A'.repeat(300) }}
        dateLabel="Oct 27"
        onClose={vi.fn()}
      />,
    );
    const mealieDesc = document.body.querySelector('.cf-modal-description')?.textContent ?? '';
    expect(mealieDesc).not.toContain('🍽️');
    expect(mealieDesc.endsWith('...')).toBe(false);
    expect(mealieDesc.length).toBeGreaterThan(280);

    rerender(<CalendarEventModal event={{ id: 'norm-desc', title: 'Conference', description: 'B'.repeat(320) }} dateLabel="Oct 27" onClose={vi.fn()} />);
    const normalDesc = document.body.querySelector('.cf-modal-description')?.textContent ?? '';
    expect(normalDesc.endsWith('...')).toBe(true);
    expect(normalDesc.length).toBe(280);
  });
});

describe('CalendarHeader', () => {
  it('switches views via clicks and ArrowRight keyboard navigation', async () => {
    const onViewSwitch = vi.fn();
    const props = makeHeaderProps({ onViewSwitch });
    const { container, rerender } = render(<CalendarHeader {...props} />);
    const fiveDayBtn = container.querySelector('button[data-view="5day"]')!;
    const weekBtn = container.querySelector('button[data-view="week"]')!;
    const monthBtn = container.querySelector('button[data-view="month"]')!;
    expect(fiveDayBtn.getAttribute('aria-selected')).toBe('false');
    expect(weekBtn.getAttribute('aria-selected')).toBe('true');
    expect(monthBtn.getAttribute('aria-selected')).toBe('false');

    rerender(<CalendarHeader {...props} customTitle="Updated Family Calendar" />);
    fireEvent.click(fiveDayBtn);
    fireEvent.click(monthBtn);
    expect(onViewSwitch).toHaveBeenNthCalledWith(1, '5day');
    expect(onViewSwitch).toHaveBeenNthCalledWith(2, 'month');

    rerender(<CalendarHeader {...props} activeView="month" />);
    fireEvent.click(weekBtn);
    expect(onViewSwitch).toHaveBeenLastCalledWith('week');

    rerender(<CalendarHeader {...props} />);
    onViewSwitch.mockClear();
    (weekBtn as HTMLButtonElement).focus();
    await act(async () => {
      fireEvent.keyDown(weekBtn, { key: 'ArrowRight' });
      await Promise.resolve();
    });
    expect(onViewSwitch).toHaveBeenCalledWith('month');
    expect(document.activeElement).toBe(monthBtn);
  });

  it('renders member filter chips, nav buttons, TODAY reset badge, and syncMessage indicator', () => {
    const onSelectMember = vi.fn();
    const onResetDate = vi.fn();
    const onPrev = vi.fn();
    const onNext = vi.fn();
    const base = makeHeaderProps({ selectedMember: 'Alpha', onSelectMember, onResetDate, onPrev, onNext });
    const { container, rerender } = render(<CalendarHeader {...base} />);

    expect(container.querySelector('button[data-member="Alpha"]')?.classList.contains('active')).toBe(true);
    expect(container.querySelector('button[data-member="Sam"]')?.classList.contains('dimmed')).toBe(true);
    fireEvent.click(container.querySelector('button[data-member="Sam"]')!);
    expect(onSelectMember).toHaveBeenCalledWith('Sam');
    expect(container.querySelector('.cf-today-badge')?.classList.contains('hidden')).toBe(true);
    expect(container.querySelector('.cf-sync-indicator')).toBeNull();

    fireEvent.click(container.querySelector('.cf-prev-btn')!);
    fireEvent.click(container.querySelector('.cf-next-btn')!);
    expect(onPrev).toHaveBeenCalledOnce();
    expect(onNext).toHaveBeenCalledOnce();

    rerender(<CalendarHeader {...base} pageOffset={1} syncMessage="Sync failed" />);
    const todayBtn = container.querySelector('.cf-today-badge')!;
    expect(todayBtn.classList.contains('hidden')).toBe(false);
    fireEvent.click(todayBtn);
    expect(onResetDate).toHaveBeenCalledOnce();
    const syncEl = container.querySelector('.cf-sync-indicator')!;
    expect(syncEl.getAttribute('role')).toBe('status');
    expect(syncEl.getAttribute('aria-live')).toBe('polite');
    expect(syncEl.textContent).toBe('Sync failed');

    // Pattern fallback and missing onSelectMember.
    const anonMember = { initial: 'X', color: '#123456' } as unknown as FamilyMember;
    const anon = render(<CalendarHeader {...makeHeaderProps({ activeView: 'day', members: [anonMember] })} />);
    const anonChip = anon.container.querySelector('.cf-member-chip')!;
    expect(anonChip.classList.contains('cf-pattern-solid')).toBe(true);
    fireEvent.click(anonChip);

    const patterned = render(
      <CalendarHeader
        {...makeHeaderProps({
          activeView: 'month',
          members: [
            { name: 'Dotted', initial: 'D', color: '#f5c2e7', text_color: '#1e1e2e', pattern: 'dots' },
            { name: 'Outlined', initial: 'O', color: '#94e2d5', text_color: '#1e1e2e', pattern: 'outline' },
          ],
        })}
      />,
    );
    expect(patterned.container.querySelector('button[data-member="Dotted"]')?.classList.contains('cf-pattern-dots-surface')).toBe(false);
  });

  it.each([
    { activeView: 'day' as const, visible: '.cf-label-day', text: 'Tuesday, Oct 27', hidden: ['.cf-label-week', '.cf-label-month'] },
    { activeView: 'month' as const, visible: '.cf-label-month', text: 'October 2026', hidden: ['.cf-label-week', '.cf-label-day'] },
  ])('shows matching range label for $activeView view with empty members', ({ activeView, visible, text, hidden }) => {
    const { container } = render(<CalendarHeader {...makeHeaderProps({ activeView, members: [] })} />);
    const visEl = container.querySelector(visible)!;
    expect(visEl.classList.contains('hidden')).toBe(false);
    expect(visEl.textContent).toBe(text);
    for (const sel of hidden) expect(container.querySelector(sel)?.classList.contains('hidden')).toBe(true);
    expect(container.querySelector('.cf-legend')).toBeNull();
  });
});

describe('CalendarMonthView & CalendarWeekView', () => {
  describe('CalendarMonthView', () => {
    it('renders empty state when no month data or members', () => {
      const { container } = render(<CalendarMonthView activeView="month" monthVM={undefined} members={[]} onOpenModal={vi.fn()} />);
      expect(container.textContent).toContain('No calendar data yet');
    });

    it('handles day header, more button, event title, event_title-only, and day trigger interactions', () => {
      const onSelectDay = vi.fn();
      const onOpenModal = vi.fn();
      const ev = { id: 'm-1', title: 'Dinner Meeting' };
      const monthVM = makeMonthVM([{
        date: '2026-10-27', day_of_month: 27, is_current_month: true, is_today: true, is_weekend: false,
        events: [ev, { id: '2', title: 'Ev 2' }, { id: '3', title: 'Ev 3' }],
        event_title: 'Dinner Meeting',
      }]);
      const { container, rerender } = render(<CalendarMonthView activeView="month" monthVM={monthVM} members={members} onOpenModal={onOpenModal} onSelectDay={onSelectDay} />);
      fireEvent.click(container.querySelector('.cf-month-day-header')!);
      rerender(<CalendarMonthView activeView="day" monthVM={monthVM} members={members} onOpenModal={onOpenModal} onSelectDay={onSelectDay} />);
      fireEvent.click(container.querySelector('.cf-month-more')!);
      expect(onSelectDay).toHaveBeenCalledTimes(2);
      expect(onSelectDay).toHaveBeenCalledWith('2026-10-27');

      fireEvent.click(container.querySelector('.cf-month-event-title')!);
      expect(onOpenModal).toHaveBeenCalledWith(ev, '2026-10-27');
      fireEvent.click(container.querySelector('.cf-month-day-trigger')!);
      expect(onOpenModal).toHaveBeenCalledTimes(2);

      // event_title without events array.
      const titleOnly = makeMonthVM([{ date: '2026-10-27', day_of_month: 27, is_current_month: true, is_today: true, is_weekend: false, event_title: 'Only Title Event' }]);
      onOpenModal.mockClear();
      rerender(<CalendarMonthView activeView="month" monthVM={titleOnly} members={members} onOpenModal={onOpenModal} />);
      fireEvent.click(container.querySelector('.cf-month-event-title')!);
      expect(onOpenModal).toHaveBeenCalledWith({ id: '2026-10-27', title: 'Only Title Event' }, '2026-10-27');
      fireEvent.click(container.querySelector('.cf-month-day-trigger')!);
      expect(onOpenModal).toHaveBeenCalledTimes(2);
    });

    it('renders month dots with pattern, member color, and shared dot styling', () => {
      const monthVM = makeMonthVM([{
        date: '2026-10-27', day_of_month: 27, is_current_month: true, is_today: false, is_weekend: false,
        dots: [
          { name: 'Alpha', color: '#ff6f59', member_index: 0, pattern: 'solid' },
          { name: 'Shared Event', is_shared: true },
        ] as unknown as NonNullable<FamilyMonthDay['dots']>,
      }]);
      const { container } = render(<CalendarMonthView activeView="month" monthVM={monthVM} members={members} onOpenModal={vi.fn()} />);
      const dots = container.querySelectorAll('.cf-month-dot');
      expect(dots).toHaveLength(2);
      expect(itemAt(dots, 0).classList.contains('cf-pattern-solid')).toBe(true);
      expect(itemAt(dots, 0).classList.contains('cf-member-0')).toBe(true);
      expect(itemAt(dots, 1).classList.contains('cf-dot-shared')).toBe(true);
    });
  });

  describe('CalendarWeekView', () => {
    it('renders empty state when daysToRender or members is empty', () => {
      const { container } = render(<CalendarWeekView activeView="week" daysToRender={[]} visibleAllDayEvents={[]} members={[]} currentDateISO="2026-10-27" onOpenModal={vi.fn()} />);
      expect(container.textContent).toContain('No calendar data yet');
    });

    it('renders Mealie and normal all-day spans, single/multi wrapping, and column all_day events', () => {
      const onOpenModal = vi.fn();
      const spans: FamilySpanEvent[] = [
        { id: 'mealie-span-1', title: '🍽️ Tacos Dinner', start_col: 1, col_span: 1, image_url: '/api/media/recipes/tacos/images/min-original.webp', color: '#ff6f59', text_color: '#ffffff', pattern: 'stripes' },
        { id: 'normal-span-1', title: 'All Day Workshop', start_col: 2, col_span: 2, color: '#8b60ed', text_color: '#ffffff', pattern: 'dots' },
      ];
      const days = [makeDay('2026-10-27'), makeDay('2026-10-28'), makeDay('2026-10-29')];
      const { container, rerender } = render(
        <CalendarWeekView activeView="week" daysToRender={days} visibleAllDayEvents={spans} members={members} currentDateISO="2026-10-27" onOpenModal={onOpenModal} />,
      );
      expect(container.querySelector('img[src="/api/media/recipes/tacos/images/min-original.webp"]')).not.toBeNull();
      expect(container.querySelector('.cf-mealie-icon')).not.toBeNull();
      expect(container.querySelector('.cf-pattern-stripes')).not.toBeNull();
      expect(container.querySelector('.cf-pattern-dots')).not.toBeNull();
      expect(container.querySelector('[data-event-id="mealie-span-1"] strong')?.classList.contains('line-clamp-2')).toBe(true);
      const multiStrong = container.querySelector('[data-event-id="normal-span-1"] strong')!;
      expect(multiStrong.classList.contains('truncate')).toBe(true);
      expect(multiStrong.classList.contains('line-clamp-2')).toBe(false);
      fireEvent.click(itemAt(container.querySelectorAll('.cf-event.cf-allday'), 0));
      expect(onOpenModal).toHaveBeenCalledOnce();

      // Column all_day fallback when visibleAllDayEvents is empty.
      const colDays = [makeDay('2026-10-27', {
        all_day: [
          { id: 'col-allday-1', title: '🍽️ Tacos Lunch', location: '/hearth-api/mealie/image/tacos.jpg', color: '#8b60ed', text_color: '#ffffff' },
          { id: 'col-allday-2', title: 'Standard All Day', color: '#ff6f59', text_color: '#ffffff' },
        ],
      })];
      rerender(<CalendarWeekView activeView="week" daysToRender={colDays} visibleAllDayEvents={[]} members={members} currentDateISO="2026-10-27" onOpenModal={onOpenModal} />);
      const colItems = container.querySelectorAll('.cf-day-allday-col .cf-event.cf-allday');
      expect(colItems).toHaveLength(2);
      expect(itemAt(colItems, 0).querySelector('strong')?.classList.contains('line-clamp-2')).toBe(true);
      fireEvent.click(itemAt(colItems, 0));
      fireEvent.keyDown(itemAt(colItems, 0), { key: 'Enter' });
      fireEvent.keyDown(itemAt(colItems, 0), { key: ' ' });
      expect(onOpenModal).toHaveBeenCalledWith(expect.objectContaining({ id: 'col-allday-1' }), '2026-10-27');
    });

    it('renders early/late edge events, day headers, and timeline/hour/12h markers', () => {
      const onOpenModal = vi.fn();
      const onSelectDay = vi.fn();
      const days = [makeDay('2026-10-27', {
        early_events: [{ id: 'early-1', title: 'Morning Yoga', start: '06:00', top_pct: 0, height_pct: 0, left_pct: 0, width_pct: 100, color: '#8b60ed', text_color: '#ffffff', pattern: 'dots', location: 'Studio A' }],
        late_events: [{ id: 'late-1', title: 'Night Run', start: '22:30', top_pct: 0, height_pct: 0, left_pct: 0, width_pct: 100, color: '#ff6f59', text_color: '#ffffff', pattern: 'dots', location: 'Track' }],
        events: [{ id: 'timed-1', title: 'Midday Sync', start: '12:00', end: '13:00', top_pct: 40, height_pct: 15, left_pct: 0, width_pct: 100, pattern: 'dots' }],
      })];
      const { container, rerender } = render(<CalendarWeekView activeView="week" daysToRender={days} visibleAllDayEvents={[]} members={members} currentDateISO="2026-10-27" onOpenModal={onOpenModal} onSelectDay={onSelectDay} />);
      const earlyEv = container.querySelector('.cf-early-band .cf-edge-event')!;
      const lateEv = container.querySelector('.cf-late-band .cf-edge-event')!;
      expect(earlyEv.textContent).toContain('06:00 Morning Yoga');
      expect(lateEv.textContent).toContain('22:30 Night Run');
      fireEvent.click(earlyEv);
      fireEvent.click(lateEv);
      fireEvent.click(container.querySelector('.cf-day-header')!);
      expect(onOpenModal).toHaveBeenCalledWith(expect.objectContaining({ id: 'early-1' }), '2026-10-27');
      expect(onOpenModal).toHaveBeenCalledWith(expect.objectContaining({ id: 'late-1' }), '2026-10-27');
      expect(onSelectDay).toHaveBeenCalledWith('2026-10-27');

      const baseVM: FamilyViewModel = { range_start: '2026-10-25', range_end: '2026-10-31', range_label: 'Oct 25 – 31', today: '2026-10-27' };
      const vmCases: [FamilyViewModel, string[]][] = [
        [{ ...baseVM, timeline_markers: [{ label: '09:00', top_pct: 10, is_start: true }, { label: '17:00', top_pct: 90, is_end: true }] }, ['09:00', '17:00']],
        [{ ...baseVM, hour_markers: ['08:00', '12:00', '16:00'] }, ['08:00', '12:00', '16:00']],
        [{ ...baseVM, time_format: '12h', timeline_markers: [{ label: '9am', top_pct: 0, is_start: true }, { label: '12pm', top_pct: 25 }, { label: '8pm', top_pct: 100, is_end: true }] }, ['9a', '12p', '8p']],
      ];
      for (const [vm, want] of vmCases) {
        rerender(<CalendarWeekView activeView="week" weekVM={vm} daysToRender={days} visibleAllDayEvents={[]} members={members} currentDateISO="2026-10-27" onOpenModal={vi.fn()} />);
        expect(Array.from(container.querySelectorAll('.cf-hour-marker')).map((el) => el.textContent)).toEqual(want);
      }
    });

    it('renders headerless event cards with off-hour minute badges and multi-owner left border bars only', () => {
      const days = [makeDay('2026-10-27', {
        events: [
          { id: 'ev-on-hour-single', title: 'Standup', start: '09:00', end: '09:30', top_pct: 10, height_pct: 3.5, left_pct: 0, width_pct: 100, owners: ['Alpha'], initials: ['A'], colors: ['#ff6f59'], color: '#ff6f59', text_color: '#ffffff' },
          { id: 'ev-back-to-back', title: 'Followup', start: '09:30', end: '10:00', top_pct: 13.5, height_pct: 3.5, left_pct: 0, width_pct: 100, owners: ['Alpha'], initials: ['A'], colors: ['#ff6f59'], color: '#ff6f59', text_color: '#ffffff' },
          { id: 'ev-off-hour-multi', title: 'Family Dinner', start: '18:30', end: '20:00', location: 'Home', top_pct: 60, height_pct: 20, left_pct: 0, width_pct: 100, owners: ['Alpha', 'Sam'], initials: ['A', 'S'], colors: ['#ff6f59', '#8b60ed'], color: '#ff6f59', text_color: '#ffffff' },
          { id: 'ev-initials-fallback', title: 'Soccer Pickup', start: '16:15', end: '17:00', top_pct: 40, height_pct: 10, left_pct: 0, width_pct: 100, initials: ['A', 'S'], color: '#ff6f59', text_color: '#ffffff' },
          { id: 'ev-no-color-multi', title: 'Uncolored Shared', start: '11:00', end: '11:30', top_pct: 20, height_pct: 10, left_pct: 0, width_pct: 100, owners: ['UnknownA', 'UnknownB'] },
        ],
      })];
      const { container } = render(
        <CalendarWeekView activeView="week" weekVM={{ range_start: '2026-10-25', range_end: '2026-10-31', range_label: 'Oct 25 – 31', today: '2026-10-27', time_format: '12h' }} daysToRender={days} visibleAllDayEvents={[]} members={members} currentDateISO="2026-10-27" onOpenModal={vi.fn()} />,
      );
      expect(container.querySelector('.cf-event-header')).toBeNull();
      expect(container.querySelector('.cf-event-time')).toBeNull();
      expect(container.querySelector('.cf-event-initials')).toBeNull();

      const single = container.querySelector('[data-event-id="ev-on-hour-single"]')!;
      const followup = container.querySelector('[data-event-id="ev-back-to-back"]')!;
      expect(single.querySelector('.cf-event-min-badge')).toBeNull();
      expect(single.querySelector('.cf-event-owner-bar')).toBeNull();
      expect(Number(/([\d.]+)%/.exec((single.parentElement as HTMLElement).style.minHeight)?.[1])).toBe(3.5);
      expect(Number(/([\d.]+)%/.exec((followup.parentElement as HTMLElement).style.minHeight)?.[1])).toBe(6.5);
      expect(single.getAttribute('aria-label')).toContain('9am to 9:30am');
      expect(single.getAttribute('title')).toContain('9am–9:30am: Standup');

      const multi = container.querySelector('[data-event-id="ev-off-hour-multi"]')!;
      expect(multi.classList.contains('cf-event-multi-owner')).toBe(true);
      expect(multi.querySelector('.cf-event-tinted.cf-event-multi-owner-surface')).not.toBeNull();
      expect(multi.querySelector('.cf-event-owner-bar')?.getAttribute('aria-hidden')).toBe('true');
      expect(Array.from(multi.querySelectorAll<HTMLElement>('.cf-event-owner-segment')).map((el) => el.style.getPropertyValue('--cf-owner-color'))).toEqual(['#ff6f59', '#8b60ed']);
      expect((multi.parentElement as HTMLElement).style.minHeight).toBe('2.25rem');
      expect(multi.getAttribute('aria-label')).toContain('Family Dinner, 6:30pm to 8pm, Home');

      const fallback = container.querySelector('[data-event-id="ev-initials-fallback"]')!;
      expect(fallback.querySelector('.cf-event-min-badge')?.textContent).toBe(':15');
      expect(fallback.querySelectorAll('.cf-event-owner-segment')).toHaveLength(2);

      const uncolored = container.querySelector('[data-event-id="ev-no-color-multi"]')!;
      expect(itemAt(uncolored.querySelectorAll<HTMLElement>('.cf-event-owner-segment'), 0).style.getPropertyValue('--cf-owner-color')).toBe('');
      expect(uncolored.querySelector('.cf-event-title')?.parentElement?.classList.contains('pl-1')).toBe(true);
    });

    it('renders full-bleed meal cards in .cf-week-meal-row without cold-mount ResizeObserver or layout reads', () => {
      const onOpenModal = vi.fn();
      const { observe } = stubResizeObserver();
      const rafCallbacks: FrameRequestCallback[] = [];
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => rafCallbacks.push(cb));
      const clientH = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(40);
      const offsetH = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(20);
      const scrollH = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(50);

      const days = [makeDay('2026-10-27', {
        meals: [
          { id: 'meal-1', title: '🍽️ Creamy Tuscan Chicken', location: 'Kitchen', image_url: '/hearth-api/mealie/image/tuscan.jpg', description: 'Recipe notes', color: '#10b981', text_color: '#ffffff', pattern: 'dots', owners: ['Alpha'] },
          { id: 'meal-2', title: 'Tacos Night', color: '#8b60ed', text_color: '#ffffff', owners: ['Sam'] },
        ],
        events: [{ id: 'ev-fit-1', title: 'Standup', start: '09:00', end: '09:30', location: 'Room A', top_pct: 10, height_pct: 10, left_pct: 0, width_pct: 100, color: '#ff6f59', text_color: '#ffffff' }],
      })];
      const { container } = render(<CalendarWeekView activeView="week" daysToRender={days} visibleAllDayEvents={[]} members={members} currentDateISO="2026-10-27" onOpenModal={onOpenModal} />);
      act(() => { while (rafCallbacks.length > 0) rafCallbacks.shift()?.(performance.now()); });

      expect(container.querySelector('.cf-day .cf-day-meal-bar')).toBeNull();
      const mealPills = container.querySelectorAll('.cf-week-meal-row .cf-day-meal-bar .cf-event.cf-mealie-bar.cf-event-clickable');
      expect(mealPills).toHaveLength(2);
      const first = mealPills[0] as HTMLElement;
      expect(first.classList.contains('cf-pattern-dots')).toBe(true);
      expect(first.classList.contains('cf-mealie-card')).toBe(true);
      expect(first.getAttribute('data-event-image-url')).toBe('/hearth-api/mealie/image/tuscan.jpg');
      expect(first.querySelector('.cf-mealie-pill')?.textContent).toBe('Dinner');
      expect(first.querySelector('.cf-mealie-title')?.textContent).toBe('Creamy Tuscan Chicken');
      expect(first.querySelector('img.cf-mealie-photo')?.getAttribute('src')).toBe('/hearth-api/mealie/image/tuscan.jpg');
      expect(itemAt(mealPills, 1).querySelector('img')).toBeNull();
      fireEvent.click(first);
      expect(onOpenModal).toHaveBeenCalledWith(expect.objectContaining({ id: 'meal-1' }), '2026-10-27');

      expect(container.querySelector('.cf-day-event .cf-event-location')?.textContent).toBe('Room A');
      expect(observe).not.toHaveBeenCalled();
      expect(clientH).not.toHaveBeenCalled();
      expect(offsetH).not.toHaveBeenCalled();
      expect(scrollH).not.toHaveBeenCalled();
    });
  });
});

describe('useCalendarRangeData & useInactivityReset', () => {
  beforeEach(() => { vi.useFakeTimers(); });

  describe('useCalendarRangeData', () => {
    it('forwards ?node query param and evicts LRU cache beyond 20 entries', async () => {
      const fetchMock = vi.fn().mockImplementation(() =>
        Promise.resolve(new Response(JSON.stringify({ view_model: { active_view: 'week', week: { range_start: '2026-10-25', days: [] } } }), { status: 200 })),
      );
      vi.stubGlobal('fetch', fetchMock);
      const origHref = window.location.href;
      window.history.replaceState({}, '', '?node=kiosk-1');
      try {
        const { result } = setupRangeHook('week', { cachedRangeStartConfig: '2026-01-01', cachedRangeEndConfig: '2026-12-31' });
        const base = new Date(2026, 9, 27, 10, 0, 0).getTime();
        for (let i = 1; i <= 21; i++) {
          await act(async () => { await result.current.loadDateView(new Date(base + i * 86400000), 'day', () => {}); });
        }
        expect(itemAt(fetchMock.mock.calls, fetchMock.mock.calls.length - 1)[0]).toContain('&node=kiosk-1');
        const countBefore = fetchMock.mock.calls.length;
        await act(async () => { await result.current.loadDateView(new Date(base + 21 * 86400000), 'day', () => {}); });
        expect(fetchMock.mock.calls).toHaveLength(countBefore);
      } finally {
        window.history.replaceState({}, '', origHref);
      }
    });

    it('rolls back state and clears "Sync failed" after 2500ms on fetch error', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('Server Error', { status: 500 })));
      const rollback = vi.fn();
      const { result } = setupRangeHook('week');
      await act(async () => { await result.current.loadDateView(new Date('2026-11-03'), 'week', rollback); });
      expect(rollback).toHaveBeenCalled();
      expect(result.current.syncMessage).toBe('Sync failed');
      act(() => { vi.advanceTimersByTime(2600); });
      expect(result.current.syncMessage).toBeNull();
    });

    it.each([
      ['day', 'pageNext', '2026-10-25', '2026-10-27'],
      ['day', 'pagePrev', '2026-10-27', '2026-10-31'],
      ['5day', 'pageNext', '2026-10-25', '2026-10-31'],
      ['5day', 'pagePrev', '2026-10-27', '2026-10-31'],
      ['week', 'pageNext', '2026-10-25', '2026-10-31'],
      ['week', 'pagePrev', '2026-10-25', '2026-10-31'],
      ['month', 'pageNext', '2026-10-01', '2026-10-31'],
      ['month', 'pagePrev', '2026-10-01', '2026-10-31'],
    ] as const)('displays "Not synced yet" at cached boundary in %s on %s', (view, action, start, end) => {
      const { result } = setupRangeHook(view, { cachedRangeStartConfig: start, cachedRangeEndConfig: end });
      act(() => { result.current[action](); });
      expect(result.current.syncMessage).toBe('Not synced yet');
    });

    const selectDayEntryVM = { week: { range_start: '2026-10-25', range_end: '2026-10-31', days: [makeDay('2026-10-25'), makeDay('2026-10-26'), makeDay('2026-10-27'), makeDay('2026-10-28')] } };
    const selectDayNextWeekVM = { week: { range_start: '2026-11-01', range_end: '2026-11-07', days: [makeDay('2026-11-02')] } };

    it.each([
      { name: 'currentWeek base hit', initialVM: undefined, target: '2026-10-27', mode: 'none', wantView: 'day' as ViewMode, wantDate: '2026-10-27', wantWeek: null, wantFetch: false, wantMsg: null },
      { name: 'currentWeek non-base hit', initialVM: selectDayNextWeekVM, target: '2026-11-02', mode: 'none', wantView: 'day' as ViewMode, wantDate: '2026-11-02', wantWeek: '2026-11-01', wantFetch: false, wantMsg: null },
      { name: 'entryWeek fallback hit', initialVM: selectDayNextWeekVM, target: '2026-10-25', mode: 'none', wantView: 'day' as ViewMode, wantDate: '2026-10-25', wantWeek: null, wantFetch: false, wantMsg: null },
      { name: 'uncached remote fetch', initialVM: undefined, target: '2026-11-15', mode: 'ok', wantView: 'day' as ViewMode, wantDate: '2026-11-15', wantWeek: null, wantFetch: true, wantMsg: null },
      { name: 'fetch-error rollback', initialVM: undefined, target: '2026-11-20', mode: 'error', wantView: 'week' as ViewMode, wantDate: null, wantWeek: null, wantFetch: true, wantMsg: 'Sync failed' },
    ])('handles selectDayView for $name', async ({ initialVM, target, mode, wantView, wantDate, wantWeek, wantFetch, wantMsg }) => {
      const fetchSpy = vi.fn();
      if (mode === 'ok') fetchSpy.mockResolvedValue({ ok: true, json: async () => ({ day: { days: [{ date: target }] } }) });
      if (mode === 'error') fetchSpy.mockRejectedValue(new Error('Network error'));
      vi.stubGlobal('fetch', fetchSpy);

      const { result, getActiveView } = setupRangeHook('week', { entryViewModel: selectDayEntryVM });
      if (initialVM) act(() => { result.current.setCurrentViewModel(initialVM); });
      await act(async () => { result.current.selectDayView(target); });

      expect(getActiveView()).toBe(wantView);
      expect(wantDate ? toISODate(result.current.pagedDate!) : result.current.pagedDate).toBe(wantDate);
      expect(wantWeek ? toISODate(result.current.pagedWeekStart!) : result.current.pagedWeekStart).toBe(wantWeek);
      if (wantFetch) expect(fetchSpy).toHaveBeenCalled(); else expect(fetchSpy).not.toHaveBeenCalled();
      expect(result.current.syncMessage).toBe(wantMsg);
    });

    it('handles resetToBaseline, pagePrev, resetDate, and forward/back stepping across views', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ view_model: { days: [], range_start: '2026-09-01', range_end: '2026-11-30' } }),
      });
      vi.stubGlobal('fetch', fetchMock);
      const { result, rerender, getActiveView } = setupRangeHook('month');
      await act(async () => { result.current.resetToBaseline('week'); });
      expect(getActiveView()).toBe('week');
      expect(fetchMock).toHaveBeenCalled();

      for (const view of ['day', 'week', 'month'] as const) {
        act(() => { result.current.handleViewSwitch(view); });
        rerender({ activeView: view });
        await act(async () => { result.current.pageNext(); });
        rerender({ activeView: view });
        expect(result.current.isAtBaseDate).toBe(false);
        act(() => { result.current.pagePrev(); });
        rerender({ activeView: view });
        expect(result.current.isAtBaseDate).toBe(true);
      }
      act(() => { result.current.resetDate(); });
      expect(result.current.pagedDate).toBeNull();
      expect(result.current.pagedWeekStart).toBeNull();
    });
  });

  describe('useInactivityReset', () => {
    it('pauses store, resets after 60s of inactivity, resets timer on activity, and ignores callback churn', () => {
      const pauseSpy = vi.spyOn(useDisplayStore.getState(), 'pause');
      const resumeSpy = vi.spyOn(useDisplayStore.getState(), 'resume');
      const addSpy = vi.spyOn(window, 'addEventListener');
      const firstReset = vi.fn();
      const secondReset = vi.fn();

      const { result, rerender } = renderHook(
        ({ isInteractive, onReset }: { isInteractive: boolean; onReset: () => void }) => useInactivityReset({ isInteractive, onReset }),
        { initialProps: { isInteractive: false, onReset: firstReset } },
      );
      expect(pauseSpy).not.toHaveBeenCalled();

      rerender({ isInteractive: true, onReset: firstReset });
      expect(pauseSpy).toHaveBeenCalledOnce();
      act(() => { vi.advanceTimersByTime(40_000); result.current.handleUserActivity(); vi.advanceTimersByTime(45_000); });
      expect(firstReset).not.toHaveBeenCalled();

      rerender({ isInteractive: true, onReset: secondReset });
      expect(addSpy).not.toHaveBeenCalled();
      expect(pauseSpy).toHaveBeenCalledOnce();

      act(() => { vi.advanceTimersByTime(15_000); });
      expect(firstReset).not.toHaveBeenCalled();
      expect(secondReset).toHaveBeenCalledOnce();
      expect(resumeSpy).toHaveBeenCalledOnce();

      // Activity after timeout completes does not re-arm timer.
      act(() => { result.current.handleUserActivity(); vi.advanceTimersByTime(60_000); });
      expect(secondReset).toHaveBeenCalledOnce();
    });
  });

  describe('Special Day Highlights & Event Flairs', () => {
    it.each([
      ["Maya's Birthday", 'birthday'],
      ['Sam Bday Bash', 'birthday'],
      ['Grandpa B-day', 'birthday'],
      ['Graduation Party', 'party'],
      ['Dentist Appointment', 'dentist'],
      ['Orthodontist Visit', 'dentist'],
      ['Movie Night', 'movie'],
      ['Film Screening', 'movie'],
      ['Flight to Chicago', 'flight'],
      ['Airline Booking', 'flight'],
      ['Soccer Practice', 'sports'],
      ['Baseball Game', 'sports'],
      ['Thanksgiving Dinner', 'holiday'],
      ['Halloween Trick or Treat', 'holiday'],
      ['Veterans Day', 'holiday'],
      ['Regular Meeting', null],
      ['', null],
      [undefined, null],
    ] as const)('detectEventFlair(%p) -> %p', (title, want) => {
      expect(detectEventFlair(title)).toBe(want);
    });

    it('detects family birthdays, excludes work/friend birthdays, detects holidays, and bounds regex caches', () => {
      const family: FamilyMember[] = [
        { name: 'Alpha', initial: 'A', color: '#ff0000', text_color: '#fff', pattern: 'solid' },
        { name: 'Maya', initial: 'M', color: '#00ff00', text_color: '#fff', pattern: 'solid' },
      ];
      expect(detectDaySpecialStatus([{ id: '1', title: "Maya's Birthday" }], family)).toBe('birthday');
      expect(detectDaySpecialStatus([{ id: '2', title: 'Birthday Dinner', owners: ['Alpha'] }], family)).toBe('birthday');
      expect(detectDaySpecialStatus([{ id: '3', title: 'Happy Birthday!', member: 'Maya' } as unknown as FamilyEvent], family)).toBe('birthday');
      expect(detectDaySpecialStatus([{ id: '12', title: 'Alpha’s bday' }], family)).toBe('birthday');
      for (const title of ['Family Birthday', 'Birthday', 'Birthday Pizza', 'Birthday Bowling', 'Office birthday']) {
        expect(detectDaySpecialStatus([{ id: 'a', title, owners: ['Alpha'], initials: ['A'] }], family)).toBe('birthday');
      }
      for (const title of ['Dave (Work) Birthday', 'Coworker Birthday - Lunch', "Charlie's Birthday", "Amelie Zeng's birthday", 'Amelie Zeng’s bday', 'Happy birthday Amelie', 'Amelie Zeng birthday']) {
        expect(detectDaySpecialStatus([{ id: 'x', title, owners: ['Alpha'], initials: ['A'] }], family)).toBeNull();
      }
      expect(detectDaySpecialStatus([{ id: 'w', title: 'Bob Birthday', owners: ['(Work)'] }], family)).toBeNull();
      expect(detectDaySpecialStatus([{ id: 'h1', title: 'Thanksgiving Day' }], [])).toBe('holiday');
      expect(detectDaySpecialStatus([{ id: 'h2', title: 'Day Off', calendar: 'US Holidays' } as unknown as FamilyEvent], [])).toBe('holiday');
      expect(detectDaySpecialStatus([{ id: 'h3', title: 'Regular Team Sync' }], [])).toBeNull();
      expect(detectDaySpecialStatus([], [])).toBeNull();

      // Per-member regex compilation cache.
      const cacheMembers: FamilyMember[] = [
        { name: '  Zoe-Test  ', initial: 'Z', color: '#ff0000', text_color: '#fff', pattern: 'solid' },
        { name: '   ', initial: 'B', color: '#00ff00', text_color: '#fff', pattern: 'solid' },
        { name: 'J.R.', initial: 'J', color: '#0000ff', text_color: '#fff', pattern: 'solid' },
      ];
      let zoeCompiles = 0;
      const OriginalRegExp = globalThis.RegExp;
      vi.stubGlobal('RegExp', new Proxy(OriginalRegExp, {
        construct(target, args, newTarget) {
          if (typeof args[0] === 'string' && args[0].includes('zoe-test')) zoeCompiles += 1;
          return Reflect.construct(target, args, newTarget);
        },
      }));
      try {
        expect(detectDaySpecialStatus([{ id: 'z1', title: "ZOE-TEST'S Birthday" }], cacheMembers)).toBe('birthday');
        expect(detectDaySpecialStatus([{ id: 'z2', title: 'zoe-test’s bday' }], cacheMembers)).toBe('birthday');
        expect(detectDaySpecialStatus([{ id: 'z3', title: 'Birthday', owners: ['zoe-test'] }], cacheMembers)).toBe('birthday');
        expect(zoeCompiles).toBe(1);
        expect(detectDaySpecialStatus([{ id: 'jr1', title: "J.R.'s birthday" }], cacheMembers)).toBe('birthday');
        expect(detectDaySpecialStatus([{ id: 'jr2', title: "JXRX's birthday" }], cacheMembers)).toBeNull();
        expect(detectDaySpecialStatus([{ id: 'blank', title: 'Birthday', initials: ['B'] }], cacheMembers)).toBeNull();
      } finally {
        vi.unstubAllGlobals();
      }

      // Bounded 512-entry namesOtherBirthdayPerson cache.
      const execSpy = vi.spyOn(RegExp.prototype, 'exec');
      const countUnicodeExecs = () => execSpy.mock.contexts.filter((re) => re instanceof RegExp && re.source.includes('\\p{L}')).length;
      const title = "UniqueFriend0's birthday";
      expect(detectDaySpecialStatus([{ id: 'c1', title, owners: ['Alpha'] }], family)).toBeNull();
      const afterFirst = countUnicodeExecs();
      expect(afterFirst).toBe(1);
      expect(detectDaySpecialStatus([{ id: 'c2', title, owners: ['Alpha'] }], family)).toBeNull();
      expect(countUnicodeExecs()).toBe(afterFirst);
      for (let i = 1; i <= 512; i++) {
        detectDaySpecialStatus([{ id: `fill-${i}`, title: `UniqueFriend${i}'s birthday`, owners: ['Alpha'] }], family);
      }
      const beforeEvicted = countUnicodeExecs();
      expect(detectDaySpecialStatus([{ id: 'c3', title, owners: ['Alpha'] }], family)).toBeNull();
      expect(countUnicodeExecs()).toBe(beforeEvicted + 1);
    });

    it.each([
      { flair: 'birthday', title: "Alpha's Birthday Party" },
      { flair: 'party', title: 'Family Celebration' },
      { flair: 'dentist', title: 'Dentist Checkup' },
      { flair: 'movie', title: 'Cinema Movie Night' },
      { flair: 'flight', title: 'Flight to SFO' },
      { flair: 'sports', title: 'Soccer Game' },
      { flair: 'holiday', title: 'Thanksgiving Day' },
    ] as const)('renders watermark and modal flair banner for $flair', ({ flair, title }) => {
      const wm = render(renderEventFlairWatermark(flair));
      expect(wm.container.querySelector('.cf-event-flair-watermark')).not.toBeNull();
      expect(wm.container.querySelector('[data-slot="mask-icon"]')).not.toBeNull();
      render(<CalendarEventModal event={{ id: `flair-${flair}`, title }} dateLabel="Oct 27" onClose={vi.fn()} eventFlair={true} />);
      expect(document.body.querySelector(`.cf-modal-flair-banner.cf-modal-flair-${flair}`)).not.toBeNull();
    });

    it('respects eventFlair={false} and Mealie hero suppression in modal and CalendarAllDayBand', () => {
      const modal = render(<CalendarEventModal event={{ id: 'bday-1', title: "Alpha's Birthday Party" }} dateLabel="Oct 27" onClose={vi.fn()} eventFlair={false} />);
      expect(document.body.querySelector('.cf-modal-flair-banner')).toBeNull();
      modal.rerender(<CalendarEventModal event={{ id: 'mealie-flair', title: 'Birthday Cake', location: '/hearth-api/mealie/image/cake.jpg' }} dateLabel="Oct 27" onClose={vi.fn()} eventFlair={true} />);
      expect(document.body.querySelector('.cf-modal-flair-banner')).toBeNull();
      expect(document.body.querySelector('img')).not.toBeNull();

      const spanEv: FamilySpanEvent = { id: 'span-movie', title: 'Film Festival', start: '2026-10-27', end: '2026-10-27', all_day: true, start_col: 1, col_span: 1, color: '#6366f1', text_color: '#ffffff' };
      const band = render(<CalendarAllDayBand activeView="week" daysToRender={[makeDay('2026-10-27', { weekday_abbr: 'Tue' })]} visibleAllDayEvents={[spanEv]} currentDateISO="2026-10-27" onOpenModal={vi.fn()} eventFlair={true} />);
      expect(band.container.querySelector('.cf-allday.cf-flair-movie')).not.toBeNull();
      expect(band.container.querySelector('.cf-event-flair-watermark')).not.toBeNull();
      band.rerender(<CalendarAllDayBand activeView="week" daysToRender={[makeDay('2026-10-27', { weekday_abbr: 'Tue' })]} visibleAllDayEvents={[spanEv]} currentDateISO="2026-10-27" onOpenModal={vi.fn()} eventFlair={false} />);
      expect(band.container.querySelector('.cf-flair-movie')).toBeNull();
      expect(band.container.querySelector('.cf-event-flair-watermark')).toBeNull();
    });

    it('renders special day highlights, custom birthday/special_days labels, and excludes friend birthdays', () => {
      const monthVM = makeMonthVM([
        { date: '2026-10-25', day_of_month: 25, is_current_month: true, is_today: false, is_weekend: true, events: [{ id: 'bday', title: "Alpha's Birthday" }] },
        { date: '2026-10-26', day_of_month: 26, is_current_month: true, is_today: false, is_weekend: false, events: [{ id: 'holiday', title: 'Halloween' }] },
        { date: '2026-10-27', day_of_month: 27, is_current_month: true, is_today: true, is_weekend: false, events: [{ id: 'work', title: 'Dave (Work) Birthday' }] },
      ], { shared_color: '#3D405B', members });
      const { container, rerender } = render(<CalendarMonthView activeView="month" monthVM={monthVM} members={members} onOpenModal={vi.fn()} celebrateSpecialDays={true} />);
      const bdayCell = container.querySelector('.cf-month-day[data-date="2026-10-25"]');
      expect(bdayCell?.classList.contains('cf-special-birthday')).toBe(true);
      expect(bdayCell?.querySelector('.cf-pill-birthday')?.textContent).toContain('🎂 Family Bday');
      const holidayCell = container.querySelector('.cf-month-day[data-date="2026-10-26"]');
      expect(holidayCell?.classList.contains('cf-special-holiday')).toBe(true);
      expect(holidayCell?.querySelector('.cf-pill-holiday')?.textContent).toContain('✨ Holiday');
      const workCell = container.querySelector('.cf-month-day[data-date="2026-10-27"]');
      expect(workCell?.classList.contains('cf-special-birthday')).toBe(false);
      expect(workCell?.querySelector('.cf-pill-birthday')).toBeNull();
      rerender(<CalendarMonthView activeView="month" monthVM={monthVM} members={members} onOpenModal={vi.fn()} celebrateSpecialDays={false} />);
      expect(container.querySelector('.cf-special-birthday')).toBeNull();
      expect(container.querySelector('.cf-special-holiday')).toBeNull();
      expect(container.querySelector('.cf-special-pill')).toBeNull();

      // Custom birthdays & special_days in week and month views.
      const days = ['2026-10-25', '2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31'].map((d) => makeDay(d));
      const week = render(
        <CalendarWeekView
          activeView="week"
          daysToRender={days}
          visibleAllDayEvents={[]}
          members={members}
          currentDateISO="2026-10-25"
          onOpenModal={vi.fn()}
          celebrateSpecialDays={true}
          birthdays={[{ name: 'Maya', date: '10-25' }, { name: 'Sam', month: 10, day: 28, label: "Sam's Golden Bday" }]}
          specialDays={{ Alpha: '2026-10-29', '10-30': 'Grandpa', '10-31': { name: 'Family', label: 'Founders Day' } }}
        />,
      );
      for (const [date, label] of [
        ['2026-10-25', "🎂 Maya's Bday"],
        ['2026-10-28', "🎂 Sam's Golden Bday"],
        ['2026-10-29', "🎂 Alpha's Bday"],
        ['2026-10-30', "🎂 Grandpa's Bday"],
        ['2026-10-31', '🎂 Founders Day'],
      ] as const) {
        expect(week.container.querySelector(`.cf-day[data-date="${date}"] .cf-pill-birthday`)?.textContent).toBe(label);
      }

      const customMonthVM = makeMonthVM([
        { date: '2026-10-25', day_of_month: 25, is_current_month: true, is_today: true, is_weekend: true },
        { date: '2026-10-28', day_of_month: 28, is_current_month: true, is_today: false, is_weekend: false },
      ], { shared_color: '#3D405B', members });
      rerender(<CalendarMonthView activeView="month" monthVM={customMonthVM} members={members} onOpenModal={vi.fn()} celebrateSpecialDays={true} birthdays={{ Maya: { date: '10-25' } }} specialDays={{ Sam: { date: '10-28', label: "Sam's Day" } }} />);
      expect(container.querySelector('.cf-month-day[data-date="2026-10-25"] .cf-pill-birthday')?.textContent).toBe("🎂 Maya's Bday");
      expect(container.querySelector('.cf-month-day[data-date="2026-10-28"] .cf-pill-birthday')?.textContent).toBe("🎂 Sam's Day");

      // Friend birthday excluded in both week and month views.
      const friendEv: FamilyEvent = { id: 'friend_bday', title: "Amelie Zeng's birthday", owners: ['Alpha'], initials: ['A'] };
      const friendWeek = render(<CalendarWeekView activeView="week" daysToRender={[makeDay('2026-10-25', { all_day: [friendEv] })]} visibleAllDayEvents={[]} members={members} currentDateISO="2026-10-25" onOpenModal={vi.fn()} celebrateSpecialDays={true} />);
      expect(friendWeek.container.querySelector('.cf-day[data-date="2026-10-25"]')?.classList.contains('cf-special-birthday')).toBe(false);
      expect(friendWeek.container.querySelector('.cf-pill-birthday')).toBeNull();
      expect(friendWeek.container.textContent).not.toContain('🎂 Family Bday');
      rerender(<CalendarMonthView activeView="month" monthVM={makeMonthVM([{ date: '2026-10-25', day_of_month: 25, is_current_month: true, is_today: true, is_weekend: true, events: [friendEv] }], { shared_color: '#3D405B', members })} members={members} onOpenModal={vi.fn()} celebrateSpecialDays={true} />);
      expect(container.querySelector('.cf-month-day[data-date="2026-10-25"]')?.classList.contains('cf-special-birthday')).toBe(false);
      expect(container.querySelector('.cf-pill-birthday')).toBeNull();
      expect(container.textContent).not.toContain('🎂 Family Bday');
    });
  });
});
