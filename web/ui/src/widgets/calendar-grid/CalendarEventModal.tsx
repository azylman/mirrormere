import type { CSSProperties, ReactElement } from 'react';
import { Badge } from '@azylman/aerial-ui/badge';
import { Card } from '@azylman/aerial-ui/card';
import { Dialog } from '@azylman/aerial-ui/dialog';
import { Icon, MaskIcon } from '@azylman/aerial-ui/icon';
import { Text } from '@azylman/aerial-ui/text';
import mapPinUrl from '../../assets/icons/map-pin.svg';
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
      open={Boolean(event)}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      {event ? (
        <Dialog.Portal>
          <Dialog.Backdrop data-motion="reduced" className="cf-modal-backdrop" />
          <Dialog.Popup
            size="md"
            flush
            data-motion="reduced"
            className="cf-modal-popup"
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
              <div className="cf-modal-time flex items-center gap-1.5">
                <Icon name="clock" size={14} strokeWidth={2.2} className="cf-modal-icon" />
                <Text as="span" size="sm" tone="muted">{modalDateTimeDisplay}</Text>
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
              <div className="cf-modal-location flex items-center gap-1.5">
                <MaskIcon src={mapPinUrl} size={14} className="cf-modal-icon" />
                <Text as="span" size="sm" tone="muted">{event.location}</Text>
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
                  const chipContent = (
                    <>
                      <span
                        className="cf-modal-owner-badge cf-owner-dot-fill inline-flex items-center justify-center w-4.5 h-4.5 rounded-full text-xs font-extrabold"
                        style={color ? ({ '--cf-owner-color': color } as CSSProperties) : undefined}
                      >
                        {initial}
                      </span>
                      {ownerName && <span className="cf-modal-owner-name">{ownerName}</span>}
                    </>
                  );
                  const badge = (
                    <Badge
                      key={pattern === 'outline' ? undefined : i}
                      tone="neutral"
                      size="sm"
                      className={`cf-modal-owner-chip cf-pattern-${pattern}`}
                    >
                      {chipContent}
                    </Badge>
                  );
                  if (pattern === 'outline') {
                    return (
                      <span
                        key={i}
                        className="inline-flex rounded-full outline-2 outline-dashed outline-ink outline-offset-1"
                      >
                        {badge}
                      </span>
                    );
                  }
                  return badge;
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
                  padding="none"
                  className="cf-modal-description break-words whitespace-pre-wrap"
                >
                  <div className={`overflow-y-auto overscroll-contain px-3 py-2 ${isMealie ? 'max-h-80' : 'max-h-30'}`}>
                    <Text as="span" size={isMealie ? 'sm' : 'xs'} tone="muted">
                      {desc}
                    </Text>
                  </div>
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
