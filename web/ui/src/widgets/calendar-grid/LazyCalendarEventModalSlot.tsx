import { lazy, Suspense, useState } from 'react';
import { ChunkErrorBoundary } from '../../shell/ChunkErrorBoundary';
import type { CalendarEventModalProps } from './CalendarEventModal';

function createLazyCalendarEventModal() {
  return lazy(() =>
    import('./CalendarEventModal').then((m) => ({ default: m.CalendarEventModal })),
  );
}

/**
 * Isolates lazy CalendarEventModal chunk failures so the calendar widget stays visible,
 * clears the active event (resuming carousel inactivity), and recreates the lazy component
 * so a subsequent tap can retry cleanly.
 */
export function LazyCalendarEventModalSlot(props: CalendarEventModalProps) {
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [ModalComponent, setModalComponent] = useState(() => createLazyCalendarEventModal());

  const handleModalError = () => {
    setModalComponent(() => createLazyCalendarEventModal());
    setRetryAttempt((n) => n + 1);
    props.onClose();
  };

  if (!props.event) {
    return null;
  }

  return (
    <ChunkErrorBoundary
      label="calendar-event-modal"
      fallback={null}
      resetKey={retryAttempt}
      onError={handleModalError}
    >
      <Suspense fallback={null}>
        <ModalComponent {...props} />
      </Suspense>
    </ChunkErrorBoundary>
  );
}
