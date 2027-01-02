import { Badge } from '@azylman/aerial-ui/badge';
import { Button } from '@azylman/aerial-ui/button';
import { Card } from '@azylman/aerial-ui/card';
import { Icon } from '@azylman/aerial-ui/icon';
import { Spinner } from '@azylman/aerial-ui/spinner';
import { Text } from '@azylman/aerial-ui/text';
import { memo } from 'react';
import { YtMusicPlayIcon, YtMusicSpeakerIcon } from './YtMusicIcons';
import { YtMusicTransport } from './YtMusicTransport';
import {
  DEFAULT_ART,
  type NowPlaying,
  type QueueItem,
  type Speaker,
} from './ytMusicTypes';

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
    <div className="ytm-now-playing-view flex h-full min-h-0 min-w-0 w-full flex-1 flex-col gap-3.5 overflow-hidden">
      {/* 1. Header Toolbar with Browse Library button and Speaker Output Badge */}
      <div className="np-top-bar flex min-w-0 shrink-0 items-center justify-between gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          touchTarget
          className="btn-browse-library shrink-0"
          id="btn-browse-library"
          aria-label="Browse Library"
          onClick={onBrowseLibrary}
        >
          <Icon name="arrow-left" size={14} />
          Browse Library
        </Button>

        <Badge tone="ok" dot className="np-device-badge min-w-0 max-w-44 sm:max-w-60 overflow-hidden" id="np-device-badge" title={`Output: ${activeSpeakerName}`}>
          <span className="np-device-name inline-flex min-w-0 items-center gap-1 truncate">
            <YtMusicSpeakerIcon />
            {activeSpeakerName}
          </span>
        </Badge>
      </div>

      {/* 2. Hero Player Deck */}
      <Card variant="recessed" padding="default" className="player-deck shrink-0 flex-wrap items-center gap-3 sm:gap-4">
        <img
          className="art-thumb size-16 shrink-0 rounded-lg bg-surface-elevated object-cover"
          id="np-art"
          src={artSrc}
          alt={np.title || 'Now Playing'}
        />
        <div className="np-meta flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-2" role={startingPlayback ? 'status' : undefined} aria-live={startingPlayback ? 'polite' : undefined}>
            {startingPlayback && <Spinner size="sm" />}
            <Text as="div" size="lg" weight="bold" truncate className="np-title min-w-0" id="np-title">
              {currentTitle}
            </Text>
          </div>
          <Text as="div" size="sm" weight="semibold" tone="muted" truncate className="np-artist min-w-0" id="np-artist">
            {currentArtist}
          </Text>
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
      <div className="np-queue-section flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-hidden">
        <div className="np-queue-header flex min-w-0 shrink-0 items-center justify-between gap-2 px-1">
          <Text as="span" size="sm" weight="bold" tone="muted" uppercase className="np-queue-label">Up Next</Text>
          <Text as="span" size="xs" weight="semibold" tone="muted" tabular className="np-queue-count shrink-0">
            {queue.length} {queue.length === 1 ? 'track' : 'tracks'}
          </Text>
        </div>
        <div className="np-queue-list flex min-h-0 min-w-0 flex-1 touch-pan-y flex-col gap-2 overflow-y-auto overscroll-contain pr-0.5" id="np-queue-list">
          {queue.length === 0 ? (
            <div className="np-queue-empty py-5 text-center">
              <Text as="span" size="sm" tone="muted">Queue is empty</Text>
            </div>
          ) : (
            queue.map((t, idx) => {
              const isCurrent = idx === np.queue_index;
              const queueKey = t.id ?? t.video_id ?? `${t.title}:${t.artist}:${idx}`;
              const queueThumb = t.thumb || DEFAULT_ART;
              return (
                <Card
                  key={queueKey}
                  variant={isCurrent ? 'default' : 'recessed'}
                  padding="none"
                  interactive
                  selected={isCurrent}
                  className="np-queue-row w-full touch-manipulation"
                  render={
                    <button
                      type="button"
                      aria-label={`Play ${t.title} by ${t.artist}`}
                      data-qidx={idx}
                      onClick={() => onPlayQueueIndex?.(idx)}
                    />
                  }
                >
                  <span className="flex w-full min-w-0 flex-row items-center gap-3 px-2.5 py-2">
                  <img
                    className="np-queue-thumb size-12 shrink-0 rounded-lg bg-surface-elevated object-cover"
                    src={queueThumb}
                    loading="lazy"
                    alt=""
                  />
                  <div className="np-queue-meta min-w-0 flex-1">
                    <div className="np-queue-title flex min-w-0 items-center gap-1.5">
                      {isCurrent && (
                        <Text as="span" tone="accent" className="np-queue-playing-indicator inline-flex shrink-0 items-center" aria-hidden="true">
                          <YtMusicPlayIcon />
                        </Text>
                      )}
                      <Text as="span" size="base" weight="bold" truncate className="min-w-0">{t.title}</Text>
                    </div>
                    <Text as="div" size="xs" weight="semibold" tone="muted" truncate className="np-queue-artist min-w-0">{t.artist}</Text>
                  </div>
                  </span>
                </Card>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
});
