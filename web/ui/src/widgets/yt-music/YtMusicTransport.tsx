import { IconButton } from '@azylman/aerial-ui/icon-button';
import { Slider } from '@azylman/aerial-ui/slider';
import { Toggle } from '@azylman/aerial-ui/toggle';
import type { CSSProperties } from 'react';
import {
  YtMusicNextIcon,
  YtMusicPauseIcon,
  YtMusicPlayIcon,
  YtMusicPrevIcon,
  YtMusicSpeakerIcon,
  YtMusicStopIcon,
} from './YtMusicIcons';
import type { NowPlaying } from './ytMusicTypes';

export interface YtMusicTransportProps {
  np: NowPlaying;
  onShuffle?: (() => void) | undefined;
  onPrev: () => void;
  onPlayPause: () => void;
  onNext: () => void;
  onStop: () => void;
  onVolumeChange: (value: number) => void;
}

const CTRL_BTN_CLASS =
  'ctrl-btn inline-flex h-[clamp(38px,7cqmin,52px)] min-h-0! w-[clamp(38px,7cqmin,52px)] min-w-0! cursor-pointer touch-manipulation items-center justify-center gap-0 rounded-full! border-0 bg-transparent p-0 text-[clamp(0.9rem,2cqmin,1.15rem)] font-bold text-ink transition-[transform,background-color] duration-150 ease-out active:scale-94 motion-reduce:transition-none';

const CTRL_ACTIVE_CLASS = 'active bg-danger-soft text-danger ring-1 ring-inset ring-danger/30';

const PLAY_BTN_CLASS =
  'ctrl-btn play-main inline-flex h-[clamp(44px,8.2cqmin,60px)] min-h-0! w-[clamp(44px,8.2cqmin,60px)] min-w-0! cursor-pointer touch-manipulation items-center justify-center gap-0 rounded-full! border-0 bg-accent-solid p-0 text-[clamp(1rem,2.2cqmin,1.25rem)] font-bold text-accent-fg shadow-glass-sm transition-[transform,background-color] duration-150 ease-out active:scale-94 motion-reduce:transition-none';

const SLIDER_STYLE = { '--ae-accent': 'var(--ae-danger)' } as CSSProperties;

/**
 * Transport row (shuffle, prev, play/pause, next, stop) plus the speaker-badged
 * volume slider, shared by the mini player and the full Now Playing view.
 */
export function YtMusicTransport({
  np,
  onShuffle,
  onPrev,
  onPlayPause,
  onNext,
  onStop,
  onVolumeChange,
}: YtMusicTransportProps) {
  'use no memo';
  const isPlaying = np.state === 'playing';
  return (
    <>
      <div className="transport flex shrink-0 items-center gap-[clamp(6px,1.3cqmin,12px)]">
        <Toggle
          variant="pill"
          className={`${CTRL_BTN_CLASS}${np.shuffle ? ` ${CTRL_ACTIVE_CLASS}` : ''}`}
          id="btn-shuffle"
          title="Shuffle"
          aria-label="Shuffle"
          pressed={Boolean(np.shuffle)}
          onPressedChange={() => { onShuffle?.(); }}
        >
          <svg
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polyline points="16 3 21 3 21 8" />
            <line x1="4" y1="20" x2="21" y2="3" />
            <polyline points="21 16 21 21 16 21" />
            <line x1="15" y1="15" x2="21" y2="21" />
            <line x1="4" y1="4" x2="9" y2="9" />
          </svg>
        </Toggle>
        <IconButton variant="ghost" className={CTRL_BTN_CLASS} id="btn-prev" title="Previous" aria-label="Previous" onClick={onPrev}>
          <YtMusicPrevIcon />
        </IconButton>
        <IconButton
          variant="ghost"
          className={PLAY_BTN_CLASS}
          id="btn-play"
          title={isPlaying ? 'Pause' : 'Play'}
          aria-label={isPlaying ? 'Pause' : 'Play'}
          onClick={onPlayPause}
        >
          {isPlaying ? <YtMusicPauseIcon /> : <YtMusicPlayIcon />}
        </IconButton>
        <IconButton variant="ghost" className={CTRL_BTN_CLASS} id="btn-next" title="Next" aria-label="Next" onClick={onNext}>
          <YtMusicNextIcon />
        </IconButton>
        <IconButton variant="ghost" className={CTRL_BTN_CLASS} id="btn-stop" title="Stop" aria-label="Stop" onClick={onStop}>
          <YtMusicStopIcon />
        </IconButton>
      </div>
      <div className="vol-wrap flex w-[clamp(110px,17cqw,175px)] shrink-0 items-center gap-1.5" data-prevent-screen-swipe="">
        <span className="inline-flex items-center text-xs" aria-hidden="true">
          <YtMusicSpeakerIcon />
        </span>
        <Slider.Root
          id="vol-slider"
          className="vol-slider h-auto w-full min-w-0 cursor-pointer touch-none justify-center"
          style={SLIDER_STYLE}
          size="touch"
          min={0}
          max={100}
          value={typeof np.volume === 'number' ? np.volume : 35}
          data-prevent-screen-swipe=""
          onValueChange={(value) => { onVolumeChange(value); }}
        >
          <Slider.Control>
            <Slider.Track>
              <Slider.Indicator />
              <Slider.Thumb aria-label="Volume" />
            </Slider.Track>
          </Slider.Control>
        </Slider.Root>
      </div>
    </>
  );
}
