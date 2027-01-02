import { Badge } from '@azylman/aerial-ui/badge';
import { Button } from '@azylman/aerial-ui/button';
import { Card } from '@azylman/aerial-ui/card';
import { Icon } from '@azylman/aerial-ui/icon';
import { IconBadge } from '@azylman/aerial-ui/icon-badge';
import { Text } from '@azylman/aerial-ui/text';
import { useEffect, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { useDocumentVisible } from '../lifecycle/visibility';
import { withNodeParam } from '../node';
import { useDisplayStore } from '../store';
import { deepEqual } from '../store/equal';
import { applyOptimisticUpdate, dispatchWidgetAction } from '../widgets/home-assistant/homeAssistantTypes';
import type { EntityState } from '../widgets/home-assistant/homeAssistantTypes';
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

function getScrollBehavior(): ScrollBehavior {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 'auto';
  if (document.documentElement.dataset.motion === 'reduced') return 'auto';
  if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return 'auto';
  return 'smooth';
}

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
      target.scrollIntoView({ behavior: getScrollBehavior(), block: 'nearest' });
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

const ISLAND_WRAPPER_CLS = 'header-next-event flex min-w-0 flex-1 items-center justify-center overflow-hidden px-4';
const ISLAND_PILL_CLS = 'pill-badge next-event-pill live-island-pill max-w-full';
const ISLAND_TRIGGER_CLS = 'min-w-0 max-w-56 flex-1';
const ISLAND_TRIGGER_INNER_CLS = 'flex min-h-11 min-w-0 flex-row items-center gap-2.5';
const ISLAND_ART_CLS = 'live-island-art size-9 shrink-0 rounded-full bg-surface-elevated object-cover';
const ISLAND_META_CLS = 'live-island-meta flex min-w-0 flex-1 flex-col justify-center';
const ISLAND_CTRLS_CLS = 'live-island-controls inline-flex shrink-0 items-center gap-1.5';

function renderYtMusicIsland(
  np: NowPlaying,
  ytmState: SharedYtMusicState,
  onClick: () => void,
  cycleButton: ReactNode,
) {
  const isPlaying = np.state === 'playing';
  const trackTitle = np.title || 'YouTube Music';
  const trackArtist = np.artist || 'Ready';
  const mediaTitle = `${trackTitle}${np.artist ? ` — ${np.artist}` : ''}`;

  return (
    <div className={ISLAND_WRAPPER_CLS} id="header-next-event">
      <Card
        className={`${ISLAND_PILL_CLS}${isPlaying ? ' is-playing' : ' is-paused'}`}
        id="next-event-pill"
        padding="none"
        data-live-island="yt-music"
        title={mediaTitle}
      >
        <div className="flex min-w-0 flex-row items-center gap-2.5 px-3 py-1.5">
        <Card
          variant="recessed"
          padding="none"
          interactive
          className={ISLAND_TRIGGER_CLS}
          render={<button type="button" onClick={onClick} />}
        >
          <span className={ISLAND_TRIGGER_INNER_CLS}>
            <img className={ISLAND_ART_CLS} id="live-island-art" src={np.thumb || DEFAULT_ART} alt="" />
            <span className={ISLAND_META_CLS} id="live-island-meta">
              <Text as="span" size="sm" weight="bold" truncate className="live-island-title" id="live-island-title">{trackTitle}</Text>
              <Text as="span" size="xs" weight="semibold" tone="muted" truncate className="live-island-artist" id="live-island-artist">{trackArtist}</Text>
            </span>
          </span>
        </Card>
        <div className={ISLAND_CTRLS_CLS} id="live-island-controls">
          <Button type="button" variant="danger" size="sm" iconOnly touchTarget className="live-island-btn play-pause" id="live-island-play-pause" aria-label={isPlaying ? 'Pause' : 'Play'} title={isPlaying ? 'Pause' : 'Play'} onClick={(e) => { e.stopPropagation(); void dispatchYtMusicControl('play_pause', ytmState); }}>
            <Icon name={isPlaying ? 'pause' : 'play'} size={16} />
          </Button>
          <Button type="button" variant="secondary" size="sm" iconOnly touchTarget className="live-island-btn next" id="live-island-next" aria-label="Next" title="Next" onClick={(e) => { e.stopPropagation(); void dispatchYtMusicControl('next', ytmState); }}>
            <Icon name="skip-forward" size={16} />
          </Button>
          {cycleButton}
        </div>
        </div>
      </Card>
    </div>
  );
}

function renderHaIsland(
  ha: HaLiveIslandActivity,
  onClick: () => void,
  cycleButton: ReactNode,
) {
  return (
    <div className={ISLAND_WRAPPER_CLS} id="header-next-event">
      <Card
        className={`${ISLAND_PILL_CLS} is-playing`}
        id="next-event-pill"
        padding="none"
        data-live-island={ha.kind}
        title={`${ha.title} — ${ha.subtitle}`}
      >
        <div className="flex min-w-0 flex-row items-center gap-2.5 px-3 py-1.5">
        <Card
          variant="recessed"
          padding="none"
          interactive
          className={ISLAND_TRIGGER_CLS}
          render={<button type="button" onClick={onClick} />}
        >
          <span className={ISLAND_TRIGGER_INNER_CLS}>
            <IconBadge
              id="live-island-icon"
              tone={ha.kind === 'ha-timer' ? 'warn' : 'danger'}
              size="md"
              className="live-island-icon-badge"
              aria-hidden="true"
            >
              {ha.icon}
            </IconBadge>
            <span className={ISLAND_META_CLS} id="live-island-meta">
              <Text as="span" size="sm" weight="bold" truncate className="live-island-title" id="live-island-title">{ha.title}</Text>
              <Text as="span" size="xs" weight="semibold" tone="muted" truncate tabular={ha.kind === 'ha-timer'} className="live-island-artist" id="live-island-artist">{ha.subtitle}</Text>
            </span>
          </span>
        </Card>
        <div className={ISLAND_CTRLS_CLS} id="live-island-controls">
          <Button type="button" variant="danger" size="sm" touchTarget className="live-island-action-pill" id="live-island-action" aria-label={`${ha.actionLabel} ${ha.title}`} title={`${ha.actionLabel} ${ha.title}`} onClick={(e) => { e.stopPropagation(); void executeHaQuickAction(ha); }}>
            {ha.actionLabel}
          </Button>
          {cycleButton}
        </div>
        </div>
      </Card>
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
  cycleButton: ReactNode,
) {
  const isPlaying = plex.state !== 'paused';
  const subtitle = plex.subtitle || (isPlaying ? 'Now Playing on TV' : 'Paused on TV');
  return (
    <div className={ISLAND_WRAPPER_CLS} id="header-next-event">
      <Card
        className={`${ISLAND_PILL_CLS}${isPlaying ? ' is-playing' : ' is-paused'}`}
        id="next-event-pill"
        padding="none"
        data-live-island="plex"
        title={`${plex.title} — ${subtitle}`}
      >
        <div className="flex min-w-0 flex-row items-center gap-2.5 px-3 py-1.5">
        <Card
          variant="recessed"
          padding="none"
          interactive
          className={ISLAND_TRIGGER_CLS}
          render={<button type="button" onClick={onClick} />}
        >
          <span className={ISLAND_TRIGGER_INNER_CLS}>
            <img className={ISLAND_ART_CLS} id="live-island-art" src={plex.thumb || DEFAULT_ART} alt="" />
            <span className={ISLAND_META_CLS} id="live-island-meta">
              <Text as="span" size="sm" weight="bold" truncate className="live-island-title" id="live-island-title">{plex.title}</Text>
              <Text as="span" size="xs" weight="semibold" tone="muted" truncate className="live-island-artist" id="live-island-artist">{subtitle}</Text>
            </span>
          </span>
        </Card>
        <div className={ISLAND_CTRLS_CLS} id="live-island-controls">
          <Button type="button" variant="danger" size="sm" iconOnly touchTarget className="live-island-btn play-pause" id="live-island-play-pause" aria-label={isPlaying ? 'Pause' : 'Play'} title={isPlaying ? 'Pause' : 'Play'} onClick={(e) => { e.stopPropagation(); void dispatchPlexControl('play_pause', plex); }}>
            <Icon name={isPlaying ? 'pause' : 'play'} size={16} />
          </Button>
          <Button type="button" variant="secondary" size="sm" iconOnly touchTarget className="live-island-btn stop" id="live-island-stop" aria-label="Stop" title="Stop" onClick={(e) => { e.stopPropagation(); void dispatchPlexControl('stop', plex); }}>
            <Icon name="x" size={14} />
          </Button>
          {cycleButton}
        </div>
        </div>
      </Card>
    </div>
  );
}

function renderUpcomingPill(
  resolved: ReturnType<typeof resolveNextUpEvent>,
  onClick: () => void,
) {
  const pillClass = resolved?.isNow ? 'pill-badge next-event-pill status-now' : 'pill-badge next-event-pill';
  const pillTitle = resolved ? `${resolved.label}: ${resolved.title} (${resolved.timeStr})` : 'Next upcoming event';

  return (
    <div className={`header-next-event min-w-0 flex-1 items-center justify-center overflow-hidden px-4${resolved ? ' flex' : ' hidden'}`} id="header-next-event">
      <Card
        className={`${pillClass} max-w-md`}
        id="next-event-pill"
        padding="none"
        interactive
        render={<button type="button" title={pillTitle} onClick={onClick} />}
      >
        <span className="flex min-h-11 min-w-0 flex-row items-center gap-3 px-3 py-2">
          <Text as="span" size="xs" weight="bold" tone={resolved?.isNow ? 'danger' : 'accent'} uppercase className="next-event-label shrink-0" id="next-event-label">{resolved?.label ?? 'NEXT'}</Text>
          <Text as="span" size="sm" weight="bold" tone="muted" mono tabular className="next-event-time shrink-0 whitespace-nowrap" id="next-event-time">{resolved?.timeStr ?? '--:--'}</Text>
          <Text as="span" size="sm" weight="bold" truncate className="next-event-title min-w-0 max-w-56 flex-1" id="next-event-title" title={resolved?.title ?? undefined}>
            {resolved?.title ?? '--'}
          </Text>
          <Badge tone="danger" className="next-event-countdown shrink-0" id="next-event-countdown">{resolved?.countdown ?? ''}</Badge>
        </span>
      </Card>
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
        target.scrollIntoView({ behavior: getScrollBehavior(), block: 'nearest' });
      }
    }
  };

  const cycleButton =
    activities.length > 1 ? (
      <Button
        type="button"
        variant="secondary"
        size="sm"
        touchTarget
        className="live-island-btn cycle"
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
    return renderYtMusicIsland(activeItem.nowPlaying, ytmState, handlePillClick, cycleButton);
  }
  if (activeItem?.kind === 'ha-alert' || activeItem?.kind === 'ha-timer' || activeItem?.kind === 'ha-sports') {
    return renderHaIsland(activeItem.ha, handlePillClick, cycleButton);
  }
  if (activeItem?.kind === 'plex') {
    return renderPlexIsland(activeItem.plex, handlePillClick, cycleButton);
  }

  return renderUpcomingPill(resolved, handlePillClick);
}
