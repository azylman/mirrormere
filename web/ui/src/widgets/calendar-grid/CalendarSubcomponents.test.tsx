import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useDisplayStore } from '../../store';
import { CalendarEventModal } from './CalendarEventModal';
import { CalendarHeader } from './CalendarHeader';
import { CalendarMonthView } from './CalendarMonthView';
import { CalendarAllDayBand, detectDaySpecialStatus, detectEventFlair, renderEventFlairWatermark, } from './CalendarWeekBands';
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

describe('CalendarEventModal', () => {

  it('returns null when event is null', () => {
    const { container } = render(
      <CalendarEventModal event={null} dateLabel="Today" onClose={vi.fn()} />
    );
    expect(container.firstChild).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes on Escape key press and exposes swipe-prevention attribute', () => {
    const onClose = vi.fn();
    const event: FamilyEvent = { id: 'ev-1', title: 'Planning Meeting' };
    render(
      <CalendarEventModal event={event} dateLabel="Oct 27" onClose={onClose} />
    );

    const dialog = screen.getByRole('dialog', { name: 'Planning Meeting' });
    expect(dialog.getAttribute('data-prevent-screen-swipe')).toBe('true');
    expect(dialog.getAttribute('data-motion')).toBe('reduced');

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on backdrop click and close button click without closing on popup content click', () => {
    const onClose = vi.fn();
    const event: FamilyEvent = { id: 'ev-1', title: 'Coffee' };
    const props = { event, dateLabel: 'Oct 27', onClose };
    const { rerender } = render(<CalendarEventModal {...props} />);

    const backdrop = document.body.querySelector('.cf-modal-backdrop')!;
    const popup = screen.getByRole('dialog', { name: 'Coffee' });
    const closeBtn = screen.getByRole('button', { name: 'Close' });

    // Exercise compiler memo hit by changing dateLabel while keeping event identical
    rerender(<CalendarEventModal {...props} dateLabel="Oct 28" />);
    expect(document.body.querySelector('.cf-modal-popup')).not.toBeNull();

    fireEvent.pointerDown(popup);
    fireEvent.click(popup);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(closeBtn);
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.pointerDown(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('renders Mealie hero image when location or image_url has a supported Mealie image source', () => {
    const mealieEvent: FamilyEvent = { id: 'mealie-1', title: '🍽️ Pasta Carbonara', location: '/hearth-api/mealie/image/carbonara.jpg' };
    const { rerender } = render(
      <CalendarEventModal event={mealieEvent} dateLabel="Oct 27" onClose={vi.fn()} />
    );

    let img = document.body.querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe('/hearth-api/mealie/image/carbonara.jpg');
    expect(document.body.querySelector('.cf-modal-location')).toBeNull();

    // Also supports image_url with /api/media/recipes/... while suppressing non-image location when hero image renders
    const mediaEvent: FamilyEvent = { id: 'mealie-2', title: 'Salmon Bowl', location: 'Kitchen', image_url: '/api/media/recipes/salmon/images/min-original.webp', description: 'B'.repeat(320) };
    rerender(<CalendarEventModal event={mediaEvent} dateLabel="Oct 27" onClose={vi.fn()} />);
    img = document.body.querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe('/api/media/recipes/salmon/images/min-original.webp');
    expect(document.body.querySelector('.cf-modal-location')).toBeNull();
    // Description is treated as Mealie recipe (not truncated to 280 chars) even without plate emoji in title
    const descEl = document.body.querySelector('.cf-modal-description');
    expect(descEl?.textContent.length).toBe(320);

    // Also supports data:image/... in location without rendering location pin
    const dataImgEvent: FamilyEvent = { id: 'mealie-3', title: 'Tacos', location: 'data:image/webp;base64,UklGRg==' };
    rerender(<CalendarEventModal event={dataImgEvent} dateLabel="Oct 27" onClose={vi.fn()} />);
    img = document.body.querySelector('img');
    expect(img?.getAttribute('src')).toBe('data:image/webp;base64,UklGRg==');
    expect(document.body.querySelector('.cf-modal-location')).toBeNull();
  });

  it('renders standard location icon for normal locations', () => {
    const event: FamilyEvent = { id: 'loc-1', title: 'Doctor Appointment', location: 'Medical Center Suite 400' };
    render(
      <CalendarEventModal event={event} dateLabel="Oct 27" onClose={vi.fn()} />
    );

    const locEl = document.body.querySelector('.cf-modal-location');
    expect(locEl).not.toBeNull();
    expect(locEl?.textContent).toContain('Medical Center Suite 400');
    expect(document.body.querySelector('.cf-modal-popup img:not(.cf-modal-flair-banner img)')).toBeNull();
  });

  it('renders owner chips with initials, colors, and pattern classes', () => {
    const event: FamilyEvent = { id: 'chip-1', title: 'Family Dinner', owners: ['Alpha', 'Sam', 'Kai'], initials: ['A', 'S', 'K'], colors: ['#ff6f59', '#8b60ed', '#10b981'], patterns: ['solid', 'striped', 'outline'] };
    render(
      <CalendarEventModal event={event} dateLabel="Oct 27" onClose={vi.fn()} />
    );

    const chips = document.body.querySelectorAll('.cf-modal-owner-chip');
    expect(chips.length).toBe(3);
    expect(itemAt(chips, 0).classList.contains('cf-pattern-solid')).toBe(true);
    expect(itemAt(chips, 0).getAttribute('data-tone')).toBe('neutral');
    expect(itemAt(chips, 1).classList.contains('cf-pattern-striped')).toBe(true);
    expect(itemAt(chips, 2).classList.contains('cf-pattern-outline')).toBe(true);
    expect(itemAt(chips, 2).parentElement?.classList.contains('outline-2')).toBe(true);
    expect(itemAt(chips, 2).parentElement?.classList.contains('outline-dashed')).toBe(true);
    expect(itemAt(chips, 2).parentElement?.classList.contains('outline-ink')).toBe(true);

    const badges = document.body.querySelectorAll('.cf-modal-owner-badge');
    expect(itemAt(badges, 0).textContent).toBe('A');
    expect(itemAt(badges, 1).textContent).toBe('S');
    expect(itemAt(badges, 2).textContent).toBe('K');
  });

  it('handles Mealie emoji description stripping and preserves long text without truncation', () => {
    const longDesc = '🍽️ '.repeat(5) + 'A'.repeat(300);
    const mealieEvent: FamilyEvent = { id: 'm-desc', title: '🍽️ Stew', location: '/hearth-api/mealie/image/stew.jpg', description: longDesc };
    render(
      <CalendarEventModal event={mealieEvent} dateLabel="Oct 27" onClose={vi.fn()} />
    );

    const descEl = document.body.querySelector('.cf-modal-description');
    expect(descEl).not.toBeNull();
    expect(descEl?.textContent).not.toContain('🍽️');
    expect(descEl?.textContent.endsWith('...')).toBe(false);
    expect(descEl?.textContent.length).toBeGreaterThan(280);
  });

  it('truncates standard event description exceeding 280 chars to 277 chars + ellipsis', () => {
    const longDesc = 'B'.repeat(320);
    const event: FamilyEvent = { id: 'norm-desc', title: 'Conference', description: longDesc };
    render(
      <CalendarEventModal event={event} dateLabel="Oct 27" onClose={vi.fn()} />
    );

    const descEl = document.body.querySelector('.cf-modal-description');
    expect(descEl).not.toBeNull();
    expect(descEl?.textContent.endsWith('...')).toBe(true);
    expect(descEl?.textContent.length).toBe(280);
  });
});

describe('CalendarHeader', () => {

  it('switches views and updates aria-selected attributes', async () => {
    const onViewSwitch = vi.fn();
    const props = {
      customTitle: 'Family Calendar',
      activeView: 'week' as const,
      pageOffset: 0,
      rangeLabelWeek: 'Oct 25 – 31, 2026',
      rangeLabelMonth: 'October 2026',
      rangeLabelDay: 'Tuesday, Oct 27',
      syncMessage: null,
      members,
      onPrev: vi.fn(),
      onNext: vi.fn(),
      onResetDate: vi.fn(),
      onViewSwitch,
    };
    const { container, rerender } = render(<CalendarHeader {...props} />);

    const fiveDayBtn = container.querySelector('button[data-view="5day"]')!;
    const weekBtn = container.querySelector('button[data-view="week"]')!;
    const monthBtn = container.querySelector('button[data-view="month"]')!;
    expect(fiveDayBtn.getAttribute('aria-selected')).toBe('false');
    expect(weekBtn.getAttribute('aria-selected')).toBe('true');
    expect(monthBtn.getAttribute('aria-selected')).toBe('false');

    // Exercise React compiler memoization hit by changing one prop while keeping rest identical
    rerender(<CalendarHeader {...props} customTitle="Updated Family Calendar" />);
    expect(weekBtn.getAttribute('aria-selected')).toBe('true');

    fireEvent.click(fiveDayBtn);
    expect(onViewSwitch).toHaveBeenCalledWith('5day');

    fireEvent.click(monthBtn);
    expect(onViewSwitch).toHaveBeenCalledWith('month');

    rerender(<CalendarHeader {...props} activeView="month" />);
    fireEvent.click(weekBtn);
    expect(onViewSwitch).toHaveBeenCalledWith('week');

    rerender(<CalendarHeader {...props} />);
    onViewSwitch.mockClear();
    (weekBtn as HTMLButtonElement).focus();
    await act(async () => {
      fireEvent.keyDown(weekBtn, { key: 'ArrowRight' });
      await Promise.resolve();
    });
    expect(onViewSwitch).toHaveBeenCalledTimes(1);
    expect(onViewSwitch).toHaveBeenCalledWith('month');
    expect(document.activeElement).toBe(monthBtn);
  });

  it('renders member filter chips and handles clicks with active/dimmed styles', () => {
    const onSelectMember = vi.fn();
    const { container } = render(
      <CalendarHeader customTitle="Family Calendar" activeView="week" pageOffset={0} rangeLabelWeek="Oct 25 – 31, 2026" rangeLabelMonth="October 2026" rangeLabelDay="Tuesday, Oct 27" syncMessage={null} members={members} selectedMember="Alpha" onSelectMember={onSelectMember} onPrev={vi.fn()} onNext={vi.fn()} onResetDate={vi.fn()} onViewSwitch={vi.fn()}/>
    );

    const alphaChip = container.querySelector('button[data-member="Alpha"]')!;
    const samChip = container.querySelector('button[data-member="Sam"]')!;

    expect(alphaChip.classList.contains('active')).toBe(true);
    expect(samChip.classList.contains('dimmed')).toBe(true);

    fireEvent.click(samChip);
    expect(onSelectMember).toHaveBeenCalledWith('Sam');

    // Default pattern fallback and missing onSelectMember handler
    const anonMember = { initial: 'X', color: '#123456' } as unknown as FamilyMember;
    const { container: anonContainer } = render(
      <CalendarHeader customTitle="Family Calendar" activeView="day" pageOffset={0} rangeLabelWeek="Oct 25 – 31, 2026" rangeLabelMonth="October 2026" rangeLabelDay="Tuesday, Oct 27" syncMessage={null} members={[anonMember]} onPrev={vi.fn()} onNext={vi.fn()} onResetDate={vi.fn()} onViewSwitch={vi.fn()}/>
    );
    const anonChip = anonContainer.querySelector('.cf-member-chip') as HTMLElement;
    expect(anonChip.classList.contains('cf-pattern-solid')).toBe(true);
    // Clicking should not throw when onSelectMember is undefined
    fireEvent.click(anonChip);

    // Patterned members (dots/outline) should not apply surface background/border patterns to transparent legend chips
    const patternedMembers: FamilyMember[] = [
      { name: 'Dotted', initial: 'D', color: '#f5c2e7', text_color: '#1e1e2e', pattern: 'dots' },
      { name: 'Outlined', initial: 'O', color: '#94e2d5', text_color: '#1e1e2e', pattern: 'outline' },
    ];
    const { container: patternedContainer } = render(
      <CalendarHeader customTitle="Family Calendar" activeView="month" pageOffset={0} rangeLabelWeek="Oct 25 – 31, 2026" rangeLabelMonth="October 2026" rangeLabelDay="Tuesday, Oct 27" syncMessage={null} members={patternedMembers} onPrev={vi.fn()} onNext={vi.fn()} onResetDate={vi.fn()} onViewSwitch={vi.fn()}/>
    );
    const dottedChip = patternedContainer.querySelector('button[data-member="Dotted"]') as HTMLElement;
    expect(dottedChip.classList.contains('cf-pattern-dots-surface')).toBe(false);

    // Verify day view label is visible and week/month hidden
    const dayLabel = anonContainer.querySelector('.cf-label-day') as HTMLElement;
    const weekLabel = anonContainer.querySelector('.cf-label-week') as HTMLElement;
    expect(dayLabel.classList.contains('hidden')).toBe(false);
    expect(weekLabel.classList.contains('hidden')).toBe(true);
  });

  it('toggles TODAY reset badge visibility according to pageOffset', () => {
    const onResetDate = vi.fn();
    const { container, rerender } = render(
      <CalendarHeader customTitle="Family Calendar" activeView="week" pageOffset={0} rangeLabelWeek="Oct 25 – 31, 2026" rangeLabelMonth="October 2026" rangeLabelDay="Tuesday, Oct 27" syncMessage={null} members={members} onPrev={vi.fn()} onNext={vi.fn()} onResetDate={onResetDate} onViewSwitch={vi.fn()}/>
    );

    const todayBtn = container.querySelector('.cf-today-badge') as HTMLElement;
    expect(todayBtn.classList.contains('hidden')).toBe(true);

    rerender(
      <CalendarHeader customTitle="Family Calendar" activeView="week" pageOffset={1} rangeLabelWeek="Nov 1 – 7, 2026" rangeLabelMonth="November 2026" rangeLabelDay="Tuesday, Nov 3" syncMessage={null} members={members} onPrev={vi.fn()} onNext={vi.fn()} onResetDate={onResetDate} onViewSwitch={vi.fn()}/>
    );

    expect(todayBtn.classList.contains('hidden')).toBe(false);
    fireEvent.click(todayBtn);
    expect(onResetDate).toHaveBeenCalledTimes(1);
  });

  it('displays syncMessage indicator when present with accessible role', () => {
    const { container, rerender } = render(
      <CalendarHeader customTitle="Family Calendar" activeView="week" pageOffset={0} rangeLabelWeek="Oct 25 – 31, 2026" rangeLabelMonth="October 2026" rangeLabelDay="Tuesday, Oct 27" syncMessage={null} members={members} onPrev={vi.fn()} onNext={vi.fn()} onResetDate={vi.fn()} onViewSwitch={vi.fn()}/>
    );

    expect(container.querySelector('.cf-sync-indicator')).toBeNull();

    rerender(
      <CalendarHeader customTitle="Family Calendar" activeView="week" pageOffset={0} rangeLabelWeek="Oct 25 – 31, 2026" rangeLabelMonth="October 2026" rangeLabelDay="Tuesday, Oct 27" syncMessage="Sync failed" members={members} onPrev={vi.fn()} onNext={vi.fn()} onResetDate={vi.fn()} onViewSwitch={vi.fn()}/>
    );

    const syncEl = container.querySelector('.cf-sync-indicator');
    expect(syncEl).not.toBeNull();
    expect(syncEl?.getAttribute('role')).toBe('status');
    expect(syncEl?.getAttribute('aria-live')).toBe('polite');
    expect(syncEl?.textContent).toBe('Sync failed');
  });

  it('triggers onPrev and onNext callbacks on nav button clicks', () => {
    const onPrev = vi.fn();
    const onNext = vi.fn();
    const { container } = render(
      <CalendarHeader customTitle="Family Calendar" activeView="week" pageOffset={0} rangeLabelWeek="Oct 25 – 31, 2026" rangeLabelMonth="October 2026" rangeLabelDay="Tuesday, Oct 27" syncMessage={null} members={members} onPrev={onPrev} onNext={onNext} onResetDate={vi.fn()} onViewSwitch={vi.fn()}/>
    );

    fireEvent.click(container.querySelector('.cf-prev-btn')!);
    expect(onPrev).toHaveBeenCalledTimes(1);

    fireEvent.click(container.querySelector('.cf-next-btn')!);
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it('renders day view header with rangeLabelDay and handles empty members and undefined onSelectMember', () => {
    const props = { customTitle: 'Family Calendar', activeView: 'day' as const, pageOffset: 0, rangeLabelWeek: 'Oct 25 – 31, 2026', rangeLabelMonth: 'October 2026', rangeLabelDay: 'Tuesday, Oct 27', syncMessage: null, members: [], onPrev: vi.fn(), onNext: vi.fn(), onResetDate: vi.fn(), onViewSwitch: vi.fn() };
    const { container, rerender } = render(<CalendarHeader {...props} />);
    const dayLabel = container.querySelector('.cf-label-day') as HTMLElement;
    expect(dayLabel.classList.contains('hidden')).toBe(false);
    expect(dayLabel.textContent).toBe('Tuesday, Oct 27');
    expect((container.querySelector('.cf-label-week') as HTMLElement).classList.contains('hidden')).toBe(true);
    expect((container.querySelector('.cf-label-month') as HTMLElement).classList.contains('hidden')).toBe(true);
    expect(container.querySelector('.cf-legend')).toBeNull();
    rerender(<CalendarHeader {...props} />);
    expect(container.querySelector('.cf-label-day')?.textContent).toBe('Tuesday, Oct 27');
  });

  it('renders month view header with rangeLabelMonth visible', () => {
    const props = { customTitle: 'Family Calendar', activeView: 'month' as const, pageOffset: 0, rangeLabelWeek: 'Oct 25 – 31, 2026', rangeLabelMonth: 'October 2026', rangeLabelDay: 'Tuesday, Oct 27', syncMessage: null, members: [], onPrev: vi.fn(), onNext: vi.fn(), onResetDate: vi.fn(), onViewSwitch: vi.fn() };
    const { container, rerender } = render(<CalendarHeader {...props} />);
    const monthLabel = container.querySelector('.cf-label-month') as HTMLElement;
    expect(monthLabel.classList.contains('hidden')).toBe(false);
    expect(monthLabel.textContent).toBe('October 2026');
    expect((container.querySelector('.cf-label-week') as HTMLElement).classList.contains('hidden')).toBe(true);
    expect((container.querySelector('.cf-label-day') as HTMLElement).classList.contains('hidden')).toBe(true);
    rerender(<CalendarHeader {...props} />);
    expect(container.querySelector('.cf-label-month')?.textContent).toBe('October 2026');
  });
});

describe('CalendarMonthView & CalendarWeekView', () => {

  describe('CalendarMonthView', () => {
    it('renders empty state when no month data or members', () => {
      const { container } = render(
        <CalendarMonthView activeView="month" monthVM={undefined} members={[]} onOpenModal={vi.fn()}/>
      );
      expect(container.textContent).toContain('No calendar data yet');
    });

    it('handles day header click, enter and space keydown to select day', () => {
      const onSelectDay = vi.fn();
      const monthVM: FamilyMonthViewModel = {
        month_label: 'October 2026',
        month_name: 'October',
        year: 2026,
        month: 10,
        range_start: '2026-10-01',
        range_end: '2026-10-31',
        today: '2026-10-27',
        weekday_headers: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
        days: [
          {
            date: '2026-10-27',
            day_of_month: 27,
            is_current_month: true,
            is_today: true,
            is_weekend: false,
            events: [
              { id: '1', title: 'Ev 1' },
              { id: '2', title: 'Ev 2' },
              { id: '3', title: 'Ev 3' },
            ],
            event_title: 'Ev 1',
          },
        ],
      };

      const props = {
        activeView: 'month' as const,
        monthVM,
        members,
        onOpenModal: vi.fn(),
        onSelectDay,
      };
      const { container, rerender } = render(<CalendarMonthView {...props} />);

      const header = container.querySelector('.cf-month-day-header')!;
      expect(header.tagName).toBe('BUTTON');
      fireEvent.click(header);
      expect(onSelectDay).toHaveBeenCalledWith('2026-10-27');

      // Exercise compiler memo hit by changing activeView while keeping monthVM identical
      rerender(<CalendarMonthView {...props} activeView="day" />);
      expect(container.querySelector('.cf-month-day-header')).not.toBeNull();

      const moreBtn = container.querySelector('.cf-month-more')!;
      expect(moreBtn.tagName).toBe('BUTTON');
      fireEvent.click(moreBtn);
      expect(onSelectDay).toHaveBeenCalledTimes(2);
    });

    it('triggers onOpenModal on event title click and day card click', () => {
      const onOpenModal = vi.fn();
      const ev = { id: 'm-1', title: 'Dinner Meeting' };
      const monthVM: FamilyMonthViewModel = {
        month_label: 'October 2026',
        month_name: 'October',
        year: 2026,
        month: 10,
        range_start: '2026-10-01',
        range_end: '2026-10-31',
        today: '2026-10-27',
        weekday_headers: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
        days: [
          { date: '2026-10-27', day_of_month: 27, is_current_month: true, is_today: true, is_weekend: false, events: [ev], event_title: 'Dinner Meeting' },
        ],
      };

      const { container } = render(
        <CalendarMonthView activeView="month" monthVM={monthVM} members={members} onOpenModal={onOpenModal}/>
      );

      const eventTitle = container.querySelector('.cf-month-event-title')!;
      fireEvent.click(eventTitle);
      expect(onOpenModal).toHaveBeenCalledWith(ev, '2026-10-27');

      const dayTrigger = container.querySelector('.cf-month-day-trigger')!;
      fireEvent.click(dayTrigger);
      expect(onOpenModal).toHaveBeenCalledTimes(2);
    });

    it('triggers onOpenModal when day has event_title but no events array', () => {
      const onOpenModal = vi.fn();
      const monthVM: FamilyMonthViewModel = {
        month_label: 'October 2026',
        month_name: 'October',
        year: 2026,
        month: 10,
        range_start: '2026-10-01',
        range_end: '2026-10-31',
        today: '2026-10-27',
        weekday_headers: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
        days: [
          { date: '2026-10-27', day_of_month: 27, is_current_month: true, is_today: true, is_weekend: false, event_title: 'Only Title Event' },
        ],
      };

      const { container } = render(
        <CalendarMonthView activeView="month" monthVM={monthVM} members={members} onOpenModal={onOpenModal}/>
      );

      const titleEl = container.querySelector('.cf-month-event-title')!;
      fireEvent.click(titleEl);
      expect(onOpenModal).toHaveBeenCalledWith(
        { id: '2026-10-27', title: 'Only Title Event' },
        '2026-10-27'
      );

      const dayTrigger = container.querySelector('.cf-month-day-trigger')!;
      fireEvent.click(dayTrigger);
      expect(onOpenModal).toHaveBeenCalledTimes(2);
    });

    it('renders month dots with pattern, member color, and shared dot styling', () => {
      const monthVM: FamilyMonthViewModel = {
        month_label: 'October 2026',
        month_name: 'October',
        year: 2026,
        month: 10,
        range_start: '2026-10-01',
        range_end: '2026-10-31',
        today: '2026-10-27',
        weekday_headers: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
        days: [
          {
            date: '2026-10-27',
            day_of_month: 27,
            is_current_month: true,
            is_today: false,
            is_weekend: false,
            dots: [
              { name: 'Alpha', color: '#ff6f59', member_index: 0, pattern: 'solid' },
              { name: 'Shared Event', is_shared: true },
            ] as unknown as NonNullable<FamilyMonthDay['dots']>,
          },
        ],
      };

      const { container } = render(
        <CalendarMonthView activeView="month" monthVM={monthVM} members={members} onOpenModal={vi.fn()}/>
      );

      const dots = container.querySelectorAll('.cf-month-dot');
      expect(dots.length).toBe(2);
      expect(itemAt(dots, 0).classList.contains('cf-pattern-solid')).toBe(true);
      expect(itemAt(dots, 0).classList.contains('cf-member-0')).toBe(true);
      expect(itemAt(dots, 1).classList.contains('cf-dot-shared')).toBe(true);
    });
  });

  describe('CalendarWeekView', () => {
    it('renders empty state when daysToRender or members is empty', () => {
      const { container } = render(
        <CalendarWeekView activeView="week" daysToRender={[]} visibleAllDayEvents={[]} members={[]} currentDateISO="2026-10-27" onOpenModal={vi.fn()}/>
      );
      expect(container.textContent).toContain('No calendar data yet');
    });

    it('renders Mealie all-day card with image and icon vs normal all-day span event', () => {
      const onOpenModal = vi.fn();
      const allDayMealie: FamilySpanEvent = { id: 'mealie-span-1', title: '🍽️ Tacos Dinner', start_col: 1, col_span: 1, image_url: '/api/media/recipes/tacos/images/min-original.webp', color: '#ff6f59', text_color: '#ffffff', pattern: 'stripes' };
      const allDayNormal: FamilySpanEvent = { id: 'normal-span-1', title: 'All Day Workshop', start_col: 2, col_span: 1, color: '#8b60ed', text_color: '#ffffff', pattern: 'dots' };
      const daysToRender: FamilyDay[] = [
        { date: '2026-10-27', day_of_month: 27, is_today: true, is_weekend: false, events: [] },
        { date: '2026-10-28', day_of_month: 28, is_today: false, is_weekend: false, events: [] },
      ];

      const { container } = render(
        <CalendarWeekView activeView="week" daysToRender={daysToRender} visibleAllDayEvents={[allDayMealie, allDayNormal]} members={members} currentDateISO="2026-10-27" onOpenModal={onOpenModal}/>
      );

      const mealieImg = container.querySelector('img[src="/api/media/recipes/tacos/images/min-original.webp"]');
      expect(mealieImg).not.toBeNull();
      expect(container.querySelector('.cf-mealie-icon')).not.toBeNull();
      expect(container.querySelector('.cf-pattern-stripes')).not.toBeNull();
      expect(container.querySelector('.cf-pattern-dots')).not.toBeNull();

      const spanEvents = container.querySelectorAll('.cf-event.cf-allday');
      expect(spanEvents.length).toBe(2);
      expect(itemAt(spanEvents, 0).tagName).toBe('BUTTON');
      fireEvent.click(itemAt(spanEvents, 0));
      expect(onOpenModal).toHaveBeenCalledTimes(1);
    });

    it('renders early and late edge events and handles onOpenModal', () => {
      const onOpenModal = vi.fn();
      const onSelectDay = vi.fn();
      const daysToRender: FamilyDay[] = [
        {
          date: '2026-10-27',
          day_of_month: 27,
          is_today: true,
          is_weekend: false,
          early_events: [
            { id: 'early-1', title: 'Morning Yoga', start: '06:00', top_pct: 0, height_pct: 0, left_pct: 0, width_pct: 100, color: '#8b60ed', text_color: '#ffffff', pattern: 'dots', location: 'Studio A' },
          ],
          late_events: [
            { id: 'late-1', title: 'Night Run', start: '22:30', top_pct: 0, height_pct: 0, left_pct: 0, width_pct: 100, color: '#ff6f59', text_color: '#ffffff', pattern: 'dots', location: 'Track' },
          ],
          events: [
            { id: 'timed-1', title: 'Midday Sync', start: '12:00', end: '13:00', top_pct: 40, height_pct: 15, left_pct: 0, width_pct: 100, pattern: 'dots' },
          ],
        },
      ];

      const weekProps = {
        activeView: 'week' as const,
        daysToRender,
        visibleAllDayEvents: [],
        members,
        currentDateISO: '2026-10-27',
        onOpenModal,
        onSelectDay,
      };
      const { container, rerender } = render(<CalendarWeekView {...weekProps} />);

      const earlyEv = container.querySelector('.cf-early-band .cf-edge-event')!;
      expect(earlyEv.textContent).toContain('06:00 Morning Yoga');
      fireEvent.click(earlyEv);
      expect(onOpenModal).toHaveBeenCalledWith(expect.objectContaining({ id: 'early-1' }), '2026-10-27');

      // Exercise compiler memo hit by changing currentDateISO while keeping daysToRender identical
      rerender(<CalendarWeekView {...weekProps} currentDateISO="2026-10-28" />);
      expect(container.querySelector('.cf-early-band .cf-edge-event')).not.toBeNull();

      const lateEv = container.querySelector('.cf-late-band .cf-edge-event')!;
      expect(lateEv.textContent).toContain('22:30 Night Run');

      // Test day header click in week view
      const dayHeader = container.querySelector('.cf-day-header') as HTMLElement;
      expect(dayHeader).not.toBeNull();
      expect(dayHeader.tagName).toBe('BUTTON');
      fireEvent.click(dayHeader);
      expect(onSelectDay).toHaveBeenCalledWith('2026-10-27');
      fireEvent.click(lateEv);
      expect(onOpenModal).toHaveBeenCalledWith(expect.objectContaining({ id: 'late-1' }), '2026-10-27');
    });

    it('renders timeline_markers when present and falls back to hour_markers', () => {
      const daysToRender: FamilyDay[] = [
        { date: '2026-10-27', day_of_month: 27, is_today: true, is_weekend: false, events: [] },
      ];

      const weekVMTimeline: FamilyViewModel = {
        range_start: '2026-10-25',
        range_end: '2026-10-31',
        range_label: 'Oct 25 – 31',
        today: '2026-10-27',
        timeline_markers: [
          { label: '09:00', top_pct: 10, is_start: true },
          { label: '17:00', top_pct: 90, is_end: true },
        ],
      };

      const { container, rerender } = render(
        <CalendarWeekView activeView="week" weekVM={weekVMTimeline} daysToRender={daysToRender} visibleAllDayEvents={[]} members={members} currentDateISO="2026-10-27" onOpenModal={vi.fn()}/>
      );

      let markers = container.querySelectorAll('.cf-hour-marker');
      expect(markers.length).toBe(2);
      expect(itemAt(markers, 0).textContent).toBe('09:00');

      const weekVMHourMarkers: FamilyViewModel = { range_start: '2026-10-25', range_end: '2026-10-31', range_label: 'Oct 25 – 31', today: '2026-10-27', hour_markers: ['08:00', '12:00', '16:00'] };

      rerender(
        <CalendarWeekView activeView="week" weekVM={weekVMHourMarkers} daysToRender={daysToRender} visibleAllDayEvents={[]} members={members} currentDateISO="2026-10-27" onOpenModal={vi.fn()}/>
      );

      markers = container.querySelectorAll('.cf-hour-marker');
      expect(markers.length).toBe(3);
      expect(itemAt(markers, 0).textContent).toBe('08:00');

      const weekVM12h: FamilyViewModel = {
        range_start: '2026-10-25',
        range_end: '2026-10-31',
        range_label: 'Oct 25 – 31',
        today: '2026-10-27',
        time_format: '12h',
        timeline_markers: [
          { label: '9am', top_pct: 0, is_start: true },
          { label: '12pm', top_pct: 25 },
          { label: '8pm', top_pct: 100, is_end: true },
        ],
      };

      rerender(
        <CalendarWeekView activeView="week" weekVM={weekVM12h} daysToRender={daysToRender} visibleAllDayEvents={[]} members={members} currentDateISO="2026-10-27" onOpenModal={vi.fn()}/>
      );

      markers = container.querySelectorAll('.cf-hour-marker');
      expect(markers.length).toBe(3);
      expect(itemAt(markers, 0).textContent).toBe('9a');
      expect(itemAt(markers, 1).textContent).toBe('12p');
      expect(itemAt(markers, 2).textContent).toBe('8p');
    });

    it('renders headerless event cards with off-hour minute badges, 30-min minHeight, and multi-owner left border bars only', () => {
      const daysToRender: FamilyDay[] = [
        {
          date: '2026-10-27', day_of_month: 27, is_today: true, is_weekend: false,
          events: [
            { id: 'ev-on-hour-single', title: 'Standup', start: '09:00', end: '09:30', top_pct: 10, height_pct: 10, left_pct: 0, width_pct: 100, owners: ['Alpha'], initials: ['A'], colors: ['#ff6f59'], color: '#ff6f59', text_color: '#ffffff' },
            { id: 'ev-off-hour-multi', title: 'Family Dinner', start: '18:30', end: '20:00', location: 'Home', top_pct: 60, height_pct: 20, left_pct: 0, width_pct: 100, owners: ['Alpha', 'Sam'], initials: ['A', 'S'], colors: ['#ff6f59', '#8b60ed'], color: '#ff6f59', text_color: '#ffffff' },
            { id: 'ev-initials-fallback', title: 'Soccer Pickup', start: '16:15', end: '17:00', top_pct: 40, height_pct: 10, left_pct: 0, width_pct: 100, initials: ['A', 'S'], color: '#ff6f59', text_color: '#ffffff' },
            { id: 'ev-no-color-multi', title: 'Uncolored Shared', start: '11:00', end: '11:30', top_pct: 20, height_pct: 10, left_pct: 0, width_pct: 100, owners: ['UnknownA', 'UnknownB'] },
          ],
        },
      ];
      const { container } = render(
        <CalendarWeekView activeView="week" weekVM={{ range_start: '2026-10-25', range_end: '2026-10-31', range_label: 'Oct 25 – 31', today: '2026-10-27', time_format: '12h' }} daysToRender={daysToRender} visibleAllDayEvents={[]} members={members} currentDateISO="2026-10-27" onOpenModal={vi.fn()} />
      );
      expect(container.querySelector('.cf-event-header')).toBeNull();
      expect(container.querySelector('.cf-event-time')).toBeNull();
      expect(container.querySelector('.cf-event-initials')).toBeNull();
      expect(container.querySelector('.cf-event-owner-dots')).toBeNull();
      const singleCard = container.querySelector('[data-event-id="ev-on-hour-single"]')!;
      expect(singleCard.querySelector('.cf-event-min-badge')).toBeNull();
      expect(singleCard.querySelector('.cf-event-owner-bar')).toBeNull();
      expect(singleCard.querySelector('.cf-event-owner-segment')).toBeNull();
      expect(singleCard.classList.contains('cf-event-multi-owner')).toBe(false);
      expect(singleCard.querySelector('.cf-event-multi-owner-surface')).toBeNull();
      expect((singleCard.parentElement as HTMLElement).style.minHeight).toBe('2.25rem');
      expect(singleCard.getAttribute('data-event-start')).toBe('09:00');
      expect(singleCard.getAttribute('data-event-end')).toBe('09:30');
      expect(singleCard.getAttribute('data-event-title')).toBe('Standup');
      expect(singleCard.getAttribute('aria-label')).toContain('9am to 9:30am');
      expect(singleCard.getAttribute('title')).toContain('9am–9:30am: Standup');
      const multiCard = container.querySelector('[data-event-id="ev-off-hour-multi"]')!;
      expect(multiCard.querySelector('.cf-event-min-badge')).toBeNull();
      expect(multiCard.classList.contains('cf-event-multi-owner')).toBe(true);
      expect(multiCard.querySelector('.cf-event-tinted.cf-event-multi-owner-surface')).not.toBeNull();
      expect(multiCard.querySelector('.cf-event-owner-bar')?.getAttribute('aria-hidden')).toBe('true');
      const segments = multiCard.querySelectorAll('.cf-event-owner-segment');
      expect(segments.length).toBe(2);
      expect((itemAt(segments, 0) as HTMLElement).style.getPropertyValue('--cf-owner-color')).toBe('#ff6f59');
      expect((itemAt(segments, 1) as HTMLElement).style.getPropertyValue('--cf-owner-color')).toBe('#8b60ed');
      expect(multiCard.getAttribute('aria-label')).toContain('Family Dinner, 6:30pm to 8pm, Home');
      const fallbackCard = container.querySelector('[data-event-id="ev-initials-fallback"]')!;
      expect(fallbackCard.querySelector('.cf-event-min-badge')?.textContent).toBe(':15');
      const fallbackSegments = fallbackCard.querySelectorAll('.cf-event-owner-segment');
      expect(fallbackSegments.length).toBe(2);
      expect((itemAt(fallbackSegments, 0) as HTMLElement).style.getPropertyValue('--cf-owner-color')).toBe('#ff6f59');
      expect((itemAt(fallbackSegments, 1) as HTMLElement).style.getPropertyValue('--cf-owner-color')).toBe('#8b60ed');
      const uncoloredCard = container.querySelector('[data-event-id="ev-no-color-multi"]')!;
      expect(uncoloredCard.querySelector('.cf-event-owner-bar')).not.toBeNull();
      expect(itemAt(uncoloredCard.querySelectorAll<HTMLElement>('.cf-event-owner-segment'), 0).style.getPropertyValue('--cf-owner-color')).toBe('');
      expect(uncoloredCard.querySelector('.pl-1')).not.toBeNull();
      expect(container.querySelector('.cf-week-body')?.classList.contains('gap-x-0.5')).toBe(true);
      expect(container.querySelector('.cf-week-grid')?.classList.contains('gap-x-0.5')).toBe(true);
      expect(container.querySelector('section.cf-day')?.classList.contains('px-0')).toBe(true);
    });

    it('wraps single-day all-day pills to 2 lines while keeping multi-day spanning pills single-line truncated', () => {
      const spanSingle: FamilySpanEvent = { id: 'span-1day', title: 'Parent Teacher Conference Night', start_col: 1, col_span: 1, color: '#ff6f59' };
      const spanMulti: FamilySpanEvent = { id: 'span-multi', title: 'Spring Break Family Vacation', start_col: 2, col_span: 2, color: '#8b60ed' };
      const days: FamilyDay[] = [
        { date: '2026-10-27', day_of_month: 27, is_today: true, is_weekend: false, events: [] },
        { date: '2026-10-28', day_of_month: 28, is_today: false, is_weekend: false, events: [] },
        { date: '2026-10-29', day_of_month: 29, is_today: false, is_weekend: false, events: [] },
      ];
      const { container } = render(
        <CalendarWeekView activeView="week" weekVM={{ range_start: '2026-10-27', range_end: '2026-10-29', range_label: 'Oct 27 – 29', today: '2026-10-27', timeline_markers: [{ label: '9a', top_pct: 0, is_start: true }] }} daysToRender={days} visibleAllDayEvents={[spanSingle, spanMulti]} members={members} currentDateISO="2026-10-27" onOpenModal={vi.fn()} />
      );
      expect(container.querySelector('.cf-timeline-axis')?.classList.contains('w-7')).toBe(true);
      expect((container.querySelector('.cf-week-body') as HTMLElement).style.gridTemplateColumns).toBe('1.75rem minmax(0px, 1fr)');
      expect(container.querySelector('.cf-allday-band')?.classList.contains('ml-7.5')).toBe(true);
      const singleStrong = container.querySelector('[data-event-id="span-1day"] strong')!;
      expect(singleStrong.classList.contains('line-clamp-2')).toBe(true);
      expect(singleStrong.classList.contains('whitespace-normal')).toBe(true);
      expect(singleStrong.classList.contains('leading-tight')).toBe(true);
      expect(singleStrong.parentElement?.classList.contains('px-1')).toBe(true);
      const multiStrong = container.querySelector('[data-event-id="span-multi"] strong')!;
      expect(multiStrong.classList.contains('truncate')).toBe(true);
      expect(multiStrong.classList.contains('line-clamp-2')).toBe(false);
    });

    it('renders column all_day events when visibleAllDayEvents is empty', () => {
      const onOpenModal = vi.fn();
      const daysToRender: FamilyDay[] = [
        {
          date: '2026-10-27',
          day_of_month: 27,
          is_today: true,
          is_weekend: false,
          all_day: [
            { id: 'col-allday-1', title: '🍽️ Tacos Lunch', location: '/hearth-api/mealie/image/tacos.jpg', color: '#8b60ed', text_color: '#ffffff' },
            { id: 'col-allday-2', title: 'Standard All Day', color: '#ff6f59', text_color: '#ffffff' },
          ],
        },
      ];

      const { container } = render(
        <CalendarWeekView activeView="week" daysToRender={daysToRender} visibleAllDayEvents={[]} members={members} currentDateISO="2026-10-27" onOpenModal={onOpenModal}/>
      );

      const items = container.querySelectorAll('.cf-day-allday-col .cf-event.cf-allday');
      expect(items.length).toBe(2);
      expect(itemAt(items, 0).querySelector('strong')?.classList.contains('line-clamp-2')).toBe(true);
      expect(itemAt(items, 1).querySelector('strong')?.classList.contains('line-clamp-2')).toBe(true);
      expect(itemAt(items, 1).querySelector('strong')?.classList.contains('whitespace-normal')).toBe(true);
      fireEvent.click(itemAt(items, 0));
      expect(onOpenModal).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'col-allday-1' }),
        '2026-10-27'
      );
      fireEvent.keyDown(itemAt(items, 0), { key: 'Enter' });
      fireEvent.keyDown(itemAt(items, 0), { key: ' ' });
    });

    it('renders .cf-week-meal-row, .cf-day-meal-bar, and 128px full-bleed .cf-mealie-bar photo card with Dinner pill, gradient scrim, click/keyboard modal triggers, and filters meals by member', () => {
      const onOpenModal = vi.fn();
      const daysToRender: FamilyDay[] = [
        {
          date: '2026-10-27', day_of_month: 27, is_today: true, is_weekend: false,
          meals: [
            { id: 'meal-1', title: '🍽️ Creamy Tuscan Chicken', location: 'Kitchen', image_url: '/hearth-api/mealie/image/tuscan.jpg', description: 'Recipe notes', color: '#10b981', text_color: '#ffffff', pattern: 'dots', owners: ['Alpha'] },
            { id: 'meal-2', title: 'Tacos Night', color: '#8b60ed', text_color: '#ffffff', owners: ['Sam'] },
          ],
        },
      ];
      const { container } = render(
        <CalendarWeekView activeView="week" daysToRender={daysToRender} visibleAllDayEvents={[]} members={members} currentDateISO="2026-10-27" onOpenModal={onOpenModal} />
      );
      const dayCol = container.querySelector('.cf-day')!;
      expect(dayCol.querySelector('.cf-day-meal-bar')).toBeNull();

      const mealRow = container.querySelector('.cf-week-meal-row')!;
      expect(mealRow).not.toBeNull();
      const mealBar = mealRow.querySelector('.cf-day-meal-bar')!;
      expect(mealBar).not.toBeNull();
      const mealPills = mealBar.querySelectorAll('.cf-event.cf-mealie-bar.cf-event-clickable');
      expect(mealPills.length).toBe(2);

      const firstPill = mealPills[0] as HTMLElement;
      expect(firstPill.classList.contains('cf-pattern-dots')).toBe(true);
      expect(firstPill.classList.contains('cf-mealie-card')).toBe(true);
      expect(firstPill.getAttribute('data-event-id')).toBe('meal-1');
      expect(firstPill.getAttribute('data-event-allday')).toBe('true');
      expect(firstPill.getAttribute('data-event-location')).toBe('Kitchen');
      expect(firstPill.getAttribute('data-event-image-url')).toBe('/hearth-api/mealie/image/tuscan.jpg');
      expect(firstPill.getAttribute('data-event-description')).toBe('Recipe notes');
      expect(firstPill.querySelector('.cf-mealie-pill')?.textContent).toBe('Dinner');
      expect(firstPill.querySelector('.cf-mealie-title')?.textContent).toBe('Creamy Tuscan Chicken');

      const thumb = firstPill.querySelector('img.cf-mealie-photo') as HTMLImageElement;
      expect(thumb.getAttribute('src')).toBe('/hearth-api/mealie/image/tuscan.jpg');
      expect((mealPills[1] as HTMLElement).querySelector('img')).toBeNull();
      expect(itemAt(mealPills, 1).querySelector('.cf-mealie-title')?.textContent).toBe('Tacos Night');

      expect(firstPill.tagName).toBe('BUTTON');
      fireEvent.click(firstPill);
      expect(onOpenModal).toHaveBeenCalledWith(expect.objectContaining({ id: 'meal-1' }), '2026-10-27');
    });

    it('does not attach a ResizeObserver or trigger layout reads on cold mount', () => {
      const { observe } = stubResizeObserver();
      const rafCallbacks: FrameRequestCallback[] = [];
      const originalRaf = globalThis.requestAnimationFrame;
      globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      };
      const clientHeightSpy = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(40);
      const offsetHeightSpy = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(20);
      const scrollHeightSpy = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(50);

      const daysToRender: FamilyDay[] = [{ date: '2026-10-27', day_of_month: 27, is_today: true, is_weekend: false, events: [{ id: 'ev-fit-1', title: 'Standup', start: '09:00', end: '09:30', location: 'Room A', top_pct: 10, height_pct: 10, left_pct: 0, width_pct: 100, color: '#ff6f59', text_color: '#ffffff' }] }];

      try {
        const { container } = render(
          <CalendarWeekView activeView="week" daysToRender={daysToRender} visibleAllDayEvents={[]} members={members} currentDateISO="2026-10-27" onOpenModal={vi.fn()}/>
        );

        act(() => {
          while (rafCallbacks.length > 0) {
            const cb = rafCallbacks.shift();
            cb?.(performance.now());
          }
        });

        expect(container.querySelector('.cf-day-event .cf-event-location')?.textContent).toBe('Room A');
        expect(observe).not.toHaveBeenCalled();
        expect(clientHeightSpy).not.toHaveBeenCalled();
        expect(offsetHeightSpy).not.toHaveBeenCalled();
        expect(scrollHeightSpy).not.toHaveBeenCalled();
      } finally {
        globalThis.requestAnimationFrame = originalRaf;
        clientHeightSpy.mockRestore();
        offsetHeightSpy.mockRestore();
        scrollHeightSpy.mockRestore();
      }
    });
  });
});

describe('useCalendarRangeData & useInactivityReset', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  describe('useCalendarRangeData', () => {
    const baseDate = new Date(2026, 9, 27, 10, 0, 0);
    const baseWeekStart = new Date(2026, 9, 25, 0, 0, 0);

    it('forwards ?node query parameter and respects LRU cache eviction of 20 entries', async () => {
        const fetchMock = vi.fn().mockImplementation((_url: string) =>
          Promise.resolve(new Response(JSON.stringify({ view_model: { active_view: 'week', week: { range_start: '2026-10-25', days: [] } } }), { status: 200 }))
        );
      vi.stubGlobal('fetch', fetchMock);

      // Set window.location.search
      const origHref = window.location.href;
      window.history.replaceState({}, '', '?node=kiosk-1');

      let activeView: ViewMode = 'week';
      const setActiveView: React.Dispatch<React.SetStateAction<ViewMode>> = (action) => {
        activeView = typeof action === 'function' ? action(activeView) : action;
      };

      const { result } = renderHook(() =>
        useCalendarRangeData({ id: 'test-cal', baseDate, baseWeekStart, weekStep: 7, activeView, setActiveView, cachedRangeStartConfig: '2026-01-01', cachedRangeEndConfig: '2026-12-31' })
      );

      // Load 21 distinct days to verify LRU eviction
      for (let i = 1; i <= 21; i++) {
        const d = new Date(baseDate.getTime() + i * 86400000);
        await act(async () => {
          await result.current.loadDateView(d, 'day', () => {});
        });
      }

      expect(fetchMock).toHaveBeenCalled();
      const lastCallUrl = itemAt(fetchMock.mock.calls, fetchMock.mock.calls.length - 1)[0];
      expect(lastCallUrl).toContain('&node=kiosk-1');

      // Reloading the 21st date should hit LRU cache without a new fetch
      const callCountBefore = fetchMock.mock.calls.length;
      const date21 = new Date(baseDate.getTime() + 21 * 86400000);
      await act(async () => {
        await result.current.loadDateView(date21, 'day', () => {});
      });
      expect(fetchMock.mock.calls.length).toBe(callCountBefore);

      window.history.replaceState({}, '', origHref);
    });

    it('rolls back state and displays "Sync failed" on fetch error', async () => {
      vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Promise.resolve(new Response('Server Error', { status: 500 }))));
      let activeView: ViewMode = 'week';
      const setActiveView: React.Dispatch<React.SetStateAction<ViewMode>> = (action) => { activeView = typeof action === 'function' ? action(activeView) : action; };
      const rollback = vi.fn();
      const { result } = renderHook(() => useCalendarRangeData({ id: 'test-cal', baseDate, baseWeekStart, weekStep: 7, activeView, setActiveView }));

      await act(async () => {
        await result.current.loadDateView(new Date('2026-11-03'), 'week', rollback);
      });

      expect(rollback).toHaveBeenCalled();
      expect(result.current.syncMessage).toBe('Sync failed');

      // Advances timer past 2500ms to clear message
      act(() => {
        vi.advanceTimersByTime(2600);
      });
      expect(result.current.syncMessage).toBeNull();
    });

    it.each([
      { view: 'day' as ViewMode, action: 'pageNext' as const, cachedStart: '2026-10-25', cachedEnd: '2026-10-27' },
      { view: 'day' as ViewMode, action: 'pagePrev' as const, cachedStart: '2026-10-27', cachedEnd: '2026-10-31' },
      { view: '5day' as ViewMode, action: 'pageNext' as const, cachedStart: '2026-10-25', cachedEnd: '2026-10-31' },
      { view: '5day' as ViewMode, action: 'pagePrev' as const, cachedStart: '2026-10-27', cachedEnd: '2026-10-31' },
      { view: 'week' as ViewMode, action: 'pageNext' as const, cachedStart: '2026-10-25', cachedEnd: '2026-10-31' },
      { view: 'week' as ViewMode, action: 'pagePrev' as const, cachedStart: '2026-10-25', cachedEnd: '2026-10-31' },
      { view: 'month' as ViewMode, action: 'pageNext' as const, cachedStart: '2026-10-01', cachedEnd: '2026-10-31' },
      { view: 'month' as ViewMode, action: 'pagePrev' as const, cachedStart: '2026-10-01', cachedEnd: '2026-10-31' },
    ])('enforces cached range boundary and displays "Not synced yet" in $view view on $action', ({ view, action, cachedStart, cachedEnd }) => {
      let activeView: ViewMode = view;
      const setActiveView: React.Dispatch<React.SetStateAction<ViewMode>> = (fnOrVal) => { activeView = typeof fnOrVal === 'function' ? fnOrVal(activeView) : fnOrVal; };
      const { result } = renderHook(() => useCalendarRangeData({ id: 'test-cal', baseDate, baseWeekStart, weekStep: 7, activeView, setActiveView, cachedRangeStartConfig: cachedStart, cachedRangeEndConfig: cachedEnd }));

      act(() => {
        result.current[action]();
      });
      expect(result.current.syncMessage).toBe('Not synced yet');
    });

    const selectDayEntryVM = { week: { range_start: '2026-10-25', range_end: '2026-10-31', days: [{ date: '2026-10-25', day_of_month: 25, is_today: false, is_weekend: true, events: [] }, { date: '2026-10-26', day_of_month: 26, is_today: false, is_weekend: false, events: [] }, { date: '2026-10-27', day_of_month: 27, is_today: true, is_weekend: false, events: [] }, { date: '2026-10-28', day_of_month: 28, is_today: false, is_weekend: false, events: [] }] } };
    const selectDayNextWeekVM = { week: { range_start: '2026-11-01', range_end: '2026-11-07', days: [{ date: '2026-11-02', day_of_month: 2, is_today: false, is_weekend: false, events: [] }] } };

    it.each([
      { name: 'currentWeek cache hit (base week)', initialVM: undefined, targetDate: '2026-10-27', fetchStatus: 'none', wantActiveView: 'day' as ViewMode, wantPagedDate: '2026-10-27', wantPagedWeekStart: null, wantFetch: false, wantSyncMessage: null },
      { name: 'currentWeek cache hit (non-base week)', initialVM: selectDayNextWeekVM, targetDate: '2026-11-02', fetchStatus: 'none', wantActiveView: 'day' as ViewMode, wantPagedDate: '2026-11-02', wantPagedWeekStart: '2026-11-01', wantFetch: false, wantSyncMessage: null },
      { name: 'entryWeek fallback hit', initialVM: selectDayNextWeekVM, targetDate: '2026-10-25', fetchStatus: 'none', wantActiveView: 'day' as ViewMode, wantPagedDate: '2026-10-25', wantPagedWeekStart: null, wantFetch: false, wantSyncMessage: null },
      { name: 'uncached remote fetch', initialVM: undefined, targetDate: '2026-11-15', fetchStatus: 'ok', wantActiveView: 'day' as ViewMode, wantPagedDate: '2026-11-15', wantPagedWeekStart: null, wantFetch: true, wantSyncMessage: null },
      { name: 'fetch-error rollback', initialVM: undefined, targetDate: '2026-11-20', fetchStatus: 'error', wantActiveView: 'week' as ViewMode, wantPagedDate: null, wantPagedWeekStart: null, wantFetch: true, wantSyncMessage: 'Sync failed' },
    ])('handles selectDayView for $name', async ({ initialVM, targetDate, fetchStatus, wantActiveView, wantPagedDate, wantPagedWeekStart, wantFetch, wantSyncMessage }) => {
      const fetchSpy = vi.fn();
      if (fetchStatus === 'ok') {
        fetchSpy.mockResolvedValue({
          ok: true,
          json: async () => ({ day: { days: [{ date: targetDate }] } }),
        });
      } else if (fetchStatus === 'error') {
        fetchSpy.mockRejectedValue(new Error('Network error'));
      }
      vi.stubGlobal('fetch', fetchSpy);

      let activeView: ViewMode = 'week';
      const setActiveView: React.Dispatch<React.SetStateAction<ViewMode>> = (action) => {
        activeView = typeof action === 'function' ? action(activeView) : action;
      };

      const { result } = renderHook(() =>
        useCalendarRangeData({
          id: 'test-cal',
          baseDate,
          baseWeekStart,
          weekStep: 7,
          activeView,
          setActiveView,
          entryViewModel: selectDayEntryVM,
        })
      );

      if (initialVM) {
        act(() => {
          result.current.setCurrentViewModel(initialVM);
        });
      }

      await act(async () => {
        result.current.selectDayView(targetDate);
      });

      expect(activeView).toBe(wantActiveView);
      if (wantPagedDate) {
        expect(toISODate(result.current.pagedDate!)).toBe(wantPagedDate);
      } else {
        expect(result.current.pagedDate).toBeNull();
      }
      if (wantPagedWeekStart) {
        expect(toISODate(result.current.pagedWeekStart!)).toBe(wantPagedWeekStart);
      } else {
        expect(result.current.pagedWeekStart).toBeNull();
      }
      if (wantFetch) {
        expect(fetchSpy).toHaveBeenCalled();
      } else {
        expect(fetchSpy).not.toHaveBeenCalled();
      }
      expect(result.current.syncMessage).toBe(wantSyncMessage);
    });

    it('handles resetToBaseline without entryViewModel by calling loadDateView', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          week: { days: [{ date: '2026-10-27' }] },
        }),
      });
      vi.stubGlobal('fetch', fetchMock);

      const baseDate = new Date(2026, 9, 27);
      const baseWeekStart = new Date(2026, 9, 25);
      let activeView: ViewMode = 'month';
      const setActiveView: React.Dispatch<React.SetStateAction<ViewMode>> = (action) => {
        activeView = typeof action === 'function' ? action(activeView) : action;
      };

      const { result } = renderHook(() =>
        useCalendarRangeData({
          id: 'test-cal',
          baseDate,
          baseWeekStart,
          weekStep: 7,
          activeView,
          setActiveView,
        })
      );

      await act(async () => {
        result.current.resetToBaseline('week');
      });

      expect(activeView).toBe('week');
      expect(fetchMock).toHaveBeenCalled();
    });

    it('handles pagePrev and handleViewSwitch across day, week, and month', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          week: { days: [{ date: '2026-10-18' }] },
          day: { days: [{ date: '2026-10-26' }] },
          month: { days: [{ date: '2026-09-01' }] },
        }),
      });
      vi.stubGlobal('fetch', fetchMock);

      const baseDate = new Date(2026, 9, 27);
      const baseWeekStart = new Date(2026, 9, 25);
      let activeView: ViewMode = 'week';
      const setActiveView: React.Dispatch<React.SetStateAction<ViewMode>> = (action) => {
        activeView = typeof action === 'function' ? action(activeView) : action;
      };

      const { result } = renderHook(() =>
        useCalendarRangeData({
          id: 'test-cal',
          baseDate,
          baseWeekStart,
          weekStep: 7,
          activeView,
          setActiveView,
        })
      );

      // Page prev in week view
      await act(async () => {
        result.current.pagePrev();
      });
      expect(fetchMock).toHaveBeenCalled();

      // Switch to day view and page prev
      act(() => {
        result.current.handleViewSwitch('day');
      });
      expect(activeView).toBe('day');

      await act(async () => {
        result.current.pagePrev();
      });

      // Switch to month view and page prev
      act(() => {
        result.current.handleViewSwitch('month');
      });
      expect(activeView).toBe('month');

      await act(async () => {
        result.current.pagePrev();
      });

      // Reset date
      act(() => {
        result.current.resetDate();
      });
      expect(result.current.pagedDate).toBeNull();
      expect(result.current.pagedWeekStart).toBeNull();
    });



    it('steps forward and then backward back to baseline in day, week, and month views', async () => {
      let activeView: ViewMode = 'day';
      const setActiveView: React.Dispatch<React.SetStateAction<ViewMode>> = (action) => {
        activeView = typeof action === 'function' ? action(activeView) : action;
      };

      const baseDate = new Date(2026, 9, 27);
      const baseWeekStart = new Date(2026, 9, 25);

      const entryVM: Record<string, unknown> = { days: [], range_start: '2026-09-01', range_end: '2026-11-30', cached_range_start: '2026-09-01', cached_range_end: '2026-11-30' };

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          view_model: { days: [], range_start: '2026-09-01', range_end: '2026-11-30' },
        }),
      });
      vi.stubGlobal('fetch', mockFetch);

      const { result, rerender } = renderHook(
        (props: { activeView: ViewMode }) =>
          useCalendarRangeData({
            id: 'test-cal',
            baseDate,
            baseWeekStart,
            weekStep: 7,
            activeView: props.activeView,
            setActiveView,
            entryViewModel: entryVM,
            cachedRangeStartConfig: '2026-09-01',
            cachedRangeEndConfig: '2026-11-30',
          }),
        { initialProps: { activeView: 'day' } }
      );

      // 1. Day view: stepNext then stepPrev back to baseline
      await act(async () => {
        result.current.pageNext();
      });
      rerender({ activeView });
      expect(result.current.isAtBaseDate).toBe(false);

      act(() => {
        result.current.pagePrev();
      });
      rerender({ activeView });
      expect(result.current.isAtBaseDate).toBe(true);

      // 2. Week view: stepNext then stepPrev back to baseline
      act(() => {
        result.current.handleViewSwitch('week');
      });
      rerender({ activeView: 'week' });
      expect(activeView).toBe('week');

      await act(async () => {
        result.current.pageNext();
      });
      rerender({ activeView: 'week' });
      expect(result.current.isAtBaseDate).toBe(false);

      act(() => {
        result.current.pagePrev();
      });
      rerender({ activeView: 'week' });
      expect(result.current.isAtBaseDate).toBe(true);

      // 3. Month view: stepNext then stepPrev back to baseline
      act(() => {
        result.current.handleViewSwitch('month');
      });
      rerender({ activeView: 'month' });
      expect(activeView).toBe('month');

      await act(async () => {
        result.current.pageNext();
      });
      rerender({ activeView: 'month' });
      expect(result.current.isAtBaseDate).toBe(false);

      act(() => {
        result.current.pagePrev();
      });
      rerender({ activeView: 'month' });
      expect(result.current.isAtBaseDate).toBe(true);
    });
  });

  describe('useInactivityReset', () => {
    it('manages 60s inactivity lifecycle: pauses store, fires reset on timeout, and resumes store', () => {
      const onReset = vi.fn();
      const pauseSpy = vi.spyOn(useDisplayStore.getState(), 'pause');
      const resumeSpy = vi.spyOn(useDisplayStore.getState(), 'resume');

      const { rerender, unmount } = renderHook(
        ({ isInteractive }: { isInteractive: boolean }) =>
          useInactivityReset({ isInteractive, onReset }),
        { initialProps: { isInteractive: false } }
      );

      expect(pauseSpy).not.toHaveBeenCalled();

      // Becoming interactive pauses store
      rerender({ isInteractive: true });
      expect(pauseSpy).toHaveBeenCalledTimes(1);
      expect(resumeSpy).not.toHaveBeenCalled();

      // 30s elapsed -> no reset yet
      act(() => {
        vi.advanceTimersByTime(30000);
      });
      expect(onReset).not.toHaveBeenCalled();

      // Another 30s elapsed (60s total) -> onReset called and store resumed
      act(() => {
        vi.advanceTimersByTime(30000);
      });
      expect(onReset).toHaveBeenCalledTimes(1);
      expect(resumeSpy).toHaveBeenCalledTimes(1);

      unmount();
      pauseSpy.mockRestore();
      resumeSpy.mockRestore();
    });

    it('resets inactivity timer on user activity', () => {
      const onReset = vi.fn();
      const { result } = renderHook(() =>
        useInactivityReset({ isInteractive: true, onReset })
      );

      act(() => {
        vi.advanceTimersByTime(40000);
      });
      expect(onReset).not.toHaveBeenCalled();

      // User activity resets timer
      act(() => {
        result.current.handleUserActivity();
      });

      act(() => {
        vi.advanceTimersByTime(40000);
      });
      // 80s total elapsed, but activity occurred at 40s, so 40s into new cycle: no reset yet
      expect(onReset).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(20000);
      });
      expect(onReset).toHaveBeenCalledTimes(1);
    });

    it('keeps pause and timer state stable across callback changes without window listeners', () => {
      const addListenerSpy = vi.spyOn(window, 'addEventListener');
      const removeListenerSpy = vi.spyOn(window, 'removeEventListener');
      const pauseSpy = vi.spyOn(useDisplayStore.getState(), 'pause');
      const resumeSpy = vi.spyOn(useDisplayStore.getState(), 'resume');
      const firstReset = vi.fn();
      const secondReset = vi.fn();

      const { result, rerender, unmount } = renderHook(
        ({ isInteractive, onReset }: { isInteractive: boolean; onReset: () => void }) =>
          useInactivityReset({ isInteractive, onReset }),
        { initialProps: { isInteractive: true, onReset: firstReset } }
      );

      expect(addListenerSpy).not.toHaveBeenCalled();
      expect(pauseSpy).toHaveBeenCalledTimes(1);

      act(() => {
        vi.advanceTimersByTime(45_000);
      });

      // Changing onReset identity while interactive does not reset timer or re-pause
      rerender({ isInteractive: true, onReset: secondReset });
      expect(addListenerSpy).not.toHaveBeenCalled();
      expect(removeListenerSpy).not.toHaveBeenCalled();
      expect(pauseSpy).toHaveBeenCalledTimes(1);
      expect(resumeSpy).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(15_000);
      });
      expect(firstReset).not.toHaveBeenCalled();
      expect(secondReset).toHaveBeenCalledTimes(1);
      expect(resumeSpy).toHaveBeenCalledTimes(1);

      // Firing activity after timeout completes does not re-arm timer
      act(() => {
        result.current.handleUserActivity();
        vi.advanceTimersByTime(60_000);
      });
      expect(secondReset).toHaveBeenCalledTimes(1);

      unmount();
      expect(removeListenerSpy).not.toHaveBeenCalled();
      addListenerSpy.mockRestore();
      removeListenerSpy.mockRestore();
      pauseSpy.mockRestore();
      resumeSpy.mockRestore();
    });
  });

  describe('Special Day Highlights & Event Flairs', () => {
    describe('detectEventFlair', () => {
      it.each([
        { title: "Maya's Birthday", want: 'birthday' },
        { title: 'Sam Bday Bash', want: 'birthday' },
        { title: 'Grandpa B-day', want: 'birthday' },
        { title: 'Graduation Party', want: 'party' },
        { title: 'Dentist Appointment', want: 'dentist' },
        { title: 'Orthodontist Visit', want: 'dentist' },
        { title: 'Movie Night', want: 'movie' },
        { title: 'Film Screening', want: 'movie' },
        { title: 'Flight to Chicago', want: 'flight' },
        { title: 'Airline Booking', want: 'flight' },
        { title: 'Soccer Practice', want: 'sports' },
        { title: 'Baseball Game', want: 'sports' },
        { title: 'Thanksgiving Dinner', want: 'holiday' },
        { title: 'Halloween Trick or Treat', want: 'holiday' },
        { title: 'Veterans Day', want: 'holiday' },
        { title: 'Regular Meeting', want: null },
        { title: '', want: null },
        { title: undefined, want: null },
      ])('classifies "$title" as $want', ({ title, want }) => {
        expect(detectEventFlair(title)).toBe(want);
      });
    });

    describe('detectDaySpecialStatus', () => {
      it('detects family birthdays and excludes work birthdays', () => {
        const familyMembers: FamilyMember[] = [
          { name: 'Alpha', initial: 'A', color: '#ff0000', text_color: '#fff', pattern: 'solid' },
          { name: 'Maya', initial: 'M', color: '#00ff00', text_color: '#fff', pattern: 'solid' },
        ];

        // Family birthday by title prefix/possessive, owner, and member field
        expect(detectDaySpecialStatus([{ id: '1', title: "Maya's Birthday" }], familyMembers)).toBe('birthday');
        expect(detectDaySpecialStatus([{ id: '2', title: 'Birthday Dinner', owners: ['Alpha'] }], familyMembers)).toBe('birthday');
        expect(detectDaySpecialStatus([{ id: '3', title: 'Happy Birthday!', member: 'Maya' } as unknown as FamilyEvent], familyMembers)).toBe('birthday');

        // Work birthday explicitly excluded
        expect(detectDaySpecialStatus([{ id: '4', title: 'Dave (Work) Birthday' }], familyMembers)).toBeNull();
        expect(detectDaySpecialStatus([{ id: '5', title: 'Coworker Birthday - Lunch' }], familyMembers)).toBeNull();
        expect(detectDaySpecialStatus([{ id: '6', title: 'Bob Birthday', owners: ['(Work)'] }], familyMembers)).toBeNull();

        // Non-family birthday (not in members list)
        expect(detectDaySpecialStatus([{ id: '7', title: "Charlie's Birthday" }], familyMembers)).toBeNull();

        // Named friend birthdays on a family member's calendar must NOT fall back to owners/initials
        for (const title of ["Amelie Zeng's birthday", 'Amelie Zeng’s bday', 'Happy birthday Amelie', 'Amelie Zeng birthday']) {
          expect(detectDaySpecialStatus([{ id: 'friend', title, owners: ['Alpha'], initials: ['A'] }], familyMembers)).toBeNull();
        }
        // Generic birthday titles, activity/venue/food birthday titles, or curly-apostrophe member titles still match via member / owners
        expect(detectDaySpecialStatus([{ id: '12', title: 'Alpha’s bday' }], familyMembers)).toBe('birthday');
        expect(detectDaySpecialStatus([{ id: '13', title: 'Family Birthday', owners: ['Alpha'] }], familyMembers)).toBe('birthday');
        expect(detectDaySpecialStatus([{ id: '14', title: 'Birthday', owners: ['Alpha'], initials: ['A'] }], familyMembers)).toBe('birthday');
        for (const title of ['Birthday Pizza', 'Birthday Bowling', 'Office birthday']) {
          expect(detectDaySpecialStatus([{ id: 'activity', title, owners: ['Alpha'] }], familyMembers)).toBe('birthday');
        }
      });

      it('caches compiled per-member birthday regexes and handles whitespace, casing, and metacharacters', () => {
        const cacheMembers: FamilyMember[] = [
          { name: '  Zoe-Test  ', initial: 'Z', color: '#ff0000', text_color: '#fff', pattern: 'solid' },
          { name: '   ', initial: 'B', color: '#00ff00', text_color: '#fff', pattern: 'solid' },
          { name: 'J.R.', initial: 'J', color: '#0000ff', text_color: '#fff', pattern: 'solid' },
        ];
        const OriginalRegExp = globalThis.RegExp;
        let zoeCompiles = 0;
        const CountingRegExp = new Proxy(OriginalRegExp, {
          construct(target, args, newTarget) {
            if (typeof args[0] === 'string' && args[0].includes('zoe-test')) {
              zoeCompiles += 1;
            }
            return Reflect.construct(target, args, newTarget);
          },
        });
        vi.stubGlobal('RegExp', CountingRegExp);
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
      });

      it('detects holidays by keyword or calendar name', () => {
        expect(
          detectDaySpecialStatus([{ id: 'h1', title: 'Thanksgiving Day' }], [])
        ).toBe('holiday');
        expect(
          detectDaySpecialStatus(
            [{ id: 'h2', title: 'Day Off', calendar: 'US Holidays' } as unknown as FamilyEvent],
            []
          )
        ).toBe('holiday');
        expect(detectDaySpecialStatus([{ id: 'h3', title: 'Regular Team Sync' }], [])).toBeNull();
        expect(detectDaySpecialStatus([], [])).toBeNull();
      });

      it('caches namesOtherBirthdayPerson results in a bounded map to skip repeated regex exec calls', () => {
        const familyMembers: FamilyMember[] = [
          { name: 'Alpha', initial: 'A', color: '#ff0000', text_color: '#fff', pattern: 'solid' },
        ];
        const execSpy = vi.spyOn(RegExp.prototype, 'exec');
        const unicodePatternExecCount = () =>
          execSpy.mock.contexts.filter((re) => re instanceof RegExp && re.source.includes('\\p{L}')).length;
        try {
          const title = "UniqueFriend0's birthday";
          expect(detectDaySpecialStatus([{ id: 'c1', title, owners: ['Alpha'] }], familyMembers)).toBeNull();
          const callsAfterFirst = unicodePatternExecCount();
          expect(callsAfterFirst).toBe(1);

          // Second identical title hits the cache without re-running the Unicode subject regexes.
          expect(detectDaySpecialStatus([{ id: 'c2', title, owners: ['Alpha'] }], familyMembers)).toBeNull();
          expect(unicodePatternExecCount()).toBe(callsAfterFirst);

          // Fill past the 512-entry bound so the cache clears and the original title executes again.
          for (let i = 1; i <= 512; i++) {
            detectDaySpecialStatus([{ id: `fill-${i}`, title: `UniqueFriend${i}'s birthday`, owners: ['Alpha'] }], familyMembers);
          }
          const callsBeforeEvictedLookup = unicodePatternExecCount();
          expect(detectDaySpecialStatus([{ id: 'c3', title, owners: ['Alpha'] }], familyMembers)).toBeNull();
          expect(unicodePatternExecCount()).toBe(callsBeforeEvictedLookup + 1);
        } finally {
          execSpy.mockRestore();
        }
      });
    });

    describe('renderEventFlairWatermark', () => {
      it('renders SVG watermarks for all flair types', () => {
        const flairs = ['birthday', 'party', 'dentist', 'movie', 'flight', 'sports', 'holiday'] as const;
        for (const flair of flairs) {
          const { container } = render(renderEventFlairWatermark(flair));
          expect(container.querySelector('.cf-event-flair-watermark')).not.toBeNull();
          expect(container.querySelector('[data-slot="mask-icon"]')).not.toBeNull();
        }
      });
    });

    describe('CalendarEventModal flair banners', () => {
      it.each([
        { flair: 'birthday', title: "Alpha's Birthday Party" },
        { flair: 'party', title: 'Family Celebration' },
        { flair: 'dentist', title: 'Dentist Checkup' },
        { flair: 'movie', title: 'Cinema Movie Night' },
        { flair: 'flight', title: 'Flight to SFO' },
        { flair: 'sports', title: 'Soccer Game' },
        { flair: 'holiday', title: 'Thanksgiving Day' },
      ])('renders illustrated flair banner for $flair theme', ({ flair, title }) => {
        const ev: FamilyEvent = { id: `flair-${flair}`, title };
        render(
          <CalendarEventModal event={ev} dateLabel="Oct 27" onClose={vi.fn()} eventFlair={true} />
        );
        expect(
          document.body.querySelector(`.cf-modal-flair-banner.cf-modal-flair-${flair}`)
        ).not.toBeNull();
      });

      it('respects eventFlair={false} and Mealie hero suppression', () => {
        const bdayEv: FamilyEvent = { id: 'bday-1', title: "Alpha's Birthday Party" };
        const { rerender } = render(
          <CalendarEventModal event={bdayEv} dateLabel="Oct 27" onClose={vi.fn()} eventFlair={false} />
        );
        expect(document.body.querySelector('.cf-modal-flair-banner')).toBeNull();

        // Mealie hero suppresses flair banner
        const mealieEv: FamilyEvent = { id: 'mealie-flair', title: 'Birthday Cake', location: '/hearth-api/mealie/image/cake.jpg' };
        rerender(
          <CalendarEventModal event={mealieEv} dateLabel="Oct 27" onClose={vi.fn()} eventFlair={true} />
        );
        expect(document.body.querySelector('.cf-modal-flair-banner')).toBeNull();
        expect(document.body.querySelector('img')).not.toBeNull();
      });
    });

    describe('CalendarAllDayBand flair watermarks', () => {
      it('renders flair watermark on CalendarAllDayBand all-day pill', () => {
        const spanEv: FamilySpanEvent = { id: 'span-movie', title: 'Film Festival', start: '2026-10-27', end: '2026-10-27', all_day: true, start_col: 1, col_span: 1, color: '#6366f1', text_color: '#ffffff' };
        const { container, rerender } = render(
          <CalendarAllDayBand
            activeView="week"
            daysToRender={[
              { date: '2026-10-27', weekday_abbr: 'Tue', day_of_month: 27, is_today: true, is_weekend: false },
            ]}
            visibleAllDayEvents={[spanEv]}
            currentDateISO="2026-10-27"
            onOpenModal={vi.fn()}
            eventFlair={true}
          />
        );
        expect(container.querySelector('.cf-allday.cf-flair-movie')).not.toBeNull();
        expect(container.querySelector('.cf-event-flair-watermark')).not.toBeNull();

        rerender(
          <CalendarAllDayBand
            activeView="week"
            daysToRender={[
              { date: '2026-10-27', weekday_abbr: 'Tue', day_of_month: 27, is_today: true, is_weekend: false },
            ]}
            visibleAllDayEvents={[spanEv]}
            currentDateISO="2026-10-27"
            onOpenModal={vi.fn()}
            eventFlair={false}
          />
        );
        expect(container.querySelector('.cf-flair-movie')).toBeNull();
        expect(container.querySelector('.cf-event-flair-watermark')).toBeNull();
      });
    });

    describe('CalendarMonthView special day highlights', () => {
      it('renders special day highlights and pills in CalendarMonthView', () => {
        const monthVM: FamilyMonthViewModel = {
          month_label: 'October 2026',
          month_name: 'October',
          year: 2026,
          month: 10,
          range_start: '2026-10-01',
          range_end: '2026-10-31',
          today: '2026-10-27',
          shared_color: '#3D405B',
          weekday_headers: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
          members,
          days: [
            {
              date: '2026-10-25',
              day_of_month: 25,
              is_current_month: true,
              is_today: false,
              is_weekend: true,
              events: [{ id: 'bday', title: "Alpha's Birthday" }],
            },
            {
              date: '2026-10-26',
              day_of_month: 26,
              is_current_month: true,
              is_today: false,
              is_weekend: false,
              events: [{ id: 'holiday', title: 'Halloween' }],
            },
            {
              date: '2026-10-27',
              day_of_month: 27,
              is_current_month: true,
              is_today: true,
              is_weekend: false,
              events: [{ id: 'work', title: 'Dave (Work) Birthday' }],
            },
          ],
        };

        const { container, rerender } = render(
          <CalendarMonthView activeView="month" monthVM={monthVM} members={members} onOpenModal={vi.fn()} celebrateSpecialDays={true}/>
        );

        const bdayCell = container.querySelector('.cf-month-day[data-date="2026-10-25"]');
        expect(bdayCell?.classList.contains('cf-special-birthday')).toBe(true);
        expect(bdayCell?.querySelector('.cf-pill-birthday')?.textContent).toContain('🎂 Family Bday');

        const holidayCell = container.querySelector('.cf-month-day[data-date="2026-10-26"]');
        expect(holidayCell?.classList.contains('cf-special-holiday')).toBe(true);
        expect(holidayCell?.querySelector('.cf-pill-holiday')?.textContent).toContain('✨ Holiday');

        const workCell = container.querySelector('.cf-month-day[data-date="2026-10-27"]');
        expect(workCell?.classList.contains('cf-special-birthday')).toBe(false);
        expect(workCell?.querySelector('.cf-pill-birthday')).toBeNull();

        // Disabling celebrateSpecialDays={false}
        rerender(
          <CalendarMonthView activeView="month" monthVM={monthVM} members={members} onOpenModal={vi.fn()} celebrateSpecialDays={false}/>
        );
        expect(container.querySelector('.cf-special-birthday')).toBeNull();
        expect(container.querySelector('.cf-special-holiday')).toBeNull();
        expect(container.querySelector('.cf-special-pill')).toBeNull();
      });

      it('resolves custom birthday and special_days names and labels on configured dates in week and month views', () => {
        const birthdaysCfg = [
          { name: 'Maya', date: '10-25' },
          { name: 'Sam', month: 10, day: 28, label: "Sam's Golden Bday" },
        ];
        const specialDaysCfg = {
          Alpha: '2026-10-29',
          '10-30': 'Grandpa',
          '10-31': { name: 'Family', label: 'Founders Day' },
        };

        const daysToRender: FamilyDay[] = [
          { date: '2026-10-25', weekday_abbr: 'Sun', day_of_month: 25, is_today: false, is_weekend: true, events: [] },
          { date: '2026-10-28', weekday_abbr: 'Wed', day_of_month: 28, is_today: false, is_weekend: false, events: [] },
          { date: '2026-10-29', weekday_abbr: 'Thu', day_of_month: 29, is_today: false, is_weekend: false, events: [] },
          { date: '2026-10-30', weekday_abbr: 'Fri', day_of_month: 30, is_today: false, is_weekend: false, events: [] },
          { date: '2026-10-31', weekday_abbr: 'Sat', day_of_month: 31, is_today: false, is_weekend: true, events: [] },
        ];

        const { container: weekContainer } = render(
          <CalendarWeekView
            activeView="week"
            daysToRender={daysToRender}
            visibleAllDayEvents={[]}
            members={members}
            currentDateISO="2026-10-25"
            onOpenModal={vi.fn()}
            celebrateSpecialDays={true}
            birthdays={birthdaysCfg}
            specialDays={specialDaysCfg}
          />
        );

        expect(
          weekContainer.querySelector('.cf-day[data-date="2026-10-25"] .cf-pill-birthday')?.textContent
        ).toBe("🎂 Maya's Bday");
        expect(
          weekContainer.querySelector('.cf-day[data-date="2026-10-28"] .cf-pill-birthday')?.textContent
        ).toBe("🎂 Sam's Golden Bday");
        expect(
          weekContainer.querySelector('.cf-day[data-date="2026-10-29"] .cf-pill-birthday')?.textContent
        ).toBe("🎂 Alpha's Bday");
        expect(
          weekContainer.querySelector('.cf-day[data-date="2026-10-30"] .cf-pill-birthday')?.textContent
        ).toBe("🎂 Grandpa's Bday");
        expect(
          weekContainer.querySelector('.cf-day[data-date="2026-10-31"] .cf-pill-birthday')?.textContent
        ).toBe('🎂 Founders Day');

        const monthVM: FamilyMonthViewModel = {
          month_label: 'October 2026',
          month_name: 'October',
          year: 2026,
          month: 10,
          range_start: '2026-10-01',
          range_end: '2026-10-31',
          today: '2026-10-25',
          shared_color: '#3D405B',
          weekday_headers: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
          members,
          days: [
            { date: '2026-10-25', day_of_month: 25, is_current_month: true, is_today: true, is_weekend: true },
            { date: '2026-10-28', day_of_month: 28, is_current_month: true, is_today: false, is_weekend: false },
          ],
        };

        const { container: monthContainer } = render(
          <CalendarMonthView
            activeView="month"
            monthVM={monthVM}
            members={members}
            onOpenModal={vi.fn()}
            celebrateSpecialDays={true}
            birthdays={{ Maya: { date: '10-25' } }}
            specialDays={{ Sam: { date: '10-28', label: "Sam's Day" } }}
          />
        );

        expect(
          monthContainer.querySelector('.cf-month-day[data-date="2026-10-25"] .cf-pill-birthday')?.textContent
        ).toBe("🎂 Maya's Bday");
        expect(
          monthContainer.querySelector('.cf-month-day[data-date="2026-10-28"] .cf-pill-birthday')?.textContent
        ).toBe("🎂 Sam's Day");
      });

      it('excludes friend birthdays on member calendars from week and month special birthday highlights', () => {
        const friendEv: FamilyEvent = { id: 'friend_bday', title: "Amelie Zeng's birthday", owners: ['Alpha'], initials: ['A'] };
        const daysToRender: FamilyDay[] = [{ date: '2026-10-25', weekday_abbr: 'Sun', day_of_month: 25, is_today: false, is_weekend: true, all_day: [friendEv], events: [] }];
        const { container: weekEl } = render(
          <CalendarWeekView activeView="week" daysToRender={daysToRender} visibleAllDayEvents={[]} members={members} currentDateISO="2026-10-25" onOpenModal={vi.fn()} celebrateSpecialDays={true} />
        );
        expect(weekEl.querySelector('.cf-day[data-date="2026-10-25"]')?.classList.contains('cf-special-birthday')).toBe(false);
        expect(weekEl.querySelector('.cf-pill-birthday')).toBeNull();
        expect(weekEl.textContent).not.toContain('🎂 Family Bday');

        const monthVM: FamilyMonthViewModel = {
          month_label: 'October 2026', month_name: 'October', year: 2026, month: 10, range_start: '2026-10-01', range_end: '2026-10-31',
          today: '2026-10-25', shared_color: '#3D405B', weekday_headers: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], members,
          days: [{ date: '2026-10-25', day_of_month: 25, is_current_month: true, is_today: true, is_weekend: true, events: [friendEv] }],
        };
        const { container: monthEl } = render(
          <CalendarMonthView activeView="month" monthVM={monthVM} members={members} onOpenModal={vi.fn()} celebrateSpecialDays={true} />
        );
        expect(monthEl.querySelector('.cf-month-day[data-date="2026-10-25"]')?.classList.contains('cf-special-birthday')).toBe(false);
        expect(monthEl.querySelector('.cf-pill-birthday')).toBeNull();
        expect(monthEl.textContent).not.toContain('🎂 Family Bday');
      });
    });
  });
});
