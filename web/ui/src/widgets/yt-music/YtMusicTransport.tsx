import { Button } from '@azylman/aerial-ui/button';
import { MaskIcon } from '@azylman/aerial-ui/icon';
import { Slider } from '@azylman/aerial-ui/slider';
import { Toggle } from '@azylman/aerial-ui/toggle';
import shuffleUrl from '../../assets/icons/shuffle.svg';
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
          type="button"
          variant="segmented"
          size="md"
          touchTarget
          pressed={Boolean(np.shuffle)}
          className={`ctrl-btn${np.shuffle ? ' active' : ''}`}
          id="btn-shuffle"
          title="Shuffle"
          aria-label="Shuffle"
          onClick={() => { onShuffle?.(); }}
        >
          <MaskIcon src={shuffleUrl} size={16} />
        </Toggle>
        <Button type="button" variant="ghost" size="md" iconOnly touchTarget className="ctrl-btn" id="btn-prev" title="Previous" aria-label="Previous" onClick={onPrev}>
          <YtMusicPrevIcon />
        </Button>
        <Button
          type="button"
          variant="primary"
          size="md"
          touchTarget
          className="ctrl-btn play-main"
          id="btn-play"
          title={isPlaying ? 'Pause' : 'Play'}
          aria-label={isPlaying ? 'Pause' : 'Play'}
          onClick={onPlayPause}
        >
          {isPlaying ? <YtMusicPauseIcon /> : <YtMusicPlayIcon />}
        </Button>
        <Button type="button" variant="ghost" size="md" iconOnly touchTarget className="ctrl-btn" id="btn-next" title="Next" aria-label="Next" onClick={onNext}>
          <YtMusicNextIcon />
        </Button>
        <Button type="button" variant="ghost" size="md" iconOnly touchTarget className="ctrl-btn" id="btn-stop" title="Stop" aria-label="Stop" onClick={onStop}>
          <YtMusicStopIcon />
        </Button>
      </div>
      <div className="vol-wrap flex w-[clamp(110px,17cqw,175px)] shrink-0 items-center gap-1.5" data-prevent-screen-swipe="">
        <span className="inline-flex items-center text-xs" aria-hidden="true">
          <YtMusicSpeakerIcon />
        </span>
        <Slider.Root
          id="vol-slider"
          className="vol-slider w-full min-w-0 cursor-pointer touch-none justify-center"
          size="md"
          touchTarget
          tone="danger"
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
