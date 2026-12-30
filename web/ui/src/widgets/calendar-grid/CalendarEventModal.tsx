import './CalendarEventModal.css';
import type { CSSProperties, ReactElement } from 'react';
import { Dialog } from '@azylman/aerial-ui/dialog';
import {
  detectEventFlair,
  isMealieImageSource,
  resolveMealieEventImage,
  type EventFlair,
} from './CalendarWeekBands';
import { stripMealiePrefix } from './dateUtils';
import type { FamilyEvent } from './types';
import birthdayBanner from './assets/flair-birthday.svg';
import dentistBanner from './assets/flair-dentist.svg';
import movieBanner from './assets/flair-movie.svg';
import flightBanner from './assets/flair-flight.svg';
import sportsBanner from './assets/flair-sports.svg';
import holidayBanner from './assets/flair-holiday.svg';

export interface CalendarEventModalProps {
  event: FamilyEvent | null;
  dateLabel: string;
  onClose: () => void;
  eventFlair?: boolean;
}

const FLAIR_BANNER_META: Record<EventFlair, { src: string; gradientClass: string }> = {
  birthday: {
    src: birthdayBanner,
    gradientClass: 'bg-gradient-to-br from-pink-500 via-purple-500 to-indigo-500',
  },
  party: {
    src: birthdayBanner,
    gradientClass: 'bg-gradient-to-br from-pink-500 via-purple-500 to-indigo-500',
  },
  dentist: {
    src: dentistBanner,
    gradientClass: 'bg-gradient-to-br from-cyan-500 to-blue-500',
  },
  movie: {
    src: movieBanner,
    gradientClass: 'bg-gradient-to-br from-pink-900 via-purple-900 to-indigo-950',
  },
  flight: {
    src: flightBanner,
    gradientClass: 'bg-gradient-to-br from-sky-600 to-blue-800',
  },
  sports: {
    src: sportsBanner,
    gradientClass: 'bg-gradient-to-br from-green-700 to-emerald-700',
  },
  holiday: {
    src: holidayBanner,
    gradientClass: 'bg-gradient-to-br from-amber-700 via-amber-600 to-amber-500',
  },
};

function renderModalFlairBanner(flair: EventFlair): ReactElement {
  const { src, gradientClass } = FLAIR_BANNER_META[flair];
  return (
    <div
      className={`cf-modal-flair-banner cf-modal-flair-${flair} w-full h-[100px] rounded-lg overflow-hidden relative flex items-center justify-center mb-2 shrink-0 shadow-md ${gradientClass}`}
      data-flair={flair}
      aria-hidden="true"
    >
      <img src={src} alt="" className="w-full h-full object-cover block" />
    </div>
  );
}

export function CalendarEventModal({
  event,
  dateLabel,
  onClose,
  eventFlair = true,
}: CalendarEventModalProps) {
  const modalTimeText = event
    ? event.all_day
      ? 'All Day'
      : event.start && event.end
      ? `${event.start} – ${event.end}`
      : event.start || ''
    : '';

  const modalDateTimeDisplay =
    dateLabel && modalTimeText
      ? `${dateLabel} • ${modalTimeText}`
      : dateLabel || modalTimeText;

  const modalTitle = event ? stripMealiePrefix(event.title) || 'Untitled Event' : '';
  const heroImg = event ? resolveMealieEventImage(event) : null;
  const flair = event && !heroImg && eventFlair ? detectEventFlair(event.title) : null;

  return (
    <Dialog.Root
      animated={false}
      open={Boolean(event)}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      {event ? (
        <Dialog.Portal>
          <Dialog.Backdrop className="cf-modal-backdrop bg-ink/[0.42] dark:bg-black/70" />
          <Dialog.Popup
            className="cf-modal-popup p-4 gap-2.5 w-[min(440px,calc(100vw-32px))] bg-surface border border-accent text-ink shadow-glass"
            aria-label={modalTitle}
          >
            {flair && renderModalFlairBanner(flair)}
            <div className="cf-dialog-header flex items-start justify-between gap-2">
              <Dialog.Title className="cf-modal-title text-[1.05rem] font-extrabold text-ink leading-[1.3] break-words m-0">
                {modalTitle}
              </Dialog.Title>
              <Dialog.Close
                className="cf-dialog-close w-12 h-12 min-w-12 min-h-12 -my-1 -mr-1.5 shrink-0 touch-manipulation"
                aria-label="Close"
              />
            </div>

            {/* Date & Time */}
            {modalDateTimeDisplay ? (
              <div className="cf-modal-time text-[0.8rem] text-ink-muted flex items-center gap-1.5">
                <svg
                  className="cf-modal-icon shrink-0"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="10" />
                  <polyline points="12 6 12 12 16 14" />
                </svg>
                <span>{modalDateTimeDisplay}</span>
              </div>
            ) : null}

            {/* Location or Mealie Hero Image */}
            {heroImg ? (
              <div className="w-full h-[190px] rounded-[12px] overflow-hidden mt-2 mb-2.5 bg-surface-elevated">
                <img
                  src={heroImg}
                  alt={modalTitle}
                  className="w-full h-full object-cover block"
                />
              </div>
            ) : event.location?.trim() && !isMealieImageSource(event.location) ? (
              <div className="cf-modal-location text-[0.8rem] text-ink-muted flex items-center gap-1.5">
                <svg
                  className="cf-modal-icon shrink-0"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
                  <circle cx="12" cy="10" r="3" />
                </svg>
                <span>{event.location}</span>
              </div>
            ) : null}

            {/* Owners Chips */}
            {((event.owners && event.owners.length > 0) ||
              (event.initials && event.initials.length > 0)) && (
              <div className="cf-modal-owners flex items-center flex-wrap gap-1.5 mt-0.5">
                {Array.from({
                  length: Math.max(event.owners?.length || 0, event.initials?.length || 0),
                }).map((_, i) => {
                  const ownerName = event.owners?.[i] || '';
                  const initial =
                    event.initials?.[i] || (ownerName ? ownerName.charAt(0).toUpperCase() : '');
                  const color = event.colors?.[i] || event.color || 'var(--ae-accent)';
                  const pattern = event.patterns?.[i] || event.pattern || 'solid';
                  const patternExtra = pattern === 'dots'
                    ? ' bg-[radial-gradient(color-mix(in_srgb,white_25%,transparent)_1.5px,transparent_1.5px)] bg-[length:6px_6px]'
                    : pattern === 'outline'
                    ? ' border-2 border-dashed border-white/70 shadow-[inset_0_0_0_1px_color-mix(in_srgb,black_40%,transparent)]'
                    : '';
                  return (
                    <span
                      key={i}
                      className={`cf-modal-owner-chip cf-pattern-${pattern}${patternExtra} inline-flex items-center gap-1 pl-1 pr-2 py-0.5 rounded-[12px] text-[0.72rem] font-semibold bg-surface-elevated border border-border text-ink`}
                    >
                      <span
                        className="cf-modal-owner-badge inline-flex items-center justify-center w-[18px] h-[18px] rounded-full text-[0.65rem] font-extrabold bg-[var(--cf-owner-color)]"
                        style={{ '--cf-owner-color': color } as CSSProperties}
                      >
                        {initial}
                      </span>
                      {ownerName && <span className="cf-modal-owner-name">{ownerName}</span>}
                    </span>
                  );
                })}
              </div>
            )}

            {/* Description */}
            {event.description?.trim() ? (() => {
              const isMealie =
                Boolean(heroImg) ||
                event.title.includes('\u{1F37D}');
              let desc = stripMealiePrefix(
                event.description
                  .trim()
                  .replace(/\\n/g, '\n')
                  .replace(/\\,/g, ',')
                  .replace(/\\;/g, ';')
              );
              if (isMealie) {
                desc = desc.replace(
                  /(?:\u{1F37D}|\u{1F3F7}|\u{1F6D2}|\u{1F469}\u200D\u{1F373}|\u{1F9D1}\u200D\u{1F373}|\u{1F468}\u200D\u{1F373})\uFE0F?\s*/gu,
                  ''
                );
              } else if (desc.length > 280) {
                desc = desc.slice(0, 277) + '...';
              }
              return (
                <div
                  className={`cf-modal-description text-ink-muted bg-surface-elevated rounded-md px-2.5 py-2 border border-border overflow-y-auto break-words whitespace-pre-wrap overscroll-contain ${
                    isMealie
                      ? 'max-h-[320px] text-[0.86rem] leading-[1.45] pr-1.5'
                      : 'max-h-[120px] text-[0.78rem] leading-[1.4]'
                  }`}
                >
                  {desc}
                </div>
              );
            })() : null}
          </Dialog.Popup>
        </Dialog.Portal>
      ) : null}
    </Dialog.Root>
  );
}
