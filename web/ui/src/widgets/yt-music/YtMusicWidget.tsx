import { Button } from '@azylman/aerial-ui/button';
import { Select } from '@azylman/aerial-ui/select';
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

const MODE_BTN_CLS = 'mode-btn h-auto min-h-0! min-w-0! shrink-0 cursor-pointer touch-manipulation whitespace-nowrap rounded-full! border-0 px-[clamp(12px,2.2cqmin,18px)] py-[clamp(6px,1.2cqmin,10px)] font-sans text-[clamp(0.78rem,1.8cqmin,1.02rem)] font-extrabold';
const MODE_ACTIVE_CLS = 'active bg-accent-solid text-accent-fg shadow-glass-sm';
const MODE_IDLE_CLS = 'bg-ink/6 text-ink dark:bg-white/9';
const SCROLLBAR_CLS = 'overscroll-contain pr-1 [scrollbar-width:thin] [&::-webkit-scrollbar]:w-[5px] [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-ink/20 dark:[&::-webkit-scrollbar-thumb]:bg-white/18';
const GRID_CLS = 'grid content-start gap-[clamp(8px,1.6cqmin,14px)] grid-cols-[repeat(auto-fill,minmax(clamp(165px,28cqw,250px),1fr))]';
const FALLBACK_FILTERS = [
  '[filter:hue-rotate(258deg)_saturate(0.75)_brightness(1.06)]',
  '[filter:hue-rotate(162deg)_saturate(0.75)_brightness(1.06)]',
  '[filter:hue-rotate(34deg)_saturate(0.75)_brightness(1.06)]',
  '[filter:hue-rotate(332deg)_saturate(0.75)_brightness(1.06)]',
] as const;

function tileImgFilter(src: string, idx: number): string {
  return src.includes('ytube_music_player') ? (FALLBACK_FILTERS[idx % 4] ?? '') : '';
}

function MediaTile({
  title, sub, badge, thumb, isArtist, isPlaying, tileIndex = 0, dataAttrs, onClick,
}: {
  title: string; sub?: string; badge?: string; thumb?: string | undefined; isArtist?: boolean;
  isPlaying?: boolean; tileIndex?: number; dataAttrs?: Record<string, string | number | undefined>; onClick: () => void;
}) {
  'use no memo';
  const imgSrc = thumb || DEFAULT_ART;
  return (
    <div
      className={`media-tile flex cursor-pointer touch-manipulation items-center gap-[clamp(8px,1.6cqmin,14px)] rounded-[14px] border border-border bg-surface/64 px-[clamp(10px,1.8cqmin,16px)] py-[clamp(8px,1.5cqmin,14px)] active:scale-97 dark:border-white/8 dark:bg-white/6 ${isArtist ? 'kind-artist' : ''}`}
      role="button"
      tabIndex={0}
      aria-label={`Play ${title}`}
      {...dataAttrs}
      onClick={onClick}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } }}
    >
      <img className={`tile-img h-[clamp(46px,8.8cqmin,72px)] w-[clamp(46px,8.8cqmin,72px)] shrink-0 bg-ink/8 object-cover ${isArtist ? 'rounded-full' : 'rounded-xl'} ${tileImgFilter(imgSrc, tileIndex)}`} src={imgSrc} loading="lazy" alt="" />
      <div className="tile-meta min-w-0 flex-1">
        <div className="tile-title overflow-hidden text-ellipsis whitespace-nowrap text-[clamp(0.82rem,1.9cqmin,1.08rem)] font-extrabold text-ink">
          {isPlaying && <span aria-hidden="true" className="mr-1 inline-flex align-middle"><YtMusicPlayIcon /></span>}
          {title}
        </div>
        {sub && <div className="tile-sub overflow-hidden text-ellipsis whitespace-nowrap text-[clamp(0.7rem,1.55cqmin,0.92rem)] font-semibold text-ink-muted">{sub}</div>}
        {badge && <span className="tile-badge mt-[3px] inline-block rounded bg-ink/8 px-1.5 py-0.5 text-[clamp(0.62rem,1.35cqmin,0.78rem)] font-bold uppercase text-ink-muted dark:bg-white/10">{badge}</span>}
      </div>
    </div>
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
    <div className="ytm-header flex shrink-0 items-center justify-between gap-[clamp(8px,1.5cqmin,14px)]">
      <div className="ytm-account-wrap flex min-w-0 items-center gap-2">
        <Select.Root animated={false} items={accountItems} value={activeAccountId ?? accounts[0]?.id ?? ''} onValueChange={(v) => { if (v) onSelectAccount(v); }}>
          <Select.Trigger id="account-picker" className="ytm-account-select account-pill h-auto w-auto max-w-[240px] cursor-pointer overflow-hidden text-ellipsis whitespace-nowrap rounded-full border border-border bg-ink/5 px-[clamp(10px,2cqmin,16px)] py-[clamp(5px,1.1cqmin,9px)] font-sans text-[clamp(0.78rem,1.8cqmin,1.02rem)] font-bold text-ink outline-none dark:border-white/14 dark:bg-white/9" aria-label="Select Account"><Select.Value /></Select.Trigger>
          <Select.Portal><Select.Positioner><Select.Popup>
            {accounts.map((acc) => <Select.Item key={acc.id} value={acc.id}>{acc.name}{acc.handle ? ` (${acc.handle})` : ''}</Select.Item>)}
          </Select.Popup></Select.Positioner></Select.Portal>
        </Select.Root>
      </div>
      <Button variant="ghost" id="speaker-toggle-btn" className={`${MODE_BTN_CLS} ${MODE_IDLE_CLS} speaker-toggle-btn`} aria-label="Toggle Speaker" onClick={onToggleSpeaker}>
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
    <div className="speaker-bar flex shrink-0 touch-pan-x items-center gap-[clamp(6px,1.2cqmin,10px)] overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" data-prevent-screen-swipe="" id="speaker-bar">
      {speakers.map((s) => {
        const isLocal = s.entity_id === 'this_device' || s.entity_id === 'local';
        const isActive = s.entity_id === activeSpeaker;
        return (
          <Button
            key={s.entity_id}
            variant="ghost"
            className={`spk-pill inline-flex h-auto min-h-0! min-w-0! cursor-pointer touch-manipulation items-center gap-1.5 whitespace-nowrap rounded-full! px-[clamp(12px,2cqmin,18px)] py-[clamp(6px,1.2cqmin,10px)] font-sans text-[clamp(0.76rem,1.75cqmin,0.98rem)] transition-[background-color,color] duration-150 motion-reduce:transition-none ${isLocal ? 'spk-local' : ''} ${isActive ? 'active border border-danger/30 bg-danger-soft font-semibold text-danger' : `${isLocal ? 'border border-border' : 'border-0'} bg-ink/6 font-bold text-ink dark:bg-white/9`}`}
            data-spk={s.entity_id}
            aria-label={s.name}
            onClick={() => { onSelectSpeaker(s.entity_id); }}
          >
            <YtMusicSpeakerIcon />
            {s.name}
          </Button>
        );
      })}
    </div>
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
    <div className="player-deck flex shrink-0 items-center gap-[clamp(12px,2.2cqmin,20px)] rounded-2xl border border-border bg-surface/64 px-[clamp(12px,2.4cqmin,22px)] py-[clamp(10px,2cqmin,18px)] dark:border-white/8 dark:bg-white/6">
      <img className={`art-thumb h-[clamp(56px,10.5cqmin,88px)] w-[clamp(56px,10.5cqmin,88px)] shrink-0 rounded-xl bg-surface-elevated object-cover ${artSrc.includes('ytube_music_player') ? '[filter:hue-rotate(12deg)_saturate(0.75)_brightness(1.06)]' : ''}`} id="np-art" src={artSrc} alt={np.title || 'Now Playing'} />
      <div className="np-meta flex min-w-0 flex-1 flex-col gap-1" role="button" tabIndex={0} aria-label="Open now playing" onClick={onOpenNowPlaying} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpenNowPlaying(); } }}>
        <div className="np-title overflow-hidden text-ellipsis whitespace-nowrap text-[clamp(0.92rem,2.3cqmin,1.32rem)] font-extrabold text-ink" id="np-title">{startingPlayback ? 'Starting playback...' : np.title || 'YouTube Music'}</div>
        <div className="np-artist overflow-hidden text-ellipsis whitespace-nowrap text-[clamp(0.78rem,1.75cqmin,1.02rem)] font-semibold text-ink-muted" id="np-artist">{np.artist || (np.title ? 'Ready' : 'Pick a playlist or search a song')}</div>
      </div>
      <YtMusicTransport np={np} onShuffle={onShuffle} onPrev={onPrev} onPlayPause={onPlayPause} onNext={onNext} onStop={onStop} onVolumeChange={onVolumeChange} />
    </div>
  );
}

function YtMusicDiscovery({
  playlists, suggestions, onPlayPlaylist, onPlaySuggestion,
}: {
  playlists: Playlist[]; suggestions: SuggestedItem[]; onPlayPlaylist: (p: Playlist) => void; onPlaySuggestion: (s: SuggestedItem) => void;
}) {
  'use no memo';
  return (
    <div className={`ytm-discovery flex min-h-0 flex-1 flex-col gap-[clamp(12px,2.2cqmin,20px)] overflow-y-auto ${SCROLLBAR_CLS}`} id="ytm-discovery">
      <div className="discovery-section flex shrink-0 flex-col gap-[clamp(6px,1.4cqmin,12px)]" data-section="playlists">
        <div className="discovery-section-header flex items-center justify-between px-0.5"><span className="discovery-section-title text-[clamp(0.76rem,1.75cqmin,0.98rem)] font-extrabold uppercase tracking-[0.05em] text-ink-muted">Playlists</span></div>
        <div className="discovery-grid grid grid-cols-[repeat(auto-fill,minmax(clamp(160px,27cqw,240px),1fr))] gap-[clamp(8px,1.6cqmin,14px)]">
          {playlists.map((p, idx) => (
            <MediaTile key={p.playlist_id} title={p.title} sub={`${(p.count || 0)} tracks · Shuffle`} thumb={p.thumb} tileIndex={idx} dataAttrs={{ 'data-pl': p.playlist_id, 'data-title': p.title }} onClick={() => { onPlayPlaylist(p); }} />
          ))}
        </div>
      </div>
      <div className="discovery-section flex shrink-0 flex-col gap-[clamp(6px,1.4cqmin,12px)]" data-section="suggestions">
        <div className="discovery-section-header flex items-center justify-between px-0.5"><span className="discovery-section-title text-[clamp(0.76rem,1.75cqmin,0.98rem)] font-extrabold uppercase tracking-[0.05em] text-ink-muted">Suggested Artists &amp; Albums</span></div>
        <div className="discovery-grid grid grid-cols-[repeat(auto-fill,minmax(clamp(160px,27cqw,240px),1fr))] gap-[clamp(8px,1.6cqmin,14px)]">
          {suggestions.map((sug, idx) => (
            <MediaTile key={sug.id} title={sug.title} sub={sug.subtitle || (sug.kind === 'artist' ? 'Artist' : 'Album')} badge={sug.kind} thumb={sug.thumb} tileIndex={idx} isArtist={sug.kind === 'artist'} dataAttrs={{ 'data-sug': sug.id }} onClick={() => { onPlaySuggestion(sug); }} />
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
    if (searching) return <div className="text-[0.78rem] text-ink-muted opacity-70">Searching YouTube Music...</div>;
    return (
      <div className={`media-grid flex-1 touch-pan-y overflow-y-auto ${GRID_CLS} ${SCROLLBAR_CLS}`} id="media-grid">
        {searchResults.map((t, idx) => (
          <MediaTile key={t.video_id || idx} title={t.title} sub={`${t.artist}${t.duration ? ` · ${t.duration}` : ''}`} thumb={t.thumb} tileIndex={idx} dataAttrs={{ 'data-sidx': idx }} onClick={() => { onPlayResult(t); }} />
        ))}
      </div>
    );
  }
  return (
    <div className={`media-grid flex-1 touch-pan-y overflow-y-auto ${GRID_CLS} ${SCROLLBAR_CLS}`} id="media-grid">
      {queue.map((t, idx) => (
        <MediaTile key={t.id ?? t.video_id ?? `${t.title}:${t.artist}:${idx}`} title={t.title} sub={t.artist} thumb={t.thumb} tileIndex={idx} isPlaying={idx === queueIndex} dataAttrs={{ 'data-qidx': idx }} onClick={() => { onPlayIndex(idx); }} />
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
    <div className="widget-yt-music box-border h-full min-h-0 w-full flex-1 overflow-hidden [container-type:size]">
      <div className="flex h-full min-h-0 w-full flex-1 select-none flex-col gap-[clamp(8px,1.8cqmin,16px)] px-[clamp(12px,2.5cqmin,24px)] py-[clamp(10px,2.2cqmin,20px)] font-sans text-ink">
      <audio ref={audioRef} id="ytm-local-audio" preload="none" className="hidden" onEnded={(e) => { handleLocalAudioEnded(e.currentTarget, prematureEndRetryRef, playbackSessionRef, shouldPlayLocal, activeVideoId, apiBase, stateData.queue?.length ?? 0, postControl); }} />
      {showNowPlaying ? (
        <YtMusicNowPlaying nowPlaying={stateData.now_playing} queue={stateData.queue} activeSpeaker={currentActiveSpeaker} speakers={speakers} startingPlayback={startingPlayback} onShuffle={handleShuffle} onPrev={() => void postControl('prev')} onPlayPause={() => void handlePlayPause()} onNext={() => void postControl('next')} onStop={() => void handleStop()} onVolumeChange={handleVolumeChange} onPlayQueueIndex={(idx) => { setUserBrowsing(false); void postControl('play_index', { index: idx }); }} onBrowseLibrary={() => { setUserBrowsing(true); }} />
      ) : (
        <>
          <YtMusicHeader accounts={accounts} activeAccountId={activeAccountId} isLocalSpeaker={isLocalSpeaker} onSelectAccount={(accId) => void handleSelectAccount(accId)} onToggleSpeaker={handleToggleSpeaker} />
          <YtMusicSpeakerBar speakers={speakers} activeSpeaker={currentActiveSpeaker} onSelectSpeaker={(spkId) => void handleSelectSpeaker(spkId)} />
          <YtMusicMiniPlayer np={np} startingPlayback={startingPlayback} onShuffle={handleShuffle} onPrev={() => void postControl('prev')} onPlayPause={() => void handlePlayPause()} onNext={() => void postControl('next')} onStop={() => void handleStop()} onVolumeChange={handleVolumeChange} onOpenNowPlaying={() => { if (np.title) setUserBrowsing(false); }} />
          <div className="sub-toolbar flex shrink-0 items-center gap-[clamp(8px,1.5cqmin,14px)]">
            <Button variant="ghost" className={`${MODE_BTN_CLS} ${activeTab === 'playlists' || activeTab === 'discovery' ? MODE_ACTIVE_CLS : MODE_IDLE_CLS}`} data-tab="playlists" aria-label="Playlists" onClick={() => { setActiveTab('playlists'); }}>Playlists</Button>
            <Button variant="ghost" className={`${MODE_BTN_CLS} ${activeTab === 'queue' ? MODE_ACTIVE_CLS : MODE_IDLE_CLS}`} data-tab="queue" aria-label="Queue" onClick={() => { setActiveTab('queue'); }}>Queue</Button>
            <form className="search-form flex flex-1 gap-2" id="search-form" onSubmit={(e) => void handleSearchSubmit(e)}>
              <input type="text" className="search-input flex-1 rounded-full border-0 bg-ink/5 px-[clamp(12px,2.2cqmin,18px)] py-[clamp(6px,1.2cqmin,10px)] font-sans text-[clamp(0.8rem,1.8cqmin,1.02rem)] text-ink outline-none dark:bg-white/8" data-prevent-screen-swipe="" id="search-input" aria-label="Search YouTube Music" placeholder="Search YouTube Music songs or artists..." autoComplete="off" value={searchQuery} onChange={(e) => { setSearchQuery(e.target.value); }} />
              <Button variant="ghost" type="submit" className={`${MODE_BTN_CLS} ${activeTab === 'search' ? MODE_ACTIVE_CLS : MODE_IDLE_CLS}`} aria-label="Search">Search</Button>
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
