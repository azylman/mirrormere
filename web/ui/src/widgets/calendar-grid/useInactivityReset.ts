import { useEffect, useRef } from 'react';
import { useDisplayStore } from '../../store';

export interface UseInactivityResetProps {
  isInteractive: boolean;
  onReset: () => void;
}

const INACTIVITY_TIMEOUT_MS = 60_000;

function clearTimerRef(timerRef: { current: ReturnType<typeof setTimeout> | null }) {
  if (timerRef.current !== null) {
    clearTimeout(timerRef.current);
    timerRef.current = null;
  }
}

function resumeStoreIfPaused(pausedRef: { current: boolean }) {
  if (pausedRef.current) {
    useDisplayStore.getState().resume();
    pausedRef.current = false;
  }
}

function armTimerRef(
  timerRef: { current: ReturnType<typeof setTimeout> | null },
  pausedRef: { current: boolean },
  onResetRef: { current: () => void },
) {
  clearTimerRef(timerRef);
  timerRef.current = setTimeout(() => {
    timerRef.current = null;
    onResetRef.current();
    resumeStoreIfPaused(pausedRef);
  }, INACTIVITY_TIMEOUT_MS);
}

export function useInactivityReset({
  isInteractive,
  onReset,
}: UseInactivityResetProps) {
  const hasPausedStoreRef = useRef(false);
  const inactivityTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onResetRef = useRef(onReset);

  useEffect(() => {
    onResetRef.current = onReset;
  }, [onReset]);

  const clearInactivityTimer = () => {
    clearTimerRef(inactivityTimerRef);
  };

  const resetInactivityTimer = () => {
    armTimerRef(inactivityTimerRef, hasPausedStoreRef, onResetRef);
  };

  const handleUserActivity = () => {
    if (hasPausedStoreRef.current || inactivityTimerRef.current !== null) {
      armTimerRef(inactivityTimerRef, hasPausedStoreRef, onResetRef);
    }
  };

  useEffect(() => {
    if (isInteractive) {
      if (!hasPausedStoreRef.current) {
        useDisplayStore.getState().pause();
        hasPausedStoreRef.current = true;
      }
      armTimerRef(inactivityTimerRef, hasPausedStoreRef, onResetRef);
    } else {
      clearTimerRef(inactivityTimerRef);
      resumeStoreIfPaused(hasPausedStoreRef);
    }
  }, [isInteractive]);

  useEffect(() => {
    return () => {
      clearTimerRef(inactivityTimerRef);
      resumeStoreIfPaused(hasPausedStoreRef);
    };
  }, []);

  return {
    handleUserActivity,
    clearInactivityTimer,
    resetInactivityTimer,
  };
}
