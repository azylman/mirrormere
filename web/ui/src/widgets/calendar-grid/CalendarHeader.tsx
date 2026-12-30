import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { StatusDot } from '@azylman/aerial-ui/status-dot';
import type { FamilyMember, ViewMode } from './types';

export interface CalendarHeaderProps {
  customTitle: string;
  activeView: ViewMode;
  pageOffset: number;
  rangeLabelWeek: string;
  rangeLabel5Day?: string;
  rangeLabelMonth: string;
  rangeLabelDay: string;
  syncMessage: string | null;
  members: FamilyMember[];
  selectedMember?: string | null;
  onSelectMember?: (name: string) => void;
  onPrev: () => void;
  onNext: () => void;
  onResetDate: () => void;
  onViewSwitch: (view: ViewMode) => void;
}

const NAV_BTN_CLASS =
  'cf-nav-btn bg-transparent border-0 text-ink-muted cursor-pointer min-w-0 min-h-0 w-[22px] h-[22px] p-0 leading-none rounded-full inline-flex items-center justify-center touch-manipulation select-none transition-[color,background-color,transform] duration-150 ease-out hover:text-ink hover:bg-ink/[0.08] active:text-ink active:bg-ink/[0.08] active:scale-[0.92] [&_svg]:block';

const VIEW_BTN_BASE =
  'cf-view-btn bg-transparent border-0 text-ink/[0.72] text-[0.72rem] font-medium min-w-0 min-h-8 px-[13px] py-1 rounded-full cursor-pointer touch-manipulation select-none whitespace-nowrap transition-[background-color,color,box-shadow] duration-150 ease-out hover:text-ink dark:text-ink/[0.65] dark:hover:text-ink';

const VIEW_BTN_ACTIVE =
  'active bg-white text-ink font-semibold shadow-sm dark:bg-white/[0.18] dark:text-white dark:font-semibold dark:shadow-glass-sm';

const VIEW_TABS: readonly { view: ViewMode; label: string }[] = [
  { view: '5day', label: '5-Day' },
  { view: 'week', label: 'Week' },
  { view: 'month', label: 'Month' },
];

export function CalendarHeader({
  customTitle,
  activeView,
  pageOffset,
  rangeLabelWeek,
  rangeLabel5Day,
  rangeLabelMonth,
  rangeLabelDay,
  syncMessage,
  members,
  selectedMember,
  onSelectMember,
  onPrev,
  onNext,
  onResetDate,
  onViewSwitch,
}: CalendarHeaderProps) {
  const activeTabIndex = VIEW_TABS.findIndex((tab) => tab.view === activeView);
  const rovingIndex = activeTabIndex >= 0 ? activeTabIndex : 0;

  const handleTabKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const currentIndex = tabs.indexOf(e.target as HTMLButtonElement);
    if (currentIndex === -1 || tabs.length === 0) return;

    let nextIndex = -1;
    if (e.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') nextIndex = 0;
    else if (e.key === 'End') nextIndex = tabs.length - 1;
    if (nextIndex === -1) return;

    e.preventDefault();
    const nextTab = VIEW_TABS[nextIndex];
    if (nextTab) {
      onViewSwitch(nextTab.view);
      tabs[nextIndex]?.focus();
    }
  };

  return (
    <div className="cf-header flex items-center justify-between w-full pb-2 mb-2 border-b border-ink/[0.08] dark:border-border">
      <div className="cf-header-left flex items-center gap-3 min-w-0">
        <div className="cf-title-badge bg-transparent border-0 shadow-none w-auto h-auto p-0 rounded-lg text-accent flex items-center justify-center shrink-0">
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
            <line x1="16" y1="2" x2="16" y2="6" />
            <line x1="8" y1="2" x2="8" y2="6" />
            <line x1="3" y1="10" x2="21" y2="10" />
          </svg>
        </div>

        <h2 className="cf-title m-0 text-[1.12rem] font-[650] tracking-[-0.025em] text-ink leading-none shrink-0">
          {customTitle}
        </h2>

        <div className="cf-date-row cf-date-pill inline-flex items-center gap-0.5 bg-ink/[0.04] border border-ink/[0.08] dark:border-border rounded-full px-1 py-0.5 shrink-0">
          <button
            type="button"
            className={`${NAV_BTN_CLASS} cf-prev-btn`}
            aria-label="Previous date range"
            title="Previous"
            onClick={onPrev}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
          <div className="cf-subtitle flex items-center px-1.5 text-[0.80rem] font-bold text-ink whitespace-nowrap">
            <span
              className={`cf-range-label cf-label-5day font-bold${
                activeView === '5day' ? '' : ' hidden'
              }`}
            >
              {rangeLabel5Day ?? rangeLabelWeek}
            </span>
            <span
              className={`cf-range-label cf-label-week font-bold${
                activeView === 'week' ? '' : ' hidden'
              }`}
            >
              {rangeLabelWeek}
            </span>
            <span
              className={`cf-range-label cf-label-month font-bold${
                activeView === 'month' ? '' : ' hidden'
              }`}
            >
              {rangeLabelMonth}
            </span>
            <span
              className={`cf-range-label cf-label-day font-bold${
                activeView === 'day' ? '' : ' hidden'
              }`}
            >
              {rangeLabelDay}
            </span>
          </div>
          <button
            type="button"
            className={`${NAV_BTN_CLASS} cf-next-btn`}
            aria-label="Next date range"
            title="Next"
            onClick={onNext}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
          <button
            type="button"
            className={`cf-today-badge relative ml-1 min-w-0 min-h-0 text-[0.62rem] font-extrabold px-[7px] py-0.5 rounded-full bg-accent-solid text-accent-fg cursor-pointer border-0 touch-manipulation select-none tracking-[0.04em] transition-[transform,filter] duration-150 ease-out active:scale-95 active:brightness-110 before:content-[''] before:absolute before:top-1/2 before:left-1/2 before:w-full before:h-full before:min-w-12 before:min-h-12 before:-translate-x-1/2 before:-translate-y-1/2${
              pageOffset !== 0 ? '' : ' hidden'
            }`}
            title="Return to today"
            onClick={onResetDate}
          >
            TODAY
          </button>
        </div>

        {syncMessage && (
          <span
            className="cf-sync-indicator inline-flex items-center text-[0.65rem] font-bold px-1.5 py-px rounded-full bg-accent-soft border border-accent text-accent tracking-[0.02em]"
            role="status"
            aria-live="polite"
          >
            {syncMessage}
          </span>
        )}
      </div>

      <div className="cf-header-right flex items-center gap-3 shrink-0">
        {members.length > 0 && (
          <div className="cf-legend flex items-center gap-1.5 flex-wrap">
            {members.map((m, i) => {
              const isSelected = selectedMember === m.name;
              const isDimmed = Boolean(selectedMember && selectedMember !== m.name);
              const patternClass = m.pattern === 'dots'
                ? 'bg-[radial-gradient(rgb(var(--ae-dark-ink-rgb)/0.25)_1.5px,rgb(var(--ae-dark-ink-rgb)/0)_1.5px)] bg-[length:6px_6px]'
                : m.pattern === 'outline'
                ? 'border-2 border-dashed border-[rgb(var(--ae-dark-ink-rgb)/0.7)] shadow-[inset_0_0_0_1px_rgb(var(--ae-dark-canvas-rgb)/0.4)]'
                : '';
              return (
                <button
                  type="button"
                  key={m.name || i}
                  data-member={m.name}
                  aria-pressed={isSelected}
                  onClick={() => onSelectMember?.(m.name)}
                  className={`cf-member-chip cf-pattern-${m.pattern || 'solid'} ${patternClass} relative min-w-12 min-h-0 inline-flex items-center justify-center gap-[5px] bg-transparent border-0 shadow-none px-1 py-0.5 rounded-full cursor-pointer touch-manipulation before:content-[''] before:absolute before:top-1/2 before:left-1/2 before:w-full before:h-full before:min-w-12 before:min-h-12 before:-translate-x-1/2 before:-translate-y-1/2${
                    isSelected ? ' active' : ''
                  }${isDimmed ? ' dimmed opacity-45' : ' opacity-100'}`}
                  title={m.name}
                >
                  <StatusDot
                    className="cf-member-dot"
                    size="xs"
                    color={`var(--cf-member-${i}, ${m.color})`}
                  />
                  <span className="cf-member-name text-[0.70rem] font-bold text-ink leading-none">
                    {m.name}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <div
          className="cf-view-switcher inline-flex items-center bg-ink/[0.06] dark:bg-white/[0.08] rounded-full p-[3px] gap-0.5 border-0 shadow-none"
          role="tablist"
          aria-label="Calendar view"
          onKeyDown={handleTabKeyDown}
        >
          {VIEW_TABS.map(({ view, label }, idx) => (
            <button
              key={view}
              type="button"
              role="tab"
              aria-selected={activeView === view}
              tabIndex={rovingIndex === idx ? 0 : -1}
              className={`${VIEW_BTN_BASE}${activeView === view ? ` ${VIEW_BTN_ACTIVE}` : ''}`}
              data-view={view}
              onClick={() => {
                onViewSwitch(view);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
