import type { CSSProperties, ReactElement } from 'react';
import { formatCompactTimeLabel, formatEventTime, parseTimeMinutes, stripMealiePrefix } from './dateUtils';
import type { FamilyDay, FamilyDayEvent, FamilyEvent, FamilyMember, FamilySpanEvent, FamilyViewModel, TimelineMarker, ViewMode } from './types';

function handleBandEventKeyDown(e: React.KeyboardEvent, action: () => void) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    action();
  }
}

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

const PATTERN_DOTS_CLASS = 'bg-[radial-gradient(rgb(var(--ae-dark-ink-rgb)/0.25)_1.5px,rgb(var(--ae-dark-ink-rgb)/0)_1.5px)] bg-[length:6px_6px]';
const PATTERN_OUTLINE_CLASS = 'border-2 border-dashed border-[rgb(var(--ae-dark-ink-rgb)/0.7)] shadow-[inset_0_0_0_1px_rgb(var(--ae-dark-canvas-rgb)/0.4)]';
// --ae-light-ink (#2a2338) is defined unconditionally on :root in @azylman/aerial-ui/tokens.css
// (loaded via src/index.css -> @azylman/aerial-ui/theme.css), whereas --ae-ink defaults to dark ink on :root.
const TINTED_EVENT_CLASS =
  'bg-[color-mix(in_srgb,var(--cf-event-color)_14%,transparent)] dark:bg-[color-mix(in_srgb,var(--cf-event-color)_24%,transparent)] border-0 border-l-[3.5px] border-l-[var(--cf-event-color)] rounded-lg shadow-none text-[color-mix(in_srgb,var(--cf-event-color)_52%,var(--ae-light-ink))] dark:text-[color-mix(in_srgb,var(--cf-event-color)_36%,white)]';

function eventPatternClass(pattern?: string): string {
  if (!pattern) return '';
  const extra = pattern === 'dots' ? ` ${PATTERN_DOTS_CLASS}` : pattern === 'outline' ? ` ${PATTERN_OUTLINE_CLASS}` : '';
  return ` cf-pattern-${pattern}${extra}`;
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

export function renderEventFlairWatermark(flair: EventFlair, isAllDay = false): ReactElement | null {
  const inner = (() => {
    switch (flair) {
      case 'birthday':
      case 'party':
        return (<><path d="M9 14c-2.76 0-5-2.69-5-6a5 5 0 0 1 10 0c0 3.31-2.24 6-5 6Z" fill="currentColor" fillOpacity="0.25" /><path d="m8 14-1 2h2l-1-2" /><path d="M8 16c-.5 2-2 3-1 5" /><path d="M15 12c2.21 0 4-2.24 4-5a4 4 0 0 0-8 0" strokeDasharray="2 2" /></>);
      case 'dentist':
        return <path d="M7 3C4.5 3 3 5 3 7.5c0 3 1.5 6 2 9.5.5 3 2 4.5 3.5 4.5 1 0 1.5-1 2-3 .5-2 1.5-2 2-2s1.5 0 2 2c.5 2 1 3 2 3 1.5 0 3-1.5 3.5-4.5.5-3.5 2-6.5 2-9.5C22 5 20.5 3 18 3c-2 0-3.5 1.5-5.5 1.5S9 3 7 3Z" fill="currentColor" fillOpacity="0.25" />;
      case 'movie':
        return (<><path d="M7 10h10l-1.5 11h-7L7 10Z" fill="currentColor" fillOpacity="0.25" /><path d="M10 10v11M14 10v11" /><path d="M6 10c-.8-1.5.5-3.5 2-3.5 1 0 1.5.5 2 1 .5-.5 1-1 2-1s1.5.5 2 1c.5-.5 1-1 2-1 1.5 0 2.8 2 2 3.5" /></>);
      case 'flight':
        return <path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 20.5 3c-1-1-3-.5-4.5 1L12.5 7.5 4.3 5.7c-.7-.1-1.3.3-1.4 1-.1.5.2 1 .6 1.3l6 4.5-3 3-2.5-.5c-.4-.1-.8.1-1 .4-.3.4-.2.9.2 1.2l2.5 1.8 1.8 2.5c.3.4.8.5 1.2.2.3-.2.5-.6.4-1l-.5-2.5 3-3 4.5 6c.3.4.8.7 1.3.6.7-.1 1.1-.7 1-1.4l-1.7-8.2Z" fill="currentColor" fillOpacity="0.25" />;
      case 'sports':
        return (<><circle cx="12" cy="12" r="9" fill="currentColor" fillOpacity="0.25" /><path d="m12 7 3.5 2.5v4L12 16l-3.5-2.5v-4L12 7Z" /><path d="M12 7V3M15.5 9.5l3.5-2M15.5 13.5l3.5 2M12 16v4M8.5 13.5l-3.5 2M8.5 9.5l-3.5-2" /></>);
      case 'holiday':
        return <path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z" fill="currentColor" fillOpacity="0.25" />;
      default:
        return null;
    }
  })();
  if (!inner) return null;
  const posClass = isAllDay ? 'right-1 bottom-1/2 translate-y-1/2 opacity-25' : 'right-0.5 bottom-0.5 opacity-[0.09]';
  return (
    <span className={`cf-event-flair-watermark absolute ${posClass} pointer-events-none flex items-center justify-center z-0 select-none [&_svg]:block`} aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{inner}</svg>
    </span>
  );
}

function MealiePillContent({ location, title }: { location?: string | undefined; title?: string }) {
  return (
    <>
      <img src={location} alt="" className="w-[26px] h-[26px] rounded-sm object-cover shrink-0 shadow-sm" />
      <svg className="cf-mealie-icon shrink-0" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2" /><path d="M7 2v20" /><path d="M21 15V2v0a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7" /></svg>
      <span className="overflow-hidden text-ellipsis whitespace-nowrap font-extrabold">{stripMealiePrefix(title)}</span>
    </>
  );
}

export interface CalendarAllDayBandProps {
  activeView: ViewMode; weekVM?: FamilyViewModel | undefined; daysToRender: FamilyDay[];
  visibleAllDayEvents: FamilySpanEvent[]; currentDateISO: string; marginLeftClass?: string | undefined;
  onOpenModal: (ev: FamilyEvent, startDate?: string, endDate?: string) => void; eventFlair?: boolean;
}

function buildEventTone(
  ev: FamilyEvent,
  isMealie: boolean,
  gridColumn?: string,
): { style: CSSProperties | undefined; toneClass: string } {
  const vars: Record<string, string> = {};
  if (gridColumn) vars.gridColumn = gridColumn;
  if (ev.color) vars['--cf-event-color'] = ev.color;
  if (ev.text_color) vars['--cf-event-fg'] = ev.text_color;
  const toneClass = ev.color && !isMealie
    ? TINTED_EVENT_CLASS
    : `${ev.color ? 'bg-[var(--cf-event-color)]' : ''}${ev.text_color ? ' text-[var(--cf-event-fg)]' : ''}`;
  return { style: Object.keys(vars).length > 0 ? vars : undefined, toneClass };
}

export function CalendarAllDayBand({
  activeView, weekVM, daysToRender, visibleAllDayEvents, currentDateISO, marginLeftClass, onOpenModal, eventFlair = true,
}: CalendarAllDayBandProps) {
  const ml = marginLeftClass ? ` ${marginLeftClass}` : '';
  if (visibleAllDayEvents.length > 0) {
    return (
      <div
        className={`cf-allday-band cf-week-allday-grid${ml} grid grid-cols-[repeat(var(--cf-cols),minmax(0,1fr))] grid-flow-dense gap-[3px] pb-1.5 mb-1.5 border-b border-dashed border-ink/10 dark:border-border`}
        style={{ '--cf-cols': daysToRender.length } as CSSProperties}
      >
        {visibleAllDayEvents.map((ev) => {
          const mealieImg = resolveMealieEventImage(ev);
          const isMealie = Boolean(mealieImg);
          const flair = eventFlair && !isMealie ? detectEventFlair(ev.title) : null;
          const spanStartDay = activeView === 'day'
            ? daysToRender[0]?.date || ev.start || currentDateISO
            : daysToRender[ev.start_col - 1]?.date || weekVM?.days?.[ev.start_col - 1]?.date || ev.start || daysToRender[0]?.date || currentDateISO;
          const spanEndDay = ev.col_span > 1
            ? daysToRender[Math.min(daysToRender.length - 1, ev.start_col + ev.col_span - 2)]?.date || weekVM?.days?.[Math.min(weekVM.days.length - 1, ev.start_col + ev.col_span - 2)]?.date || ev.end
            : ev.end;
          const { style, toneClass } = buildEventTone(
            ev,
            isMealie,
            activeView === 'day' ? '1 / span 1' : `${ev.start_col} / span ${ev.col_span}`,
          );
          return (
            <div
              key={ev.id}
              className={`cf-event cf-allday cf-event-clickable${flair ? ` cf-flair-${flair}` : ''}${eventPatternClass(ev.pattern)} relative text-[0.68rem] font-bold rounded-md px-1.5 py-[3px] overflow-hidden text-ellipsis whitespace-nowrap cursor-pointer touch-manipulation active:brightness-125 ${isMealie ? 'flex items-center gap-1.5' : ''} ${toneClass}`}
              role="button" tabIndex={0} aria-label={`${ev.title} (All Day)`}
              data-event-id={ev.id} data-event-title={ev.title} data-event-allday="true"
              data-event-location={ev.location} data-event-description={ev.description}
              data-mealie-decorated={isMealie ? 'true' : undefined} data-flair={flair || undefined}
              onClick={() => { onOpenModal(ev, spanStartDay, spanEndDay); }}
              onKeyDown={(e) => { handleBandEventKeyDown(e, () => { onOpenModal(ev, spanStartDay, spanEndDay); }); }}
              style={style}
            >
              {isMealie ? <MealiePillContent location={mealieImg} title={ev.title} /> : stripMealiePrefix(ev.title)}
              {flair && renderEventFlairWatermark(flair, true)}
            </div>
          );
        })}
      </div>
    );
  }

  if (daysToRender.some((d) => d.all_day && d.all_day.length > 0)) {
    return (
      <div
        className={`cf-allday-band cf-week-allday-grid${ml} grid grid-cols-[repeat(var(--cf-cols),minmax(0,1fr))] gap-[3px] pb-1.5 mb-1.5 border-b border-dashed border-ink/10 dark:border-border`}
        style={{ '--cf-cols': daysToRender.length } as CSSProperties}
      >
        {daysToRender.map((day) => (
          <div key={day.date} className="cf-day-allday-col flex flex-col gap-0.5">
            {day.all_day?.map((ev) => {
              const mealieImg = resolveMealieEventImage(ev);
              const isMealie = Boolean(mealieImg);
              const flair = eventFlair && !isMealie ? detectEventFlair(ev.title) : null;
              const { style, toneClass } = buildEventTone(ev, isMealie);
              return (
                <div key={ev.id} className="cf-edge-band cf-allday-band-local flex flex-col gap-0.5 px-1 py-0.5 bg-ink/[0.05] rounded-md border border-dashed border-ink/[0.12] shrink-0">
                  <div
                    className={`cf-event cf-allday cf-event-clickable${flair ? ` cf-flair-${flair}` : ''}${eventPatternClass(ev.pattern)} relative text-[0.65rem] font-bold rounded px-1 py-0.5 cursor-pointer touch-manipulation overflow-hidden text-ellipsis whitespace-nowrap active:brightness-125 ${isMealie ? 'flex items-center gap-1.5' : ''} ${toneClass}`}
                    role="button" tabIndex={0} title={ev.title} aria-label={`${ev.title} (All Day)`}
                    data-event-id={ev.id} data-event-title={ev.title} data-event-allday="true"
                    data-event-location={ev.location} data-event-description={ev.description}
                    data-mealie-decorated={isMealie ? 'true' : undefined} data-flair={flair || undefined}
                    onClick={() => { onOpenModal(ev, day.date); }}
                    onKeyDown={(e) => { handleBandEventKeyDown(e, () => { onOpenModal(ev, day.date); }); }}
                    style={style}
                  >
                    {isMealie ? <MealiePillContent location={mealieImg} title={ev.title} /> : stripMealiePrefix(ev.title)}
                    {flair && renderEventFlairWatermark(flair, true)}
                  </div>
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
    ? 'pb-1 mb-1 border-b border-dashed border-ink/10 dark:border-border'
    : 'pt-1 mt-1 border-t border-dashed border-ink/10 dark:border-border';
  return (
    <div
      className={`cf-edge-band ${isEarly ? 'cf-week-early-grid' : 'cf-week-late-grid'}${ml} grid grid-cols-[repeat(var(--cf-cols),minmax(0,1fr))] gap-[3px] ${edgeBorderClass}`}
      style={{ '--cf-cols': daysToRender.length } as CSSProperties}
    >
      {daysToRender.map((day) => (
        <div key={day.date} className={`${isEarly ? 'cf-day-early-col' : 'cf-day-late-col'} flex flex-col gap-0.5`}>
          {(isEarly ? day.early_events : day.late_events)?.map((ev) => {
            const startDisplay = formatEventTime(ev.start, inferredTimeFormat) || ev.start;
            const colorVars: Record<string, string> = {};
            if (ev.color) colorVars['--cf-event-bg'] = ev.color;
            if (ev.text_color) colorVars['--cf-event-fg'] = ev.text_color;
            return (
              <div key={ev.id} className={`cf-edge-band ${isEarly ? 'cf-early-band' : 'cf-late-band'} flex flex-col gap-0.5 px-1 py-0.5 bg-ink/[0.05] rounded-md border border-dashed border-ink/[0.12] shrink-0`}>
                <div
                  className={`cf-edge-event cf-event-clickable${eventPatternClass(ev.pattern)} text-[0.60rem] font-bold px-1 py-0.5 rounded overflow-hidden text-ellipsis whitespace-nowrap cursor-pointer touch-manipulation active:brightness-125${ev.color ? ' bg-[var(--cf-event-bg)]' : ''}${ev.text_color ? ' text-[var(--cf-event-fg)]' : ''}`}
                  role="button" tabIndex={0}
                  title={`${isEarly ? 'Early event' : 'Late event'}: ${startDisplay} ${ev.title}${ev.location ? ` (${ev.location})` : ''}`}
                  aria-label={`${isEarly ? 'Early event' : 'Late event'}: ${ev.title} at ${startDisplay}`}
                  data-event-id={ev.id} data-event-title={ev.title} data-event-start={ev.start}
                  data-event-end={ev.end} data-event-location={ev.location} data-event-description={ev.description}
                  onClick={() => { onOpenModal(ev, day.date); }}
                  onKeyDown={(e) => { handleBandEventKeyDown(e, () => { onOpenModal(ev, day.date); }); }}
                  style={Object.keys(colorVars).length > 0 ? colorVars : undefined}
                >{isEarly ? '▲' : '▼'} {startDisplay} {ev.title}</div>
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
  const fallback = ev.color ?? 'var(--ae-accent)';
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
    <div className={`cf-timeline-axis ${is12h ? 'w-7' : 'w-[38px]'} flex flex-col shrink-0 select-none`}>
      <div className="cf-timeline-spacer h-[54px] shrink-0" />
      <div className={`cf-timeline-markers flex-1 relative min-h-0 mb-1 font-mono tabular-nums ${is12h ? 'text-[0.58rem]' : 'text-[0.54rem]'} font-bold text-ink-muted`}>
        {weekVM?.timeline_markers && weekVM.timeline_markers.length > 0 ? (
          weekVM.timeline_markers.map((marker: TimelineMarker, idx: number) => {
            const alignClass = marker.is_start ? 'translate-y-0' : marker.is_end ? '-translate-y-full' : '-translate-y-1/2';
            return (
              <span key={idx} className={`cf-hour-marker absolute right-[3px] ${alignClass} leading-none whitespace-nowrap pointer-events-none text-ink-muted`} style={{ top: `${marker.top_pct}%` }}>{fmt(marker.label)}</span>
            );
          })
        ) : (
          <div className="h-full flex flex-col justify-between text-right pr-[3px]">
            {weekVM?.hour_markers?.map((marker, idx) => <span key={idx} className="cf-hour-marker leading-none text-ink-muted">{fmt(marker)}</span>)}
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
}

export function CalendarDayEventCard({ ev, dayDate, members, inferredTimeFormat, onOpenModal, eventFlair = true }: CalendarDayEventCardProps) {
  const startDisplay = formatEventTime(ev.start, inferredTimeFormat) || ev.start;
  const endDisplay = formatEventTime(ev.end, inferredTimeFormat) || ev.end;
  const minuteBadge = getStartMinuteBadge(ev.start);
  const ownerDotColors = resolveOwnerDotColors(ev, members);
  const hasOwnerDots = ownerDotColors.length > 1;
  const flair = eventFlair ? detectEventFlair(ev.title) : null;
  const cardStyle: Record<string, string> = {
    top: `${ev.top_pct}%`,
    height: `${ev.height_pct}%`,
    left: `calc(${ev.left_pct}% + 1px)`,
    width: `calc(${ev.width_pct}% - 2px)`,
  };
  if (ev.color) cardStyle['--cf-event-color'] = ev.color;
  if (ev.text_color) cardStyle['--cf-event-fg'] = ev.text_color;
  const titleStyle = hasOwnerDots ? ({ '--cf-pr': `${ownerDotColors.length * 8 + 2}px` } as CSSProperties) : undefined;
  const toneClass = ev.color ? TINTED_EVENT_CLASS : `border border-[rgb(var(--ae-dark-canvas-rgb)/0.12)] shadow-sm${ev.text_color ? ' text-[var(--cf-event-fg)]' : ''}`;
  return (
    <div
      className={`cf-day-event cf-event-clickable${hasOwnerDots ? ' cf-event-multi-owner' : ''}${flair ? ` cf-flair-${flair}` : ''}${eventPatternClass(ev.pattern)} absolute min-h-5 py-0.5 pl-[5px] pr-[3px] rounded-md overflow-hidden flex flex-wrap content-start gap-x-4 box-border cursor-pointer touch-manipulation hover:z-20 hover:brightness-115 active:z-20 active:brightness-125 ${toneClass}`}
      role="button" tabIndex={0}
      title={`${startDisplay}–${endDisplay}: ${ev.title}${ev.location ? ` (${ev.location})` : ''}`}
      aria-label={`${ev.title}, ${startDisplay} to ${endDisplay}${ev.location ? `, ${ev.location}` : ''}`}
      data-event-id={ev.id} data-event-title={ev.title} data-event-start={ev.start}
      data-event-end={ev.end} data-event-location={ev.location} data-event-description={ev.description} data-flair={flair || undefined}
      onClick={() => { onOpenModal(ev, dayDate); }}
      onKeyDown={(e) => { handleBandEventKeyDown(e, () => { onOpenModal(ev, dayDate); }); }}
      style={cardStyle}
    >
      {hasOwnerDots ? (
        <span className="cf-event-owner-dots absolute top-[3px] right-[3px] inline-flex items-center gap-0.5 pointer-events-none z-[2]" aria-hidden="true">
          {ownerDotColors.map((color, idx) => (
            <span key={idx} className="cf-event-owner-dot w-1.5 h-1.5 rounded-full shrink-0 bg-[var(--cf-dot-color)] shadow-[0_0_0_0.5px_color-mix(in_srgb,white_75%,transparent)]" style={{ '--cf-dot-color': color } as CSSProperties} />
          ))}
        </span>
      ) : null}
      <div className={`cf-event-title overflow-hidden whitespace-normal [overflow-wrap:break-word] break-words leading-[1.15] flex-none w-full box-border min-w-0 text-[0.65rem] font-bold${hasOwnerDots ? ' pr-[var(--cf-pr)]' : ''}`} style={titleStyle}>
        {minuteBadge ? <span className="cf-event-min-badge font-mono tabular-nums text-[0.56rem] font-bold opacity-[0.82] mr-0.5">{minuteBadge}</span> : null}
        {ev.title}
      </div>
      {ev.location ? <div className="cf-event-location flex-none w-full box-border text-[0.55rem] opacity-90 overflow-hidden text-ellipsis whitespace-nowrap">{ev.location}</div> : null}
      {flair && renderEventFlairWatermark(flair)}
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
        const cleanTitle = stripMealiePrefix(ev.title);
        return (
          <div
            key={ev.id}
            className={`cf-event cf-mealie-bar cf-mealie-card cf-event-clickable${eventPatternClass(ev.pattern)} relative min-h-[128px] h-[128px] rounded-lg overflow-hidden flex flex-col justify-between bg-warn text-accent-fg cursor-pointer touch-manipulation shadow-sm active:brightness-125`}
            role="button" tabIndex={0} title={ev.title} aria-label={ev.title}
            data-event-id={ev.id} data-event-title={ev.title} data-event-allday="true"
            data-event-location={ev.location} data-event-image-url={imgSrc}
            data-event-description={ev.description} data-mealie-decorated="true"
            onClick={() => { onOpenModal(ev, dayDate); }}
            onKeyDown={(e) => { handleBandEventKeyDown(e, () => { onOpenModal(ev, dayDate); }); }}
          >
            {imgSrc && <img src={imgSrc} alt="" className="cf-mealie-photo absolute inset-0 w-full h-full object-cover block z-0" />}
            <span className="cf-mealie-pill absolute top-1.5 left-1.5 z-[2] px-[7px] py-0.5 rounded-full text-[0.56rem] font-extrabold tracking-[0.02em] text-white bg-[rgb(var(--ae-dark-canvas-rgb)/0.5)] backdrop-blur-[6px] leading-[1.2] pointer-events-none">🍽️ Dinner</span>
            <div className="cf-mealie-scrim absolute inset-x-0 bottom-0 z-[1] px-2 pt-5 pb-[7px] bg-gradient-to-t from-black/90 via-black/60 via-55% to-transparent flex items-end pointer-events-none">
              <span className="cf-mealie-title line-clamp-3 text-[0.70rem] font-extrabold leading-[1.2] text-white break-words drop-shadow-sm">{cleanTitle}</span>
            </div>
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
      className={`cf-week-meal-row${marginLeftClass ? ` ${marginLeftClass}` : ''} grid grid-cols-[repeat(var(--cf-cols),minmax(0,1fr))] gap-[3px] pt-1.5 mt-1.5 border-t border-dashed border-ink/[0.12] dark:border-border shrink-0`}
      style={{ '--cf-cols': daysToRender.length } as CSSProperties}
    >
      {daysToRender.map((day) => (
        <div key={day.date} className="cf-week-meal-cell flex flex-col gap-1 min-w-0" data-date={day.date}>
          <CalendarDayMealBar meals={day.meals} dayDate={day.date} onOpenModal={onOpenModal} />
        </div>
      ))}
    </div>
  );
}
