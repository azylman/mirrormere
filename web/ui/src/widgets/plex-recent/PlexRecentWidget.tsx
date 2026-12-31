import { Badge } from '@azylman/aerial-ui/badge';
import { Button } from '@azylman/aerial-ui/button';
import { Card } from '@azylman/aerial-ui/card';
import { IconButton } from '@azylman/aerial-ui/icon-button';
import { SearchInput } from '@azylman/aerial-ui/search-input';
import { Tabs } from '@azylman/aerial-ui/tabs';
import { memo, useEffect, useMemo, useRef, useState, ViewTransition } from 'react';
import { useIsCurrentPane } from '../../carousel/PaneContext';
import { useDocumentVisible } from '../../lifecycle/visibility';
import { setSharedPlexSession } from '../../shell/nextUpHelpers';
import { useWidget } from '../../store/hooks';
import type { WidgetComponentProps } from '../registry';

export interface PlexItem {
  id: string | number;
  title: string;
  subtitle?: string;
  year?: string | number | null;
  category?: string; // 'movie' | 'tv' | 'audiobook' | 'upcoming'
  type?: string;
  badge?: string;
  rating?: number | string | null;
  thumb?: string;
  summary?: string;
}

export interface SeerrResultItem {
  id?: string | number;
  tmdb_id: string | number;
  media_type: string;
  title: string;
  year?: string | number;
  thumb?: string;
  status?: string;
}

type ReqStatus = 'requesting' | 'requested' | 'error';

const CATEGORIES: { key: string; label: string }[] = [
  { key: 'all', label: 'All Recent' },
  { key: 'movie', label: 'Movies' },
  { key: 'tv', label: 'TV Shows' },
  { key: 'audiobook', label: 'Audiobooks' },
  { key: 'upcoming', label: 'Dropping Soon' },
];

function formatDetailSub(item: PlexItem): string {
  const base = item.subtitle || (item.year !== undefined && item.year !== null ? String(item.year) : '');
  const numRating =
    item.rating !== undefined && item.rating !== null && item.rating !== ''
      ? Number(item.rating)
      : null;
  const ratingTxt = numRating !== null && !isNaN(numRating) ? ` · ★ ${numRating.toFixed(1)}` : '';
  return `${base}${ratingTxt}`.trim();
}

function formatBadge(item: PlexItem): string {
  if (item.badge) return item.badge.toUpperCase();
  if (item.category === 'audiobook') return 'BOOK';
  if (item.category === 'tv') return 'TV';
  return 'MOVIE';
}

const POSTER_GRID_CLS = 'plex-poster-grid poster-grid grid flex-1 touch-pan-y grid-cols-[repeat(auto-fill,minmax(108px,1fr))] gap-[9px] overflow-y-auto overscroll-contain pr-1 [scrollbar-width:thin]';
const MODAL_CLS = 'overlay-modal absolute inset-0 z-50 box-border flex-col bg-scrim px-3.5 py-3';

function TvIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mr-1.5 align-middle">
      <rect x="2" y="7" width="20" height="15" rx="2" ry="2" />
      <polyline points="17 2 12 7 7 2" />
    </svg>
  );
}

function HourglassIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mr-1.5 align-middle">
      <path d="M5 22h14M5 2h14M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2" />
    </svg>
  );
}

function WarningIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mr-1.5 align-middle">
      <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12.01" y2="17" />
    </svg>
  );
}

/**
 * Native React widget for Plex recent additions, upcoming releases, and Seerr media requests.
 * Ports web/static/plex_recent.html.
 */
export const PlexRecentWidget = memo(function PlexRecentWidget({ id }: WidgetComponentProps) {
  const entry = useWidget(id);
  const config = entry.meta?.config;
  const rawApiBase = config?.api_base ?? config?.apiBase;
  const apiBase =
    typeof rawApiBase === 'string' && rawApiBase.trim() !== ''
      ? rawApiBase.trim().replace(/\/+$/, '')
      : '/hearth-api';

  const isCurrentPane = useIsCurrentPane();
  const isDocumentVisible = useDocumentVisible();
  const isActive = isCurrentPane && isDocumentVisible;

  const [recentItems, setRecentItems] = useState<PlexItem[]>([]);
  const [upcomingItems, setUpcomingItems] = useState<PlexItem[]>([]);
  const [activeCat, setActiveCat] = useState<string>('all');
  const [selectedItem, setSelectedItem] = useState<PlexItem | null>(null);
  const [tvPlayState, setTvPlayState] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');

  const [isSeerrOpen, setIsSeerrOpen] = useState(false);
  const [seerrQuery, setSeerrQuery] = useState('');
  const [seerrResults, setSeerrResults] = useState<SeerrResultItem[]>([]);
  const [seerrSearching, setSeerrSearching] = useState(false);
  const [seerrSearchError, setSeerrSearchError] = useState(false);
  const [reqStatusMap, setReqStatusMap] = useState<Record<string | number, ReqStatus>>({});

  const seerrInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isActive) return;

    let cancelled = false;

    const loadData = async () => {
      try {
        const [recentRes, upcomingRes] = await Promise.all([
          fetch(`${apiBase}/plex/recent`)
            .then((r) => (r.ok ? (r.json() as Promise<{ items?: unknown }>) : { items: [] }))
            .catch(() => ({ items: [] })),
          fetch(`${apiBase}/plex/upcoming`)
            .then((r) => (r.ok ? (r.json() as Promise<{ items?: unknown }>) : { items: [] }))
            .catch(() => ({ items: [] })),
        ]);
        if (!cancelled) {
          const nextRecent = Array.isArray(recentRes.items) ? (recentRes.items as PlexItem[]) : [];
          const nextUpcoming = Array.isArray(upcomingRes.items) ? (upcomingRes.items as PlexItem[]) : [];
          setRecentItems((prev) => (JSON.stringify(prev) === JSON.stringify(nextRecent) ? prev : nextRecent));
          setUpcomingItems((prev) => (JSON.stringify(prev) === JSON.stringify(nextUpcoming) ? prev : nextUpcoming));
        }
      } catch {
        // preserve current list on network error
      }
    };

    void loadData();

    const intervalId = window.setInterval(() => {
      void loadData();
    }, 180000);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [isActive, apiBase]);

  useEffect(() => {
    if (isSeerrOpen) {
      const timer = window.setTimeout(() => {
        seerrInputRef.current?.focus();
      }, 50);
      return () => { window.clearTimeout(timer); };
    }
  }, [isSeerrOpen]);

  const displayedItems = useMemo(() => {
    if (activeCat === 'upcoming') {
      return upcomingItems;
    }
    if (activeCat === 'all') {
      return recentItems;
    }
    return recentItems.filter((i) => i.category === activeCat);
  }, [activeCat, recentItems, upcomingItems]);

  const handleTvPlay = async () => {
    if (!selectedItem) return;
    setTvPlayState('loading');
    try {
      const res = await fetch(`${apiBase}/plex/play`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rating_key: selectedItem.id,
          title: selectedItem.title,
          type: selectedItem.type || selectedItem.category,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: unknown } | null;
      if (res.ok && data?.ok !== false) {
        setTvPlayState('success');
        setSharedPlexSession({
          id: selectedItem.id,
          title: selectedItem.title,
          subtitle: selectedItem.subtitle || 'Now Playing on TV',
          thumb: selectedItem.thumb,
          state: 'playing',
          type: selectedItem.type || selectedItem.category,
          apiBase,
        });
      } else {
        setTvPlayState('error');
      }
    } catch {
      setTvPlayState('error');
    }
  };

  const handleSeerrSearch = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const q = seerrQuery.trim();
    if (!q) return;
    setSeerrSearching(true);
    setSeerrSearchError(false);
    try {
      const res = await fetch(`${apiBase}/seerr/search?q=${encodeURIComponent(q)}`);
      const data = (await res.json()) as { items?: unknown } | null;
      setSeerrResults(Array.isArray(data?.items) ? (data.items as SeerrResultItem[]) : []);
      setSeerrSearching(false);
    } catch {
      setSeerrSearching(false);
      setSeerrSearchError(true);
      setSeerrResults([]);
    }
  };

  const handleSeerrRequest = async (item: SeerrResultItem) => {
    const key = item.tmdb_id;
    setReqStatusMap((prev) => ({ ...prev, [key]: 'requesting' as const }));
    try {
      const res = await fetch(`${apiBase}/seerr/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          media_type: item.media_type,
          tmdb_id: Number(item.tmdb_id),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: unknown } | null;
      if (res.ok && data?.ok !== false) {
        setReqStatusMap((prev) => ({ ...prev, [key]: 'requested' as const }));
      } else {
        setReqStatusMap((prev) => ({ ...prev, [key]: 'error' as const }));
      }
    } catch {
      setReqStatusMap((prev) => ({ ...prev, [key]: 'error' as const }));
    }
  };

  let playBtnContent: React.ReactNode = (
    <>
      <TvIcon />
      Play on Living Room TV
    </>
  );
  let playBtnAriaLabel = 'Play on Living Room TV';
  if (tvPlayState === 'loading') {
    playBtnContent = (
      <>
        <HourglassIcon />
        Waking Living Room TV...
      </>
    );
    playBtnAriaLabel = 'Waking Living Room TV';
  } else if (tvPlayState === 'success') {
    playBtnContent = '✓ Launching on Living Room TV';
    playBtnAriaLabel = 'Launching on Living Room TV';
  } else if (tvPlayState === 'error') {
    playBtnContent = (
      <>
        <WarningIcon />
        Launch Error
      </>
    );
    playBtnAriaLabel = 'Launch Error';
  }

  return (
    <div className="widget-plex-recent relative box-border flex h-full min-h-0 w-full flex-1 select-none flex-col overflow-hidden px-3 pb-2.5 pt-2 font-sans text-ink">
      <div className="toolbar mb-2 flex shrink-0 items-center justify-between gap-1.5">
        <div className="min-w-0 touch-pan-x overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" data-prevent-screen-swipe="">
          <Tabs.Root
            size="sm"
            value={activeCat}
            onValueChange={(value) => { setActiveCat(String(value)); }}
            className="tabs-root min-w-0 gap-0"
          >
            <Tabs.List
              variant="pill"
              activateOnFocus
              className="tabs"
              data-prevent-screen-swipe=""
              aria-label="Media categories"
            >
              <Tabs.Indicator />
              {CATEGORIES.map((cat) => (
                <Tabs.Tab
                  key={cat.key}
                  value={cat.key}
                  className={`tab-btn whitespace-nowrap${activeCat === cat.key ? ' active' : ''}`}
                  data-cat={cat.key}
                  aria-label={cat.label}
                >
                  {cat.label}
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.Root>
        </div>
        <Button
          type="button"
          variant="primary"
          size="xs"
          className="req-open-btn mm-touch-target-hit shrink-0"
          id="open-seerr-btn"
          aria-label="Request media"
          onClick={() => { setIsSeerrOpen(true); }}
        >
          + Request
        </Button>
      </div>

      <div className={POSTER_GRID_CLS} id="poster-grid">
        {displayedItems.map((item, idx) => {
          const badge = formatBadge(item);
          const numRating = item.rating !== undefined && item.rating !== null && item.rating !== '' ? Number(item.rating) : null;
          const ratingStr = numRating !== null && !isNaN(numRating) ? numRating.toFixed(1) : null;
          return (
            <Card
              key={`${item.id}-${idx}`}
              interactive
              padding="none"
              variant="recessed"
              className="item-card touch-manipulation transition-[transform] duration-120 ease-out active:scale-96 motion-reduce:transition-none"
              render={
                <button
                  type="button"
                  aria-label={item.title}
                  data-idx={idx}
                  onClick={() => { setSelectedItem(item); setTvPlayState('idle'); }}
                />
              }
            >
              <div className="poster-wrap relative aspect-[2/3] w-full overflow-hidden bg-scrim">
                {item.thumb ? <img src={item.thumb} loading="lazy" alt="" className="block h-full w-full object-cover" /> : null}
                <Badge tone="neutral" size="xs" shape="square" className="type-pill absolute left-1.5 top-1.5">{badge}</Badge>
                {ratingStr ? <Badge tone="warn" size="xs" shape="square" className="rating-pill absolute right-1.5 top-1.5">★ {ratingStr}</Badge> : null}
              </div>
              <div className="meta flex w-full flex-col gap-0.5 px-2 pb-2 pt-1.5">
                <div className="title overflow-hidden text-ellipsis whitespace-nowrap text-xs font-extrabold leading-tight text-ink">{item.title}</div>
                <div className="sub overflow-hidden text-ellipsis whitespace-nowrap text-xs font-semibold text-ink-muted">{item.subtitle || ''}</div>
              </div>
            </Card>
          );
        })}
      </div>

      {/* Detail Popover + Play on Living Room TV */}
      <ViewTransition default="none">
        <div className={`${MODAL_CLS} ${selectedItem ? 'open flex' : 'hidden'}`} id="detail-modal" data-prevent-screen-swipe="">
          {selectedItem && (
            <div className="detail-content flex flex-1 items-start gap-3.5 overflow-hidden">
              <img className="detail-poster aspect-[2/3] w-[120px] shrink-0 rounded-lg bg-surface-muted object-cover shadow-sm" id="detail-poster" src={selectedItem.thumb || ''} alt="" />
              <div className="detail-info flex h-full flex-1 flex-col gap-1.5 overflow-hidden">
                <div className="detail-header flex items-start justify-between gap-2">
                  <div>
                    <div className="detail-title text-base font-extrabold leading-tight text-ink" id="detail-title">{selectedItem.title || 'Untitled'}</div>
                    <div className="detail-sub text-xs font-bold text-warn" id="detail-sub">{formatDetailSub(selectedItem)}</div>
                  </div>
                  <IconButton
                    type="button"
                    variant="secondary"
                    size="sm"
                    touchTarget
                    className="seerr-btn seerr-close"
                    id="close-detail-btn"
                    aria-label="Close details"
                    onClick={() => { setSelectedItem(null); }}
                  >
                    ✕
                  </IconButton>
                </div>
                <div className="detail-summary flex-1 touch-pan-y overflow-y-auto overscroll-contain pr-1 text-xs leading-snug text-ink-muted [scrollbar-width:thin]" id="detail-summary">{selectedItem.summary || 'No summary available.'}</div>
                {selectedItem.category !== 'upcoming' && selectedItem.category !== 'audiobook' && (
                  <div className="detail-actions mt-1.5 flex shrink-0 gap-2">
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      className="tv-play-btn"
                      id="tv-play-btn"
                      aria-label={playBtnAriaLabel}
                      disabled={tvPlayState === 'loading' || tvPlayState === 'success'}
                      onClick={() => { void handleTvPlay(); /* handles its own errors */ }}
                    >
                      {playBtnContent}
                    </Button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </ViewTransition>

      {/* Seerr Request Modal */}
      <ViewTransition default="none">
        <div className={`${MODAL_CLS} ${isSeerrOpen ? 'open flex' : 'hidden'}`} id="seerr-modal" data-prevent-screen-swipe="">
          <form className="seerr-bar mb-2.5 flex shrink-0 gap-2" id="seerr-form" onSubmit={(e) => { void handleSeerrSearch(e); /* handles its own errors */ }}>
            <SearchInput
              ref={seerrInputRef}
              shape="pill"
              size="sm"
              className="flex-1"
              inputClassName="seerr-input"
              data-prevent-screen-swipe=""
              id="seerr-input"
              value={seerrQuery}
              onValueChange={setSeerrQuery}
              placeholder="Search Seerr for a movie or TV show..."
              autoComplete="off"
            />
            <Button type="submit" variant="primary" size="sm" className="seerr-btn" aria-label="Search Seerr">Search</Button>
            <Button type="button" variant="secondary" size="sm" className="seerr-btn seerr-close" id="close-seerr-btn" aria-label="Close search" onClick={() => { setIsSeerrOpen(false); }}>Close</Button>
          </form>
          <div className={POSTER_GRID_CLS} id="seerr-results">
            {seerrSearching && <div className="text-sm text-ink-muted opacity-70">Searching Seerr...</div>}
            {seerrSearchError && <div className="text-sm text-danger">Search failed</div>}
            {!seerrSearching && !seerrSearchError && seerrResults.map((item, idx) => {
              const reqStatus = reqStatusMap[item.tmdb_id];
              const isDone = item.status === 'available' || item.status === 'requested' || reqStatus === 'requested';
              const isDisabled = isDone || reqStatus === 'requesting';
              let btnLabel = '+ Request';
              if (item.status === 'available') btnLabel = '✓ In Plex';
              else if (item.status === 'requested' || reqStatus === 'requested') btnLabel = '✓ Requested';
              else if (reqStatus === 'requesting') btnLabel = 'Requesting...';
              else if (reqStatus === 'error') btnLabel = 'Error';
              return (
                <Card key={`${item.tmdb_id}-${idx}`} padding="none" variant="recessed" className="item-card">
                  <div className="poster-wrap relative aspect-[2/3] w-full overflow-hidden bg-scrim">
                    {item.thumb ? <img src={item.thumb} loading="lazy" alt="" className="block h-full w-full object-cover" /> : null}
                    <Badge tone="neutral" size="xs" shape="square" className="type-pill absolute left-1.5 top-1.5">{(item.media_type || '').toUpperCase()}</Badge>
                  </div>
                  <div className="meta flex flex-col gap-0.5 px-2 pb-2 pt-1.5">
                    <div className="title overflow-hidden text-ellipsis whitespace-nowrap text-xs font-extrabold leading-tight text-ink">{item.title}</div>
                    <div className="sub overflow-hidden text-ellipsis whitespace-nowrap text-xs font-semibold text-ink-muted">{item.year || ''}</div>
                    <Button
                      type="button"
                      variant="primary"
                      size="xs"
                      className="req-action-btn mt-1 w-full"
                      data-type={item.media_type}
                      data-id={String(item.tmdb_id)}
                      aria-label={btnLabel}
                      disabled={isDisabled}
                      onClick={() => { void handleSeerrRequest(item); /* handles its own errors */ }}
                    >
                      {btnLabel}
                    </Button>
                  </div>
                </Card>
              );
            })}
          </div>
        </div>
      </ViewTransition>
    </div>
  );
});
