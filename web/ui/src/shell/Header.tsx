import { AppHeader } from '@azylman/aerial-ui/app-header';
import { Button } from '@azylman/aerial-ui/button';
import { Heading } from '@azylman/aerial-ui/heading';
import { Icon } from '@azylman/aerial-ui/icon';
import { IconBadge } from '@azylman/aerial-ui/icon-badge';
import { Progress } from '@azylman/aerial-ui/progress';
import { StatusDot } from '@azylman/aerial-ui/status-dot';
import { Text } from '@azylman/aerial-ui/text';
import { useEffect } from 'react';
import { useHeader } from '../store/hooks';
import { VoiceIcon } from '../voice/VoiceIcon';
import { useVoiceHudState } from '../voice/useVoiceHudState';
import { Clock, resolveActiveTimezone } from './Clock';
import { HeaderSettingsMenu } from './HeaderSettingsMenu';
import { HeaderVideoButton } from './HeaderVideoButton';
import { NextUp } from './NextUp';
import { SystemStatusDot } from './StatusDot';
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
    showPulse,
    showProgress,
  } = headerVoice;

  const voiceTone =
    stateClass === 'speaking'
      ? 'ok'
      : stateClass === 'thinking' || stateClass === 'transcribing'
        ? 'warn'
        : 'danger';

  return (
    <div
      className={`header-voice absolute inset-0 z-[var(--ae-z-sticky)] transition-[opacity,visibility] motion-reduce:transition-none [[data-motion=reduced]_&]:transition-none${isActive ? ' visible pointer-events-auto opacity-100' : ' pointer-events-none invisible opacity-0'}`}
      id="header-voice"
      aria-hidden={!isActive}
      inert={!isActive ? true : undefined}
    >
      <div className="flex h-full w-full min-w-0 items-center justify-between gap-3 bg-surface px-4 sm:px-5">
      <IconBadge
        id="voice-indicator"
        tone={voiceTone}
        size="md"
        className={`voice-indicator relative${stateClass ? ` ${stateClass}` : ''}`}
      >
        <span
          aria-hidden="true"
          className={`voice-pulse-ring pointer-events-none absolute inset-0 rounded-full opacity-0 [html[data-visible="false"]_&]:[animation-play-state:paused] motion-reduce:animate-none [[data-motion=reduced]_&]:animate-none${stateClass === 'listening' ? ' animate-ping bg-danger-soft' : stateClass === 'thinking' || stateClass === 'transcribing' ? ' animate-ping bg-warn-soft' : stateClass === 'speaking' ? ' animate-ping bg-ok-soft' : ''}`}
          id="voice-pulse-ring"
        />
        <StatusDot
          id="voice-dot"
          tone={voiceTone}
          pulse={showPulse}
          className={showDot ? 'voice-dot' : 'voice-dot hidden'}
        />
        <span
          className="voice-icon relative inline-flex items-center justify-center"
          id="voice-icon"
        >
          <VoiceIcon kind={iconKind} />
        </span>
        <Text as="span" size="xs" weight="semibold" className="voice-label hidden" id="voice-label">
          {label || null}
        </Text>
      </IconBadge>
      <Text
        as="span"
        size="xs"
        weight="medium"
        tone="muted"
        role="status"
        aria-live="polite"
        className={statusText ? 'voice-status shrink-0' : 'voice-status hidden'}
        id="voice-status"
      >
        {statusText || null}
      </Text>
      <Heading
        as="div"
        size="xl"
        align="left"
        truncate
        aria-live="polite"
        className={`voice-transcript mx-2 min-w-0 flex-1 sm:mx-6${transcriptText ? '' : ' hidden'}`}
        id="voice-transcript"
      >
        {transcriptText || null}
      </Heading>
      <Button
        id="header-voice-dismiss-btn"
        className="header-voice-dismiss shrink-0"
        variant="secondary"
        size="md"
        iconOnly
        touchTarget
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
        <Icon name="x" size={16} />
      </Button>
      <div
        className={`voice-audio-progress pointer-events-none absolute inset-x-0 bottom-0${showProgress ? ' block' : ' hidden'}`}
        id="voice-audio-progress"
        data-paused={showProgress ? undefined : 'true'}
      >
        <Progress.Root value={null} size="sm" tone={voiceTone} aria-label="Voice audio progress">
          <Progress.Track>
            <Progress.Indicator />
          </Progress.Track>
        </Progress.Root>
      </div>
      </div>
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
    <AppHeader
      sticky={false}
      maxWidth="full"
      className="header-zone relative mb-4"
    >
      <div className="flex min-h-20 w-full min-w-0 items-center justify-between gap-3 py-2.5">
        <Clock timezone={propTimezone} />
        <NextUp timezone={propTimezone} />
        <div className="header-right-cluster flex shrink-0 items-center gap-3 sm:gap-5">
          <HeaderVideoButton />
          <WeatherPill />
          <HeaderSettingsMenu />
          <SystemStatusDot />
        </div>
      </div>
      <HeaderVoice />
    </AppHeader>
  );
}
