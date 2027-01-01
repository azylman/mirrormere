import { Badge } from '@azylman/aerial-ui/badge';
import { createToastManager, Toast, useToastManager } from '@azylman/aerial-ui/toast';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AudioController } from '../audio/useAudio';
import type { VoiceState } from '../sse/types';
import { Waveform } from './Waveform';
import { DUCK_STATES, useVoiceHudState } from './useVoiceHudState';

interface VoiceToastData {
  badgeText: string | null;
  bodyText: string | null;
}

interface VoiceToastHostProps {
  manager: ReturnType<typeof createToastManager<VoiceToastData>>;
  visible: boolean;
  badgeText: string | null;
  bodyText: string | null;
  onDismiss: () => void;
}

function VoiceToastHost({
  manager,
  visible,
  badgeText,
  bodyText,
  onDismiss,
}: VoiceToastHostProps) {
  const { toasts } = useToastManager<VoiceToastData>();
  const toastIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (visible) {
      const data: VoiceToastData = { badgeText, bodyText };
      const description = bodyText ?? '';
      if (toastIdRef.current === null) {
        toastIdRef.current = manager.add({
          description,
          type: 'info',
          timeout: 0,
          data,
        });
      } else {
        manager.update(toastIdRef.current, {
          description,
          type: 'info',
          timeout: 0,
          data,
        });
      }
    } else if (toastIdRef.current !== null) {
      const id = toastIdRef.current;
      toastIdRef.current = null;
      manager.close(id);
    }
  }, [manager, visible, badgeText, bodyText]);

  useEffect(() => {
    return () => {
      if (toastIdRef.current !== null) {
        const id = toastIdRef.current;
        toastIdRef.current = null;
        manager.close(id);
      }
    };
  }, [manager]);

  return (
    <Toast.Portal>
      <Toast.Viewport id="voice-toast-dock" aria-live="polite">
        {toasts.map((toast) => (
          <Toast.Root
            key={toast.id}
            toast={toast}
            tone="info"
            id="voice-toast"
            onClick={onDismiss}
          >
            <Toast.Content>
              <div className="flex min-w-0 flex-1 items-center gap-2">
                {toast.data?.badgeText ? (
                  <Badge
                    id="voice-toast-badge"
                    tone="info"
                    data-engine={toast.data.badgeText}
                  >
                    {toast.data.badgeText}
                  </Badge>
                ) : null}
                <Toast.Description id="voice-toast-body">
                  {toast.data?.bodyText ?? toast.description}
                </Toast.Description>
              </div>
              <Toast.Close
                aria-label="Dismiss voice notification"
                onClick={(e) => {
                  e.stopPropagation();
                  onDismiss();
                }}
              />
            </Toast.Content>
          </Toast.Root>
        ))}
      </Toast.Viewport>
    </Toast.Portal>
  );
}

/**
 * VoiceHud renders the voice toast dock via @azylman/aerial-ui Toast and the
 * Waveform mouth visualizer declaratively, sharing state with HeaderVoice via useVoiceHudState().
 */
export function VoiceHud() {
  const hud = useVoiceHudState();
  const { voiceToast } = hud;
  const { visible, badgeText, bodyText } = voiceToast;
  const [toastManager] = useState(() => createToastManager<VoiceToastData>());

  const stateRef = useRef<{
    activeState: VoiceState;
    statusText: string | null;
    turnDismissed: boolean;
  }>({
    activeState: hud.activeState,
    statusText: hud.statusText,
    turnDismissed: hud.turnDismissed,
  });

  const hudRef = useRef(hud);

  useLayoutEffect(() => {
    stateRef.current.activeState = hud.activeState;
    stateRef.current.statusText = hud.statusText;
    stateRef.current.turnDismissed = hud.turnDismissed;
    hudRef.current = hud;
  });

  const handleDismissToast = () => {
    stateRef.current.turnDismissed = true;
    hudRef.current.dismissToast();
  };

  const handleReset = () => {
    stateRef.current.activeState = 'idle';
    stateRef.current.statusText = null;
    stateRef.current.turnDismissed = false;
    hudRef.current.reset();
  };

  // Window bindings & audio manager fallback
  useEffect(() => {
    let createdFallback = false;
    let fallbackController: AudioController | null = null;
    if (typeof window !== 'undefined' && !window.audioManager) {
      fallbackController = new AudioController();
      window.audioManager = fallbackController;
      createdFallback = true;
    }

    if (typeof window !== 'undefined') {
      window.voiceHUD = {
        get currentState() {
          return stateRef.current.activeState;
        },
        get currentStatus() {
          return stateRef.current.statusText;
        },
        get turnDismissed() {
          return stateRef.current.turnDismissed;
        },
        resetHUD: handleReset,
      };

      window.MirrormereVoice = {
        resetHUD: handleReset,
      };
    }

    return () => {
      handleReset();
      if (typeof window !== 'undefined') {
        delete window.voiceHUD;
        delete window.MirrormereVoice;
        window.audioManager?.setDucked(false);
      }
      if (createdFallback && typeof window !== 'undefined' && window.audioManager === fallbackController) {
        delete window.audioManager;
        fallbackController.destroy();
      }
    };
  }, []);

  // Audio ducking & safety watchdog timer
  useEffect(() => {
    const shouldDuck = DUCK_STATES.has(hud.activeState);
    if (typeof window !== 'undefined') {
      window.audioManager?.setDucked(shouldDuck);
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    if (shouldDuck || Boolean(hud.statusText)) {
      timer = setTimeout(() => {
        handleReset();
      }, 30000);
      const unrefTimer = timer as unknown as { unref?: () => void };
      if (typeof unrefTimer.unref === 'function') {
        unrefTimer.unref();
      }
    }

    return () => {
      if (timer) {
        clearTimeout(timer);
      }
    };
  }, [hud.voice, hud.activeState, hud.statusText]);

  return (
    <>
      <Toast.Provider toastManager={toastManager}>
        <VoiceToastHost
          manager={toastManager}
          visible={visible}
          badgeText={badgeText}
          bodyText={bodyText}
          onDismiss={handleDismissToast}
        />
      </Toast.Provider>
      <Waveform />
    </>
  );
}

declare global {
  interface Window {
    voiceHUD?: {
      currentState: string;
      currentStatus: string | null;
      turnDismissed: boolean;
      resetHUD: () => void;
    };
    MirrormereVoice?: {
      resetHUD: () => void;
    };
  }
}
