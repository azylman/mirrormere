import { Button } from '@azylman/aerial-ui/button';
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
          variant="ghost"
          className="btn-browse-library inline-flex h-auto min-h-0! min-w-0! cursor-pointer touch-manipulation items-center gap-0 rounded-full! border-0 bg-ink/6 px-[clamp(12px,2cqmin,18px)] py-[clamp(6px,1.2cqmin,10px)] font-sans text-[clamp(0.78rem,1.8cqmin,1.02rem)] font-bold text-ink transition-[background-color,transform] duration-150 hover:bg-ink/12 active:scale-97 motion-reduce:transition-none dark:bg-white/9 dark:hover:bg-white/15"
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

        <div className="np-device-badge inline-flex max-w-[240px] items-center gap-1.5 overflow-hidden text-ellipsis whitespace-nowrap rounded-full bg-ok-soft px-[clamp(10px,1.8cqmin,16px)] py-[clamp(4px,1cqmin,8px)] text-[clamp(0.74rem,1.65cqmin,0.95rem)] font-bold text-ok" id="np-device-badge" title={`Output: ${activeSpeakerName}`}>
          <span className="np-device-dot h-[7px] w-[7px] shrink-0 rounded-full bg-ok" aria-hidden="true" />
          <span className="np-device-name inline-flex items-center overflow-hidden text-ellipsis whitespace-nowrap">
            <YtMusicSpeakerIcon />
            {activeSpeakerName}
          </span>
        </div>
      </div>

      {/* 2. Hero Player Deck */}
      <div className="player-deck flex shrink-0 items-center gap-[clamp(12px,2.2cqmin,20px)] rounded-2xl border border-border bg-surface/64 px-[clamp(14px,2.6cqmin,24px)] py-[clamp(12px,2.2cqmin,20px)] dark:border-white/8 dark:bg-white/6">
        <img
          className={`art-thumb h-[clamp(56px,10.5cqmin,88px)] w-[clamp(56px,10.5cqmin,88px)] shrink-0 rounded-xl bg-surface-elevated object-cover${fallbackArtFilter(artSrc)}`}
          id="np-art"
          src={artSrc}
          alt={np.title || 'Now Playing'}
        />
        <div className="np-meta flex min-w-0 flex-1 flex-col gap-1">
          <div className="np-title overflow-hidden text-ellipsis whitespace-nowrap text-[clamp(0.92rem,2.3cqmin,1.32rem)] font-extrabold text-ink" id="np-title">
            {currentTitle}
          </div>
          <div className="np-artist overflow-hidden text-ellipsis whitespace-nowrap text-[clamp(0.78rem,1.75cqmin,1.02rem)] font-semibold text-ink-muted" id="np-artist">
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
      </div>

      {/* 3. Up Next Queue Section */}
      <div className="np-queue-section flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
        <div className="np-queue-header flex shrink-0 items-center justify-between px-1">
          <span className="np-queue-label text-[clamp(0.76rem,1.75cqmin,0.98rem)] font-extrabold uppercase tracking-[0.05em] text-ink-muted">Up Next</span>
          <span className="np-queue-count text-[clamp(0.72rem,1.6cqmin,0.92rem)] font-semibold text-ink-muted opacity-80">
            {queue.length} {queue.length === 1 ? 'track' : 'tracks'}
          </span>
        </div>
        <div className="np-queue-list flex min-h-0 flex-1 touch-pan-y flex-col gap-[clamp(5px,1.2cqmin,10px)] overflow-y-auto overscroll-contain pr-0.5 [scrollbar-width:thin] [&::-webkit-scrollbar]:w-[5px] [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-ink/20 dark:[&::-webkit-scrollbar-thumb]:bg-white/18" id="np-queue-list">
          {queue.length === 0 ? (
            <div className="np-queue-empty py-5 text-center text-[clamp(0.8rem,1.8cqmin,1.02rem)] text-ink-muted opacity-70">Queue is empty</div>
          ) : (
            queue.map((t, idx) => {
              const isCurrent = idx === np.queue_index;
              const queueKey = t.id ?? t.video_id ?? `${t.title}:${t.artist}:${idx}`;
              const queueThumb = t.thumb || DEFAULT_ART;
              return (
                <div
                  key={queueKey}
                  className={`np-queue-row flex cursor-pointer touch-manipulation items-center gap-[clamp(8px,1.6cqmin,14px)] rounded-xl border px-[clamp(10px,1.8cqmin,16px)] py-[clamp(7px,1.4cqmin,12px)] transition-[background-color,transform] duration-150 active:scale-98 motion-reduce:transition-none ${isCurrent ? 'active border-danger/40 bg-danger-soft' : 'border-border bg-surface/64 dark:border-white/5 dark:bg-white/6'}`}
                  role="button"
                  tabIndex={0}
                  aria-label={`Play ${t.title} by ${t.artist}`}
                  data-qidx={idx}
                  onClick={() => onPlayQueueIndex?.(idx)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onPlayQueueIndex?.(idx);
                    }
                  }}
                >
                  <img
                    className={`np-queue-thumb h-[clamp(42px,8cqmin,60px)] w-[clamp(42px,8cqmin,60px)] shrink-0 rounded-lg bg-surface-elevated object-cover${fallbackArtFilter(queueThumb)}`}
                    src={queueThumb}
                    loading="lazy"
                    alt=""
                  />
                  <div className="np-queue-meta min-w-0 flex-1">
                    <div className="np-queue-title flex items-center gap-1.5 overflow-hidden text-ellipsis whitespace-nowrap text-[clamp(0.82rem,1.9cqmin,1.08rem)] font-bold text-ink">
                      {isCurrent && (
                        <span className="np-queue-playing-indicator inline-flex shrink-0 items-center text-accent" aria-hidden="true">
                          <YtMusicPlayIcon />
                        </span>
                      )}
                      {t.title}
                    </div>
                    <div className="np-queue-artist overflow-hidden text-ellipsis whitespace-nowrap text-[clamp(0.7rem,1.55cqmin,0.92rem)] font-semibold text-ink-muted">{t.artist}</div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
});
