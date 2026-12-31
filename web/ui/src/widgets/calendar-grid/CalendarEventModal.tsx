import type { CSSProperties, ReactElement } from 'react';
import { Card } from '@azylman/aerial-ui/card';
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
    gradientClass: 'bg-gradient-to-br from-danger via-accent to-accent-solid',
  },
  party: {
    src: birthdayBanner,
    gradientClass: 'bg-gradient-to-br from-danger via-accent to-accent-solid',
  },
  dentist: {
    src: dentistBanner,
    gradientClass: 'bg-gradient-to-br from-info to-accent',
  },
  movie: {
    src: movieBanner,
    gradientClass: 'bg-gradient-to-br from-accent-solid via-info to-danger',
  },
  flight: {
    src: flightBanner,
    gradientClass: 'bg-gradient-to-br from-info to-accent-solid',
  },
  sports: {
    src: sportsBanner,
    gradientClass: 'bg-gradient-to-br from-ok to-info',
  },
  holiday: {
    src: holidayBanner,
    gradientClass: 'bg-gradient-to-br from-warn via-danger to-accent',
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
          <Dialog.Backdrop className="cf-modal-backdrop" />
          <Dialog.Popup
            size="sm"
            flush
            className="cf-modal-popup w-[min(440px,calc(100vw-32px))]"
            aria-label={modalTitle}
          >
            <div className="flex flex-col gap-2.5 p-4">
              {flair && renderModalFlairBanner(flair)}
              <div className="cf-dialog-header flex items-start justify-between gap-2">
                <Dialog.Title className="cf-modal-title m-0 min-w-0 break-words">
                  {modalTitle}
                </Dialog.Title>
                <Dialog.Close
                  className="cf-dialog-close -my-1 -mr-1.5 shrink-0 touch-manipulation"
                  aria-label="Close"
                />
              </div>

            {/* Date & Time */}
            {modalDateTimeDisplay ? (
              <div className="cf-modal-time text-sm text-ink-muted flex items-center gap-1.5">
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
              <div className="w-full h-[190px] rounded-lg overflow-hidden mt-2 mb-2.5 bg-surface-elevated">
                <img
                  src={heroImg}
                  alt={modalTitle}
                  className="w-full h-full object-cover block"
                />
              </div>
            ) : event.location?.trim() && !isMealieImageSource(event.location) ? (
              <div className="cf-modal-location text-sm text-ink-muted flex items-center gap-1.5">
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
                  const color = event.colors?.[i] || event.color;
                  const pattern = event.patterns?.[i] || event.pattern || 'solid';
                  const patternExtra = pattern === 'dots'
                    ? ' cf-pattern-dots-surface'
                    : pattern === 'outline'
                    ? ' cf-pattern-outline-surface'
                    : '';
                  const chipBorderClass = pattern === 'outline' ? '' : ' border border-border';
                  return (
                    <span
                      key={i}
                      className={`cf-modal-owner-chip cf-pattern-${pattern}${patternExtra} inline-flex items-center gap-1 pl-1 pr-2 py-0.5 rounded-lg text-xs font-semibold bg-surface-elevated${chipBorderClass} text-ink`}
                    >
                      <span
                        className="cf-modal-owner-badge cf-owner-dot-fill inline-flex items-center justify-center w-[18px] h-[18px] rounded-full text-xs font-extrabold"
                        style={color ? ({ '--cf-owner-color': color } as CSSProperties) : undefined}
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
                <Card
                  variant="recessed"
                  padding="xs"
                  className={`cf-modal-description overflow-y-auto break-words whitespace-pre-wrap overscroll-contain ${
                    isMealie ? 'max-h-[320px]' : 'max-h-[120px]'
                  }`}
                >
                  <span className={isMealie ? 'text-sm leading-normal text-ink-muted' : 'text-xs leading-snug text-ink-muted'}>
                    {desc}
                  </span>
                </Card>
              );
            })() : null}
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      ) : null}
    </Dialog.Root>
  );
}
