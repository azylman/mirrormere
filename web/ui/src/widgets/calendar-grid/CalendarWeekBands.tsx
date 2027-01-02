import { Badge } from '@azylman/aerial-ui/badge';
import { Card } from '@azylman/aerial-ui/card';
import { Icon, MaskIcon } from '@azylman/aerial-ui/icon';
import { Text } from '@azylman/aerial-ui/text';
import flairBirthdayUrl from '../../assets/icons/flair-birthday.svg';
import flairDentistUrl from '../../assets/icons/flair-dentist.svg';
import flairFlightUrl from '../../assets/icons/flair-flight.svg';
import flairHolidayUrl from '../../assets/icons/flair-holiday.svg';
import flairMovieUrl from '../../assets/icons/flair-movie.svg';
import flairSportsUrl from '../../assets/icons/flair-sports.svg';
import utensilsUrl from '../../assets/icons/utensils.svg';
import type { CSSProperties, ReactElement } from 'react';
import { getContrastTone } from './colorContrast';
import { formatCompactTimeLabel, formatEventTime, parseTimeMinutes, stripMealiePrefix } from './dateUtils';
import type { FamilyDay, FamilyDayEvent, FamilyEvent, FamilyMember, FamilySpanEvent, FamilyViewModel, TimelineMarker, ViewMode } from './types';
export type EventFlair = 'birthday' | 'party' | 'dentist' | 'movie' | 'flight' | 'sports' | 'holiday';

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const BIRTHDAY_RE = /\b(birthday|bday|b-day)\b/i;
const HOLIDAY_RE = /\b(veterans day|thanksgiving|christmas|new year|memorial day|labor day|independence day|4th of july|easter|halloween|valentine|mother's day|father's day|mlk|presidents day|juneteenth|holiday)\b/i;
const WORK_EXCLUDED_RE = /\(work\)|\bcoworker\b|\bwork\b/i;
const COWORKER_RE = /\bcoworker\b/i;
const HOLIDAY_CAL_RE = /holiday/i;
const FLAIR_RULES: readonly [RegExp, EventFlair][] = [
  [BIRTHDAY_RE, 'birthday'], [/\b(party|celebration)\b/i, 'party'],
  [/\b(dentist|orthodontist|dental|doctor|pediatric)\b/i, 'dentist'], [/\b(movie|cinema|film)\b/i, 'movie'],
  [/\b(flight|airline|airport|fly)\b/i, 'flight'], [/\b(soccer|practice|game|basketball|baseball)\b/i, 'sports'],
  [HOLIDAY_RE, 'holiday'],
];

const TINTED_EVENT_CLASS = 'cf-event-tinted';

function eventPatternClass(pattern?: string): string {
  if (!pattern) return '';
  return ` cf-pattern-${pattern}`;
}

function PatternOutlineOverlay({ pattern }: { pattern?: string | undefined }) {
  if (pattern !== 'outline') return null;
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 rounded-md outline-2 -outline-offset-2 outline-dashed outline-ink"
    />
  );
}

export function detectEventFlair(title?: string): EventFlair | null {
  const t = typeof title === 'string' ? title.trim() : '';
  if (!t) return null;
  return FLAIR_RULES.find(([re]) => re.test(t))?.[1] ?? null;
}

function isWorkExcluded(ev: FamilyEvent): boolean {
  return Boolean(WORK_EXCLUDED_RE.test(ev.title || '') || ev.owners?.some((o) => WORK_EXCLUDED_RE.test(o)) || (ev.description && COWORKER_RE.test(ev.description)));
}

const GENERIC_BIRTHDAY_WORDS = new Set('my our your his her their family kid kids child children son daughter mom mommy mother dad daddy father parent parents grandma grandmother grandpa grandfather nana papa grammy gramps sister brother sibling wife husband spouse partner hubby wifey happy belated early surprise golden half big special annual sweet milestone dinner lunch brunch breakfast supper party bash celebration cake gift gifts present presents card cards trip vacation weekend outing drinks hour shopping decorations prep planning plan plans reminder event eve week month day boy girl today tonight tomorrow the a an at in on for to of with from and or is was pizza bowling office work school class pool park zoo movie movies arcade golf skating swim swimming picnic bbq barbecue cookout potluck tea coffee cocktails dessert cupcakes cookies treats balloons sleepover karaoke games game playdate fiesta luau fun you everyone team staff'.split(' '));
const OTHER_BIRTHDAY_SUBJECT_PATTERNS = [
  /(?:^|[^\p{L}\p{N}_-])([\p{L}\p{N}._-]+(?:\s+[\p{L}\p{N}._-]+){0,3})(?:'s|’s)\s+(?:(?:\d+(?:st|nd|rd|th)|happy|surprise|golden|half|big|early|belated)\s+){0,2}(?:birthday|bday|b-day)\b/iu,
  /\b(?:happy\s+)?(?:birthday|bday|b-day)(?:\s+(?:dinner|lunch|brunch|breakfast|supper|party|bash|celebration|cake|outing|drinks|surprise))?(?:\s+(?:to|for))?[\s,:-]+([\p{L}\p{N}._-]+)\b/iu,
  /(?:^|[^\p{L}\p{N}_-])([\p{L}\p{N}._-]+(?:\s+[\p{L}\p{N}._-]+){0,3})\s+(?:birthday|bday|b-day)\b/iu,
];
const OTHER_BIRTHDAY_CACHE = new Map<string, boolean>();
const MAX_OTHER_BIRTHDAY_CACHE_SIZE = 512;
function namesOtherBirthdayPerson(title: string): boolean {
  const cached = OTHER_BIRTHDAY_CACHE.get(title);
  if (cached !== undefined) return cached;
  const result = OTHER_BIRTHDAY_SUBJECT_PATTERNS.some((re) => {
    const subject = re.exec(title)?.[1];
    return Boolean(subject?.trim().split(/\s+/).some((t) => /^\p{Lu}/u.test(t) && !GENERIC_BIRTHDAY_WORDS.has(t.toLowerCase()) && !/^\d+(?:st|nd|rd|th)?$/i.test(t)));
  });
  if (OTHER_BIRTHDAY_CACHE.size >= MAX_OTHER_BIRTHDAY_CACHE_SIZE) OTHER_BIRTHDAY_CACHE.clear();
  OTHER_BIRTHDAY_CACHE.set(title, result);
  return result;
}

interface PreparedFamilyMember { lower: string; initial: string | undefined; titleRe: RegExp; }
const MEMBER_TITLE_RE_CACHE = new Map<string, RegExp>();
const MAX_MEMBER_RE_CACHE_SIZE = 256;
function getMemberTitleRegex(lowerName: string): RegExp {
  const cached = MEMBER_TITLE_RE_CACHE.get(lowerName);
  if (cached) return cached;
  const re = new RegExp(`\\b${escapeRegExp(lowerName)}(?:'s|’s)?\\b`, 'i');
  if (MEMBER_TITLE_RE_CACHE.size >= MAX_MEMBER_RE_CACHE_SIZE) MEMBER_TITLE_RE_CACHE.clear();
  MEMBER_TITLE_RE_CACHE.set(lowerName, re);
  return re;
}
function prepareFamilyMembers(safeMembers: FamilyMember[]): PreparedFamilyMember[] {
  const prepared: PreparedFamilyMember[] = [];
  for (const m of safeMembers) {
    const lower = m.name.trim().toLowerCase();
    if (lower) prepared.push({ lower, initial: m.initial, titleRe: getMemberTitleRegex(lower) });
  }
  return prepared;
}
function matchesFamilyMember(ev: FamilyEvent, preparedMembers: PreparedFamilyMember[]): boolean {
  if (preparedMembers.length === 0) return false;
  const title = ev.title || '';
  if (preparedMembers.some(({ titleRe }) => titleRe.test(title))) return true;
  if (namesOtherBirthdayPerson(title)) return false;
  const evMember = (ev as unknown as { member?: string }).member?.toLowerCase();
  const lowerOwners = ev.owners?.map((o) => o.toLowerCase());
  return preparedMembers.some(({ lower, initial }) => (lowerOwners?.some((o) => o.includes(lower)) ?? false) || Boolean(initial && ev.initials?.includes(initial)) || evMember === lower);
}
export function detectDaySpecialStatus(dayEvents?: FamilyEvent[], members?: FamilyMember[]): 'birthday' | 'holiday' | null {
  if (!dayEvents || dayEvents.length === 0) return null;
  let preparedMembers: PreparedFamilyMember[] | null = null;
  for (const ev of dayEvents) {
    if (ev.title && BIRTHDAY_RE.test(ev.title) && !isWorkExcluded(ev)) {
      preparedMembers ??= prepareFamilyMembers(members || []);
      if (matchesFamilyMember(ev, preparedMembers)) return 'birthday';
    }
  }
  for (const ev of dayEvents) {
    if (HOLIDAY_RE.test(ev.title || '')) return 'holiday';
    const cal = (ev as unknown as { calendar?: string; calendar_name?: string }).calendar || (ev as unknown as { calendar?: string; calendar_name?: string }).calendar_name || '';
    if (cal && HOLIDAY_CAL_RE.test(cal)) return 'holiday';
  }
  return null;
}

const FLAIR_ICON_URLS: Readonly<Record<EventFlair, string>> = {
  birthday: flairBirthdayUrl,
  party: flairBirthdayUrl,
  dentist: flairDentistUrl,
  movie: flairMovieUrl,
  flight: flairFlightUrl,
  sports: flairSportsUrl,
  holiday: flairHolidayUrl,
};

export function renderEventFlairWatermark(flair: EventFlair, isAllDay = false): ReactElement | null {
  const iconUrl = FLAIR_ICON_URLS[flair];
  if (!iconUrl) return null;
  const posClass = isAllDay ? 'right-1 bottom-1/2 translate-y-1/2 opacity-25' : 'right-0.5 bottom-0.5 opacity-10';
  return (
    <span className={`cf-event-flair-watermark absolute ${posClass} pointer-events-none flex items-center justify-center z-0 select-none`} aria-hidden="true">
      <MaskIcon src={iconUrl} size={20} />
    </span>
  );
}

function MealiePillContent({ location, title, allowWrap = false }: { location?: string | undefined; title?: string; allowWrap?: boolean }) {
  return (
    <>
      <img src={location} alt="" className="size-6 rounded-md object-cover shrink-0 shadow-sm" />
      <MaskIcon src={utensilsUrl} size={12} className="cf-mealie-icon" />
      <strong className={`min-w-0 text-xs font-bold${allowWrap ? ' line-clamp-2 whitespace-normal leading-tight break-words' : ' truncate'}`}>{stripMealiePrefix(title)}</strong>
    </>
  );
}

export interface CalendarAllDayBandProps {
  activeView: ViewMode; weekVM?: FamilyViewModel | undefined; daysToRender: FamilyDay[];
  visibleAllDayEvents: FamilySpanEvent[]; currentDateISO: string; marginLeftClass?: string | undefined;
  onOpenModal: (ev: FamilyEvent, startDate?: string, endDate?: string) => void; eventFlair?: boolean;
}

// Tone classes live on the inner element so Card's @layer utilities defaults
// don't override @layer components (.cf-event-tinted, etc.) in kiosk mode;
// deploy/examples/eink.css resets them so outer .cf-event/.cf-day-event rules win.
function buildEventTone(ev: FamilyEvent, isMealie: boolean, gridColumn?: string): { style: CSSProperties | undefined; toneClass: string; contrastTone: 'dark' | 'light' | undefined } {
  const vars: Record<string, string> = {};
  if (gridColumn) vars.gridColumn = gridColumn;
  if (ev.color) vars['--cf-event-color'] = ev.color;
  const contrastTone = !ev.text_color && isMealie && ev.color ? getContrastTone(ev.color) : undefined;
  if (ev.text_color) vars['--cf-event-fg'] = ev.text_color;
  const toneClass = ev.color && !isMealie
    ? TINTED_EVENT_CLASS
    : `${ev.color ? 'cf-event-solid-bg' : ''}${ev.text_color ? ' cf-event-fg' : ''}`.trim();
  return { style: Object.keys(vars).length > 0 ? vars : undefined, toneClass, contrastTone };
}

export function CalendarAllDayBand({
  activeView, weekVM, daysToRender, visibleAllDayEvents, currentDateISO, marginLeftClass, onOpenModal, eventFlair = true,
}: CalendarAllDayBandProps) {
  const ml = marginLeftClass ? ` ${marginLeftClass}` : '';
  if (visibleAllDayEvents.length > 0) {
    return (
      <div
        className={`cf-allday-band cf-week-allday-grid${ml} grid grid-flow-dense gap-x-0.5 gap-y-1 pb-1 mb-1 border-b border-dashed border-border`}
        style={{ gridTemplateColumns: `repeat(${daysToRender.length}, minmax(0, 1fr))` }}
      >
        {visibleAllDayEvents.map((ev) => {
          const mealieImg = resolveMealieEventImage(ev);
          const isMealie = Boolean(mealieImg);
          const isSingleDay = ev.col_span === 1;
          const flair = eventFlair && !isMealie ? detectEventFlair(ev.title) : null;
          const spanStartDay = activeView === 'day'
            ? daysToRender[0]?.date || ev.start || currentDateISO
            : daysToRender[ev.start_col - 1]?.date || weekVM?.days?.[ev.start_col - 1]?.date || ev.start || daysToRender[0]?.date || currentDateISO;
          const spanEndDay = ev.col_span > 1
            ? daysToRender[Math.min(daysToRender.length - 1, ev.start_col + ev.col_span - 2)]?.date || weekVM?.days?.[Math.min(weekVM.days.length - 1, ev.start_col + ev.col_span - 2)]?.date || ev.end
            : ev.end;
          const { style, toneClass, contrastTone } = buildEventTone(ev, isMealie, activeView === 'day' ? '1 / span 1' : `${ev.start_col} / span ${ev.col_span}`);
          const innerPadClass = isSingleDay ? 'px-1 py-0.5' : 'px-1.5 py-0.5';
          const titleWrapClass = isSingleDay ? 'line-clamp-2 whitespace-normal leading-tight break-words' : 'truncate';
          return (
            <Card
              key={ev.id} interactive variant="recessed" padding="none"
              className={`cf-event cf-allday cf-event-clickable${flair ? ` cf-flair-${flair}` : ''}${eventPatternClass(ev.pattern)} relative touch-manipulation`}
              data-event-id={ev.id} data-event-title={ev.title} data-event-allday="true"
              data-event-location={ev.location} data-event-description={ev.description}
              data-mealie-decorated={isMealie ? 'true' : undefined} data-flair={flair || undefined}
              style={style}
              render={<button type="button" aria-label={`${stripMealiePrefix(ev.title)} (All Day)`} onClick={() => { onOpenModal(ev, spanStartDay, spanEndDay); }} />}
            >
              <span data-contrast={contrastTone} className={`flex size-full min-w-0 items-center gap-1.5 ${innerPadClass}${toneClass ? ` ${toneClass}` : ''}`}>
                {isMealie ? <MealiePillContent location={mealieImg} title={ev.title} allowWrap={isSingleDay} /> : <strong className={`min-w-0 ${titleWrapClass} text-xs font-bold`}>{stripMealiePrefix(ev.title)}</strong>}
              </span>
              <PatternOutlineOverlay pattern={ev.pattern} />
              {flair && renderEventFlairWatermark(flair, true)}
            </Card>
          );
        })}
      </div>
    );
  }

  if (daysToRender.some((d) => d.all_day && d.all_day.length > 0)) {
    return (
      <div
        className={`cf-allday-band cf-week-allday-grid${ml} grid gap-x-0.5 gap-y-1 pb-1 mb-1 border-b border-dashed border-border`}
        style={{ gridTemplateColumns: `repeat(${daysToRender.length}, minmax(0, 1fr))` }}
      >
        {daysToRender.map((day) => (
          <div key={day.date} className="cf-day-allday-col flex flex-col gap-0.5">
            {day.all_day?.map((ev) => {
              const mealieImg = resolveMealieEventImage(ev);
              const isMealie = Boolean(mealieImg);
              const flair = eventFlair && !isMealie ? detectEventFlair(ev.title) : null;
              const { style, toneClass, contrastTone } = buildEventTone(ev, isMealie);
              return (
                <div key={ev.id} className="cf-edge-band cf-allday-band-local flex flex-col gap-0.5 shrink-0">
                  <Card
                    interactive variant="recessed" padding="none"
                    className={`cf-event cf-allday cf-event-clickable${flair ? ` cf-flair-${flair}` : ''}${eventPatternClass(ev.pattern)} relative touch-manipulation`}
                    data-event-id={ev.id} data-event-title={ev.title} data-event-allday="true"
                    data-event-location={ev.location} data-event-description={ev.description}
                    data-mealie-decorated={isMealie ? 'true' : undefined} data-flair={flair || undefined}
                    style={style}
                    render={<button type="button" title={ev.title} aria-label={`${stripMealiePrefix(ev.title)} (All Day)`} onClick={() => { onOpenModal(ev, day.date); }} />}
                  >
                    <span data-contrast={contrastTone} className={`flex size-full min-w-0 items-center gap-1.5 px-1 py-0.5${toneClass ? ` ${toneClass}` : ''}`}>
                      {isMealie ? <MealiePillContent location={mealieImg} title={ev.title} allowWrap /> : <strong className="min-w-0 line-clamp-2 whitespace-normal leading-tight break-words text-xs font-bold">{stripMealiePrefix(ev.title)}</strong>}
                    </span>
                    <PatternOutlineOverlay pattern={ev.pattern} />
                    {flair && renderEventFlairWatermark(flair, true)}
                  </Card>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    );
  }
  return null;
}

interface CalendarEdgeEventsBandProps {
  edge: 'early' | 'late';
  daysToRender: FamilyDay[];
  inferredTimeFormat?: string | undefined;
  marginLeftClass?: string | undefined;
  onOpenModal: (ev: FamilyEvent, startDate?: string, endDate?: string) => void;
}

export function CalendarEdgeEventsBand({ edge, daysToRender, inferredTimeFormat, marginLeftClass, onOpenModal }: CalendarEdgeEventsBandProps) {
  const isEarly = edge === 'early';
  if (!daysToRender.some((d) => Boolean((isEarly ? d.early_events : d.late_events)?.length))) return null;
  const ml = marginLeftClass ? ` ${marginLeftClass}` : '';
  const edgeBorderClass = isEarly
    ? 'pb-1 mb-1 border-b border-dashed border-border'
    : 'pt-1 mt-1 border-t border-dashed border-border';
  return (
    <div
      className={`cf-edge-band ${isEarly ? 'cf-week-early-grid' : 'cf-week-late-grid'}${ml} grid gap-x-0.5 gap-y-1 ${edgeBorderClass}`}
      style={{ gridTemplateColumns: `repeat(${daysToRender.length}, minmax(0, 1fr))` }}
    >
      {daysToRender.map((day) => (
        <div key={day.date} className={`${isEarly ? 'cf-day-early-col' : 'cf-day-late-col'} flex flex-col gap-0.5`}>
          {(isEarly ? day.early_events : day.late_events)?.map((ev) => {
            const startDisplay = formatEventTime(ev.start, inferredTimeFormat) || ev.start;
            const colorVars: Record<string, string> = {};
            const contrastTone = !ev.text_color && ev.color ? getContrastTone(ev.color) : undefined;
            if (ev.color) colorVars['--cf-event-bg'] = ev.color;
            if (ev.text_color) colorVars['--cf-event-fg'] = ev.text_color;
            return (
              <div key={ev.id} className={`cf-edge-band ${isEarly ? 'cf-early-band' : 'cf-late-band'} flex flex-col gap-0.5 shrink-0`}>
                <Card
                  interactive padding="none"
                  className={`cf-edge-event cf-event-clickable${eventPatternClass(ev.pattern)} relative touch-manipulation${ev.color ? ' cf-event-edge-bg' : ''}${ev.text_color ? ' cf-event-fg' : ''}`}
                  data-event-id={ev.id} data-event-title={ev.title} data-event-start={ev.start}
                  data-event-end={ev.end} data-event-location={ev.location} data-event-description={ev.description}
                  data-contrast={contrastTone}
                  style={Object.keys(colorVars).length > 0 ? colorVars : undefined}
                  render={<button type="button" title={`${isEarly ? 'Early event' : 'Late event'}: ${startDisplay} ${ev.title}${ev.location ? ` (${ev.location})` : ''}`} aria-label={`${isEarly ? 'Early event' : 'Late event'}: ${stripMealiePrefix(ev.title)} at ${startDisplay}${ev.location ? `, ${ev.location}` : ''}`} onClick={() => { onOpenModal(ev, day.date); }} />}
                >
                  <span className="block px-1 py-0.5">
                    <strong className="block truncate text-xs font-bold">
                      <Icon name={isEarly ? 'chevron-up' : 'chevron-down'} size={12} className="mr-0.5 inline-block align-middle" /> {startDisplay} {ev.title}
                    </strong>
                  </span>
                  <PatternOutlineOverlay pattern={ev.pattern} />
                </Card>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function getStartMinuteBadge(start?: string): string | null {
  const mins = parseTimeMinutes(start);
  if (mins === null) return null;
  const m = mins % 60;
  return m === 0 || m === 30 ? null : `:${String(m).padStart(2, '0')}`;
}

function resolveOwnerDotColors(ev: FamilyDayEvent, members?: FamilyMember[]): string[] {
  const ownerCount = Math.max(ev.owners?.length ?? 0, ev.initials?.length ?? 0, ev.colors?.length ?? 0);
  if (ownerCount <= 1) return [];
  if (ev.colors && ev.colors.length > 1) return ev.colors;
  const fallback = ev.color ?? '';
  if (ev.owners && ev.owners.length > 1) {
    return ev.owners.map((name) => members?.find((m) => m.name === name)?.color ?? fallback);
  }
  if (ev.initials && ev.initials.length > 1) {
    return ev.initials.map((initial) => members?.find((m) => m.initial === initial)?.color ?? fallback);
  }
  return [];
}

export function CalendarTimelineAxis({ weekVM, timeFormat }: { weekVM?: FamilyViewModel | undefined; timeFormat?: string | undefined }) {
  const is12h = (timeFormat ?? weekVM?.time_format)?.toLowerCase() === '12h';
  const fmt = (label: string) => (is12h ? formatCompactTimeLabel(label, '12h') : label);
  return (
    <div className="cf-timeline-axis row-start-1 row-span-2 col-start-1 grid grid-rows-subgrid w-7 py-0.5 shrink-0 select-none">
      <div className="cf-timeline-spacer" />
      <div className="cf-timeline-markers relative min-h-0 mt-1">
        {weekVM?.timeline_markers && weekVM.timeline_markers.length > 0 ? (
          weekVM.timeline_markers.map((marker: TimelineMarker, idx: number) => {
            const alignClass = marker.is_start ? 'translate-y-0' : marker.is_end ? '-translate-y-full' : '-translate-y-1/2';
            return (
              <span
                key={idx}
                className={`absolute right-0.5 ${alignClass} whitespace-nowrap pointer-events-none`}
                style={{ top: `${marker.top_pct}%` }}
              >
                <Text
                  as="span"
                  size="xs"
                  weight="bold"
                  tone="muted"
                  mono
                  tabular
                  className="cf-hour-marker"
                >
                  {fmt(marker.label)}
                </Text>
              </span>
            );
          })
        ) : (
          <div className="h-full flex flex-col justify-between text-right pr-0.5">
            {weekVM?.hour_markers?.map((marker, idx) => <Text as="span" key={idx} size="xs" weight="bold" tone="muted" mono tabular className="cf-hour-marker">{fmt(marker)}</Text>)}
          </div>
        )}
      </div>
    </div>
  );
}

export interface CalendarDayEventCardProps {
  ev: FamilyDayEvent;
  dayDate: string;
  members?: FamilyMember[] | undefined;
  inferredTimeFormat?: string | undefined;
  onOpenModal: (ev: FamilyEvent, startDate?: string, endDate?: string) => void;
  eventFlair?: boolean;
  nextEventGapPct?: number | null;
}

export function CalendarDayEventCard({ ev, dayDate, members, inferredTimeFormat, onOpenModal, eventFlair = true, nextEventGapPct = null }: CalendarDayEventCardProps) {
  const startDisplay = formatEventTime(ev.start, inferredTimeFormat) || ev.start;
  const endDisplay = formatEventTime(ev.end, inferredTimeFormat) || ev.end;
  const minuteBadge = getStartMinuteBadge(ev.start);
  const ownerDotColors = resolveOwnerDotColors(ev, members);
  const hasOwnerDots = ownerDotColors.length > 1;
  const flair = eventFlair ? detectEventFlair(ev.title) : null;
  const posStyle: CSSProperties = {
    top: `${ev.top_pct}%`, height: `${ev.height_pct}%`, minHeight: nextEventGapPct !== null ? `max(1.25rem, min(2.25rem, ${nextEventGapPct}%))` : '2.25rem',
    left: `calc(${ev.left_pct}% + 1px)`, width: `calc(${ev.width_pct}% - 2px)`,
  };
  const cardStyle: Record<string, string> = {};
  if (ev.color) cardStyle['--cf-event-color'] = ev.color;
  if (ev.text_color) cardStyle['--cf-event-fg'] = ev.text_color;
  const toneClass = ev.color ? TINTED_EVENT_CLASS : (ev.text_color ? 'cf-event-fg' : '');
  const multiOwnerSurfaceClass = hasOwnerDots ? (ev.color ? ' cf-event-multi-owner-surface' : ' pl-1') : '';
  return (
    <div className="absolute box-border hover:z-[var(--ae-z-sticky)] active:z-[var(--ae-z-sticky)]" style={posStyle}>
      <Card
        interactive variant="recessed" padding="none"
        className={`cf-day-event cf-event-clickable${hasOwnerDots ? ' cf-event-multi-owner' : ''}${flair ? ` cf-flair-${flair}` : ''}${eventPatternClass(ev.pattern)} size-full touch-manipulation`}
        data-event-id={ev.id} data-event-title={ev.title} data-event-start={ev.start}
        data-event-end={ev.end} data-event-location={ev.location} data-event-description={ev.description} data-flair={flair || undefined}
        style={Object.keys(cardStyle).length > 0 ? cardStyle : undefined}
        render={<button type="button" title={`${startDisplay}–${endDisplay}: ${ev.title}${ev.location ? ` (${ev.location})` : ''}`} aria-label={`${ev.title}, ${startDisplay} to ${endDisplay}${ev.location ? `, ${ev.location}` : ''}`} onClick={() => { onOpenModal(ev, dayDate); }} />}
      >
        <span className={`relative flex size-full flex-wrap content-start gap-x-4 box-border${toneClass ? ` ${toneClass}` : ''}${multiOwnerSurfaceClass}`}>
          {hasOwnerDots ? (
            <span className="cf-event-owner-bar pointer-events-none absolute inset-y-0 left-0 flex w-1 flex-col gap-px overflow-hidden rounded-l-md bg-surface" aria-hidden="true">
              {ownerDotColors.map((color, idx) => (
                <span key={idx} className="cf-event-owner-segment flex-1" style={color ? ({ '--cf-owner-color': color } as CSSProperties) : undefined} />
              ))}
            </span>
          ) : null}
          <strong className="cf-event-title block overflow-hidden whitespace-normal [overflow-wrap:break-word] break-words leading-tight flex-none w-full box-border min-w-0 py-0.5 pl-1 pr-0.5 text-xs font-bold">
            {minuteBadge ? <span className="cf-event-min-badge font-mono tabular-nums mr-0.5">{minuteBadge}</span> : null}
            {ev.title}
          </strong>
          {ev.location ? <small className="cf-event-location block flex-none w-full box-border pl-1 pr-0.5 text-xs truncate">{ev.location}</small> : null}
          <PatternOutlineOverlay pattern={ev.pattern} />
          {flair && renderEventFlairWatermark(flair)}
        </span>
      </Card>
    </div>
  );
}

export function isMealieImageSource(src?: string): boolean {
  if (!src) return false;
  const s = src.trim();
  return s.startsWith('/hearth-api/mealie/image/') || s.includes('/api/media/recipes/') || s.startsWith('data:image/');
}

export function resolveMealieEventImage(ev: FamilyEvent): string | undefined {
  const imgUrl = ev.image_url?.trim();
  if (isMealieImageSource(imgUrl)) return imgUrl;
  const loc = ev.location?.trim();
  return isMealieImageSource(loc) ? loc : undefined;
}

function CalendarDayMealBar({ meals, dayDate, onOpenModal }: { meals?: FamilyEvent[] | undefined; dayDate: string; onOpenModal: (ev: FamilyEvent, startDate?: string, endDate?: string) => void; }) {
  if (!meals || meals.length === 0) return null;
  return (
    <div className="cf-day-meal-bar cf-day-meal-col flex flex-col gap-1 min-w-0 shrink-0" data-date={dayDate}>
      {meals.map((ev) => {
        const imgSrc = resolveMealieEventImage(ev);
        const hasImg = Boolean(imgSrc);
        const cleanTitle = stripMealiePrefix(ev.title);
        return (
          <div key={ev.id} className="min-h-32 h-32 flex flex-col">
            <Card
              interactive padding="none"
              className={`cf-event cf-mealie-bar cf-mealie-card cf-event-clickable${eventPatternClass(ev.pattern)} relative h-full justify-between touch-manipulation`}
              data-event-id={ev.id} data-event-title={ev.title} data-event-allday="true"
              data-event-location={ev.location} data-event-image-url={imgSrc}
              data-event-description={ev.description} data-mealie-decorated="true"
              render={<button type="button" title={ev.title} aria-label={`Dinner: ${cleanTitle}`} onClick={() => { onOpenModal(ev, dayDate); }} />}
            >
              {imgSrc && <img src={imgSrc} alt="" className="cf-mealie-photo absolute inset-0 size-full object-cover block z-0" />}
              <span className="absolute top-1.5 left-1.5 z-[var(--ae-z-sticky)] pointer-events-none">
                <Badge tone={hasImg ? 'media' : 'accent'} className="cf-mealie-pill">Dinner</Badge>
              </span>
              <span className={`${hasImg ? 'cf-mealie-scrim bg-linear-to-t from-media-scrim to-transparent ' : ''}absolute inset-x-0 bottom-0 px-2 pt-5 pb-2 flex items-end pointer-events-none`}>
                <Text as="span" size="xs" weight="bold" tone={hasImg ? 'media' : 'default'} className="cf-mealie-title line-clamp-3 break-words">{cleanTitle}</Text>
              </span>
              <PatternOutlineOverlay pattern={ev.pattern} />
            </Card>
          </div>
        );
      })}
    </div>
  );
}

export function CalendarWeekMealRow({ daysToRender, marginLeftClass, onOpenModal }: { daysToRender: FamilyDay[]; marginLeftClass?: string | undefined; onOpenModal: (ev: FamilyEvent, startDate?: string, endDate?: string) => void; }) {
  if (!daysToRender.some((d) => d.meals && d.meals.length > 0)) return null;
  return (
    <div
      className={`cf-week-meal-row${marginLeftClass ? ` ${marginLeftClass}` : ''} grid gap-x-0.5 gap-y-1 pt-1.5 mt-1.5 border-t border-dashed border-border shrink-0`}
      style={{ gridTemplateColumns: `repeat(${daysToRender.length}, minmax(0, 1fr))` }}
    >
      {daysToRender.map((day) => (
        <div key={day.date} className="cf-week-meal-cell flex flex-col gap-1 min-w-0" data-date={day.date}>
          <CalendarDayMealBar meals={day.meals} dayDate={day.date} onOpenModal={onOpenModal} />
        </div>
      ))}
    </div>
  );
}
