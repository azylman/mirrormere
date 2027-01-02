import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { itemAt } from '../../test-utils/lookup';
import { CalendarEventModal } from './CalendarEventModal';
import { CalendarMonthView } from './CalendarMonthView';
import { CalendarWeekView } from './CalendarWeekView';
import { getContrastTone } from './colorContrast';
import { formatFullDateLabel } from './dateUtils';
import type { FamilyDay, FamilyEvent, FamilyMember, FamilyMonthViewModel } from './types';

const members: FamilyMember[] = [
  { name: 'Alpha', initial: 'A', color: '#ff6f59', text_color: '#ffffff', pattern: 'solid' },
  { name: 'Sam', initial: 'S', color: '#8b60ed', text_color: '#ffffff', pattern: 'dots' },
];

describe('calendar accessibility and contrast invariants', () => {
  it('picks contrast-safe foreground polarity for dynamic colors', () => {
    expect(getContrastTone()).toBeUndefined();
    expect(getContrastTone('#fff')).toBe('dark');
    expect(getContrastTone('#000')).toBe('light');
    expect(getContrastTone('#112233cc')).toBe('light');
    expect(getContrastTone('rgb(255, 255, 0)')).toBe('dark');
    expect(getContrastTone('rgba(0, 0, 128, 0.9)')).toBe('light');
    expect(getContrastTone('var(--custom-color)')).toBeUndefined();

    const event: FamilyEvent = {
      id: 'chip-contrast',
      title: 'Family Dinner',
      owners: ['Alpha', 'Sam', 'Kai'],
      initials: ['A', 'S', 'K'],
      colors: ['#ff6f59', '#8b60ed', '#10b981'],
    };
    render(<CalendarEventModal event={event} dateLabel="Oct 27" onClose={vi.fn()} />);

    const badges = document.body.querySelectorAll('.cf-modal-owner-badge');
    expect(itemAt(badges, 0).getAttribute('data-contrast')).toBe('dark');
    expect(itemAt(badges, 1).getAttribute('data-contrast')).toBe('light');
    expect(itemAt(badges, 2).getAttribute('data-contrast')).toBe('dark');
    expect(document.body.querySelector('.cf-dialog-close')?.getAttribute('data-touch-target')).toBe('true');
  });

  it('uses semantic muted tokens and descriptive full-date labels in month view', () => {
    expect(formatFullDateLabel('invalid')).toBe('');
    expect(formatFullDateLabel()).toBe('');

    const monthVM: FamilyMonthViewModel = {
      month_label: 'October 2026',
      month_name: 'October',
      year: 2026,
      month: 10,
      range_start: '2026-09-27',
      range_end: '2026-10-31',
      today: '2026-10-27',
      weekday_headers: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
      days: [
        { date: '2026-09-29', day_of_month: 29, is_current_month: false, is_today: false, is_weekend: false },
        {
          date: '2026-10-27',
          day_of_month: 27,
          is_current_month: true,
          is_today: true,
          is_weekend: false,
          events: [{ id: '1', title: 'Ev 1' }, { id: '2', title: 'Ev 2' }, { id: '3', title: 'Ev 3' }],
          event_title: 'Ev 1',
        },
      ],
    };

    const { container } = render(
      <CalendarMonthView activeView="month" monthVM={monthVM} members={members} onOpenModal={vi.fn()} />,
    );

    const otherCell = container.querySelector('.cf-month-day[data-date="2026-09-29"]')!;
    expect(otherCell.classList.contains('bg-surface-muted')).toBe(true);
    expect(otherCell.querySelector('.opacity-40')).toBeNull();
    expect(otherCell.querySelector('.cf-day-num')?.getAttribute('data-tone')).toBe('muted');
    expect(otherCell.querySelector('.cf-month-day-header')?.getAttribute('aria-current')).toBeNull();

    const todayHeader = container.querySelector('.cf-month-day[data-date="2026-10-27"] .cf-month-day-header')!;
    expect(todayHeader.getAttribute('aria-current')).toBe('date');
    expect(todayHeader.getAttribute('aria-label')).toContain(formatFullDateLabel('2026-10-27'));
    expect(todayHeader.getAttribute('aria-label')).toContain('Today');
    expect(todayHeader.getAttribute('aria-label')).toContain('3 events');
  });

  it('gates media tone and scrim on meal image presence and uses default tone for today header', () => {
    const days: FamilyDay[] = [
      {
        date: '2026-10-27',
        weekday_abbr: 'Tue',
        day_of_month: 27,
        is_today: true,
        is_weekend: false,
        events: [],
        early_events: [{ id: 'early-no-fg', title: 'Run', start: '06:00', top_pct: 0, height_pct: 0, left_pct: 0, width_pct: 100, color: '#ff6f59' }],
        meals: [
          { id: 'meal-img', title: '🍽️ Tuscan Chicken', image_url: '/hearth-api/mealie/image/tuscan.jpg' },
          { id: 'meal-plain', title: 'Tacos Night' },
        ],
      },
    ];

    const { container, rerender } = render(
      <CalendarWeekView activeView="day" daysToRender={days} visibleAllDayEvents={[]} members={members} currentDateISO="2026-10-27" onOpenModal={vi.fn()} />,
    );

    expect(container.querySelector('.cf-day-weekday')?.getAttribute('data-tone')).toBe('default');
    expect(container.querySelector('.cf-day-num')?.getAttribute('data-tone')).toBe('default');
    expect(container.querySelector('.cf-day-header')?.getAttribute('aria-current')).toBe('date');
    expect(container.querySelector('[data-event-id="early-no-fg"]')?.getAttribute('data-contrast')).toBe('dark');

    const imgMeal = container.querySelector('[data-event-id="meal-img"]')!;
    expect(imgMeal.querySelector('.cf-mealie-pill')?.getAttribute('data-tone')).toBe('media');
    expect(imgMeal.querySelector('.cf-mealie-scrim')).not.toBeNull();
    expect(imgMeal.querySelector('.cf-mealie-title')?.getAttribute('data-tone')).toBe('media');
    expect(imgMeal.querySelector('div')).toBeNull();

    const plainMeal = container.querySelector('[data-event-id="meal-plain"]')!;
    expect(plainMeal.querySelector('.cf-mealie-pill')?.getAttribute('data-tone')).toBe('accent');
    expect(plainMeal.querySelector('.cf-mealie-scrim')).toBeNull();
    expect(plainMeal.querySelector('.cf-mealie-title')?.getAttribute('data-tone')).toBe('default');
    expect(plainMeal.querySelector('div')).toBeNull();

    rerender(
      <CalendarWeekView activeView="week" daysToRender={days} visibleAllDayEvents={[]} members={members} currentDateISO="2026-10-27" onOpenModal={vi.fn()} />,
    );
    const headerBtn = container.querySelector('button.cf-day-header')!;
    expect(headerBtn.querySelector('div')).toBeNull();
    expect(headerBtn.getAttribute('aria-current')).toBe('date');
    expect(headerBtn.getAttribute('aria-label')).toContain('October 27, 2026');
  });
});
