import { AppHeader } from '@azylman/aerial-ui/app-header';
import { Card } from '@azylman/aerial-ui/card';
import { IconButton } from '@azylman/aerial-ui/icon-button';
import { useEffect } from 'react';
import { useHeader } from '../store/hooks';
import { VoiceIcon } from '../voice/VoiceIcon';
import { useVoiceHudState } from '../voice/useVoiceHudState';
import { Clock, resolveActiveTimezone } from './Clock';
import { HeaderSettingsMenu } from './HeaderSettingsMenu';
import { HeaderVideoButton } from './HeaderVideoButton';
import { NextUp } from './NextUp';
import { StatusDot } from './StatusDot';
import { WeatherPill } from './WeatherPill';
import { applyCursorSuppression } from './cursor';

export interface HeaderProps {
  timezone?: string;
}

export function HeaderVoice() {
  const { headerVoice, resetHUD } = useVoiceHudState();
  const {
    isActive,
    stateClass,
    iconKind,
    label,
    statusText,
    transcriptText,
    showDot,
    showProgress,
  } = headerVoice;

  return (
    <div
      className={`header-voice absolute inset-0 z-10 transition-[opacity,visibility] duration-[250ms] ease-[cubic-bezier(0.25,1,0.5,1)] motion-reduce:transition-none${isActive ? ' visible pointer-events-auto opacity-100' : ' pointer-events-none invisible opacity-0'}`}
      id="header-voice"
    >
      <Card
        tone="danger"
        padding="sm"
        className="h-full w-full flex-row items-center justify-between"
      >
      <div
        className={`voice-indicator relative inline-flex size-12 shrink-0 items-center justify-center rounded-xl shadow-sm transition-[background-color] duration-[250ms] ease-out motion-reduce:transition-none${stateClass ? ` ${stateClass}` : ''}${stateClass === 'thinking' ? ' bg-warn-soft' : stateClass === 'speaking' ? ' bg-ok-soft' : ' bg-danger-soft'}`}
        id="voice-indicator"
      >
        <span
          className={`voice-pulse-ring pointer-events-none absolute top-1/2 left-1/2 z-[1] -mt-[18px] -ml-[18px] size-9 rounded-full opacity-0 [html[data-visible="false"]_&]:[animation-play-state:paused] [.grid-pane:not(#grid-canvas)_&]:[animation-play-state:paused] motion-reduce:animate-none${stateClass === 'listening' ? ' animate-ping bg-danger-soft' : stateClass === 'thinking' || stateClass === 'transcribing' ? ' animate-ping bg-warn-soft' : stateClass === 'speaking' ? ' animate-ping bg-ok-soft' : ''}`}
          id="voice-pulse-ring"
        />
        <span className="voice-dot hidden" id="voice-dot" style={{ display: showDot ? undefined : 'none' }} />
        <span
          className={`voice-icon relative z-[2] inline-flex items-center justify-center${stateClass === 'speaking' ? ' text-ok' : stateClass === 'thinking' || stateClass === 'transcribing' ? ' text-warn' : ' text-danger'}`}
          id="voice-icon"
        >
          <VoiceIcon kind={iconKind} />
        </span>
        <span className="voice-label hidden" id="voice-label">
          {label || null}
        </span>
      </div>
      <span className="voice-status hidden" id="voice-status" style={{ display: statusText ? undefined : 'none' }}>
        {statusText || null}
      </span>
      <div
        className="voice-transcript mx-6 min-w-0 flex-1 overflow-hidden text-left text-xl font-extrabold text-ellipsis whitespace-nowrap text-ink italic"
        id="voice-transcript"
        style={{ display: transcriptText ? undefined : 'none' }}
      >
        {transcriptText || null}
      </div>
      <IconButton
        id="header-voice-dismiss-btn"
        className="header-voice-dismiss"
        variant="secondary"
        size="md"
        type="button"
        aria-label="Dismiss Voice"
        title="Dismiss Voice"
        onClick={() => {
          if (window.MirrormereVoice?.resetHUD) {
            window.MirrormereVoice.resetHUD();
          } else {
            resetHUD();
          }
        }}
      >
        ✕
      </IconButton>
      <div
        className="voice-audio-progress absolute right-0 bottom-0 left-0 h-[3px] bg-gradient-to-r from-danger via-warn to-ok"
        id="voice-audio-progress"
        style={{ display: showProgress ? 'block' : 'none' }}
      />
      </Card>
    </div>
  );
}

export function Header({ timezone: propTimezone }: HeaderProps = {}) {
  const header = useHeader();
  const timezone = resolveActiveTimezone(propTimezone, header);

  useEffect(() => {
    applyCursorSuppression();
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined' && timezone) {
      document.body.dataset.timezone = timezone;
      const appEl = document.getElementById('mirrormere-app');
      if (appEl?.dataset) {
        appEl.dataset.timezone = timezone;
      }
    }
  }, [timezone]);

  return (
    <div className="mb-4 h-[88px] shrink-0">
      <AppHeader variant="transparent" sticky={false} blur={false} className="header-zone relative box-border h-full overflow-visible">
        <div className="flex h-full w-full items-center justify-between gap-3">
          <Clock timezone={propTimezone} />
          <NextUp timezone={propTimezone} />
          <div className="header-right-cluster flex shrink-0 items-center gap-5">
            <HeaderVideoButton />
            <WeatherPill />
            <HeaderSettingsMenu />
            <StatusDot />
          </div>
        </div>
        <HeaderVoice />
      </AppHeader>
    </div>
  );
}
