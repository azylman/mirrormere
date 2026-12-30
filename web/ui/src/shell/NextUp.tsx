import { Button } from '@azylman/aerial-ui/button';
import { IconButton } from '@azylman/aerial-ui/icon-button';
import { useEffect, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { useDocumentVisible } from '../lifecycle/visibility';
import { withNodeParam } from '../node';
import { useDisplayStore } from '../store';
import { deepEqual } from '../store/equal';
import { applyOptimisticUpdate, dispatchWidgetAction } from '../widgets/home-assistant/homeAssistantTypes';
import type { EntityState } from '../widgets/home-assistant/homeAssistantTypes';
import {
  YtMusicNextIcon,
  YtMusicPauseIcon,
  YtMusicPlayIcon,
} from '../widgets/yt-music/YtMusicIcons';
import {
  DEFAULT_ART,
  isYtMusicLiveIslandActive,
  postMusicApi,
  setSharedYtMusicState,
  useSharedYtMusicState,
} from '../widgets/yt-music/ytMusicTypes';
import type { NowPlaying, SharedYtMusicState } from '../widgets/yt-music/ytMusicTypes';
import { resolveActiveTimezone } from './Clock';
import {
  isPlexLiveIslandActive,
  resolveNextUpEvent,
  resolveScreenIndexForWidgetType,
  selectCalendarEvents,
  selectHomeAssistantLiveActivities,
  setSharedPlexSession,
  useSharedPlexSession,
} from './nextUpHelpers';
import type {
  HaLiveIslandActivity,
  PlexNowPlayingSession,
  RawCalendarEvent,
} from './nextUpHelpers';

let cachedCalendarWidgets: unknown = null;
let cachedCalendarEvents: RawCalendarEvent[] = [];

export function useCalendarEvents(): RawCalendarEvent[] {
  return useDisplayStore((s) => {
    if (s.widgets === cachedCalendarWidgets) return cachedCalendarEvents;
    const nextEvents = selectCalendarEvents(s.widgets);
    if (!deepEqual(cachedCalendarEvents, nextEvents)) cachedCalendarEvents = nextEvents;
    cachedCalendarWidgets = s.widgets;
    return cachedCalendarEvents;
  });
}

let cachedHaWidgets: unknown = null;
let cachedHaNowSlot = -1;
let cachedHaActivities: HaLiveIslandActivity[] = [];

function useHaLiveActivities(now: Date): HaLiveIslandActivity[] {
  const nowSlot = Math.floor(now.getTime() / 15000);
  return useDisplayStore((s) => {
    if (s.widgets === cachedHaWidgets && nowSlot === cachedHaNowSlot) return cachedHaActivities;
    const nextActivities = selectHomeAssistantLiveActivities(s.widgets, now);
    if (!deepEqual(cachedHaActivities, nextActivities)) cachedHaActivities = nextActivities;
    cachedHaWidgets = s.widgets;
    cachedHaNowSlot = nowSlot;
    return cachedHaActivities;
  });
}

export interface NextUpProps {
  now?: Date;
  timezone?: string | undefined;
  events?: readonly RawCalendarEvent[];
  onPillClick?: () => void;
}

type ActiveIslandItem =
  | { kind: 'ha-alert' | 'ha-timer' | 'ha-sports'; id: string; ha: HaLiveIslandActivity }
  | { kind: 'yt-music'; id: 'yt-music'; nowPlaying: NowPlaying }
  | { kind: 'plex'; id: string; plex: PlexNowPlayingSession };

type LiveIslandKind = ActiveIslandItem['kind'];

function navigateToScreenOrWidget(widgetType: string, selector: string, onPillClick?: () => void): void {
  if (onPillClick) {
    onPillClick();
    return;
  }
  const targetScreen = resolveScreenIndexForWidgetType(widgetType);
  const store = useDisplayStore.getState();
  const alreadyOnTarget = targetScreen === null || store.screen.currentScreen === targetScreen;
  if (targetScreen !== null && !alreadyOnTarget) {
    const hasCarouselViewport = typeof document !== 'undefined' && Boolean(document.querySelector('.carousel-viewport'));
    if (hasCarouselViewport && typeof window !== 'undefined' && window.location.origin && window.location.origin !== 'null') {
      window.postMessage({ type: 'hearth-screen-select', screen_index: targetScreen }, window.location.origin);
    } else {
      store.setCurrentScreen(targetScreen);
      fetch(withNodeParam('api/screen/select'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ screen_index: targetScreen }),
      }).catch(() => { /* best-effort: the local screen change already happened */ });
    }
    return;
  }
  if (typeof document !== 'undefined') {
    const target = document.querySelector(selector);
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }
}

async function dispatchYtMusicControl(action: 'play_pause' | 'next', ytmState: SharedYtMusicState): Promise<void> {
  const { apiBase, active_speaker, active_account, now_playing } = ytmState;
  if (action === 'play_pause' && now_playing) {
    const nextState = now_playing.state === 'playing' ? 'paused' : 'playing';
    setSharedYtMusicState((prev) => ({ ...prev, now_playing: { ...prev.now_playing, state: nextState } }));
  }
  const next = await postMusicApi(`${apiBase}/music/control`, {
    action,
    speaker: active_speaker,
    ...(active_account ? { account_id: active_account } : {}),
  });
  if (next) {
    setSharedYtMusicState((prev) => ({
      ...prev,
      now_playing: next.now_playing ?? prev.now_playing,
      active_speaker: next.active_speaker || prev.active_speaker,
      active_account: next.active_account ?? prev.active_account,
    }));
  }
}

async function executeHaQuickAction(ha: HaLiveIslandActivity): Promise<void> {
  const store = useDisplayStore.getState();
  const entry = store.widgets[ha.widgetId];
  if (entry?.data && typeof entry.data === 'object') {
    const dataObj = entry.data as Record<string, unknown>;
    const entities = dataObj.entities as Record<string, EntityState | undefined> | undefined;
    const curr = entities?.[ha.entityId];
    if (curr) {
      const nextEntity =
        ha.actionPayload.domain === 'timer'
          ? { ...curr, state: 'idle' }
          : applyOptimisticUpdate(curr, ha.actionPayload.domain, ha.actionPayload.service);
      useDisplayStore.setState((s) => ({
        widgets: {
          ...s.widgets,
          [ha.widgetId]: { ...entry, data: { ...dataObj, entities: { ...entities, [ha.entityId]: nextEntity } } },
        },
      }));
    }
  }
  try {
    await dispatchWidgetAction(ha.widgetId, ha.actionPayload);
  } catch {
    // ignore network failure in header quick action
  }
}

const ISLAND_PILL_CLS = 'pill-badge next-event-pill live-island-pill gap-2.5! py-1.5! pr-2.5! pl-2!';
const ISLAND_ART_CLS = 'live-island-art h-9 w-9 shrink-0 rounded-full bg-surface-elevated object-cover';
const ISLAND_META_CLS = 'live-island-meta flex min-w-0 max-w-[220px] flex-1 flex-col justify-center leading-[1.15]';
const ISLAND_TITLE_CLS = 'live-island-title overflow-hidden text-ellipsis whitespace-nowrap text-[0.82rem] font-extrabold text-ink';
const ISLAND_SUB_CLS = 'live-island-artist overflow-hidden text-ellipsis whitespace-nowrap text-[0.68rem] font-semibold text-ink-muted';
const ISLAND_CTRLS_CLS = 'live-island-controls inline-flex shrink-0 items-center gap-1.5';
const ISLAND_BTN_CLS = "live-island-btn relative inline-flex h-[34px] min-h-0! w-[34px] min-w-0! cursor-pointer touch-manipulation items-center justify-center rounded-full! border-0 bg-accent-soft p-0 text-ink transition-[transform,background-color] duration-120 before:absolute before:-inset-x-[3px] before:-inset-y-[7px] before:content-[''] active:scale-92 motion-reduce:transition-none";
const ISLAND_PLAY_CLS = "live-island-btn play-pause relative inline-flex h-[34px] min-h-0! w-[34px] min-w-0! cursor-pointer touch-manipulation items-center justify-center rounded-full! border-0 bg-danger p-0 text-white transition-[transform,background-color] duration-120 before:absolute before:-inset-x-[3px] before:-inset-y-[7px] before:content-[''] active:scale-92 motion-reduce:transition-none dark:text-canvas";
const ISLAND_ACTION_CLS = "live-island-action-pill relative h-[30px] min-h-0! min-w-0! cursor-pointer touch-manipulation whitespace-nowrap rounded-full! border-0 bg-danger px-[11px] py-0 font-sans text-[0.72rem] font-extrabold text-white transition-[transform,opacity] duration-120 before:absolute before:inset-x-0 before:-inset-y-[9px] before:content-[''] active:scale-94 motion-reduce:transition-none dark:text-canvas";
const ISLAND_CYCLE_CLS = "live-island-btn cycle relative inline-flex h-7 min-h-0! w-auto min-w-8! cursor-pointer touch-manipulation items-center justify-center rounded-full! border-0 bg-accent-soft px-2 py-0 font-sans text-[0.68rem] font-extrabold text-ink transition-[transform,background-color] duration-120 before:absolute before:inset-x-0 before:-inset-y-[10px] before:content-[''] active:scale-92 motion-reduce:transition-none";

function renderYtMusicIsland(
  np: NowPlaying,
  ytmState: SharedYtMusicState,
  onClick: () => void,
  onKeyDown: (e: ReactKeyboardEvent<HTMLDivElement>) => void,
  cycleButton: ReactNode,
) {
  const isPlaying = np.state === 'playing';
  const trackTitle = np.title || 'YouTube Music';
  const trackArtist = np.artist || 'Ready';
  const mediaTitle = `${trackTitle}${np.artist ? ` — ${np.artist}` : ''}`;

  return (
    <div className="header-next-event" id="header-next-event">
      <div className={`${ISLAND_PILL_CLS}${isPlaying ? ' is-playing' : ' is-paused'}`} id="next-event-pill" data-live-island="yt-music" role="button" tabIndex={0} title={mediaTitle} onClick={onClick} onKeyDown={onKeyDown}>
        <img className={ISLAND_ART_CLS} id="live-island-art" src={np.thumb || DEFAULT_ART} alt="" />
        <div className={ISLAND_META_CLS} id="live-island-meta">
          <span className={ISLAND_TITLE_CLS} id="live-island-title">{trackTitle}</span>
          <span className={ISLAND_SUB_CLS} id="live-island-artist">{trackArtist}</span>
        </div>
        <div className={ISLAND_CTRLS_CLS} id="live-island-controls">
          <IconButton variant="ghost" className={ISLAND_PLAY_CLS} id="live-island-play-pause" aria-label={isPlaying ? 'Pause' : 'Play'} title={isPlaying ? 'Pause' : 'Play'} onClick={(e) => { e.stopPropagation(); void dispatchYtMusicControl('play_pause', ytmState); }}>
            {isPlaying ? <YtMusicPauseIcon /> : <YtMusicPlayIcon />}
          </IconButton>
          <IconButton variant="ghost" className={`${ISLAND_BTN_CLS} next`} id="live-island-next" aria-label="Next" title="Next" onClick={(e) => { e.stopPropagation(); void dispatchYtMusicControl('next', ytmState); }}>
            <YtMusicNextIcon />
          </IconButton>
          {cycleButton}
        </div>
      </div>
    </div>
  );
}

function renderHaIsland(
  ha: HaLiveIslandActivity,
  onClick: () => void,
  onKeyDown: (e: ReactKeyboardEvent<HTMLDivElement>) => void,
  cycleButton: ReactNode,
) {
  const badgeBg = ha.kind === 'ha-timer' ? 'bg-warn-soft' : 'bg-danger-soft';
  return (
    <div className="header-next-event" id="header-next-event">
      <div className={`${ISLAND_PILL_CLS} is-playing`} id="next-event-pill" data-live-island={ha.kind} role="button" tabIndex={0} title={`${ha.title} — ${ha.subtitle}`} onClick={onClick} onKeyDown={onKeyDown}>
        <span className={`live-island-icon-badge inline-flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full text-base text-ink ${badgeBg}`} id="live-island-icon" aria-hidden="true">{ha.icon}</span>
        <div className={ISLAND_META_CLS} id="live-island-meta">
          <span className={ISLAND_TITLE_CLS} id="live-island-title">{ha.title}</span>
          <span className={ISLAND_SUB_CLS} id="live-island-artist">{ha.subtitle}</span>
        </div>
        <div className={ISLAND_CTRLS_CLS} id="live-island-controls">
          <Button variant="ghost" className={ISLAND_ACTION_CLS} id="live-island-action" aria-label={`${ha.actionLabel} ${ha.title}`} title={`${ha.actionLabel} ${ha.title}`} onClick={(e) => { e.stopPropagation(); void executeHaQuickAction(ha); }}>
            {ha.actionLabel}
          </Button>
          {cycleButton}
        </div>
      </div>
    </div>
  );
}

async function dispatchPlexControl(action: 'play_pause' | 'stop', plex: PlexNowPlayingSession): Promise<void> {
  const apiBase = plex.apiBase || '/hearth-api';
  if (action === 'stop') {
    setSharedPlexSession(null);
    await fetch(`${apiBase}/plex/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'stop', rating_key: plex.id }),
    }).catch(() => { /* best-effort: the optimistic UI state stands */ });
    return;
  }
  const nextState = plex.state === 'paused' ? 'playing' : 'paused';
  setSharedPlexSession((prev) => (prev ? { ...prev, state: nextState } : null));
  await fetch(`${apiBase}/plex/control`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: nextState === 'paused' ? 'pause' : 'play', rating_key: plex.id }),
  }).catch(() => { /* best-effort: the optimistic UI state stands */ });
}

function renderPlexIsland(
  plex: PlexNowPlayingSession,
  onClick: () => void,
  onKeyDown: (e: ReactKeyboardEvent<HTMLDivElement>) => void,
  cycleButton: ReactNode,
) {
  const isPlaying = plex.state !== 'paused';
  const subtitle = plex.subtitle || (isPlaying ? 'Now Playing on TV' : 'Paused on TV');
  return (
    <div className="header-next-event" id="header-next-event">
      <div className={`${ISLAND_PILL_CLS}${isPlaying ? ' is-playing' : ' is-paused'}`} id="next-event-pill" data-live-island="plex" role="button" tabIndex={0} title={`${plex.title} — ${subtitle}`} onClick={onClick} onKeyDown={onKeyDown}>
        <img className={ISLAND_ART_CLS} id="live-island-art" src={plex.thumb || DEFAULT_ART} alt="" />
        <div className={ISLAND_META_CLS} id="live-island-meta">
          <span className={ISLAND_TITLE_CLS} id="live-island-title">{plex.title}</span>
          <span className={ISLAND_SUB_CLS} id="live-island-artist">{subtitle}</span>
        </div>
        <div className={ISLAND_CTRLS_CLS} id="live-island-controls">
          <IconButton variant="ghost" className={ISLAND_PLAY_CLS} id="live-island-play-pause" aria-label={isPlaying ? 'Pause' : 'Play'} title={isPlaying ? 'Pause' : 'Play'} onClick={(e) => { e.stopPropagation(); void dispatchPlexControl('play_pause', plex); }}>
            {isPlaying ? <YtMusicPauseIcon /> : <YtMusicPlayIcon />}
          </IconButton>
          <IconButton variant="ghost" className={`${ISLAND_BTN_CLS} stop`} id="live-island-stop" aria-label="Stop" title="Stop" onClick={(e) => { e.stopPropagation(); void dispatchPlexControl('stop', plex); }}>
            ✕
          </IconButton>
          {cycleButton}
        </div>
      </div>
    </div>
  );
}

function renderUpcomingPill(
  resolved: ReturnType<typeof resolveNextUpEvent>,
  onClick: () => void,
  onKeyDown: (e: ReactKeyboardEvent<HTMLDivElement>) => void,
) {
  const pillClass = resolved?.isNow ? 'pill-badge next-event-pill status-now' : 'pill-badge next-event-pill';
  const pillTitle = resolved ? `${resolved.label}: ${resolved.title} (${resolved.timeStr})` : 'Next upcoming event';
  const labelTone = resolved?.isNow ? ' text-danger' : ' text-accent';
  const countdownTone = resolved?.isNow ? ' bg-danger text-canvas' : ' bg-danger-soft text-danger';

  return (
    <div className="header-next-event flex min-w-0 flex-1 items-center justify-center overflow-hidden px-4" id="header-next-event" style={{ display: resolved ? '' : 'none' }}>
      <div
        className={`${pillClass} box-border inline-flex h-[52px] min-h-[52px] max-w-[min(480px,42vw)] min-w-0 cursor-pointer items-center gap-3 overflow-hidden rounded-full border-[0.5px] border-glass-hairline bg-glass-card py-2 pr-5 pl-[18px] text-ink shadow-[var(--ae-glass-highlight),var(--ae-glass-shadow-sm)] touch-manipulation select-none transition-[transform,border-color,box-shadow] duration-150 ease-out hover:border-accent/40 active:scale-[0.97] motion-reduce:transition-none`}
        id="next-event-pill"
        role="button"
        tabIndex={0}
        title={pillTitle}
        onClick={onClick}
        onKeyDown={onKeyDown}
      >
        <span className={`next-event-label shrink-0 text-[0.68rem] font-extrabold tracking-[0.05em] uppercase${labelTone}`} id="next-event-label">{resolved?.label ?? 'NEXT'}</span>
        <span className="next-event-time shrink-0 font-mono text-[0.85rem] font-bold whitespace-nowrap text-ink-muted tabular-nums" id="next-event-time">{resolved?.timeStr ?? '--:--'}</span>
        <span className="next-event-title min-w-0 max-w-[220px] flex-1 overflow-hidden text-[0.85rem] font-bold text-ellipsis whitespace-nowrap text-ink" id="next-event-title" title={resolved?.title ?? undefined}>
          {resolved?.title ?? '--'}
        </span>
        <span className={`next-event-countdown shrink-0 rounded-full px-[7px] py-0.5 text-[0.72rem] font-extrabold whitespace-nowrap tabular-nums${countdownTone}`} id="next-event-countdown">{resolved?.countdown ?? ''}</span>
      </div>
    </div>
  );
}

export function NextUp(props: NextUpProps = {}) {
  const { now: propNow, timezone: propTimezone, events: propEvents, onPillClick } = props;
  const header = useDisplayStore((s) => s.header);
  const storeEvents = useCalendarEvents();
  const visible = useDocumentVisible();
  const ytmState = useSharedYtMusicState();
  const plexSession = useSharedPlexSession();

  const [currentInstant, setCurrentInstant] = useState(() => new Date());
  const [cycleIndex, setCycleIndex] = useState(0);

  useEffect(() => {
    if (!visible || propNow !== undefined) return;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;
    const scheduleNext = () => {
      if (cancelled) return;
      const delay = Math.max(1000, 15000 - (Date.now() % 15000));
      timerId = setTimeout(() => {
        if (cancelled) return;
        setCurrentInstant(new Date());
        scheduleNext();
      }, delay);
    };
    scheduleNext();
    return () => {
      cancelled = true;
      if (timerId !== null) clearTimeout(timerId);
    };
  }, [visible, propNow]);

  const activeTz = resolveActiveTimezone(propTimezone, header);
  const events = propEvents ?? storeEvents;
  const now = propNow ?? currentInstant;
  const haActivities = useHaLiveActivities(now);

  const activities: ActiveIslandItem[] = haActivities.map((ha) => ({ kind: ha.kind, id: ha.id, ha }));
  if (isYtMusicLiveIslandActive(ytmState.now_playing)) {
    activities.push({ kind: 'yt-music', id: 'yt-music', nowPlaying: ytmState.now_playing });
  }
  if (isPlexLiveIslandActive(plexSession) && plexSession) {
    activities.push({ kind: 'plex', id: `plex-${plexSession.id}`, plex: plexSession });
  }

  const effectiveIdx = activities.length > 0 ? cycleIndex % activities.length : 0;
  const activeItem = activities.length > 0 ? activities[effectiveIdx] : null;
  const resolved = resolveNextUpEvent(events, now, activeTz);

  const handlePillClick = () => {
    if (activeItem) {
      const targetMap: Record<LiveIslandKind, [string, string]> = {
        'yt-music': ['yt-music', '#grid-canvas .widget-yt-music'],
        'ha-alert': ['home-assistant', '#grid-canvas .widget-home-assistant'],
        'ha-timer': ['home-assistant', '#grid-canvas .widget-home-assistant'],
        'ha-sports': ['home-assistant', '#grid-canvas .widget-home-assistant'],
        plex: ['plex-recent', '#grid-canvas .widget-plex-recent'],
      };
      const [wType, selector] = targetMap[activeItem.kind];
      navigateToScreenOrWidget(wType, selector, onPillClick);
      return;
    }
    if (onPillClick) {
      onPillClick();
      return;
    }
    if (typeof document !== 'undefined') {
      const target = document.querySelector(
        '.widget-calendar-feed, .widget-calendar-grid, .calendar-event-item, .cf-day',
      );
      if (target && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      handlePillClick();
    }
  };

  const cycleButton =
    activities.length > 1 ? (
      <Button
        variant="ghost"
        className={ISLAND_CYCLE_CLS}
        id="live-island-cycle"
        aria-label={`Switch live activity (${effectiveIdx + 1} of ${activities.length})`}
        title={`Switch live activity (${effectiveIdx + 1}/${activities.length})`}
        onClick={(e: ReactMouseEvent<HTMLButtonElement>) => {
          e.stopPropagation();
          setCycleIndex((prev) => (prev + 1) % Math.max(1, activities.length));
        }}
      >
        {effectiveIdx + 1}/{activities.length}
      </Button>
    ) : null;

  if (activeItem?.kind === 'yt-music') {
    return renderYtMusicIsland(activeItem.nowPlaying, ytmState, handlePillClick, handleKeyDown, cycleButton);
  }
  if (activeItem?.kind === 'ha-alert' || activeItem?.kind === 'ha-timer' || activeItem?.kind === 'ha-sports') {
    return renderHaIsland(activeItem.ha, handlePillClick, handleKeyDown, cycleButton);
  }
  if (activeItem?.kind === 'plex') {
    return renderPlexIsland(activeItem.plex, handlePillClick, handleKeyDown, cycleButton);
  }

  return renderUpcomingPill(resolved, handlePillClick, handleKeyDown);
}
