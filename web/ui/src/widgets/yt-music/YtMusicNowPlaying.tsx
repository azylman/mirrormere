import { Badge } from '@azylman/aerial-ui/badge';
import { Button } from '@azylman/aerial-ui/button';
import { Card } from '@azylman/aerial-ui/card';
import { memo } from 'react';
import { YtMusicPlayIcon, YtMusicSpeakerIcon } from './YtMusicIcons';
import { YtMusicTransport } from './YtMusicTransport';
import {
  DEFAULT_ART,
  type NowPlaying,
  type QueueItem,
  type Speaker,
} from './ytMusicTypes';

function fallbackArtFilter(src: string): string {
  return src.includes('ytube_music_player') ? ' [filter:hue-rotate(12deg)_saturate(0.75)_brightness(1.06)]' : '';
}

export interface YtMusicNowPlayingProps {
  nowPlaying?: NowPlaying | undefined;
  queue?: QueueItem[] | undefined;
  activeSpeaker?: string;
  speakers?: Speaker[];
  startingPlayback?: boolean;
  onShuffle?: (() => void) | undefined;
  onPrev: () => void;
  onPlayPause: () => void;
  onNext: () => void;
  onStop: () => void;
  onVolumeChange: (value: number) => void;
  onPlayQueueIndex?: ((index: number) => void) | undefined;
  onBrowseLibrary: () => void;
}

/**
 * Dedicated full-card Now Playing view for YouTube Music widget.
 * Features hero playback deck, active output speaker indicator, volume slider,
 * transport controls, 'Browse Library' return button, and Up Next queue list.
 */
export const YtMusicNowPlaying = memo(function YtMusicNowPlaying({
  nowPlaying,
  queue = [],
  activeSpeaker,
  speakers = [],
  startingPlayback = false,
  onShuffle,
  onPrev,
  onPlayPause,
  onNext,
  onStop,
  onVolumeChange,
  onPlayQueueIndex,
  onBrowseLibrary,
}: YtMusicNowPlayingProps) {
  const np = nowPlaying || {};
  const currentTitle = startingPlayback ? 'Starting playback...' : np.title || 'YouTube Music';
  const currentArtist = np.artist || (np.title ? 'Ready' : 'Pick a playlist or search a song');

  const activeSpkObj = speakers.find((s) => s.entity_id === activeSpeaker);
  const activeSpeakerName =
    activeSpkObj?.name ??
    (activeSpeaker === 'this_device' || activeSpeaker === 'local'
      ? 'This Device'
      : (activeSpeaker || 'This Device'));
  const artSrc = np.thumb || DEFAULT_ART;

  return (
    <div className="ytm-now-playing-view flex h-full min-h-0 w-full flex-1 flex-col gap-[clamp(10px,2cqmin,18px)] overflow-hidden">
      {/* 1. Header Toolbar with Browse Library button and Speaker Output Badge */}
      <div className="np-top-bar flex shrink-0 items-center justify-between gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="btn-browse-library"
          id="btn-browse-library"
          aria-label="Browse Library"
          onClick={onBrowseLibrary}
        >
          <svg
            viewBox="0 0 24 24"
            width="14"
            height="14"
            fill="currentColor"
            aria-hidden="true"
            className="mr-1.5 align-middle"
          >
            <path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z" />
          </svg>
          Browse Library
        </Button>

        <Badge tone="ok" size="sm" dot className="np-device-badge max-w-[240px] overflow-hidden" id="np-device-badge" title={`Output: ${activeSpeakerName}`}>
          <span className="np-device-name inline-flex items-center overflow-hidden text-ellipsis whitespace-nowrap">
            <YtMusicSpeakerIcon />
            {activeSpeakerName}
          </span>
        </Badge>
      </div>

      {/* 2. Hero Player Deck */}
      <Card variant="recessed" padding="sm" className="player-deck shrink-0 flex-row items-center gap-[clamp(12px,2.2cqmin,20px)]">
        <img
          className={`art-thumb h-[clamp(56px,10.5cqmin,88px)] w-[clamp(56px,10.5cqmin,88px)] shrink-0 rounded-xl bg-surface-elevated object-cover${fallbackArtFilter(artSrc)}`}
          id="np-art"
          src={artSrc}
          alt={np.title || 'Now Playing'}
        />
        <div className="np-meta flex min-w-0 flex-1 flex-col gap-1">
          <div className="np-title overflow-hidden text-ellipsis whitespace-nowrap text-lg font-extrabold text-ink" id="np-title">
            {currentTitle}
          </div>
          <div className="np-artist overflow-hidden text-ellipsis whitespace-nowrap text-sm font-semibold text-ink-muted" id="np-artist">
            {currentArtist}
          </div>
        </div>
        <YtMusicTransport
          np={np}
          onShuffle={onShuffle}
          onPrev={onPrev}
          onPlayPause={onPlayPause}
          onNext={onNext}
          onStop={onStop}
          onVolumeChange={onVolumeChange}
        />
      </Card>

      {/* 3. Up Next Queue Section */}
      <div className="np-queue-section flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
        <div className="np-queue-header flex shrink-0 items-center justify-between px-1">
          <span className="np-queue-label text-sm font-extrabold uppercase tracking-wider text-ink-muted">Up Next</span>
          <span className="np-queue-count text-xs font-semibold text-ink-muted opacity-80">
            {queue.length} {queue.length === 1 ? 'track' : 'tracks'}
          </span>
        </div>
        <div className="np-queue-list flex min-h-0 flex-1 touch-pan-y flex-col gap-[clamp(5px,1.2cqmin,10px)] overflow-y-auto overscroll-contain pr-0.5 [scrollbar-width:thin]" id="np-queue-list">
          {queue.length === 0 ? (
            <div className="np-queue-empty py-5 text-center text-sm text-ink-muted opacity-70">Queue is empty</div>
          ) : (
            queue.map((t, idx) => {
              const isCurrent = idx === np.queue_index;
              const queueKey = t.id ?? t.video_id ?? `${t.title}:${t.artist}:${idx}`;
              const queueThumb = t.thumb || DEFAULT_ART;
              return (
                <Card
                  key={queueKey}
                  variant={isCurrent ? 'default' : 'recessed'}
                  tone={isCurrent ? 'danger' : 'default'}
                  surface={isCurrent ? 'soft' : 'default'}
                  padding="xs"
                  interactive
                  selected={isCurrent}
                  className={`np-queue-row w-full flex-row items-center gap-[clamp(8px,1.6cqmin,14px)] touch-manipulation transition-[transform] duration-150 active:scale-98 motion-reduce:transition-none${isCurrent ? ' active' : ''}`}
                  render={
                    <button
                      type="button"
                      aria-label={`Play ${t.title} by ${t.artist}`}
                      data-qidx={idx}
                      onClick={() => onPlayQueueIndex?.(idx)}
                    />
                  }
                >
                  <img
                    className={`np-queue-thumb h-[clamp(42px,8cqmin,60px)] w-[clamp(42px,8cqmin,60px)] shrink-0 rounded-lg bg-surface-elevated object-cover${fallbackArtFilter(queueThumb)}`}
                    src={queueThumb}
                    loading="lazy"
                    alt=""
                  />
                  <div className="np-queue-meta min-w-0 flex-1">
                    <div className="np-queue-title flex items-center gap-1.5 overflow-hidden text-ellipsis whitespace-nowrap text-base font-bold text-ink">
                      {isCurrent && (
                        <span className="np-queue-playing-indicator inline-flex shrink-0 items-center text-accent" aria-hidden="true">
                          <YtMusicPlayIcon />
                        </span>
                      )}
                      {t.title}
                    </div>
                    <div className="np-queue-artist overflow-hidden text-ellipsis whitespace-nowrap text-xs font-semibold text-ink-muted">{t.artist}</div>
                  </div>
                </Card>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
});
