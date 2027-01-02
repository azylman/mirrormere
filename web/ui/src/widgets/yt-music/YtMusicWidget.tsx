import { Badge } from '@azylman/aerial-ui/badge';
import { Button } from '@azylman/aerial-ui/button';
import { Card } from '@azylman/aerial-ui/card';
import { SearchInput } from '@azylman/aerial-ui/search-input';
import { Select } from '@azylman/aerial-ui/select';
import { Spinner } from '@azylman/aerial-ui/spinner';
import { Text } from '@azylman/aerial-ui/text';
import { Toggle, ToggleGroup } from '@azylman/aerial-ui/toggle';
import { memo, useEffect, useRef, useState, type SubmitEvent } from 'react';
import { useIsCurrentPane } from '../../carousel/PaneContext';
import { useDocumentVisible } from '../../lifecycle/visibility';
import { useWidget } from '../../store/hooks';
import type { WidgetComponentProps } from '../registry';
import { YtMusicPlayIcon, YtMusicSpeakerIcon } from './YtMusicIcons';
import { YtMusicNowPlaying } from './YtMusicNowPlaying';
import { YtMusicTransport } from './YtMusicTransport';
import {
  DEFAULT_ART, DEFAULT_STATE, postMusicApi, resolveAccounts,
  resolveSpeakersWithLocal, resolveSuggestions, setSharedYtMusicState,
  useEmberAccounts, useMusicStatePolling, useYtMusicPrimaryInstance,
  type AccountProfile, type MusicState, type NowPlaying, type Playlist,
  type QueueItem, type SearchResultItem, type Speaker, type SuggestedItem, type YtMusicTab,
} from './ytMusicTypes';

export type { MusicState };

const SCROLLBAR_CLS = 'overscroll-contain pr-1';
const GRID_CLS = 'grid content-start gap-3 grid-cols-[repeat(auto-fill,minmax(180px,1fr))]';

function MediaTile({
  title, sub, badge, thumb, isArtist, isPlaying, dataAttrs, onClick,
}: {
  title: string; sub?: string; badge?: string; thumb?: string | undefined; isArtist?: boolean;
  isPlaying?: boolean; dataAttrs?: Record<string, string | number | undefined>; onClick: () => void;
}) {
  'use no memo';
  const imgSrc = thumb || DEFAULT_ART;
  return (
    <Card
      variant="recessed"
      padding="none"
      interactive
      className={`media-tile w-full touch-manipulation${isArtist ? ' kind-artist' : ''}`}
      render={
        <button
          type="button"
          aria-label={`Play ${title}`}
          {...dataAttrs}
          onClick={onClick}
        />
      }
    >
      <span className="flex w-full min-w-0 flex-row items-center gap-3 px-2.5 py-2">
        <img className={`tile-img size-14 shrink-0 bg-surface-muted object-cover ${isArtist ? 'rounded-full' : 'rounded-lg'}`} src={imgSrc} loading="lazy" alt="" />
        <div className="tile-meta min-w-0 flex-1">
          <Text as="div" size="base" weight="bold" truncate className="tile-title min-w-0">
            {isPlaying && <span aria-hidden="true" className="mr-1 inline-flex align-middle"><YtMusicPlayIcon /></span>}
            {title}
          </Text>
          {sub && <Text as="div" size="xs" weight="semibold" tone="muted" truncate className="tile-sub min-w-0">{sub}</Text>}
          {badge && <Badge tone="neutral" className="tile-badge mt-1">{badge.toUpperCase()}</Badge>}
        </div>
      </span>
    </Card>
  );
}

function YtMusicHeader({ accounts, activeAccountId, isLocalSpeaker, onSelectAccount, onToggleSpeaker }: {
  accounts: AccountProfile[]; activeAccountId?: string | undefined; isLocalSpeaker: boolean;
  onSelectAccount: (id: string) => void; onToggleSpeaker: () => void;
}) {
  'use no memo';
  const accountItems = accounts.map((acc) => ({
    value: acc.id,
    label: `${acc.name}${acc.handle ? ` (${acc.handle})` : ''}`,
  }));
  return (
    <div className="ytm-header flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-2 sm:flex-nowrap sm:gap-3">
      <div className="ytm-account-wrap flex min-w-0 items-center gap-2">
        <Select.Root size="sm" items={accountItems} value={activeAccountId ?? accounts[0]?.id ?? ''} onValueChange={(v) => { if (v) onSelectAccount(v); }}>
          <Select.Trigger id="account-picker" className="ytm-account-select account-pill w-auto min-w-0 max-w-full sm:max-w-60" aria-label="Select Account"><Select.Value /></Select.Trigger>
          <Select.Portal><Select.Positioner><Select.Popup data-motion="reduced">
            {accounts.map((acc) => <Select.Item key={acc.id} value={acc.id}>{acc.name}{acc.handle ? ` (${acc.handle})` : ''}</Select.Item>)}
          </Select.Popup></Select.Positioner></Select.Portal>
        </Select.Root>
      </div>
      <Button type="button" variant="secondary" size="sm" touchTarget id="speaker-toggle-btn" className="mode-btn speaker-toggle-btn shrink-0" onClick={onToggleSpeaker}>
        <YtMusicSpeakerIcon />
        {isLocalSpeaker ? 'Cast to Speakers' : 'Play on This Device'}
      </Button>
    </div>
  );
}

function YtMusicSpeakerBar({ speakers, activeSpeaker, onSelectSpeaker }: {
  speakers: Speaker[]; activeSpeaker: string; onSelectSpeaker: (id: string) => void;
}) {
  'use no memo';
  return (
    <ToggleGroup
      variant="segmented"
      size="sm"
      touchTarget
      value={[activeSpeaker]}
      onValueChange={(next) => {
        const selected = next[0];
        if (selected !== undefined) onSelectSpeaker(selected);
      }}
      aria-label="Output speakers"
      className="speaker-bar min-w-0 shrink-0 touch-pan-x overflow-x-auto"
      data-prevent-screen-swipe=""
      id="speaker-bar"
    >
      {speakers.map((s) => {
        const isLocal = s.entity_id === 'this_device' || s.entity_id === 'local';
        return (
          <Toggle
            type="button"
            key={s.entity_id}
            value={s.entity_id}
            className={`spk-pill shrink-0${isLocal ? ' spk-local' : ''}`}
            data-spk={s.entity_id}
            aria-label={s.name}
          >
            <YtMusicSpeakerIcon />
            {s.name}
          </Toggle>
        );
      })}
    </ToggleGroup>
  );
}

function YtMusicMiniPlayer({
  np, startingPlayback, onShuffle, onPrev, onPlayPause, onNext, onStop, onVolumeChange, onOpenNowPlaying,
}: {
  np: NowPlaying; startingPlayback: boolean; onShuffle: () => void; onPrev: () => void; onPlayPause: () => void;
  onNext: () => void; onStop: () => void; onVolumeChange: (value: number) => void; onOpenNowPlaying: () => void;
}) {
  'use no memo';
  const artSrc = np.thumb || DEFAULT_ART;
  return (
    <Card variant="recessed" padding="default" className="player-deck shrink-0 flex-wrap items-center gap-3 sm:gap-4">
      <img className="art-thumb size-16 shrink-0 rounded-lg bg-surface-elevated object-cover" id="np-art" src={artSrc} alt={np.title || 'Now Playing'} />
      <Button
        type="button"
        variant="ghost"
        size="md"
        touchTarget
        className="np-meta min-w-0 flex-1 flex-col items-start justify-center gap-0.5 overflow-hidden"
        aria-label={np.title ? `Open now playing: ${np.title}` : 'Open now playing'}
        onClick={onOpenNowPlaying}
      >
        <Text as="span" size="lg" weight="bold" align="left" truncate className="np-title block w-full" id="np-title">{startingPlayback ? 'Starting playback...' : np.title || 'YouTube Music'}</Text>
        <Text as="span" size="sm" weight="semibold" tone="muted" align="left" truncate className="np-artist block w-full" id="np-artist">{np.artist || (np.title ? 'Ready' : 'Pick a playlist or search a song')}</Text>
      </Button>
      <YtMusicTransport np={np} onShuffle={onShuffle} onPrev={onPrev} onPlayPause={onPlayPause} onNext={onNext} onStop={onStop} onVolumeChange={onVolumeChange} />
    </Card>
  );
}

function YtMusicDiscovery({
  playlists, suggestions, onPlayPlaylist, onPlaySuggestion,
}: {
  playlists: Playlist[]; suggestions: SuggestedItem[]; onPlayPlaylist: (p: Playlist) => void; onPlaySuggestion: (s: SuggestedItem) => void;
}) {
  'use no memo';
  return (
    <div className={`ytm-discovery flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto ${SCROLLBAR_CLS}`} id="ytm-discovery">
      <div className="discovery-section flex shrink-0 flex-col gap-2.5" data-section="playlists">
        <div className="discovery-section-header flex items-center justify-between px-0.5"><Text as="span" size="sm" weight="bold" tone="muted" uppercase className="discovery-section-title">Playlists</Text></div>
        <div className={`discovery-grid ${GRID_CLS}`}>
          {playlists.map((p) => (
            <MediaTile key={p.playlist_id} title={p.title} sub={`${(p.count || 0)} tracks · Shuffle`} thumb={p.thumb} dataAttrs={{ 'data-pl': p.playlist_id, 'data-title': p.title }} onClick={() => { onPlayPlaylist(p); }} />
          ))}
        </div>
      </div>
      <div className="discovery-section flex shrink-0 flex-col gap-2.5" data-section="suggestions">
        <div className="discovery-section-header flex items-center justify-between px-0.5"><Text as="span" size="sm" weight="bold" tone="muted" uppercase className="discovery-section-title">Suggested Artists &amp; Albums</Text></div>
        <div className={`discovery-grid ${GRID_CLS}`}>
          {suggestions.map((sug) => (
            <MediaTile key={sug.id} title={sug.title} sub={sug.subtitle || (sug.kind === 'artist' ? 'Artist' : 'Album')} badge={sug.kind} thumb={sug.thumb} isArtist={sug.kind === 'artist'} dataAttrs={{ 'data-sug': sug.id }} onClick={() => { onPlaySuggestion(sug); }} />
          ))}
        </div>
      </div>
    </div>
  );
}

function YtMusicMediaGrid({
  activeTab, searching, queue, queueIndex, searchResults, onPlayIndex, onPlayResult,
}: {
  activeTab: YtMusicTab; searching: boolean; queue: QueueItem[]; queueIndex?: number | undefined;
  searchResults: SearchResultItem[]; onPlayIndex: (idx: number) => void; onPlayResult: (item: SearchResultItem) => void;
}) {
  'use no memo';
  if (activeTab === 'search') {
    if (searching) {
      return (
        <div role="status" aria-live="polite" className="flex items-center gap-2">
          <Spinner size="sm" />
          <Text as="span" size="xs" tone="muted">Searching YouTube Music...</Text>
        </div>
      );
    }
    return (
      <div className={`media-grid flex-1 touch-pan-y overflow-y-auto ${GRID_CLS} ${SCROLLBAR_CLS}`} id="media-grid">
        {searchResults.map((t, idx) => (
          <MediaTile key={t.video_id || idx} title={t.title} sub={`${t.artist}${t.duration ? ` · ${t.duration}` : ''}`} thumb={t.thumb} dataAttrs={{ 'data-sidx': idx }} onClick={() => { onPlayResult(t); }} />
        ))}
      </div>
    );
  }
  return (
    <div className={`media-grid flex-1 touch-pan-y overflow-y-auto ${GRID_CLS} ${SCROLLBAR_CLS}`} id="media-grid">
      {queue.map((t, idx) => (
        <MediaTile key={t.id ?? t.video_id ?? `${t.title}:${t.artist}:${idx}`} title={t.title} sub={t.artist} thumb={t.thumb} isPlaying={idx === queueIndex} dataAttrs={{ 'data-qidx': idx }} onClick={() => { onPlayIndex(idx); }} />
      ))}
    </div>
  );
}

const MAX_PREMATURE_END_RETRIES = 2;
interface PrematureEndRetryState { videoId: string; count: number }

function useYtMusicLocalAudio(
  audioRef: React.RefObject<HTMLAudioElement | null>, retryRef: { current: PrematureEndRetryState },
  shouldPlayLocal: boolean, isPrimaryInstance: boolean, isLocalSpeaker: boolean,
  np: NowPlaying, activeVideoId: string | undefined, apiBase: string,
): void {
  'use no memo';
  useEffect(() => {
    if (!shouldPlayLocal || !activeVideoId) retryRef.current = { videoId: '', count: 0 };
    else if (retryRef.current.videoId !== activeVideoId) retryRef.current = { videoId: activeVideoId, count: 0 };
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = Math.max(0, Math.min(1, (typeof np.volume === 'number' ? np.volume : 35) / 100));
    if (shouldPlayLocal && activeVideoId) {
      const streamUrl = `${apiBase}/music/stream/${encodeURIComponent(activeVideoId)}.m4a`;
      if (audio.getAttribute('data-video-id') !== activeVideoId) {
        audio.setAttribute('data-video-id', activeVideoId);
        audio.src = streamUrl;
      }
      const playPromise = audio.play();
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition, @typescript-eslint/no-misused-promises -- jsdom's play() returns undefined, not a Promise
      if (playPromise && typeof playPromise.catch === 'function') playPromise.catch(() => { /* autoplay can be refused */ });
    } else {
      audio.pause();
      if (!isPrimaryInstance || !isLocalSpeaker || np.state === 'stopped') {
        audio.removeAttribute('src');
        audio.removeAttribute('data-video-id');
      }
    }
  }, [audioRef, retryRef, shouldPlayLocal, isPrimaryInstance, isLocalSpeaker, np.state, np.volume, activeVideoId, apiBase]);
}

function handleLocalAudioEnded(
  el: HTMLAudioElement, retryRef: { current: PrematureEndRetryState }, playbackSessionRef: { current: number },
  shouldPlayLocal: boolean, activeVideoId: string | undefined, apiBase: string, queueLen: number,
  postControl: (action: string) => Promise<void>,
): void {
  const isPremature = Number.isFinite(el.duration) && el.duration > 30 && el.currentTime > 0 && el.duration - el.currentTime > 8;
  if (isPremature && shouldPlayLocal && activeVideoId) {
    const retries = retryRef.current.videoId === activeVideoId ? retryRef.current.count : 0;
    if (retries < MAX_PREMATURE_END_RETRIES) {
      retryRef.current = { videoId: activeVideoId, count: retries + 1 };
      const resumeTime = el.currentTime;
      el.src = `${apiBase}/music/stream/${encodeURIComponent(activeVideoId)}.m4a`;
      if (typeof el.load === 'function') el.load();
      try { el.currentTime = resumeTime; } catch { /* ignore read-only test stubs */ }
      const attemptSession = playbackSessionRef.current;
      const p = el.play();
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition, @typescript-eslint/no-misused-promises -- jsdom's play() returns undefined, not a Promise
      if (p && typeof p.catch === 'function') p.catch(() => { if (playbackSessionRef.current !== attemptSession) return; retryRef.current = { videoId: '', count: 0 }; void postControl(queueLen > 1 ? 'next' : 'stop'); });
      return;
    }
  }
  retryRef.current = { videoId: '', count: 0 };
  void postControl(isPremature && queueLen <= 1 ? 'stop' : 'next');
}

function resolveApiBase(config?: Record<string, unknown>): string {
  const rawApiBase = config?.api_base ?? config?.apiBase;
  return typeof rawApiBase === 'string' && rawApiBase.trim() !== '' ? rawApiBase.trim().replace(/\/+$/, '') : '/hearth-api';
}

function resolveActiveVideoId(np: NowPlaying, queue?: QueueItem[]): string | undefined {
  return np.video_id || (typeof np.queue_index === 'number' ? queue?.[np.queue_index]?.video_id : undefined) || queue?.[0]?.video_id;
}

export const YtMusicWidget = memo(function YtMusicWidget({ id }: WidgetComponentProps) {
  'use no memo';
  const entry = useWidget(id);
  const config = entry.meta?.config;
  const apiBase = resolveApiBase(config);

  const isCurrentPane = useIsCurrentPane();
  const isPrimaryInstance = useYtMusicPrimaryInstance(isCurrentPane);
  const isDocumentVisible = useDocumentVisible();
  const isActive = isPrimaryInstance && isDocumentVisible;

  const [selectedAccountId, setSelectedAccountId] = useState<string | undefined>(undefined);
  const [activeTab, setActiveTab] = useState<YtMusicTab>('playlists');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResultItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [startingPlayback, setStartingPlayback] = useState(false);
  const [userBrowsing, setUserBrowsing] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const prematureEndRetryRef = useRef<{ videoId: string; count: number }>({ videoId: '', count: 0 });
  const playbackSessionRef = useRef(0);

  const emberAccounts = useEmberAccounts();
  const [stateData, setStateData] = useMusicStatePolling(apiBase, isActive, selectedAccountId);

  const activeAccountId = selectedAccountId ?? stateData.active_account;
  const speakers = resolveSpeakersWithLocal(stateData);
  const accounts = resolveAccounts(stateData, config, emberAccounts);
  const currentActiveSpeaker = stateData.active_speaker && stateData.active_speaker.trim() !== '' ? stateData.active_speaker : (speakers[0]?.entity_id ?? 'this_device');
  const isLocalSpeaker = currentActiveSpeaker === 'this_device' || currentActiveSpeaker === 'local';

  useEffect(() => {
    if (!isPrimaryInstance || stateData === DEFAULT_STATE) return;
    setSharedYtMusicState({
      now_playing: stateData.now_playing,
      active_speaker: currentActiveSpeaker,
      active_account: activeAccountId,
      apiBase,
    });
  }, [isPrimaryInstance, stateData, currentActiveSpeaker, activeAccountId, apiBase]);

  const postControl = async (action: string, extra: Record<string, unknown> = {}) => {
    const next = await postMusicApi(`${apiBase}/music/control`, {
      action,
      speaker: currentActiveSpeaker,
      ...(activeAccountId ? { account_id: activeAccountId } : {}),
      ...extra,
    });
    if (next) setStateData((prev) => ({ ...prev, ...next }));
  };

  const postPlay = async (payload: Record<string, unknown>) => {
    setUserBrowsing(false);
    setStartingPlayback(true);
    try {
      const next = await postMusicApi(`${apiBase}/music/play`, {
        speaker: currentActiveSpeaker,
        ...(activeAccountId ? { account_id: activeAccountId } : {}),
        ...payload,
      });
      if (next) setStateData((prev) => ({ ...prev, ...next }));
    } finally {
      setStartingPlayback(false);
    }
  };

  const handleSelectSpeaker = async (entityId: string) => {
    setStateData((prev) => ({ ...prev, active_speaker: entityId }));
    await postControl('select_speaker', { speaker: entityId });
  };

  const handleToggleSpeaker = () => {
    if (isLocalSpeaker) {
      const remote = speakers.find((s) => s.entity_id !== 'this_device' && s.entity_id !== 'local');
      if (remote) void handleSelectSpeaker(remote.entity_id);
    } else {
      void handleSelectSpeaker('this_device');
    }
  };

  const handleSelectAccount = async (accountId: string) => {
    setSelectedAccountId(accountId);
    setStateData((prev) => ({ ...prev, active_account: accountId }));
    await postControl('select_account', { account_id: accountId });
  };

  const handleVolumeChange = (val: number) => {
    setStateData((prev) => ({ ...prev, now_playing: { ...prev.now_playing, volume: val } }));
    void postControl('volume', { value: val });
  };

  const handleStop = async () => {
    setStateData((prev) => ({ ...prev, now_playing: { ...prev.now_playing, state: 'stopped' } }));
    await postControl('stop');
  };

  const handleShuffle = () => {
    setStateData((prev) => ({ ...prev, now_playing: { ...prev.now_playing, shuffle: !prev.now_playing?.shuffle } }));
    void postControl('shuffle');
  };

  const handleSearchSubmit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) return;
    setActiveTab('search');
    setSearching(true);
    try {
      const param = activeAccountId ? `&account_id=${encodeURIComponent(activeAccountId)}` : '';
      const r = await fetch(`${apiBase}/music/search?q=${encodeURIComponent(q)}${param}`);
      const data = (await r.json()) as { items?: SearchResultItem[] };
      setSearchResults(Array.isArray(data.items) ? data.items : []);
    } catch {
      setSearchResults([]);
    } finally {
      setSearching(false);
    }
  };

  const handlePlaySuggestion = async (item: SuggestedItem) => {
    if (item.playlist_id) await postPlay({ playlist_id: item.playlist_id, playlist_title: item.title, shuffle: true });
    else if (item.video_id) await postPlay({ video_id: item.video_id, title: item.title, artist: item.subtitle ?? 'Artist', thumb: item.thumb });
    else await postPlay({ title: item.title, artist: item.subtitle ?? 'Artist', thumb: item.thumb });
  };

  const handlePlayPause = async () => {
    const track = stateData.now_playing;
    const hasTrack = Boolean(track?.title || track?.video_id);

    if (hasTrack) {
      const isCurrentlyPlaying = track?.state === 'playing';
      const nextState = isCurrentlyPlaying ? 'paused' : 'playing';
      setStateData((prev) => ({ ...prev, now_playing: { ...prev.now_playing, state: nextState } }));
      if (nextState === 'playing') setUserBrowsing(false);
      await postControl('play_pause');
      return;
    }

    if (stateData.queue && stateData.queue.length > 0) {
      setUserBrowsing(false);
      setStartingPlayback(true);
      try {
        await postControl('play_index', { index: 0 });
      } finally {
        setStartingPlayback(false);
      }
      return;
    }

    const pl = stateData.playlists?.[0];
    if (pl) {
      await postPlay({ playlist_id: pl.playlist_id, playlist_title: pl.title, shuffle: true });
      return;
    }

    const suggestion = resolveSuggestions(stateData)[0];
    if (suggestion) await handlePlaySuggestion(suggestion);
  };

  const np = stateData.now_playing || {};
  const isPlaying = np.state === 'playing';
  const showNowPlaying = !userBrowsing && (isPlaying || startingPlayback);
  const activeVideoId = resolveActiveVideoId(np, stateData.queue);
  const shouldPlayLocal = isPrimaryInstance && isLocalSpeaker && np.state === 'playing' && Boolean(activeVideoId);

  useEffect(() => () => { playbackSessionRef.current += 1; }, [shouldPlayLocal, isPrimaryInstance, isLocalSpeaker, np.state, activeVideoId]);

  useYtMusicLocalAudio(audioRef, prematureEndRetryRef, shouldPlayLocal, isPrimaryInstance, isLocalSpeaker, np, activeVideoId, apiBase);

  return (
    <div className="widget-yt-music box-border h-full min-h-0 min-w-0 w-full flex-1 overflow-hidden [container-type:size]">
      <div className="flex h-full min-h-0 min-w-0 w-full flex-1 select-none flex-col gap-3 px-4 py-3 font-sans text-ink">
      <audio ref={audioRef} id="ytm-local-audio" preload="none" className="hidden" onEnded={(e) => { handleLocalAudioEnded(e.currentTarget, prematureEndRetryRef, playbackSessionRef, shouldPlayLocal, activeVideoId, apiBase, stateData.queue?.length ?? 0, postControl); }} />
      {showNowPlaying ? (
        <YtMusicNowPlaying nowPlaying={stateData.now_playing} queue={stateData.queue} activeSpeaker={currentActiveSpeaker} speakers={speakers} startingPlayback={startingPlayback} onShuffle={handleShuffle} onPrev={() => void postControl('prev')} onPlayPause={() => void handlePlayPause()} onNext={() => void postControl('next')} onStop={() => void handleStop()} onVolumeChange={handleVolumeChange} onPlayQueueIndex={(idx) => { setUserBrowsing(false); void postControl('play_index', { index: idx }); }} onBrowseLibrary={() => { setUserBrowsing(true); }} />
      ) : (
        <>
          <YtMusicHeader accounts={accounts} activeAccountId={activeAccountId} isLocalSpeaker={isLocalSpeaker} onSelectAccount={(accId) => void handleSelectAccount(accId)} onToggleSpeaker={handleToggleSpeaker} />
          <YtMusicSpeakerBar speakers={speakers} activeSpeaker={currentActiveSpeaker} onSelectSpeaker={(spkId) => void handleSelectSpeaker(spkId)} />
          <YtMusicMiniPlayer np={np} startingPlayback={startingPlayback} onShuffle={handleShuffle} onPrev={() => void postControl('prev')} onPlayPause={() => void handlePlayPause()} onNext={() => void postControl('next')} onStop={() => void handleStop()} onVolumeChange={handleVolumeChange} onOpenNowPlaying={() => { if (np.title) setUserBrowsing(false); }} />
          <div className="sub-toolbar flex min-w-0 shrink-0 flex-wrap items-center gap-2 sm:flex-nowrap sm:gap-3">
            <ToggleGroup variant="segmented" size="sm" touchTarget value={[activeTab === 'queue' ? 'queue' : activeTab === 'search' ? '' : 'playlists'].filter(Boolean)} onValueChange={(next) => { const tab = next[0]; if (tab === 'playlists' || tab === 'queue') setActiveTab(tab); }} aria-label="Library view" className="shrink-0">
              <Toggle type="button" value="playlists" className="mode-btn shrink-0" data-tab="playlists" aria-label="Playlists">Playlists</Toggle>
              <Toggle type="button" value="queue" className="mode-btn shrink-0" data-tab="queue" aria-label="Queue">Queue</Toggle>
            </ToggleGroup>
            <form className="search-form flex min-w-0 flex-1 gap-2" id="search-form" onSubmit={(e) => void handleSearchSubmit(e)}>
              <SearchInput size="sm" className="min-w-0 flex-1" inputClassName="search-input" data-prevent-screen-swipe="" id="search-input" aria-label="Search YouTube Music" placeholder="Search YouTube Music songs or artists..." autoComplete="off" value={searchQuery} onValueChange={setSearchQuery} />
              <Button type="submit" variant={activeTab === 'search' ? 'primary' : 'secondary'} size="sm" touchTarget className="mode-btn shrink-0" aria-label="Search">Search</Button>
            </form>
          </div>
          {activeTab === 'playlists' || activeTab === 'discovery' ? (
            <YtMusicDiscovery playlists={stateData.playlists || []} suggestions={resolveSuggestions(stateData)} onPlayPlaylist={(p) => void postPlay({ playlist_id: p.playlist_id, playlist_title: p.title, shuffle: true })} onPlaySuggestion={(s) => void handlePlaySuggestion(s)} />
          ) : (
            <YtMusicMediaGrid activeTab={activeTab} searching={searching} queue={stateData.queue || []} queueIndex={np.queue_index} searchResults={searchResults} onPlayIndex={(idx) => { setUserBrowsing(false); void postControl('play_index', { index: idx }); }} onPlayResult={(item) => void postPlay({ video_id: item.video_id, title: item.title, artist: item.artist, thumb: item.thumb })} />
          )}
        </>
      )}
      </div>
    </div>
  );
});
