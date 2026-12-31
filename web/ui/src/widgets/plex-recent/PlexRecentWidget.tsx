import { Badge } from '@azylman/aerial-ui/badge';
import { Button } from '@azylman/aerial-ui/button';
import { Card } from '@azylman/aerial-ui/card';
import { Dialog } from '@azylman/aerial-ui/dialog';
import { Icon, MaskIcon } from '@azylman/aerial-ui/icon';
import { SearchInput } from '@azylman/aerial-ui/search-input';
import { Tabs } from '@azylman/aerial-ui/tabs';
import tvIconUrl from '../../assets/icons/tv.svg';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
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

const POSTER_GRID_CLS = 'plex-poster-grid poster-grid grid flex-1 touch-pan-y grid-cols-[repeat(auto-fill,minmax(108px,1fr))] gap-2 overflow-y-auto overscroll-contain pr-1 [scrollbar-width:thin]';
const MODAL_CLS = 'overlay-modal flex flex-col';

function TvIcon() {
  return <MaskIcon src={tvIconUrl} size={16} className="mr-1.5 align-middle" />;
}

function HourglassIcon() {
  return <Icon name="hourglass" size={16} className="mr-1.5 align-middle" />;
}

function WarningIcon() {
  return <Icon name="warning" size={16} className="mr-1.5 align-middle" />;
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
    playBtnContent = (
      <>
        <Icon name="check" size={14} className="mr-1 align-middle" />
        Launching on Living Room TV
      </>
    );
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
          size="sm"
          touchTarget
          className="req-open-btn shrink-0"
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
              className="item-card touch-manipulation"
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
                <Badge tone="neutral" size="sm" className="type-pill absolute left-1.5 top-1.5">{badge}</Badge>
                {ratingStr ? <Badge tone="warn" size="sm" className="rating-pill absolute right-1.5 top-1.5">★ {ratingStr}</Badge> : null}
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
      <Dialog.Root
        open={Boolean(selectedItem)}
        onOpenChange={(open) => { if (!open) setSelectedItem(null); }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop data-motion="reduced" />
          <Dialog.Popup size="fullscreen" flush data-motion="reduced" className={`${MODAL_CLS} open flex`} id="detail-modal" data-prevent-screen-swipe="" aria-label={selectedItem?.title || 'Media details'}>
            {selectedItem && (
              <div className="detail-content flex flex-1 items-start gap-3.5 overflow-hidden px-3.5 py-3">
                <img className="detail-poster aspect-[2/3] w-[120px] shrink-0 rounded-lg bg-surface-muted object-cover shadow-sm" id="detail-poster" src={selectedItem.thumb || ''} alt="" />
                <div className="detail-info flex h-full flex-1 flex-col gap-1.5 overflow-hidden">
                  <div className="detail-header flex items-start justify-between gap-2">
                    <div>
                      <Dialog.Title className="detail-title" id="detail-title">{selectedItem.title || 'Untitled'}</Dialog.Title>
                      <div className="detail-sub text-xs font-bold text-warn" id="detail-sub">{formatDetailSub(selectedItem)}</div>
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      iconOnly
                      touchTarget
                      className="seerr-btn seerr-close"
                      id="close-detail-btn"
                      aria-label="Close details"
                      onClick={() => { setSelectedItem(null); }}
                    >
                      <Icon name="x" size={16} />
                    </Button>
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
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Seerr Request Modal */}
      <Dialog.Root
        open={isSeerrOpen}
        onOpenChange={(open) => { setIsSeerrOpen(open); }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop data-motion="reduced" />
          <Dialog.Popup size="fullscreen" flush data-motion="reduced" className={`${MODAL_CLS} open flex`} id="seerr-modal" data-prevent-screen-swipe="" aria-label="Request media">
            <div className="flex flex-1 flex-col overflow-hidden px-3.5 py-3">
            <form className="seerr-bar mb-2.5 flex shrink-0 gap-2" id="seerr-form" onSubmit={(e) => { void handleSeerrSearch(e); /* handles its own errors */ }}>
              <SearchInput
                ref={seerrInputRef}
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
                let showCheck = false;
                if (item.status === 'available') { btnLabel = 'In Plex'; showCheck = true; }
                else if (item.status === 'requested' || reqStatus === 'requested') { btnLabel = 'Requested'; showCheck = true; }
                else if (reqStatus === 'requesting') btnLabel = 'Requesting...';
                else if (reqStatus === 'error') btnLabel = 'Error';
                return (
                  <Card key={`${item.tmdb_id}-${idx}`} padding="none" variant="recessed" className="item-card">
                    <div className="poster-wrap relative aspect-[2/3] w-full overflow-hidden bg-scrim">
                      {item.thumb ? <img src={item.thumb} loading="lazy" alt="" className="block h-full w-full object-cover" /> : null}
                      <Badge tone="neutral" size="sm" className="type-pill absolute left-1.5 top-1.5">{(item.media_type || '').toUpperCase()}</Badge>
                    </div>
                    <div className="meta flex flex-col gap-0.5 px-2 pb-2 pt-1.5">
                      <div className="title overflow-hidden text-ellipsis whitespace-nowrap text-xs font-extrabold leading-tight text-ink">{item.title}</div>
                      <div className="sub overflow-hidden text-ellipsis whitespace-nowrap text-xs font-semibold text-ink-muted">{item.year || ''}</div>
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        className="req-action-btn mt-1 w-full"
                        data-type={item.media_type}
                        data-id={String(item.tmdb_id)}
                        aria-label={btnLabel}
                        disabled={isDisabled}
                        onClick={() => { void handleSeerrRequest(item); /* handles its own errors */ }}
                      >
                        {showCheck ? <Icon name="check" size={14} className="mr-1 align-middle" /> : null}
                        {btnLabel}
                      </Button>
                    </div>
                  </Card>
                );
              })}
            </div>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
});
