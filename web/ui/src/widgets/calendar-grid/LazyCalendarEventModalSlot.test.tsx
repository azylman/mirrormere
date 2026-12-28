import { render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

describe('LazyCalendarEventModalSlot', () => {
  it('contains modal chunk failures, keeps sibling calendar visible, calls onClose, and retries on next open', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onClose = vi.fn();

    vi.resetModules();
    let shouldFail = true;
    vi.doMock('./CalendarEventModal', () => {
      const mod: Record<string, unknown> = {};
      Object.defineProperty(mod, 'CalendarEventModal', {
        enumerable: true,
        get() {
          if (shouldFail) {
            throw new Error('modal chunk boom');
          }
          return ({ event }: { event: { title: string } | null }) =>
            event ? <div role="dialog">{event.title}</div> : null;
        },
      });
      return mod;
    });

    try {
      const { LazyCalendarEventModalSlot } = await import('./LazyCalendarEventModalSlot');
      const event = { id: 'ev-1', title: 'Standup', all_day: false };
      const { queryByTestId, findByRole, rerender } = render(
        <div>
          <div data-testid="calendar-surface">Calendar</div>
          <LazyCalendarEventModalSlot event={event} dateLabel="Today" onClose={onClose} />
        </div>,
      );

      await waitFor(() => {
        expect(onClose).toHaveBeenCalledTimes(1);
      });
      expect(queryByTestId('calendar-surface')).not.toBeNull();
      expect(warnSpy).toHaveBeenCalledWith(
        '[mirrormere] lazy chunk "calendar-event-modal" failed to load:',
        expect.any(Error),
      );

      // Simulate parent clearing active event then user tapping again after chunk recovers
      rerender(
        <div>
          <div data-testid="calendar-surface">Calendar</div>
          <LazyCalendarEventModalSlot event={null} dateLabel="" onClose={onClose} />
        </div>,
      );

      shouldFail = false;
      rerender(
        <div>
          <div data-testid="calendar-surface">Calendar</div>
          <LazyCalendarEventModalSlot event={event} dateLabel="Today" onClose={onClose} />
        </div>,
      );

      const dialog = await findByRole('dialog');
      expect(dialog.textContent).toBe('Standup');
    } finally {
      vi.doUnmock('./CalendarEventModal');
      vi.resetModules();
      warnSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });
});
